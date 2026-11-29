import { GRID, ZONE } from '../config';
import { project } from '../geo/project';
import { gridDims } from '../sim/client';
import type { Footprint, Vec3 } from '../types';
import { SparseGrid } from '../voxel/grid';
import { VoxelWriter } from '../voxel/writer';
import { ZONE_LANDMARKS, zoneFootprints } from './registry';
import { buildStructure, footprintColumns } from './structure';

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
  for (const [ix, iz] of footprintColumns(grid, f)) {
    for (let iy = iy0; iy < iy1 - 1; iy++) grid.set(ix, iy, iz, wall);
    grid.set(ix, iy1 - 1, iz, iy1 - 1 === iy0 ? wall : roof);
  }
}

/** The initial rasterisation is clipped to ZONE even when a zone-owned outline crosses the border. */
class InitialZoneGrid extends SparseGrid {
  private readonly min: Vec3;
  private readonly max: Vec3;

  constructor(zone: typeof ZONE, bounds: typeof GRID) {
    super(zone.voxel, bounds.min, gridDims(bounds, zone.voxel));
    this.min = zone.min.map((m, i) => Math.ceil((m - bounds.min[i]) / zone.voxel)) as Vec3;
    this.max = zone.max.map((m, i) => Math.floor((m - bounds.min[i]) / zone.voxel)) as Vec3;
  }

  override set(x: number, y: number, z: number, m: number): void {
    if (x >= this.min[0] && x < this.max[0] && y >= this.min[1] && y < this.max[1] && z >= this.min[2] && z < this.max[2]) {
      super.set(x, y, z, m);
    }
  }
}

/** Builds only zone-owned buildings and landmarks into a fresh, world-sized sparse grid. */
export function buildZone(footprints: Footprint[], zone: typeof ZONE = ZONE, bounds: typeof GRID = GRID): SparseGrid {
  const initial = new InitialZoneGrid(zone, bounds);
  for (const f of zoneFootprints(footprints, zone).sort((a, b) => a.minHeight - b.minHeight)) buildStructure(initial, f);
  for (const l of ZONE_LANDMARKS) {
    const [x, z] = project(l.placement.lat, l.placement.lon);
    l.build(new VoxelWriter(initial, [x, 0, z], l.placement.rotY));
  }
  const grid = new SparseGrid(initial.voxelSize, initial.origin, initial.dims);
  for (const key of initial.chunkKeys()) {
    const position = initial.unkey(key);
    grid.setChunk(...position, initial.getChunk(...position));
  }
  grid.takeDirty();
  return grid;
}
