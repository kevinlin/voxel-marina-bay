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
import type { Landmark, Vec3 } from '../types';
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

const ARM = 0.85; // arm and ring radius in metres: keeps a 1 m rasterisation of a sloped arm face-connected
const SHAPE = 2.2; // canopy profile exponent: arms leave the trunk steeply and flatten out towards the rim

function superTree(w: VoxelWriter, t: Tree, tallest: boolean): void {
  const base = LEVELS.land;
  const height = t.h - base;
  const baseR = 1.4 + 0.035 * height; // trunk radius at the ground
  const yc = base + 0.6 * height; // canopy starts
  const rt = 0.62 * baseR; // trunk radius under the canopy
  const R = 0.3 * t.h; // canopy radius at the rim
  const reach = baseR + 1;
  const at = w.at([t.x, 0, t.z]);
  at.fill([-reach, base, -reach], [reach, yc, reach], (p) => {
    // trunk: flared at the foot, narrowing towards the canopy
    const k = (p[1] - base) / (yc - base);
    if (Math.hypot(p[0], p[2]) > baseR - (baseR - rt) * k) return 0;
    // vertical garden: dark trunk with planted panels in staggered vertical strips (the real trunks are green-dark, not bare)
    const strip = Math.floor((Math.atan2(p[2], p[0]) / (Math.PI / 4) + 8) % 8);
    const band = Math.floor((p[1] - base) / 5);
    return (strip + band) % 3 === 0 ? M.Trunk : M.Supertree;
  });

  // Canopy: an open dish of dark radial steel arms joined by rings, with sky between the arms. u runs 0 (trunk top)
  // to 1 (rim); the profile rises steeply at first and then flattens, so the rim sits at the top of the tree.
  const rimY = t.h - ARM - 0.05;
  const rise = rimY - yc;
  const pr = (u: number) => rt + (R - ARM - rt) * u; // the arms end inside R
  const py = (u: number) => yc + rise * (1 - Math.pow(1 - u, SHAPE));
  const twist = 0.5; // radians of spiral from trunk to rim
  const n = R >= 12 ? 24 : 12; // arms at the rim; a quarter start at the trunk, the rest branch off rings
  const RINGS = [0.2, 0.4, 0.6, 1]; // ring radii as u; none between 0.6 and the rim, so the arms stay separate there
  const start = (i: number) => (i % 4 === 0 ? -0.06 : i % 4 === 2 ? RINGS[0] : RINGS[1]);
  const pt = (u: number, a: number): Vec3 => {
    const th = a + twist * u;
    return [pr(u) * Math.cos(th), py(u), pr(u) * Math.sin(th)];
  };
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    const u0 = start(i);
    const steps = Math.max(2, Math.ceil(((1 - u0) * (R + rise)) / 1.5));
    let prev = u0 < 0 ? ([(rt - 0.9) * Math.cos(a), yc - 1.2, (rt - 0.9) * Math.sin(a)] as Vec3) : pt(u0, a);
    for (let s = 0; s <= steps; s++) {
      const q = pt(Math.max(0, u0 + ((1 - u0) * s) / steps), a);
      at.tube(prev, q, ARM, M.Frame);
      prev = q;
    }
  }
  for (const u of RINGS) {
    const r = pr(u);
    const steps = Math.ceil((2 * Math.PI * r) / 1.5);
    let prev = pt(u, 0);
    for (let s = 1; s <= steps; s++) {
      const q = pt(u, (2 * Math.PI * s) / steps);
      at.tube(prev, q, ARM, M.Frame);
      prev = q;
    }
  }
  // planted funnel inside the lower half of the dish, hugging the arms
  const y0 = py(0.1), y1 = py(0.5);
  at.fill([-R, y0, -R], [R, y1, R], (p) => {
    const u = 1 - Math.pow(1 - (p[1] - yc) / rise, 1 / SHAPE);
    const d = Math.hypot(p[0], p[2]);
    return d <= pr(u) - 0.2 && d > pr(u) - 1.4 ? M.Foliage : 0;
  });
  // central mast (the trunk core carries on up through the canopy)
  at.cylinder([0, yc - 1, 0], 1.3, t.h - yc + 1, M.Frame);
  if (tallest) {
    // observatory deck (OSM man_made=tower, 46 m) inside the canopy
    at.cylinder([0, 43, 0], 5.5, 1, M.Frame);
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
