import { ZONE, LEVELS } from '../config';
import { project } from '../geo/project';
import { zoneDims } from '../sim/client';
import type { Footprint } from '../types';
import { SparseGrid } from '../voxel/grid';
import { M } from '../voxel/materials';
import { VoxelWriter } from '../voxel/writer';
import { ZONE_LANDMARKS, facadeMaterial, inFootprint, roofMaterial, zoneFootprints } from './registry';

/**
 * Solid prism of `f` between world heights y0 and y1 (m), sampled at voxel-centre columns. The top voxel layer uses
 * `roof`. Holes in the footprint stay open. Works at any voxel size (zone 0.5 m, backdrop 1 m).
 */
export function extrudeFootprint(grid: SparseGrid, f: Footprint, y0: number, y1: number, wall: number, roof = wall): void {
  const vs = grid.voxelSize;
  const [ox, oy, oz] = grid.origin;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of f.outer) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  const iy0 = Math.max(0, Math.floor((y0 - oy) / vs + 0.5));
  const iy1 = Math.min(grid.dims[1], Math.floor((y1 - oy) / vs + 0.5)); // exclusive
  if (iy1 <= iy0) return;
  const ix0 = Math.max(0, Math.floor((x0 - ox) / vs));
  const ix1 = Math.min(grid.dims[0] - 1, Math.floor((x1 - ox) / vs));
  const iz0 = Math.max(0, Math.floor((z0 - oz) / vs));
  const iz1 = Math.min(grid.dims[2] - 1, Math.floor((z1 - oz) / vs));
  for (let iz = iz0; iz <= iz1; iz++) {
    const z = oz + (iz + 0.5) * vs;
    for (let ix = ix0; ix <= ix1; ix++) {
      if (!inFootprint(f, ox + (ix + 0.5) * vs, z)) continue;
      for (let iy = iy0; iy < iy1 - 1; iy++) grid.set(ix, iy, iz, wall);
      grid.set(ix, iy1 - 1, iz, iy1 - 1 === iy0 ? wall : roof);
    }
  }
}

/** True when some solid voxel sits directly under the footprint at height y (m): the underside touches something. */
function touchesBelow(grid: SparseGrid, f: Footprint, y: number): boolean {
  const iy = Math.floor((y - grid.origin[1]) / grid.voxelSize) - 1;
  if (iy < 0) return false;
  const vs = grid.voxelSize;
  const step = Math.max(vs, 1);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of f.outer) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  for (let z = z0; z <= z1; z += step) {
    for (let x = x0; x <= x1; x += step) {
      if (!inFootprint(f, x, z)) continue;
      const [vx, , vz] = grid.toVoxel([x, 0, z]);
      if (grid.get(vx, iy, vz) !== M.Air) return true;
    }
  }
  return false;
}

/** Extrusion standing on the ground: an Anchor layer just under the land surface, then the walls up to the roof. */
function extrudeGrounded(grid: SparseGrid, f: Footprint, zone: typeof ZONE): void {
  const wall = facadeMaterial(f);
  const top = Math.min(LEVELS.land + f.height, zone.max[1] - 0.5);
  extrudeFootprint(grid, f, LEVELS.land - grid.voxelSize, LEVELS.land, M.Anchor);
  extrudeFootprint(grid, f, LEVELS.land, top, wall, roofMaterial(f, wall));
}

/**
 * The breakable zone: OSM buildings owned by the zone (solid prisms on an Anchor layer; a floating `min_height` part
 * is grounded unless something already touches its underside) and then every zone landmark. A fresh grid every call.
 */
export function buildZone(footprints: Footprint[], zone: typeof ZONE = ZONE): SparseGrid {
  const grid = new SparseGrid(zone.voxel, zone.min, zoneDims(zone));
  const owned = zoneFootprints(footprints, zone);
  for (const f of owned) if (f.minHeight <= 0) extrudeGrounded(grid, f, zone);
  for (const f of owned.filter((q) => q.minHeight > 0).sort((a, b) => a.minHeight - b.minHeight)) {
    const y0 = LEVELS.land + f.minHeight;
    if (touchesBelow(grid, f, y0)) {
      const wall = facadeMaterial(f);
      const top = Math.min(LEVELS.land + f.height, zone.max[1] - 0.5);
      extrudeFootprint(grid, f, y0, top, wall, roofMaterial(f, wall));
    } else extrudeGrounded(grid, f, zone);
  }
  for (const l of ZONE_LANDMARKS) {
    const [x, z] = project(l.placement.lat, l.placement.lon);
    l.build(new VoxelWriter(grid, [x, 0, z], l.placement.rotY));
  }
  grid.takeDirty();
  return grid;
}
