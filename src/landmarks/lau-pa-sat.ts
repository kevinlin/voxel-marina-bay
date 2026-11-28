import { LEVELS } from '../config';
import type { Landmark, Vec2 } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

// Lau Pa Sat: the Victorian cast-iron market hall, an octagon ~68 m across the flats (OSM way/45098520 is a
// 14-point polygon of area 3,819 m2 = a regular octagon of apothem 34 m), with a raised glazed tier, a lantern
// and a clock tower beside it in a cut corner. Local frame: origin at the hall centre, flats facing +-x and +-z.
// y is absolute (water 0, land +2); the writer's rotY turns the flats to the OSM orientation.

const LAND = LEVELS.land;
const APOTHEM = 34;
const EAVES = 10; // eaves roof slab occupies y 10-11

/** Regular octagon with flats facing the axes. */
function octagon(apothem: number): Vec2[] {
  const r = apothem / Math.cos(Math.PI / 8);
  return Array.from({ length: 8 }, (_, k) => {
    const a = Math.PI / 8 + (k * Math.PI) / 4;
    return [r * Math.cos(a), r * Math.sin(a)] as Vec2;
  });
}

function column(w: VoxelWriter, x: number, z: number, y0: number, y1: number, m: number): void {
  w.box([x - 0.5, y0, z - 0.5], [x + 0.5, y1, z + 0.5], m);
}

function build(w: VoxelWriter): void {
  const hall = octagon(APOTHEM);

  // floor, then the eaves roof: a solid octagon slab with a stone rim
  w.prism(hall, 0, LAND, M.Paving);
  w.prism(hall, EAVES, EAVES + 1, M.Roof);
  w.prism(hall, EAVES + 1, EAVES + 2, M.Stone, { shell: 1.5 });

  // cast-iron columns: 7 per side, 1.5 m inside the eaves line, floor to eaves; the hall is open underneath
  for (let k = 0; k < 8; k++) {
    const [ax, az] = hall[k];
    const [bx, bz] = hall[(k + 1) % 8];
    const inx = -(ax + bx) / 2 / APOTHEM, inz = -(az + bz) / 2 / APOTHEM; // unit vector towards the centre
    for (let i = 0; i < 7; i++) {
      const t = i / 7;
      column(w, ax + (bx - ax) * t + inx * 1.5, az + (bz - az) * t + inz * 1.5, LAND, EAVES, M.Frame);
    }
  }

  // raised tier with a glazed clerestory band
  w.prism(octagon(24), EAVES + 1, 17, M.White, { shell: 2 });
  w.prism(octagon(24), 13, 16, M.Glass, { shell: 2 });
  w.prism(octagon(26), 16, 17, M.Roof);

  // lantern: glass drum with iron mullions at the corners, a cap and a spire
  const drum = octagon(8);
  w.prism(drum, 17, 22, M.Glass, { shell: 1.5 });
  for (const [x, z] of drum) column(w, x, z, 17, 22, M.Frame);
  w.prism(octagon(9.5), 22, 23, M.Roof);
  column(w, 0, 0, 23, 27, M.Frame);

  // clock tower in the cut corner beside the hall (outside the octagon, inside its bounding square)
  const c = 31;
  w.box([c - 3, 0, c - 3], [c + 3, 22, c + 3], M.Stone);
  w.box([c - 3.5, 22, c - 3.5], [c + 3.5, 26, c + 3.5], M.Frame); // clock stage
  w.box([c + 2.5, 23, c - 1.5], [c + 3.5, 26, c + 1.5], M.White); // four clock faces
  w.box([c - 3.5, 23, c - 1.5], [c - 2.5, 26, c + 1.5], M.White);
  w.box([c - 1.5, 23, c + 2.5], [c + 1.5, 26, c + 3.5], M.White);
  w.box([c - 1.5, 23, c - 3.5], [c + 1.5, 26, c - 2.5], M.White);
  w.box([c - 3.5, 26, c - 3.5], [c + 3.5, 27, c + 3.5], M.Roof); // stepped pyramid cap
  w.box([c - 2.5, 27, c - 2.5], [c + 2.5, 29, c + 2.5], M.Roof);
  w.box([c - 1.5, 29, c - 1.5], [c + 1.5, 31, c + 1.5], M.Roof);
  column(w, c, c, 31, 33, M.Frame);
}

export const lauPaSat: Landmark = {
  id: 'lau-pa-sat',
  layer: 'backdrop',
  placement: {
    lat: 1.2806218,
    lon: 103.85048,
    rotY: -0.5358, // flats at 30.7 deg to the x axis, from the OSM polygon's minimum bounding rectangle
    replacesOsm: ['way/45098520'],
  },
  build,
};
