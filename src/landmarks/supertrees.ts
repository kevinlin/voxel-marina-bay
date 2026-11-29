// Supertree Grove at Gardens by the Bay (backdrop, 1 m voxels): 18 Supertrees and the OCBC Skyway.
//
// Placement: a point in the Grove (OSM way/171979084 "Supertree Grove"), rotY 0, so local axes are world axes and
// tree positions are metres from the placement point.
//
// OSM maps 12 of the trees (each as a stack of building:parts, all coloured #76c82e, 59 elements); those 12 keep their
// OSM position and OSM height. Heights are metres above the water datum (y = 0) like every other backdrop landmark;
// land is +2, so the tallest tree (50) is 48 m of tree on 2 m of ground.
//
// GUESSES (not in OSM or the research doc):
//  - the other 6 trees (the real Gardens have 18, OSM only maps the Grove's 12): placed in a loose arc west of the
//    Grove on parkland, heights 25-30 m, to make the spec's 18 trees of 25-50 m.
//  - canopy radius = 0.3 * height (0.30 for the tallest too); OSM's canopy widths are 8-28 m but are the base
//    projection of the top parts, not the umbrella.
//  - the Skyway joins the two trees whose centres are 126 m apart (real OCBC Skyway is 128 m long, 22 m high); the
//    real one links the two largest, OSM gives these two as 40 and 41 m.
import { LEVELS } from '../config';
import type { Landmark } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

interface Tree {
  x: number;
  z: number;
  h: number; // top, metres above the water datum
}

const GROVE_OSM: Tree[] = [
  { x: 10.2, z: 0.7, h: 50 },
  { x: 35.6, z: -41.1, h: 45 },
  { x: 53.6, z: -5.5, h: 41 },
  { x: 31.9, z: 32.5, h: 41 },
  { x: -28.1, z: -38.1, h: 41 },
  { x: -0.3, z: -53.3, h: 41 },
  { x: 62.0, z: -60.2, h: 41 },
  { x: -42.1, z: -5.0, h: 41 },
  { x: 63.6, z: 22.1, h: 41 },
  { x: 70.3, z: -26.2, h: 41 },
  { x: -12.9, z: 40.9, h: 40 },
  { x: -20.3, z: 71.3, h: 36 },
];

// guess: see header
const EXTRA: Tree[] = [
  { x: -72, z: -44, h: 25 },
  { x: -88, z: -2, h: 28 },
  { x: -74, z: 44, h: 25 },
  { x: -50, z: 92, h: 30 },
  { x: -114, z: -32, h: 25 },
  { x: -120, z: 26, h: 28 },
];

const TREES: Tree[] = [...GROVE_OSM, ...EXTRA];
const SKYWAY: [Tree, Tree] = [GROVE_OSM[10], GROVE_OSM[6]];
const SKYWAY_Y = 21; // deck layer [21, 22), rails above

// every OSM element of the 12 mapped trees (bases, canopy parts, the observatory tower)
const OSM_TREE_WAYS = [
  172288947, 172288948, 172288950, 172288952, 172288953, 172288955, 172288956, 172288958, 172288975, 572839866,
  572839867, 572839868, 572839869, 572839870, 572839871, 572839872, 572839873, 572839874, 572839875, 572839876,
  572839877, 572839878, 572839879, 572839880, 572839881, 681693634, 681693635, 681693636, 681693637, 681695775,
  681695776, 681695777, 681695778, 681695779, 681695780, 681695782, 681695783, 681695784, 681695785, 681695786,
  681695787, 681695788, 681695789, 681695790, 681695792, 681695793, 681695794, 681695795, 681695796, 681695797,
  681695798, 681695799, 681695800, 681695801, 681695802, 681695804, 681695806, 681695808, 681695810,
];

function superTree(w: VoxelWriter, t: Tree, tallest: boolean): void {
  const base = LEVELS.land;
  const height = t.h - base;
  const baseR = 1.4 + 0.035 * height; // trunk radius at the ground
  const yc = base + 0.6 * height; // canopy starts
  const rt = 0.62 * baseR; // trunk radius under the canopy
  const R = 0.3 * t.h; // canopy radius at the rim
  const reach = Math.max(R, baseR) + 1;
  const at = w.at([t.x, 0, t.z]);
  at.fill([-reach, base, -reach], [reach, t.h, reach], (p) => {
    const y = p[1];
    const d = Math.hypot(p[0], p[2]);
    if (y < yc) {
      // trunk: flared at the foot, narrowing towards the canopy
      const k = (y - base) / (yc - base);
      if (d > baseR - (baseR - rt) * k) return 0;
      // vertical garden on a steel frame: planting with a rib every 60 degrees (the real trunks are planted, not bare)
      const rib = Math.abs(((Math.atan2(p[2], p[0]) / (Math.PI / 3)) % 1 + 1) % 1 - 0.5) > 0.38;
      return rib ? M.Trunk : M.Supertree;
    }
    // umbrella: a bowl whose radius opens with height; dark frame underneath, planting on the inside
    const s = (y - yc) / (t.h - yc);
    const r = rt + (R - rt) * Math.pow(s, 0.8);
    if (d > r) return 0;
    if (d > r - 1) return M.Steel;
    if (d > r - 2) return M.Foliage;
    return d <= rt ? M.Trunk : 0; // the trunk keeps going up inside the bowl
  });
  if (tallest) {
    // observatory deck (OSM man_made=tower, 46 m) inside the canopy
    at.cylinder([0, 43, 0], 9.2, 1, M.Steel);
  }
}

function buildGrove(w: VoxelWriter): void {
  // OCBC Skyway first, so the trunks overwrite its ends.
  const [a, b] = SKYWAY;
  const dx = b.x - a.x, dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  const sw = w.at([(a.x + b.x) / 2, 0, (a.z + b.z) / 2], Math.atan2(-dz, dx));
  sw.box([-len / 2, SKYWAY_Y, -1.5], [len / 2, SKYWAY_Y + 1, 1.5], M.Paving);
  sw.box([-len / 2, SKYWAY_Y + 1, -1.5], [len / 2, SKYWAY_Y + 2, -0.5], M.Steel);
  sw.box([-len / 2, SKYWAY_Y + 1, 0.5], [len / 2, SKYWAY_Y + 2, 1.5], M.Steel);

  const tall = Math.max(...TREES.map((t) => t.h));
  for (const t of TREES) superTree(w, t, t.h === tall);
}

export const supertrees: Landmark = {
  id: 'supertree-grove',
  layer: 'backdrop',
  placement: {
    lat: 1.281953,
    lon: 103.863845,
    rotY: 0,
    replacesOsm: OSM_TREE_WAYS.map((id) => `way/${id}`),
  },
  build: buildGrove,
};
