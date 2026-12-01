import { describe, expect, it } from 'vitest';
import { GRID, LEVELS } from '../../src/config';
import { raycastGrid } from '../../src/game/raycast';
import { project } from '../../src/geo/project';
import { HERO_LANDMARKS } from '../../src/landmarks/towers/index';
import { TOWERS } from '../../src/landmarks/towers/marina-centre';
import type { Vec2, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';

function emptyGrid(size: number): SparseGrid {
  return new SparseGrid(size, GRID.min, GRID.max.map((v, i) => (v - GRID.min[i]) / size) as Vec3);
}

const cache = new Map<string, SparseGrid>();
function build(id: string): SparseGrid {
  const hit = cache.get(id);
  if (hit) return hit;
  const landmark = HERO_LANDMARKS.find((l) => l.id === id);
  expect(landmark, id).toBeDefined();
  const { lat, lon, rotY } = landmark!.placement;
  const [x, z] = project(lat, lon);
  const grid = emptyGrid(1);
  landmark!.build(new VoxelWriter(grid, [x, 0, z], rotY));
  cache.set(id, grid);
  return grid;
}

const aboveLand = (y: number) => LEVELS.land + y;

/** Centres (x, z) of the solid 1 m cells in the layer that contains world height `y`. */
function layer(grid: SparseGrid, y: number): Vec2[] {
  const b = grid.bounds()!;
  const iy = grid.toVoxel([0, y, 0])[1];
  const cells: Vec2[] = [];
  for (let iz = b.min[2]; iz <= b.max[2]; iz++) {
    for (let ix = b.min[0]; ix <= b.max[0]; ix++) {
      if (grid.get(ix, iy, iz) !== M.Air) {
        const [x, , z] = grid.toMetres([ix, iy, iz]);
        cells.push([x, z]);
      }
    }
  }
  return cells;
}

const box = (cells: Vec2[]) => {
  const xs = cells.map((c) => c[0]), zs = cells.map((c) => c[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
};

function roofY(grid: SparseGrid, [x, z]: Vec2): number {
  const hit = raycastGrid(grid, [x, 400, z], [0, -1, 0], 400);
  expect(hit, `downward ray at ${x}, ${z}`).not.toBeNull();
  return hit!.point[1];
}

const topOf = (grid: SparseGrid) => grid.toMetres(grid.bounds()!.max)[1] + grid.voxelSize / 2;

describe('Marina Centre hotels', () => {
  it('every tower in the task is registered in HERO_LANDMARKS', () => {
    const ids = new Set(HERO_LANDMARKS.map((l) => l.id));
    for (const t of TOWERS) expect(ids.has(t.id), t.id).toBe(true);
    for (const id of ['mandarin-oriental', 'parkroyal-marina-bay', 'marina-square', 'pan-pacific', 'ritz-carlton-millenia', 'conrad-marina-bay', 'millenia-tower']) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it('Millenia Tower apex reaches at least 210 m', () => {
    expect(topOf(build('millenia-tower')) - LEVELS.land).toBeGreaterThanOrEqual(210);
  });

  it('Mandarin Oriental has a triangular plan', () => {
    // The roof course of the fan slab is a solid plate, so the layer is the plan.
    const cells = layer(build('mandarin-oriental'), aboveLand(79.5));
    const b = box(cells);
    const boxArea = (b.x1 - b.x0 + 1) * (b.z1 - b.z0 + 1);
    expect(cells.length).toBeGreaterThan(1000);
    expect(cells.length).toBeLessThan(0.7 * boxArea);
  });

  it('Parkroyal bay face bows out at least 3 m', () => {
    const cells = layer(build('parkroyal-marina-bay'), aboveLand(20));
    // The chord of the west (bay) face and its outward normal.
    const [ax, az] = [-451.5, -832.5], [bx, bz] = [-440.7, -898.1];
    const length = Math.hypot(bx - ax, bz - az);
    const [ux, uz] = [(bx - ax) / length, (bz - az) / length];
    const out = [uz, -ux]; // toward the bay (west-south-west)
    const side = (x: number, z: number) => out[0] * (x - ax) + out[1] * (z - az);
    const along = (x: number, z: number) => ux * (x - ax) + uz * (z - az);
    let bow = -Infinity;
    for (const [x, z] of cells) {
      const t = along(x, z);
      if (t > 4 && t < length - 4) bow = Math.max(bow, side(x, z));
    }
    expect(bow).toBeGreaterThanOrEqual(3);
  });

  it('Pan Pacific crown disc is wider than the tower half-width', () => {
    const grid = build('pan-pacific');
    const config = TOWERS.find((t) => t.id === 'pan-pacific')!;
    const slab = config.sections[config.crown.section!].outline.outer;
    const sides = slab.map((p, i) => Math.hypot(p[0] - slab[(i + 1) % slab.length][0], p[1] - slab[(i + 1) % slab.length][1]));
    const halfWidth = Math.min(...sides) / 2;
    const below = layer(grid, aboveLand(138));
    const disc = layer(grid, aboveLand(141.5));
    const b = box(disc);
    const diameter = Math.max(b.x1 - b.x0, b.z1 - b.z0) + 1;
    expect(below.length).toBeGreaterThan(100);
    expect(disc.length).toBeGreaterThan(below.length);
    expect(diameter).toBeGreaterThan(halfWidth);
    // The disc is a filled round plate, not a ring of the shell.
    expect(disc.length).toBeGreaterThan(0.6 * Math.PI * (diameter / 2) ** 2);
  });

  it('Ritz-Carlton is a plain slab with a flat roof', () => {
    const grid = build('ritz-carlton-millenia');
    const slab = TOWERS.find((t) => t.id === 'ritz-carlton-millenia')!.sections.filter((s) => s.top > 100);
    expect(slab).toHaveLength(1);
    // Along the slab's long axis (30.5 degrees), from end to end.
    const ys = [-40, -20, 0, 20, 40].map((s) => roofY(grid, [-68.3 + s * Math.cos(0.532), -768.5 + s * Math.sin(0.532)]));
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(1);
    expect(Math.min(...ys)).toBeGreaterThan(aboveLand(130));
  });

  it('Conrad steps up in at least two slabs', () => {
    const grid = build('conrad-marina-bay');
    // Lower slab centre, the long slab's east end, the tallest slab's centre.
    const heights = [[-208.6, -1081.2], [-204 + 22 * Math.cos(0.53), -1089 + 22 * Math.sin(0.53)], [-207.5, -1095.3]].map((p) => roofY(grid, p as Vec2));
    const sections = TOWERS.find((t) => t.id === 'conrad-marina-bay')!.sections.filter((s) => s.top > 50);
    expect(sections.length).toBeGreaterThanOrEqual(2);
    expect(new Set(sections.map((s) => s.top)).size).toBeGreaterThanOrEqual(2);
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThanOrEqual(2);
  });

  it('Millenia Tower narrows to a point: the extent 5 m below the apex is under a quarter of the pyramid base', () => {
    const grid = build('millenia-tower');
    const apex = topOf(grid);
    const tower = TOWERS.find((t) => t.id === 'millenia-tower')!;
    const base = tower.sections.at(-1)!.top + LEVELS.land;
    const extent = (y: number) => {
      const b = box(layer(grid, y));
      return Math.max(b.x1 - b.x0, b.z1 - b.z0) + 1;
    };
    expect(extent(apex - 5)).toBeLessThan(0.25 * extent(base - 1));
  });
});
