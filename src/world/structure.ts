import { LEVELS } from '../config';
import type { Footprint, Vec2 } from '../types';
import type { SparseGrid } from '../voxel/grid';
import { M } from '../voxel/materials';
import { centroidOf, facadeMaterial, inFootprint, roofMaterial } from './registry';
import { shellCell } from './shell';

export function footprintBounds(f: Footprint): { min: Vec2; max: Vec2 } {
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

export function* footprintColumns(grid: SparseGrid, f: Footprint): Iterable<[number, number]> {
  const { min, max } = footprintBounds(f);
  const [x0, , z0] = grid.toVoxel([min[0], 0, min[1]]);
  const [x1, , z1] = grid.toVoxel([max[0], 0, max[1]]);
  const [ox, , oz] = grid.origin;
  const s = grid.voxelSize;
  for (let z = Math.max(0, z0); z <= Math.min(grid.dims[2] - 1, z1); z++) {
    for (let x = Math.max(0, x0); x <= Math.min(grid.dims[0] - 1, x1); x++) {
      if (inFootprint(f, ox + (x + 0.5) * s, oz + (z + 0.5) * s)) yield [x, z];
    }
  }
}

/** Vertical face of the rasterised footprint, also used to locate the support layer below it. */
export function heightIndex(grid: SparseGrid, y: number): number {
  return Math.round((y - grid.origin[1]) / grid.voxelSize);
}

export function touchesBelow(grid: SparseGrid, f: Footprint, y: number): boolean {
  const below = heightIndex(grid, y) - 1;
  for (const [x, z] of footprintColumns(grid, f)) if (grid.get(x, below, z) !== M.Air) return true;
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
export function buildStructure(grid: SparseGrid, f: Footprint, base?: number): void {
  if (base === undefined) {
    const drawn = LEVELS.land + f.minHeight;
    base = f.minHeight > 0 && touchesBelow(grid, f, drawn) ? drawn : LEVELS.land;
  }
  const s = grid.voxelSize;
  const bottom = heightIndex(grid, base);
  const top = Math.min(grid.dims[1], Math.max(bottom + 1, heightIndex(grid, LEVELS.land + f.height))) - 1;
  const storey = Math.round(4 / s);
  const wall = facadeMaterial(f);
  const roof = roofMaterial(f, wall);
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
    for (const [x, z] of footprintColumns(grid, f)) grid.set(x, bottom - 1, z, M.Anchor);
  }
  for (const [x, z] of footprintColumns(grid, f)) {
    const wx = ox + (x + 0.5) * s;
    const wz = oz + (z + 0.5) * s;
    const facade = !inFootprint(f, wx - s, wz) || !inFootprint(f, wx + s, wz)
      || !inFootprint(f, wx, wz - s) || !inFootprint(f, wx, wz + s);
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
