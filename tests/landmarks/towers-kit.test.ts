import { describe, expect, it, vi } from 'vitest';
import { GRID, LEVELS } from '../../src/config';
import { project } from '../../src/geo/project';
import { logoOnWall, nearestEdge, outlineEdges, towerSurfaces, wallBucket } from '../../src/landmarks/towers/geometry';
import { HERO_LANDMARKS } from '../../src/landmarks/towers/index';
import { paintLogo, tower } from '../../src/landmarks/towers/kit';
import { FAMILIES, TOWERS } from '../../src/landmarks/towers/marina-south';
import type { TowerConfig } from '../../src/landmarks/towers/types';
import * as collapse from '../../src/sim/collapse';
import { carve, findFailures, trackRemovals } from '../../src/sim/collapse';
import type { ActivateItem, Footprint, Landmark, Vec2, Vec3 } from '../../src/types';
import { CHUNK, SparseGrid } from '../../src/voxel/grid';
import { M, MATERIALS, materialId } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';
import { activateItems, closure, RemovedMask } from '../../src/world/activate';
import { buildItem } from '../../src/world/backdrop';
import { buildStructure } from '../../src/world/structure';

vi.mock('../../src/landmarks/towers/marina-south', () => {
  const angle = 37 * Math.PI / 180;
  const rotate = ([x, z]: Vec2): Vec2 => [x * Math.cos(angle) - z * Math.sin(angle), x * Math.sin(angle) + z * Math.cos(angle)];
  const origin = { lat: 1.283589, lon: 103.860688 };
  const tall: TowerConfig = {
    id: 'fixture-tall', origin, osm: ['way/fixture-tall'],
    sections: [{
      outline: { outer: ([[-14, -10], [14, -10], [14, 10], [-14, 10]] as Vec2[]).map(rotate), holes: [] },
      base: 0, top: 280, facade: 'FixtureGlass',
    }],
    crown: { kind: 'stepped', steps: [{ inset: 2, rise: 4 }, { inset: 3, rise: 4 }] },
    logos: [{ layer: 'logo-fixture', section: 0, facing: 37, centre: 68, width: 16, aspect: 2 }],
  };
  const podium: TowerConfig = {
    id: 'fixture-podium', origin, osm: ['way/fixture-podium'],
    sections: [
      { outline: { outer: [[35, -10], [55, -10], [55, 10], [35, 10]], holes: [] }, base: 5, top: 9, facade: 'Stone', solid: true },
    ],
    crown: { kind: 'flat' },
    custom: [
      {
        name: 'columns',
        build(p) {
          for (const x of [37, 51]) for (const z of [-8, 5]) {
            p.box([x, 0, z], [x + 2, 5, z + 2], 'Concrete');
          }
        },
      },
      {
        name: 'link', overhang: true,
        build(p) {
          const link = p.at([16.5, 0, -1]);
          link.box([0, 5, 0], [6, 7, 1], 'Steel');
          link.box([5, 5, -1], [20, 7, 3], 'Steel');
          link.box([4, 0, 0], [6, 5, 2], 'Concrete');
        },
      },
    ],
  };
  return {
    FAMILIES: [{ name: 'FixtureGlass', base: 'Glass', layer: 'fixture-glass', rgb: [30, 80, 100], tile: 12, roughness: 0.08, metalness: 0 }],
    TOWERS: [tall, podium],
  };
});

const [tall] = TOWERS;
const [tallLandmark, podiumLandmark] = HERO_LANDMARKS;
const item = (l: Landmark): ActivateItem => ({ id: `landmark:${l.id}`, kind: 'landmark', landmark: l.id });

function gridAt(voxel: number): SparseGrid {
  return new SparseGrid(voxel, GRID.min, GRID.max.map((n, i) => (n - GRID.min[i]) / voxel) as Vec3);
}

function build(l: Landmark, voxel: number): SparseGrid {
  const grid = gridAt(voxel);
  const [x, z] = project(l.placement.lat, l.placement.lon);
  l.build(new VoxelWriter(grid, [x, 0, z], l.placement.rotY));
  return grid;
}

function* solids(grid: SparseGrid): Iterable<[Vec3, number]> {
  for (const key of grid.chunkKeys()) {
    const [cx, cy, cz] = grid.unkey(key);
    const data = grid.getChunk(cx, cy, cz)!;
    for (let i = 0; i < data.length; i++) {
      if (data[i]) yield [[cx * CHUNK + (i & 31), cy * CHUNK + ((i >> 5) & 31), cz * CHUNK + (i >> 10)], data[i]];
    }
  }
}

function expectSameCells(actual: SparseGrid, expected: SparseGrid, expect_: (m: number) => number = (m) => m): void {
  expect(actual.count()).toBe(expected.count());
  for (const [p, raw] of solids(expected)) {
    const m = expect_(raw);
    if (actual.get(...p) !== m) throw new Error(`at ${actual.toMetres(p)} got ${actual.get(...p)}, expected ${m}`);
  }
}

function activate(l: Landmark, grid = gridAt(0.5), removed = new RemovedMask()): SparseGrid {
  activateItems(grid, closure([item(l)], { landmarks: HERO_LANDMARKS, footprints: [] }), removed);
  return grid;
}

const north: Vec2 = [Math.sin(37 * Math.PI / 180), -Math.cos(37 * Math.PI / 180)];
const right: Vec2 = [north[1], -north[0]];
const logoName = 'logo:fixture-tall:0@';
const logoCentre = LEVELS.land + tall.logos![0].centre;

function shownFace(grid: SparseGrid, [x, y, z]: Vec3, outward = north): boolean {
  const limit = Math.cos(75 * Math.PI / 180);
  return (outward[0] > limit && grid.get(x + 1, y, z) === M.Air)
    || (-outward[0] > limit && grid.get(x - 1, y, z) === M.Air)
    || (outward[1] > limit && grid.get(x, y, z + 1) === M.Air)
    || (-outward[1] > limit && grid.get(x, y, z - 1) === M.Air);
}

describe('tower kit', () => {
  it('structure rule', () => {
    const footprint: Footprint = {
      osm: 'way/structure-parity', outer: tall.sections[0].outline.outer, holes: [[[0, 6], [4, 6], [4, 8], [0, 8]]],
      height: 36, minHeight: 0, seed: 0, kind: 'building',
    };
    const expected = gridAt(1);
    buildStructure(expected, footprint);
    const plain = tower({
      id: 'structure-parity', osm: [footprint.osm], origin: tall.origin,
      sections: [{ outline: footprint, base: 0, top: footprint.height, facade: 'Concrete' }],
      crown: { kind: 'flat' },
    });
    // `buildStructure` draws this Concrete building as the Precast facade variant; the kit's 'Concrete' is its base.
    expectSameCells(build(plain, 1), expected, (m) => MATERIALS[m].base);
  });

  it('constructs a backdrop landmark without running custom parts', () => {
    const part = vi.fn<NonNullable<TowerConfig['custom']>[number]['build']>();
    const outside = ['way/construction'];
    const c: TowerConfig = {
      id: 'lazy-fixture', origin: tall.origin, osm: outside, sections: [], crown: { kind: 'flat' },
      custom: [{ name: 'record build', build: part }],
    };
    const l = tower(c);
    expect(l.layer).toBe('backdrop');
    expect(l.placement).toEqual({ ...tall.origin, rotY: 0, replacesOsm: outside });
    expect(part).not.toHaveBeenCalled();
    build(l, 1);
    expect(part).toHaveBeenCalledOnce();
  });

  it.each([
    ['flat', { kind: 'flat' }, 22],
    ['sloped', { kind: 'sloped', bearing: 90, rise: 8 }, 30],
    ['arc', { kind: 'arc', bearing: 90, rise: 8 }, 30],
    ['pyramid', { kind: 'pyramid', apex: 30 }, 32],
    ['disc', { kind: 'disc', radius: 14, at: 22, thickness: 2 }, 26],
    ['frame', { kind: 'frame', rise: 10, depth: 2 }, 32],
    ['garden', { kind: 'garden', rise: 4 }, 26],
  ] satisfies [string, TowerConfig['crown'], number][])('builds the %s crown', (_, crown, expectedTop) => {
    const outline = { outer: [[-12, -10], [12, -10], [12, 10], [-12, 10]] as Vec2[], holes: [] };
    const config: TowerConfig = {
      id: 'crown-fixture', origin: tall.origin, osm: [],
      sections: [{ outline, base: 0, top: 20, facade: 'Stone' }],
      crown,
    };
    const grid = build(tower(config), 0.5);
    const at = (p: Vec3) => grid.get(...grid.toVoxel(p));
    const bounds = grid.bounds()!;
    expect(grid.toMetres(bounds.max)[1] + 0.5).toBeCloseTo(expectedTop, 0);
    if (crown.kind === 'sloped') {
      expect(at([8, 27, 0])).toBe(M.Roof);
      expect(at([-8, 27, 0])).toBe(M.Air);
    }
    if (crown.kind === 'arc') {
      expect(at([10, 27, 0])).toBe(M.Roof);
      expect(at([10, 27, 9])).toBe(M.Air);
    }
    if (crown.kind === 'pyramid') {
      expect(at([0, 29, 0])).toBe(M.Roof);
      expect(at([8, 29, 0])).toBe(M.Air);
    }
    if (crown.kind === 'disc') expect(at([13, 25, 0])).toBe(M.Roof);
    if (crown.kind === 'frame') {
      expect(at([0, 31, 9])).toBe(M.Steel);
      expect(at([0, 27, 9])).toBe(M.Air);
      expect(at([11, 27, 9])).toBe(M.Steel);
    }
    if (crown.kind === 'garden') {
      expect(at([0, 24, 9])).toBe(M.Foliage);
      expect(at([0, 24, 0])).toBe(M.Air);
    }
    expect(findFailures(grid, bounds)).toEqual([]);
  });

  it('arc and sloped crowns keep the facade on their walls', () => {
    const section = { ...tall.sections[0], top: 20, setbacks: [{ from: 16, inset: 1.5 }] };
    const edges = outlineEdges(section.outline);
    const [ox, oz] = project(tall.origin.lat, tall.origin.lon);
    for (const kind of ['arc', 'sloped'] as const) {
      const landmark = tower({ ...tall, sections: [section], crown: { kind, bearing: 90, rise: 8 }, logos: [] });
      for (const voxel of [1, 0.5]) {
        const grid = build(landmark, voxel);
        let walls = 0, tops = 0, infill = 0;
        for (const [[x, y, z], m] of solids(grid)) {
          const [mx, my, mz] = grid.toMetres([x + 0.5, y + 0.5, z + 0.5]);
          if (my < LEVELS.land + section.top) continue;
          const wall = !grid.get(x - 1, y, z) || !grid.get(x + 1, y, z)
            || !grid.get(x, y, z - 1) || !grid.get(x, y, z + 1);
          let expected = 'Roof';
          if (wall) {
            const { edge } = nearestEdge(edges, mx - ox, mz - oz);
            expected = `${section.facade}@${edge.bucket}`;
            walls++;
          } else if (!grid.get(x, y + 1, z)) {
            tops++;
          } else {
            infill++;
          }
          const actual = MATERIALS[m].name;
          if (actual !== expected) throw new Error(`${kind} at ${voxel} m (${x}, ${y}, ${z}): expected ${expected}, got ${actual}`);
        }
        expect(walls).toBeGreaterThan(0);
        expect(tops).toBeGreaterThan(0);
        expect(infill).toBeGreaterThan(0);
      }
    }
  });

  it('applies absolute setbacks in height order and draws custom parts last', () => {
    const outline = { outer: [[-10, -10], [10, -10], [10, 10], [-10, 10]] as Vec2[], holes: [] };
    const l = tower({
      id: 'setback-fixture', origin: tall.origin, osm: [],
      sections: [{
        outline, base: 0, top: 18, facade: 'Stone',
        setbacks: [{ from: 12, inset: 4 }, { from: 6, inset: 2 }],
      }, { outline, base: 3, top: 6, facade: 'White', solid: true }],
      crown: { kind: 'frame', section: 0, rise: 3, depth: 1 },
      custom: [{ name: 'post cap', build: (p) => p.box([5, 19, 5], [6, 21, 6], 'White') }],
    });
    const grid = build(l, 1);
    const at = (p: Vec3) => grid.get(...grid.toVoxel(p));
    expect(at([9, 7, 0])).toBe(M.Roof);
    expect(at([9, 6, 0])).toBe(M.White);
    expect(at([9, 10, 0])).toBe(M.Air);
    expect(at([7, 10, 0])).toBe(M.Concrete);
    expect(at([5, 15, 0])).toBe(M.Stone);
    expect(at([7, 15, 0])).toBe(M.Air);
    expect(at([5, 20, 5])).toBe(M.Steel);
    expect(at([5, 22, 5])).toBe(M.White);
    expect(at([0, 22, 5])).toBe(M.Steel);
    expect(findFailures(grid, grid.bounds()!)).toEqual([]);
  });

  it('reaches 290 m in the backdrop', () => {
    const mesh = buildItem({ kind: 'landmark', l: tallLandmark });
    let top = -Infinity;
    for (let i = 1; i < mesh.positions.length; i += 3) top = Math.max(top, mesh.positions[i]);
    expect(top).toBeGreaterThanOrEqual(289);
    expect(top).toBeLessThanOrEqual(291);
  });

  it('facade rows follow the wall', () => {
    expect([wallBucket(37), wallBucket(127), wallBucket(-143), wallBucket(179)]).toEqual([30, 120, 30, 0]);
    const grid = build(tower({ ...tall, logos: [] }), 1);
    const buckets = new Set<number>();
    for (const [p, id] of solids(grid)) {
      const row = MATERIALS[id];
      if (!row.name.startsWith('FixtureGlass@')) continue;
      const [x, , z] = grid.toMetres(p.map((n) => n + 0.5) as Vec3);
      const u = -(x * right[0] + z * right[1]);
      const v = x * north[0] + z * north[1];
      const nearest = 10 - Math.abs(v) <= 14 - Math.abs(u) ? 30 : 120;
      if (row.name !== `FixtureGlass@${nearest}`) throw new Error(`wrong facade at ${x},${z} (expected ${nearest}, got ${row.name})`);
      buckets.add(nearest);
    }
    expect([...buckets].sort((a, b) => a - b)).toEqual([30, 120]);
  });

  it.each([1, 0.5])('logos cover every exterior substrate at %s m', (voxel) => {
    const plain = build(tower({ ...tall, logos: [] }), voxel);
    const signed = build(tallLandmark, voxel);
    const substrates = new Set<string>();
    expect(signed.count()).toBe(plain.count());
    for (const [p, id] of solids(plain)) {
      const [x, y, z] = plain.toMetres(p.map((n) => n + 0.5) as Vec3);
      const m = signed.get(...p);
      const row = MATERIALS[m];
      const onWall = Math.abs(x * right[0] + z * right[1]) < 8 && Math.abs(y - logoCentre) < 4
        && x * north[0] + z * north[1] > 9 && shownFace(plain, p);
      if (!onWall) {
        if (m !== id) throw new Error(`paint escaped the exterior at ${x},${y},${z}: ${row.name}`);
        continue;
      }
      const substrate = MATERIALS[id];
      if (row.name !== logoName + substrate.name || row.base !== substrate.base) {
        throw new Error(`missing ${substrate.name} logo at ${x},${y},${z}: ${row.name}`);
      }
      substrates.add(substrate.name);
    }
    expect([...substrates].sort()).toEqual(['Concrete', 'FixtureGlass@30']);
    const rows = towerSurfaces(FAMILIES, [tall]).filter((row) => row.logo);
    expect(rows.map((row) => row.name).sort()).toEqual([...substrates].map((name) => logoName + name).sort());
    for (const row of rows) {
      expect(row.colour).toBe('absolute');
      expect(Math.cos(row.wallAngle!)).toBeCloseTo(right[0]);
      expect(Math.sin(row.wallAngle!)).toBeCloseTo(right[1]);
      expect(row.rgb).toEqual(MATERIALS[materialId(row.logo!.wall)].rgb);
    }
  });

  it.each([1, 0.5])('logo on its face at %s m', (voxel) => {
    const grid = build(tallLandmark, voxel);
    let n = 0, sumY = 0;
    for (const [p, m] of solids(grid)) {
      if (!MATERIALS[m].name.startsWith(logoName)) continue;
      expect(shownFace(grid, p)).toBe(true);
      n++;
      sumY += grid.toMetres(p)[1] + voxel / 2;
    }
    expect(n).toBeGreaterThan(0);
    expect(Math.abs(sumY / n - logoCentre)).toBeLessThanOrEqual(2);
  });

  it('logoOnWall projects image right and paints a rotated wall in world coordinates', () => {
    const rows = logoOnWall({
      name: 'fixture-lettering', layer: 'logo-fixture', origin: tall.origin, rotY: Math.PI / 2,
      a: [0, 0], b: [6, 0], centre: 2, width: 4, aspect: 2, substrates: ['Stone'],
    });
    expect(rows[0].name).toBe('fixture-lettering@Stone');
    expect(rows[0].logo!.origin[1]).toBe(3);
    expect(rows[0].logo!.origin[2]).toBeCloseTo(-5);
    expect(rows[0].logo!.outward[0]).toBeCloseTo(-1);
    const grid = gridAt(1);
    const w = new VoxelWriter(grid, [0, 0, 0], Math.PI / 2);
    w.box([0, 2, 0], [6, 6, 2], M.Stone);
    // Use a registered row id to exercise paintLogo without changing the C0 material table.
    paintLogo(w, [{ ...rows[0], name: logoName + 'Concrete' }]);
    expect(grid.get(...grid.toVoxel([0.5, 3.5, -4.5]))).toBe(materialId(logoName + 'Concrete'));
    expect(grid.get(...grid.toVoxel([1.5, 3.5, -4.5]))).toBe(M.Stone);
  });

  it.each([tallLandmark, podiumLandmark])('activation keeps the geometry ($id)', (l) => {
    const backdrop = build(l, 1);
    const raw = build(l, 0.5);
    const active = activate(l);
    expect(active.count()).toBe(raw.count());
    const bounds = active.bounds()!;
    expect(findFailures(active, bounds)).toEqual([]);
    const before = backdrop.bounds()!;
    for (const end of ['min', 'max'] as const) {
      const a = active.toMetres(bounds[end]);
      const b = backdrop.toMetres(before[end]);
      const edgeCorrection = end === 'max' ? 0.5 : 0;
      for (let i = 0; i < 3; i++) expect(Math.abs(a[i] - b[i] - edgeCorrection)).toBeLessThanOrEqual(1.5);
    }
    expect(Math.abs(active.count() / 8 / backdrop.count() - 1)).toBeLessThanOrEqual(0.1);
  });

  it('hit order does not matter', () => {
    const a = activate(podiumLandmark, activate(tallLandmark));
    const b = activate(tallLandmark, activate(podiumLandmark));
    expect(findFailures(a, a.bounds()!)).toEqual([]);
    expect(findFailures(b, b.bounds()!)).toEqual([]);
    expectSameCells(a, b);
  });

  it('kit towers skip the scratch island pass but still never overwrite or refill', () => {
    const grid = gridAt(0.5);
    const removed = new RemovedMask();
    trackRemovals(grid, removed);
    const stone = grid.toVoxel([0.25, 2.75, 0.25]);
    const craters: Vec3[] = [[0.25, 3.25, 0.25], [0.25, 34.25, 0.25]];
    grid.set(...stone, M.Stone);
    for (const c of craters) {
      grid.set(...grid.toVoxel(c), M.Stone);
      expect(carve(grid, { kind: 'sphere', c, r: 0.25 }).removed).toBe(1);
    }
    const [x, y, z] = grid.toVoxel(craters[1]);
    // Simulate the worker pruning the chunk after its last solid is carved.
    grid.setChunk(Math.floor(x / CHUNK), Math.floor(y / CHUNK), Math.floor(z / CHUNK), undefined);

    const islandPass = vi.spyOn(collapse, 'findFailures');
    try {
      activate(tallLandmark, grid, removed);
      expect(grid.get(...stone)).toBe(M.Stone);
      for (const c of craters) expect(grid.get(...grid.toVoxel(c))).toBe(M.Air);
      expect(grid.get(...grid.toVoxel([0.25, 34.75, 0.25]))).toBe(M.Concrete);
      expect(grid.get(...grid.toVoxel([0.25, 1.75, 0.25]))).toBe(M.Anchor);
      expect(islandPass).not.toHaveBeenCalled();
    } finally {
      islandPass.mockRestore();
    }
  });

  it('every hero stands on its own footing', () => {
    const grid = gridAt(0.5);
    const removed = new RemovedMask();
    trackRemovals(grid, removed);
    activate(podiumLandmark, grid, removed);
    const cut = carve(grid, { kind: 'slot', c: [57, 4.5, 0], normal: [1, 0, 0], width: 24, height: 2, depth: 39 });
    expect(cut.removed).toBeGreaterThan(0);
    expect(findFailures(grid, cut.region)).not.toHaveLength(0);
    const active = activate(tallLandmark, grid, removed);
    expect(findFailures(active, active.bounds()!)).toEqual([]);
    expect(active.get(...active.toVoxel([0, 1.75, 0]))).toBe(M.Anchor);
  });
});
