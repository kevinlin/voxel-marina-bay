import { describe, expect, it } from 'vitest';
import { GRID, LEVELS } from '../../src/config';
import { project } from '../../src/geo/project';
import { outlineEdges } from '../../src/landmarks/towers/geometry';
import { HERO_LANDMARKS } from '../../src/landmarks/towers/index';
import { TOWERS } from '../../src/landmarks/towers/raffles-place';
import type { Polygon, Vec2, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';
import { activateItems, RemovedMask } from '../../src/world/activate';
import { pointInPolygon, rectOf } from '../../src/world/ground';

const heights = [
  ['one-raffles-place-t1', 280],
  ['one-raffles-place-t2', 209],
  ['uob-plaza-one', 280],
  ['uob-plaza-two', 162],
  ['uob-plaza-podium', 45],
  ['ocbc-centre', 197.7],
  ['capitaspring', 280],
] as const;

function emptyGrid(size: number) {
  return new SparseGrid(size, GRID.min, GRID.max.map((v, i) => (v - GRID.min[i]) / size) as Vec3);
}

function build(id: string, size: number) {
  const config = TOWERS.find((c) => c.id === id);
  const landmark = HERO_LANDMARKS.find((l) => l.id === id);
  expect(config, id).toBeDefined();
  expect(landmark, id).toBeDefined();
  const { lat, lon, rotY } = landmark!.placement;
  const origin = project(lat, lon);
  const grid = emptyGrid(size);
  landmark!.build(new VoxelWriter(grid, [origin[0], 0, origin[1]], rotY));
  return { config: config!, grid, origin };
}

type TowerBuild = ReturnType<typeof build>;

function cell({ grid }: TowerBuild, x: number, y: number, z: number) {
  return grid.get(...grid.toVoxel([x, LEVELS.land + y, z]));
}

function band({ grid, origin: [ox, oz] }: TowerBuild, outline: Polygon, low: number, high: number) {
  const half = grid.voxelSize / 2;
  const { x0, x1, z0, z1 } = rectOf(outline.outer);
  const min = grid.toVoxel([ox + x0, LEVELS.land + low, oz + z0]);
  const max = grid.toVoxel([ox + x1, LEVELS.land + high, oz + z1]);
  let inside = 0, solid = 0, foliage = 0;
  for (let z = min[2]; z <= max[2]; z++) {
    for (let x = min[0]; x <= max[0]; x++) {
      const [wx, , wz] = grid.toMetres([x, 0, z]);
      if (!pointInPolygon(outline, wx + half - ox, wz + half - oz)) continue;
      for (let y = min[1]; y < max[1]; y++) {
        const m = grid.get(x, y, z);
        inside++;
        if (m !== M.Air) solid++;
        if (m === M.Foliage) foliage++;
      }
    }
  }
  expect(inside).toBeGreaterThan(0);
  return { fraction: solid / inside, foliage };
}

function longestEdgeAngle(outline: Polygon) {
  const [edge] = outlineEdges(outline).sort((a, b) => b.length - a.length);
  return Math.atan2(edge.u[1], edge.u[0]) * 180 / Math.PI;
}

describe('Raffles Place towers', () => {
  it.each(heights)('%s reaches %d m above land after activation', (id, height) => {
    const grid = emptyGrid(0.5);
    activateItems(grid, [{ id: `landmark:${id}`, kind: 'landmark', landmark: id }], new RemovedMask());
    const top = grid.toMetres(grid.bounds()!.max)[1] + grid.voxelSize - LEVELS.land;
    expect(Math.abs(top - height)).toBeLessThanOrEqual(2);
  });

  it('One Raffles Place Tower 1 has two prisms with roofs at least 5 m apart in height', () => {
    const tower = build('one-raffles-place-t1', 1);
    const roof = ([x, z]: Vec2) => {
      for (let y = 282; y > 200; y--) if (cell(tower, x, y - 0.5, z)) return y;
      return 0;
    };
    // These points lie on opposite sides of the seam between the two OSM prisms.
    const tall = roof([-1071, -126]);
    const short = roof([-1067, -105]);
    expect(short).toBeGreaterThan(200);
    expect(tall - short).toBeGreaterThanOrEqual(5);
  });

  it('UOB Plaza One turns its top tier 10 to 35 degrees from its bottom tier', () => {
    const { config } = build('uob-plaza-one', 1);
    const base = longestEdgeAngle(config.sections[0].outline);
    const top = longestEdgeAngle(config.sections.at(-1)!.outline);
    const turn = Math.abs(((top - base + 405) % 90) - 45);
    expect(turn).toBeGreaterThanOrEqual(10);
    expect(turn).toBeLessThanOrEqual(35);
  });

  it('UOB Plaza One is under 50 percent solid in the top 8 m', () => {
    const tower = build('uob-plaza-one', 0.5);
    expect(band(tower, tower.config.sections.at(-1)!.outline, 272, 280).fraction).toBeLessThan(0.5);
  });

  it('the UOB podium stands on four independently anchored columns', () => {
    const tower = build('uob-plaza-podium', 1);
    const { grid } = tower;
    const { min, max } = grid.bounds()!;
    const bases = new Set<number>();
    const key = (x: number, z: number) => x + z * grid.dims[0];
    for (let z = min[2]; z <= max[2]; z++) {
      for (let x = min[0]; x <= max[0]; x++) {
        const [wx, , wz] = grid.toMetres([x, 0, z]);
        if (!cell(tower, wx + 0.5, 2, wz + 0.5)) continue;
        expect(cell(tower, wx + 0.5, -0.5, wz + 0.5)).toBe(M.Anchor);
        expect(cell(tower, wx + 0.5, 21, wz + 0.5)).toBeTruthy();
        bases.add(key(x, z));
      }
    }
    let columns = 0;
    while (bases.size) {
      const start = bases.values().next().value!;
      const pending = [start];
      bases.delete(start);
      for (const p of pending) {
        for (const step of [-1, 1, -grid.dims[0], grid.dims[0]]) {
          if (bases.delete(p + step)) pending.push(p + step);
        }
      }
      columns++;
    }
    expect(columns).toBe(4);
    expect(cell(tower, -1107.5, 44, -201)).toBeTruthy();
  });

  it.each([1, 0.5])('the UOB banking hall meets both towers at %d m resolution', (size) => {
    const { grid } = build('uob-plaza-podium', size);
    const { min, max } = grid.bounds()!;
    const [, y] = grid.toVoxel([0, LEVELS.land + 30, 0]);
    for (const id of ['uob-plaza-one', 'uob-plaza-two']) {
      const shaft = build(id, size).grid;
      let contacts = 0;
      for (let z = min[2]; z <= max[2]; z++) {
        for (let x = min[0]; x <= max[0]; x++) {
          if (!grid.get(x, y, z)) continue;
          expect(shaft.get(x, y, z), id).toBe(M.Air);
          if (shaft.get(x - 1, y, z) || shaft.get(x + 1, y, z)
            || shaft.get(x, y, z - 1) || shaft.get(x, y, z + 1)) contacts++;
        }
      }
      expect(contacts, id).toBeGreaterThan(0);
    }
  });

  it('OCBC Centre has half-cylinder ends at mid-height', () => {
    const tower = build('ocbc-centre', 0.5);
    for (const [cx, cz, facing] of [[-1285, -194, 206], [-1245, -176, 26]]) {
      for (const offset of [-55, -30, 0, 30, 55]) {
        const angle = (facing + offset) * Math.PI / 180;
        const at = (r: number) => cell(tower, cx + r * Math.cos(angle), 100, cz + r * Math.sin(angle));
        expect(at(8.5)).toBeTruthy();
        expect(at(13)).toBe(M.Air);
      }
    }
  });

  it('OCBC Centre shows three projecting window sections with recesses between them', () => {
    const tower = build('ocbc-centre', 1);
    for (const y of [52, 112, 168]) expect(cell(tower, -1272, y, -173)).toBeTruthy();
    for (const y of [80, 139, 192]) expect(cell(tower, -1272, y, -173)).toBe(M.Air);
  });

  it('CapitaSpring has a planted band at least 8 m tall between 100 and 160 m with under 40 percent solids', () => {
    const tower = build('capitaspring', 0.5);
    const shaft = tower.config.sections.at(-1)!.outline;
    const garden = band(tower, shaft, 108, 128);
    expect(garden.fraction).toBeLessThan(0.4);
    expect(garden.foliage).toBeGreaterThan(0);
  });

  it('CapitaSpring has an open crown', () => {
    const tower = build('capitaspring', 0.5);
    expect(band(tower, tower.config.sections.at(-1)!.outline, 268, 280).fraction).toBeLessThan(0.5);
  });

  it('every tower in the task is registered in HERO_LANDMARKS', () => {
    const ids = heights.map(([id]) => id);
    expect(HERO_LANDMARKS.map((l) => l.id)).toEqual(expect.arrayContaining(ids));
  });
});
