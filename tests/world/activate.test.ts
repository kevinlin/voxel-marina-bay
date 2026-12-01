import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { GRID, LEVELS, ORIGIN, ZONE } from '../../src/config';
import { carve, findFailures, takeCrushed, trackRemovals } from '../../src/sim/collapse';
import { createSimCore } from '../../src/sim/sim.worker';
import type { ActivateItem, Footprint, Landmark, Vec3 } from '../../src/types';
import { CHUNK, SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { activateItems, closure, RemovedMask } from '../../src/world/activate';
import { buildItem, mergeMeshes } from '../../src/world/backdrop';
import { BACKDROP_LANDMARKS, backdropFootprints } from '../../src/world/registry';
import { aFrameTower, towerLegX } from '../sim/fixtures';

const footprints = backdropFootprints(JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[]);
const all = { footprints, landmarks: BACKDROP_LANDMARKS };

function emptyGrid(): SparseGrid {
  return new SparseGrid(0.5, GRID.min, GRID.max.map((n, i) => (n - GRID.min[i]) * 2) as Vec3);
}

function rectangle(osm: string, minHeight = 0, height = 12): Footprint {
  return {
    osm, outer: [[-600, 0], [-592, 0], [-592, 8], [-600, 8]], holes: [], minHeight, height, kind: 'part', seed: 2,
  };
}

function building(osm: string, source = footprints): Extract<ActivateItem, { kind: 'building' }> {
  return { id: `osm:${osm}`, kind: 'building', footprints: source.filter((f) => f.osm === osm) };
}

function meshBounds(positions: Float32Array) {
  expect(positions.length).toBeGreaterThan(0);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3], positions[i]);
    max[i % 3] = Math.max(max[i % 3], positions[i]);
  }
  return { min, max };
}

function expectBounds(grid: SparseGrid, bounds: NonNullable<ReturnType<SparseGrid['bounds']>>, reference: ReturnType<typeof meshBounds>) {
  const min = grid.toMetres(bounds.min);
  const max = grid.toMetres(bounds.max.map((v) => v + 1) as Vec3);
  for (let i = 0; i < 3; i++) {
    expect(Math.abs(min[i] - reference.min[i]), `min axis ${i}: ${min[i]} vs ${reference.min[i]}`).toBeLessThanOrEqual(1.5);
    expect(Math.abs(max[i] - reference.max[i]), `max axis ${i}: ${max[i]} vs ${reference.max[i]}`).toBeLessThanOrEqual(1.5);
  }
}

/** Isolates the new cells for one item even when its supporting item is already in the grid. */
function addedBounds(grid: SparseGrid, before: Map<number, Uint8Array>): NonNullable<ReturnType<SparseGrid['bounds']>> {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const key of grid.chunkKeys()) {
    const [cx, cy, cz] = grid.unkey(key);
    const data = grid.getChunk(cx, cy, cz)!;
    const old = before.get(key);
    for (let i = 0; i < data.length; i++) {
      if (data[i] === M.Air || old?.[i]) continue;
      const p = [cx * CHUNK + i % CHUNK, cy * CHUNK + Math.floor(i / CHUNK) % CHUNK, cz * CHUNK + Math.floor(i / (CHUNK * CHUNK))];
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], p[axis]);
        max[axis] = Math.max(max[axis], p[axis]);
      }
    }
  }
  expect(min[0]).toBeLessThanOrEqual(max[0]);
  return { min, max };
}

describe('activation', () => {
  it('rasterises no landmark when the part is far from all supplied bounds', () => {
    const part = building('way/upper', [rectangle('way/upper', 8)]);
    const build = vi.fn<Landmark['build']>();
    const landmarks = BACKDROP_LANDMARKS.map((l) => ({ ...l, build }));
    const landmarkBounds = vi.fn(() => ({ min: [-10, 0, -10] as Vec3, max: [10, 20, 10] as Vec3 }));

    expect(closure([part], { footprints: [], landmarks, landmarkBounds })).toEqual([part]);
    expect(landmarkBounds.mock.calls).toHaveLength(landmarks.length);
    expect(build).not.toHaveBeenCalled();
  });

  it('probes an overlapping landmark using its backdrop item id', () => {
    const part = building('way/upper', [rectangle('way/upper', 8)]);
    const build = vi.fn<Landmark['build']>((w) => w.box([-600, 2, 0], [-592, 10, 8], M.Stone));
    const landmark: Landmark = {
      id: 'support', layer: 'backdrop', placement: { ...ORIGIN, rotY: 0, replacesOsm: [] }, build,
    };
    const landmarkBounds = (id: string) => id === 'landmark:support'
      ? { min: [-600, 2, 0] as Vec3, max: [-592, 10, 8] as Vec3 }
      : undefined;

    expect(closure([part], { footprints: [], landmarks: [landmark], landmarkBounds }).map((item) => item.id))
      .toEqual(['landmark:support', part.id]);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('reuses computed bounds when the caller has no landmark bounds', () => {
    const part = building('way/upper', [rectangle('way/upper', 8)]);
    const build = vi.fn<Landmark['build']>((w) => w.box([0, 2, 0], [8, 10, 8], M.Stone));
    const landmark: Landmark = {
      id: 'distant', layer: 'backdrop', placement: { ...ORIGIN, rotY: 0, replacesOsm: [] }, build,
    };
    const catalog = { footprints: [], landmarks: [landmark] };

    expect(closure([part], catalog)).toEqual([part]);
    expect(closure([part], catalog)).toEqual([part]);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it.each(BACKDROP_LANDMARKS)(
    'activating every backdrop landmark releases no island, matches its backdrop bounds, and is non-empty ($id)',
    (landmark) => {
      const grid = emptyGrid();
      activateItems(grid, [{ id: `landmark:${landmark.id}`, kind: 'landmark', landmark: landmark.id }], new RemovedMask());
      const bounds = grid.bounds()!;
      expect(bounds).not.toBeNull();
      expectBounds(grid, bounds, meshBounds(buildItem({ kind: 'landmark', l: landmark }).positions));
      expect(findFailures(grid, bounds).map(({ min, size }) => ({ min, size }))).toEqual([]);
    },
    120_000,
  );

  it('OSM samples', () => {
    const samples = ['way/46595418', 'relation/16780066', 'way/510804031']; // Singapore Land Tower, 190 m; an elevated part (84-123 m) with a two-step support chain.
    expect(building('relation/16780066').footprints).toHaveLength(51);
    for (const osm of samples) {
      const request = building(osm);
      const items = closure([request], all);
      if (osm === 'way/510804031') {
        expect(items.map((item) => item.id)).toEqual(['osm:way/510804029', 'osm:way/510804763', request.id]);
      }
      const grid = emptyGrid();
      const removed = new RemovedMask();
      for (const item of items) {
        if (item.kind !== 'building') throw new Error(`unexpected landmark support: ${item.id}`);
        const before = new Map(grid.chunkKeys().map((key) => [key, grid.getChunk(...grid.unkey(key))!.slice()]));
        activateItems(grid, [item], removed);
        const mesh = mergeMeshes(item.footprints.map((f) => buildItem({ kind: 'building', f })));
        expectBounds(grid, addedBounds(grid, before), meshBounds(mesh.positions));
      }
      expect(findFailures(grid, grid.bounds()!)).toEqual([]);
    }

    for (const name of ['esplanade-bridge', 'esplanade']) {
      const l = BACKDROP_LANDMARKS.find((landmark) => landmark.id === name)!;
      const grid = emptyGrid();
      activateItems(grid, [{ id: `landmark:${name}`, kind: 'landmark', landmark: l.id }], new RemovedMask());
      const bounds = grid.bounds()!;
      expectBounds(grid, bounds, meshBounds(buildItem({ kind: 'landmark', l }).positions));
      expect(grid.toMetres(bounds.min)[1]).toBe(name === 'esplanade' ? 0 : LEVELS.bayFloor);
      const lowest = grid.toVoxel([0, name === 'esplanade' ? 0 : LEVELS.bayFloor, 0])[1];
      let anchored = false;
      for (let z = bounds.min[2]; z <= bounds.max[2] && !anchored; z++) {
        for (let x = bounds.min[0]; x <= bounds.max[0] && !anchored; x++) anchored = grid.get(x, lowest, z) === M.Anchor;
      }
      expect(anchored).toBe(true);
      expect(findFailures(grid, bounds)).toEqual([]);
    }
  }, 120_000);

  it('an elevated part whose earlier-activated support was destroyed falls', () => {
    const grid = emptyGrid();
    const source = [rectangle('way/lower', 0, 8), rectangle('way/upper', 8, 12)];
    const lower = building('way/lower', source);
    const upper = building('way/upper', source);
    const removed = new RemovedMask();
    trackRemovals(grid, removed);
    activateItems(grid, [lower], removed);
    const cut = carve(grid, { kind: 'slot', c: [-592, 9, 4], normal: [1, 0, 0], width: 8, height: 2, depth: 8 });
    expect(cut.removed).toBeGreaterThan(0);
    findFailures(grid, cut.region);
    activateItems(grid, [upper], removed);
    const min = grid.toVoxel([-600, 10, 0]);
    const max = grid.toVoxel([-592.5, 13.5, 7.5]);
    const islands = findFailures(grid, { min, max });
    expect(islands).toHaveLength(1);
    expect(islands[0].min[1]).toBe(10);
    expect(grid.get(...min)).toBe(M.Air);
  });

  it('activation never overwrites', () => {
    const grid = emptyGrid();
    const voxel = grid.toVoxel([-599.75, 2.75, 0.25]);
    grid.set(...voxel, M.Stone);
    activateItems(grid, [building('way/a', [rectangle('way/a')])], new RemovedMask());
    expect(grid.get(...voxel)).toBe(M.Stone);
    expect(grid.count()).toBeGreaterThan(1);
  });

  it('activation never refills a crater', () => {
    const core = createSimCore({ build: emptyGrid, post: () => {} });
    core.handle({ t: 'init', gen: 1, zone: ZONE });
    const a = building('way/a', [rectangle('way/a')]);
    const b = building('way/b', [rectangle('way/b')]);
    const voxel = core.grid.toVoxel([-599.75, 2.75, 4.25]);
    core.handle({ t: 'activate', gen: 1, id: 1, items: [a] });
    expect(core.grid.get(...voxel)).toBeGreaterThan(M.Anchor);
    const c: Vec3 = [-599.75, 2.75, 4.25];
    core.handle({ t: 'carve', gen: 1, id: 2, cause: 'charge', shapes: [{ kind: 'sphere', c, r: 1 }] });
    core.handle({ t: 'activate', gen: 1, id: 3, items: [b] });
    for (let z = -2; z <= 2; z++) for (let y = -1; y <= 2; y++) for (let x = -2; x <= 2; x++) {
      if (x * x + y * y + z * z <= 4) expect(core.grid.get(voxel[0] + x, voxel[1] + y, voxel[2] + z)).toBe(M.Air);
    }
    core.handle({ t: 'reset', gen: 2 });
    core.handle({ t: 'activate', gen: 2, id: 4, items: [a] });
    expect(core.grid.get(...voxel)).toBeGreaterThan(M.Anchor);
  });

  it('masks detached and crushed cells as well as direct cuts', () => {
    const grid = aFrameTower();
    const before = aFrameTower();
    const removed = new RemovedMask();
    trackRemovals(grid, removed);
    const x = towerLegX(6, 'straight');
    const cut = carve(grid, { kind: 'slot', c: grid.toMetres([x + 3, 6.5, 3]), normal: [0, 0, -1], width: 3, depth: 3, height: 0.5 });
    expect(findFailures(grid, cut.region)).not.toHaveLength(0);
    expect(takeCrushed(grid).removed).toBeGreaterThan(0);
    for (let z = 0; z < grid.dims[2]; z++) for (let y = 0; y < grid.dims[1]; y++) for (let x = 0; x < grid.dims[0]; x++) {
      const lost = before.get(x, y, z) !== M.Air && grid.get(x, y, z) === M.Air;
      expect(removed.has(x, y, z)).toBe(lost);
    }
  });
});
