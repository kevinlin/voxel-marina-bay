import { LEVELS } from '../../src/config';
import { project } from '../../src/geo/project';
import { esplanade } from '../../src/landmarks/esplanade';
import type { Vec2, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';

// The control cell of MB-06: "the centre of the other theatre's shell wall, picked from the landmark's geometry".
// Pure geometry, no browser. The landmark is built here with the product's own build() and the zone's 0.5 m voxel (the size
// activation rebuilds it at), so nothing about the domes is copied into the gate: if the landmark is remodelled, the control
// moves with it, and if it stops having two glass domes this throws instead of testing the wrong cell.

/** The Esplanade as the sim and the hook name it. */
export const ESPLANADE_ITEM = 'landmark:esplanade';

/** The zone's voxel size, m: the size the landmark has once it is active. */
const VOXEL_M = 0.5;
/** The build covers this far around the placement point, m: the complex reaches about 160 m east and the domes about 100 m north. */
const HALF_M = 200;
const Y_RANGE_M: [number, number] = [-8, 60]; // GRID's floor, and above the domes (35 m)
/** Where the wall is found: the middle of the cell this far above land (the domes are 30 m tall; their glass is solid here). */
const WALL_ABOVE_LAND_M = 15;
/** A control must be at least this far (horizontally) from the hit: a 2.5 m blast cannot reach it. */
export const CONTROL_MIN_DISTANCE_M = 25;

export interface Theatre {
  /** Centre of the dome's glass ring at the wall height, world metres [x, z]. */
  centre: Vec2;
  /** The middle of the shell wall's thickness on the dome's east side, at the wall height; the cell to read. */
  wallCentre: Vec3;
}

export interface EsplanadeControl {
  /** The dome the hit is nearest to. */
  hitTheatre: Theatre;
  /** The other one. */
  otherTheatre: Theatre;
  /** Horizontal distance from the hit to the control, m. */
  distanceFromHitM: number;
}

let cached: Theatre[] | undefined;

/** The two theatres (domes), sorted by x then z. Built once per process. */
export function theatres(): Theatre[] {
  if (cached) return cached;
  const [px, pz] = project(esplanade.placement.lat, esplanade.placement.lon);
  // Corner on a whole metre: the lattice is then the zone's (GRID's corner is whole metres too, so cell edges sit on multiples of 0.5 m).
  const ox = Math.floor(px) - HALF_M;
  const oz = Math.floor(pz) - HALF_M;
  const cells = (m: number) => Math.round(m / VOXEL_M);
  const grid = new SparseGrid(VOXEL_M, [ox, Y_RANGE_M[0], oz], [cells(2 * HALF_M), cells(Y_RANGE_M[1] - Y_RANGE_M[0]), cells(2 * HALF_M)]);
  esplanade.build(new VoxelWriter(grid, [px, 0, pz], esplanade.placement.rotY));

  const wallY = LEVELS.land + WALL_ABOVE_LAND_M + VOXEL_M / 2;
  const iy = Math.floor((wallY - Y_RANGE_M[0]) / VOXEL_M);
  const [nx, , nz] = grid.dims;
  const glass = (ix: number, iz: number) => grid.get(ix, iy, iz) === M.Glass;
  const xOf = (ix: number) => ox + (ix + 0.5) * VOXEL_M;
  const zOf = (iz: number) => oz + (iz + 0.5) * VOXEL_M;

  // The glass at the wall height is one ring per dome. Flood-fill each ring (8-neighbour) and take its bounding box centre.
  const seen = new Uint8Array(nx * nz);
  const rings: { x0: number; x1: number; z0: number; z1: number; cells: number }[] = [];
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      if (seen[ix + iz * nx] || !glass(ix, iz)) continue;
      const ring = { x0: ix, x1: ix, z0: iz, z1: iz, cells: 0 };
      const stack = [ix + iz * nx];
      seen[ix + iz * nx] = 1;
      while (stack.length) {
        const k = stack.pop()!;
        const cx = k % nx, cz = (k - cx) / nx;
        ring.cells++;
        ring.x0 = Math.min(ring.x0, cx); ring.x1 = Math.max(ring.x1, cx);
        ring.z0 = Math.min(ring.z0, cz); ring.z1 = Math.max(ring.z1, cz);
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const qx = cx + dx, qz = cz + dz;
            if (qx < 0 || qz < 0 || qx >= nx || qz >= nz || seen[qx + qz * nx] || !glass(qx, qz)) continue;
            seen[qx + qz * nx] = 1;
            stack.push(qx + qz * nx);
          }
        }
      }
      rings.push(ring);
    }
  }
  if (rings.length !== 2) {
    throw new Error(`esplanade geometry: expected 2 glass domes at ${wallY} m, found ${rings.length} rings (cells: ${rings.map((r) => r.cells).join(', ')})`);
  }

  const found = rings.map((r): Theatre => {
    const cx = Math.round((r.x0 + r.x1) / 2), cz = Math.round((r.z0 + r.z1) / 2);
    // Walk east from the centre along its row: skip the empty inside, then take the glass run, the wall's thickness there.
    let ix = cx;
    while (ix < nx && !glass(ix, cz)) ix++;
    const first = ix;
    while (ix < nx && glass(ix, cz)) ix++;
    if (first >= nx || ix - first < 2) throw new Error(`esplanade geometry: no shell wall east of the dome at ${xOf(cx)}, ${zOf(cz)}`);
    return { centre: [xOf(cx), zOf(cz)], wallCentre: [(xOf(first) + xOf(ix - 1)) / 2, wallY, zOf(cz)] };
  });
  cached = found.sort((a, b) => a.centre[0] - b.centre[0] || a.centre[1] - b.centre[1]);
  return cached;
}

/**
 * The control for a hit at `hit` (world metres): the shell wall of the dome that is not the one nearest to the hit. Throws
 * if that is not far from the hit, because a control inside the blast would prove nothing about the rest of the landmark.
 */
export function esplanadeControl(hit: Vec3): EsplanadeControl {
  const [a, b] = theatres();
  const away = (t: Theatre) => Math.hypot(t.centre[0] - hit[0], t.centre[1] - hit[2]);
  const [hitTheatre, otherTheatre] = away(a) <= away(b) ? [a, b] : [b, a];
  const distanceFromHitM = Math.hypot(otherTheatre.wallCentre[0] - hit[0], otherTheatre.wallCentre[2] - hit[2]);
  if (!(distanceFromHitM >= CONTROL_MIN_DISTANCE_M)) {
    throw new Error(`esplanade control ${JSON.stringify(otherTheatre.wallCentre)} is only ${distanceFromHitM.toFixed(1)} m from the hit ${JSON.stringify(hit)}`);
  }
  return { hitTheatre, otherTheatre, distanceFromHitM };
}
