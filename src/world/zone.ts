import { GRID, ZONE } from '../config';
import { project } from '../geo/project';
import { gridDims } from '../sim/client';
import type { Footprint, Vec3 } from '../types';
import { CHUNK, SparseGrid } from '../voxel/grid';
import { VoxelWriter } from '../voxel/writer';
import { ZONE_LANDMARKS, zoneFootprints } from './registry';
import { buildStructure, extrusionShape, footprintColumns } from './structure';

/**
 * Solid prism of `f` between world heights y0 and y1 (m), sampled at voxel-centre columns. The top voxel layer uses
 * `roof`. Holes in the footprint stay open. Works at any voxel size (zone 0.5 m, backdrop 1 m).
 */
export function extrudeFootprint(grid: SparseGrid, f: Footprint, y0: number, y1: number, wall: number, roof = wall): void {
  const vs = grid.voxelSize;
  const oy = grid.origin[1];
  const iy0 = Math.max(0, Math.floor((y0 - oy) / vs + 0.5));
  const iy1 = Math.min(grid.dims[1], Math.floor((y1 - oy) / vs + 0.5)); // exclusive
  if (iy1 <= iy0) return;
  for (const [ix, iz] of footprintColumns(grid, extrusionShape(f))) {
    for (let iy = iy0; iy < iy1 - 1; iy++) grid.set(ix, iy, iz, wall);
    grid.set(ix, iy1 - 1, iz, iy1 - 1 === iy0 ? wall : roof);
  }
}

/** The initial rasterisation is clipped to ZONE even when a zone-owned outline crosses the border. */
export function buildZone(footprints: Footprint[], zone: typeof ZONE = ZONE, bounds: typeof GRID = GRID): SparseGrid {
  // Built as it always was, on a grid spanning only ZONE (its dims clip what lies outside), then moved chunk by chunk into
  // the GRID-sized grid. GRID.min is a whole number of chunks below ZONE.min, so no voxel is touched, chunk order is kept,
  // and the landmark builders' hot loops stay on one SparseGrid class (an overriding subclass cost ~0.5 s of load).
  const local = new SparseGrid(zone.voxel, zone.min, gridDims(zone, zone.voxel));
  for (const f of zoneFootprints(footprints, zone).sort((a, b) => a.minHeight - b.minHeight)) {
    buildStructure(local, f, undefined, extrusionShape(f));
  }
  for (const l of ZONE_LANDMARKS) {
    const [x, z] = project(l.placement.lat, l.placement.lon);
    l.build(new VoxelWriter(local, [x, 0, z], l.placement.rotY));
  }
  const grid = new SparseGrid(zone.voxel, bounds.min, gridDims(bounds, zone.voxel));
  const chunkM = CHUNK * zone.voxel;
  const offset = [0, 1, 2].map((i) => (zone.min[i] - bounds.min[i]) / chunkM);
  if (!offset.every(Number.isInteger)) throw new Error('buildZone: GRID.min must be a whole number of chunks below ZONE.min');
  for (const key of local.chunkKeys()) {
    const [cx, cy, cz] = local.unkey(key);
    grid.setChunk(cx + offset[0], cy + offset[1], cz + offset[2], local.getChunk(cx, cy, cz));
  }
  grid.takeDirty();
  return grid;
}
