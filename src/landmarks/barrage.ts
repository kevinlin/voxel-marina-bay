// Marina Barrage (backdrop, 1 m voxels): the 350 m dam across the Marina Channel and its green-roofed pump house.
//
// OSM has no dam way. The dam line is read off the reservoir's straight south-east edge (relation 9542146, member
// way/1314036618; its straight run goes from about lat 1.2812, lon 103.8723 to lat 1.2805, lon 103.8715, 36 degrees
// north of east): the landmark is centred on that edge and rotY gives local +x along it. The bay is on the local -z side.
// Note the north-east ~90 m of the dam lies east of WORLD_BOX (lon 103.873); the grid for it is the caller's to clip.
//
// Dam: concrete body from the bay floor to +3, ten piers, nine steel crest gates, a paved deck on top with grass on
// both verges (the research doc's green roof, along the whole 350 m).
// The pump house (OSM way/150819013, an 87-point outline that doubles back on itself) is rebuilt as a grassed mound
// over the outline's convex hull: the roof garden without the inner courtyard. GUESS: mound height 3-10 m above land.
import { LEVELS } from '../config';
import type { Landmark, Vec2 } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

const LENGTH = 350;
const HALF = LENGTH / 2;
const GATES = 9;
const PIER = 4; // pier width along the dam
const BODY_HALF_Z = 9;
const PIER_HALF_Z = 7;
const DECK_Y = 8; // deck layer [8, 9), grass above

function buildDam(w: VoxelWriter): void {
  const floor = LEVELS.bayFloor;
  w.box([-HALF, floor, -BODY_HALF_Z], [HALF, 3, BODY_HALF_Z], M.Concrete);

  const pitch = (LENGTH - PIER) / GATES;
  for (let k = 0; k <= GATES; k++) {
    const x0 = -HALF + k * pitch;
    w.box([x0, 3, -PIER_HALF_Z], [x0 + PIER, DECK_Y, PIER_HALF_Z], M.Concrete);
    if (k < GATES) w.box([x0 + PIER, 3, -2], [x0 + pitch, DECK_Y - 1, 2], M.Steel);
  }

  w.box([-HALF, DECK_Y, -PIER_HALF_Z], [HALF, DECK_Y + 1, PIER_HALF_Z], M.Paving);
  w.box([-HALF, DECK_Y + 1, -PIER_HALF_Z], [HALF, DECK_Y + 2, -3.5], M.Foliage);
  w.box([-HALF, DECK_Y + 1, 3.5], [HALF, DECK_Y + 2, PIER_HALF_Z], M.Foliage);
}

// Convex hull of the OSM pump-house outline, metres from its centroid (world axes).
const PUMP_HULL: Vec2[] = [[-141.9, -37.1], [-90.4, -118.4], [4.7, -122.5], [24.8, -99.4], [48.8, -67.4], [72.8, -32.6], [82.2, -17.1], [94.6, 9.9], [94.8, 24.9], [89.8, 41.9], [77.5, 60.8], [64.8, 73.9], [50.5, 85.2], [31.5, 92.8], [11.6, 96.1], [-13.9, 92], [-32.6, 83.3], [-38.5, 77.2]];

/** Distance to the hull edge when inside, -1 outside (hull is convex, wound consistently). */
function insideDepth(hull: Vec2[], x: number, z: number): number {
  let side = 0;
  let depth = Infinity;
  for (let i = 0, j = hull.length - 1; i < hull.length; j = i++) {
    const [ax, az] = hull[j];
    const [bx, bz] = hull[i];
    const ex = bx - ax, ez = bz - az;
    const cross = ex * (z - az) - ez * (x - ax);
    if (side === 0) side = Math.sign(cross) || 1;
    if (cross * side < 0) return -1;
    depth = Math.min(depth, Math.abs(cross) / Math.hypot(ex, ez));
  }
  return depth;
}

function buildPumpHouse(w: VoxelWriter): void {
  const xs = PUMP_HULL.map((p) => p[0]);
  const zs = PUMP_HULL.map((p) => p[1]);
  const land = LEVELS.land;
  w.fill([Math.min(...xs), 0, Math.min(...zs)], [Math.max(...xs), land + 11, Math.max(...zs)], (p) => {
    const depth = insideDepth(PUMP_HULL, p[0], p[2]);
    if (depth < 0) return 0;
    const top = land + 3 + 7 * Math.min(1, depth / 35); // grass slope rising from the edge
    if (p[1] > top) return 0;
    return p[1] > top - 1 ? M.Foliage : M.Concrete;
  });
}

export const barrage: Landmark = {
  id: 'marina-barrage',
  layer: 'backdrop',
  // replacesOsm is empty on purpose: the dam is not an OSM building, nothing is extruded there to replace.
  placement: { lat: 1.281356, lon: 103.872592, rotY: 0.6335, replacesOsm: [] },
  build: buildDam,
};

export const barragePumpHouse: Landmark = {
  id: 'marina-barrage-pump-house',
  layer: 'backdrop',
  placement: {
    lat: 1.280564,
    lon: 103.870543,
    rotY: 0,
    replacesOsm: [
      'way/150819013', // Marina Barrage Pump House
      'way/690204730', // the barrage's covered walkway shelter (layer 1, opened 2008-10-31)
    ],
  },
  build: buildPumpHouse,
};
