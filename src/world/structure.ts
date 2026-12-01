import { LEVELS } from '../config';
import { HERO_CUTS } from '../landmarks/towers/index';
import type { Footprint, Polygon, Vec2 } from '../types';
import type { SparseGrid } from '../voxel/grid';
import { M } from '../voxel/materials';
import { pointInPolygon } from './ground';
import { centroidOf, facadeMaterial, inFootprint, roofMaterial } from './registry';
import { shellCell } from './shell';

export function footprintBounds(f: Polygon): { min: Vec2; max: Vec2 } {
  const min: Vec2 = [Infinity, Infinity];
  const max: Vec2 = [-Infinity, -Infinity];
  for (const [x, z] of f.outer) {
    min[0] = Math.min(min[0], x);
    min[1] = Math.min(min[1], z);
    max[0] = Math.max(max[0], x);
    max[1] = Math.max(max[1], z);
  }
  return { min, max };
}

export type FootprintShape = ReturnType<typeof footprintBounds> & { contains: (x: number, z: number) => boolean };
const heroCuts = HERO_CUTS.map((polygon) => ({ polygon, ...footprintBounds(polygon) }));
const shapes = new WeakMap<Footprint, FootprintShape>();

function rawShape(f: Footprint): FootprintShape {
  return { ...footprintBounds(f), contains: inFootprint.bind(undefined, f) };
}

/** Sample the OSM footprint after subtracting hero sections. Shortlist the cuts once per footprint. */
export function extrusionShape(f: Footprint): FootprintShape {
  const cached = shapes.get(f);
  if (cached) return cached;
  const raw = rawShape(f);
  const { min, max, contains } = raw;
  const cuts = heroCuts.filter((cut) => cut.min[0] <= max[0] && cut.max[0] >= min[0]
    && cut.min[1] <= max[1] && cut.max[1] >= min[1]);
  const shape: FootprintShape = cuts.length === 0 ? raw : {
    min, max,
    contains: (x, z) => contains(x, z) && !cuts.some((cut) => x >= cut.min[0] && x <= cut.max[0]
      && z >= cut.min[1] && z <= cut.max[1] && pointInPolygon(cut.polygon, x, z)),
  };
  shapes.set(f, shape);
  return shape;
}

export function* footprintColumns(grid: SparseGrid, { min, max, contains }: FootprintShape): Iterable<[number, number]> {
  const [x0, , z0] = grid.toVoxel([min[0], 0, min[1]]);
  const [x1, , z1] = grid.toVoxel([max[0], 0, max[1]]);
  const [ox, , oz] = grid.origin;
  const s = grid.voxelSize;
  for (let z = Math.max(0, z0); z <= Math.min(grid.dims[2] - 1, z1); z++) {
    for (let x = Math.max(0, x0); x <= Math.min(grid.dims[0] - 1, x1); x++) {
      if (contains(ox + (x + 0.5) * s, oz + (z + 0.5) * s)) yield [x, z];
    }
  }
}

/** Vertical face of the rasterised footprint, also used to locate the support layer below it. */
export function heightIndex(grid: SparseGrid, y: number): number {
  return Math.round((y - grid.origin[1]) / grid.voxelSize);
}

export function touchesBelow(grid: SparseGrid, shape: FootprintShape, y: number): boolean {
  const below = heightIndex(grid, y) - 1;
  for (const [x, z] of footprintColumns(grid, shape)) if (grid.get(x, below, z) !== M.Air) return true;
  return false;
}

function areaOf(ring: Vec2[]): number {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(area) / 2;
}

/** A facade, floor slabs and a core. The default base grounds unsupported parts at land level. */
export function buildStructure(grid: SparseGrid, f: Footprint, base?: number, shape = rawShape(f)): void {
  if (base === undefined) {
    const drawn = LEVELS.land + f.minHeight;
    base = f.minHeight > 0 && touchesBelow(grid, shape, drawn) ? drawn : LEVELS.land;
  }
  const s = grid.voxelSize;
  const bottom = heightIndex(grid, base);
  const top = Math.min(grid.dims[1], Math.max(bottom + 1, heightIndex(grid, LEVELS.land + f.height))) - 1;
  const storey = Math.round(4 / s);
  const wall = facadeMaterial(f);
  const roof = roofMaterial(f, wall);
  const { contains } = shape;
  const [ox, , oz] = grid.origin;
  const outerArea = areaOf(f.outer);
  let area = outerArea;
  let [cx, cz] = centroidOf(f.outer);
  cx *= outerArea;
  cz *= outerArea;
  for (const hole of f.holes) {
    const [hx, hz] = centroidOf(hole);
    const a = areaOf(hole);
    area -= a;
    cx -= hx * a;
    cz -= hz * a;
  }
  const coreRadius2 = 0.18 ** 2 * area;
  cx /= area;
  cz /= area;
  // Lay the foundation first to keep initial static colliders in the same order as the original zone.
  if (base === LEVELS.land) {
    for (const [x, z] of footprintColumns(grid, shape)) grid.set(x, bottom - 1, z, M.Anchor);
  }
  for (const [x, z] of footprintColumns(grid, shape)) {
    const wx = ox + (x + 0.5) * s;
    const wz = oz + (z + 0.5) * s;
    const facade = !contains(wx - s, wz) || !contains(wx + s, wz)
      || !contains(wx, wz - s) || !contains(wx, wz + s);
    const core = (wx - cx) ** 2 + (wz - cz) ** 2 <= coreRadius2;
    const last = top - bottom;
    for (let level = 0; level < last; level += storey) {
      grid.set(x, bottom + level, z, shellCell(level, last, storey, facade, core, wall, roof));
    }
    for (let y = bottom + 1; (facade || core) && y < top; y++) {
      if ((y - bottom) % storey !== 0) grid.set(x, y, z, shellCell(y - bottom, last, storey, facade, core, wall, roof));
    }
    grid.set(x, top, z, shellCell(last, last, storey, facade, core, wall, roof));
  }
}
