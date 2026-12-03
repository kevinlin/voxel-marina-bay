import { beforeAll, describe, expect, it } from 'vitest';
import textureSources from '../../scripts/texture-sources.d/IR2.json';
import { LEVELS, ZONE } from '../../src/config';
import { Tools } from '../../src/game/tools';
import { project } from '../../src/geo/project';
import { IR2, ir2 } from '../../src/landmarks/ir2';
import { carve, findFailures } from '../../src/sim/collapse';
import { gridDims } from '../../src/sim/client';
import { occupiedVoxels } from '../../src/sim/debris-mesh';
import type { Footprint, Vec2, Vec3 } from '../../src/types';
import { CHUNK, SparseGrid } from '../../src/voxel/grid';
import { M, MATERIALS, materialId } from '../../src/voxel/materials';
import { IR2_SURFACES } from '../../src/voxel/surfaces/landmark-ir2';
import { VoxelWriter } from '../../src/voxel/writer';
import { centroidOf, inFootprint, ZONE_LANDMARKS } from '../../src/world/registry';

const LOWER_HULL = 222;
const boxOf = (ring: Vec2[]) => ({
  x0: Math.min(...ring.map(([x]) => x)), x1: Math.max(...ring.map(([x]) => x)),
  z0: Math.min(...ring.map(([, z]) => z)), z1: Math.max(...ring.map(([, z]) => z)),
});
const footprintOf = (ring: Vec2[]): Footprint => ({
  osm: 'way/1229470019', outer: ring, holes: [], height: 0, minHeight: 0, kind: 'part', seed: 0,
});
const whole = (g: SparseGrid) => ({ min: [0, 0, 0] as Vec3, max: g.dims.map((n) => n - 1) as Vec3 });

function* solids(g: SparseGrid, minY = -Infinity): Generator<[number, number, number, number]> {
  const [ox, oy, oz] = g.origin, s = g.voxelSize;
  for (const key of g.chunkKeys()) {
    const [cx, cy, cz] = g.unkey(key);
    if (oy + (cy + 1) * CHUNK * s <= minY) continue;
    const chunk = g.getChunk(cx, cy, cz)!;
    for (let i = 0; i < chunk.length; i++) {
      if (!chunk[i]) continue;
      const y = oy + (cy * CHUNK + (i >> 5 & 31) + 0.5) * s;
      if (y >= minY) yield [
        ox + (cx * CHUNK + (i & 31) + 0.5) * s, y,
        oz + (cz * CHUNK + (i >> 10) + 0.5) * s, chunk[i],
      ];
    }
  }
}

function towerAxis(): Vec2 {
  const [cx, cz] = centroidOf(IR2.towerOutline);
  let xx = 0, zz = 0, xz = 0;
  for (const [x, z] of IR2.towerOutline) {
    xx += (x - cx) ** 2;
    zz += (z - cz) ** 2;
    xz += (x - cx) * (z - cz);
  }
  const angle = Math.atan2(2 * xz, xx - zz) / 2;
  return [Math.cos(angle), Math.sin(angle)];
}

function edgeDistance(ring: Vec2[], x: number, z: number): number {
  return Math.min(...ring.map(([ax, az], i) => {
    const [bx, bz] = ring[(i + 1) % ring.length];
    const dx = bx - ax, dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    return Math.hypot(x - ax - t * dx, z - az - t * dz);
  }));
}

describe('IR2', () => {
  let grid: SparseGrid;
  beforeAll(() => {
    grid = new SparseGrid(ZONE.voxel, ZONE.min, gridDims(ZONE, ZONE.voxel));
    const { lat, lon, rotY } = ir2.placement;
    const [x, z] = project(lat, lon);
    ir2.build(new VoxelWriter(grid, [x, 0, z], rotY));
  }, 30_000);

  function copyGrid(): SparseGrid {
    const copy = new SparseGrid(grid.voxelSize, grid.origin, grid.dims);
    for (const key of grid.chunkKeys()) {
      const chunk = grid.unkey(key);
      copy.setChunk(...chunk, grid.getChunk(...chunk)!.slice());
    }
    return copy;
  }

  it('is the zone landmark ir2 on the IR2 plot', () => {
    expect(ZONE_LANDMARKS).toContain(ir2);
    expect(ir2).toMatchObject({ id: 'ir2', layer: 'zone', placement: {
      lat: 1.2808722519312261, lon: 103.85931420210048, rotY: 1.0210176124166828,
      replacesOsm: ['way/1229470019'],
    } });
  });

  it('Skyloop top is 240-250 m', () => {
    let top = -Infinity;
    for (const [, y] of solids(grid, 230)) top = Math.max(top, y + grid.voxelSize / 2);
    expect(top).toBeGreaterThanOrEqual(240);
    expect(top).toBeLessThanOrEqual(250);
    expect(top).toBeCloseTo(IR2.top, 0);
  });

  it('has 50-60 floor slabs', () => {
    const { x0, x1, z0, z1 } = boxOf(IR2.towerOutline);
    const [ix0, iy0, iz0] = grid.toVoxel([x0, LEVELS.land, z0]);
    const [ix1, iy1, iz1] = grid.toVoxel([x1, LOWER_HULL, z1]);
    const footprint = footprintOf(IR2.towerOutline);
    const fill = new Uint32Array(iy1 - iy0);
    let columns = 0;
    for (let z = iz0; z <= iz1; z++) for (let x = ix0; x <= ix1; x++) {
      const [wx, , wz] = grid.toMetres([x + 0.5, 0, z + 0.5]);
      if (!inFootprint(footprint, wx, wz)) continue;
      columns++;
      for (let y = iy0; y < iy1; y++) fill[y - iy0] += Number(grid.get(x, y, z) !== M.Air);
    }
    const dense = Array.from(fill, (count) => count >= 0.8 * columns);
    const bands = dense.filter((full, i) => full && !dense[i - 1]).length;
    expect(bands).toBeGreaterThanOrEqual(50);
    expect(bands).toBeLessThanOrEqual(60);
  });

  it('stays inside the plot', () => {
    const plot = footprintOf(IR2.plot);
    const checked = new Set<number>();
    const s = grid.voxelSize;
    for (const [x, , z] of solids(grid)) {
      const key = Math.floor((x - grid.origin[0]) / s) + grid.dims[0] * Math.floor((z - grid.origin[2]) / s);
      if (checked.has(key)) continue;
      checked.add(key);
      if (!inFootprint(plot, x, z)) expect(edgeDistance(IR2.plot, x, z), `cell at ${x}, ${z}`).toBeLessThanOrEqual(0.5);
    }
    expect(checked.size).toBeGreaterThan(0);
  });

  it('Skyloop overhangs both wing ends', () => {
    const [dx, dz] = towerAxis();
    const project = ([x, z]: Vec2) => x * dx + z * dz;
    const tower = IR2.towerOutline.map(project);
    const skyloop = IR2.skyloopOutline.map(project);
    expect(Math.min(...tower) - Math.min(...skyloop)).toBeGreaterThanOrEqual(5);
    expect(Math.max(...skyloop) - Math.max(...tower)).toBeGreaterThanOrEqual(5);
  });

  it('stands at rest', () => {
    const intact = copyGrid();
    expect(findFailures(intact, whole(intact))).toHaveLength(0);
  }, 30_000);

  it('cutting under the Skyloop drops it', () => {
    const cut = copyGrid();
    const { x0, x1, z0, z1 } = boxOf(IR2.towerOutline);
    const removed = carve(cut, {
      kind: 'slot', c: [(x0 + x1) / 2, LOWER_HULL - 2, z1], normal: [0, 0, 1],
      width: x1 - x0, depth: z1 - z0, height: 4,
    });
    expect(removed.removed).toBeGreaterThan(0);
    let crownCells = 0;
    for (const _cell of solids(grid, LOWER_HULL)) crownCells++;
    expect(crownCells).toBeGreaterThan(0);
    const islands = findFailures(cut, removed.region);
    const detachedCrown = islands.map(({ data, size: [w, h], voxelSize, min }) => {
      let count = 0;
      for (let i = 0; i < data.length; i++) {
        if (data[i] && min[1] + (Math.floor(i / w) % h + 0.5) * voxelSize >= LOWER_HULL) count++;
      }
      return count;
    });
    expect(Math.max(...detachedCrown)).toBeGreaterThanOrEqual(0.9 * crownCells);
  }, 30_000);

  it('a rocket on the Skyloop tip breaks only the tip', async () => {
    const cut = copyGrid();
    const [dx, dz] = towerAxis();
    const [x, z] = IR2.skyloopOutline.reduce((a, b) =>
      (b[0] - a[0]) * dx + (b[1] - a[1]) * dz > 0 ? b : a);
    const aim: Vec3 = [x, 240.25, z];
    const tools = new Tools({ sim: { mirror: cut, async carve(shapes, cause) {
      expect(cause).toBe('rocket');
      expect(shapes).toHaveLength(1);
      return carve(cut, shapes[0], cause === 'rocket');
    } } });
    const shot = tools.fireRocket([x + 15 * dx, aim[1], z + 15 * dz], [-dx, 0, -dz]);
    expect(shot).not.toBeNull();
    const hit = shot!;
    const damage = await hit.carved as ReturnType<typeof carve>;
    const nearAim = ([wx, wy, wz]: Vec3) => Math.hypot(wx - x, wy - aim[1], wz - z) <= 5;
    expect(damage.removed).toBeGreaterThan(0);
    expect(nearAim(hit.p)).toBe(true);

    let crownCells = 0, missingNearAim = 0;
    for (const [wx, wy, wz] of solids(grid, LOWER_HULL)) {
      crownCells++;
      if (nearAim([wx, wy, wz]) && !cut.get(...cut.toVoxel([wx, wy, wz]))) missingNearAim++;
    }
    expect(missingNearAim).toBeGreaterThan(0);
    for (const island of findFailures(cut, damage.region)) {
      expect(occupiedVoxels(island.data)).toBeLessThan(0.05 * crownCells);
    }
    const footprint = footprintOf(IR2.towerOutline);
    expect([...solids(cut, 240)].some(([wx, , wz]) => inFootprint(footprint, wx, wz))).toBe(true);
  }, 30_000);

  it('uses the IR2 surfaces with their base gameplay numbers', () => {
    expect(IR2_SURFACES.map(({ name }) => name)).toEqual(expect.arrayContaining(['Ir2Wing', 'Ir2Spine', 'Ir2Hull', 'Ir2Glass']));
    expect(IR2_SURFACES.length).toBeLessThanOrEqual(6);
    expect(MATERIALS.length).toBeLessThan(256);
    const sources = new Map(Object.entries(textureSources.generated));
    for (const row of IR2_SURFACES) {
      expect(sources.get(row.layer ?? ''), row.name).toMatchObject({ surface: row.layer, span: row.tile });
      const id = materialId(row.name), actual = MATERIALS[id], base = MATERIALS[M[row.base]];
      expect(grid.count((m) => m === id), row.name).toBeGreaterThan(0);
      for (const key of ['strength', 'rocketResist', 'shatters', 'density', 'price'] as const) {
        expect(actual[key], `${row.name} ${key}`).toBe(base[key]);
      }
    }
  });
});
