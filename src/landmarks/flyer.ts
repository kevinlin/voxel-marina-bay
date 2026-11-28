// Singapore Flyer (backdrop, 1 m voxels).
//
// Placement: the wheel hub's ground point, taken from the OSM big_wheel way (way/230082125, a thin rectangle along the
// ring plane). rotY aligns local +x with that rectangle's long axis, so the ring lies in the local x-y plane, its axle
// along z. OSM also models the wheel as 29 stacked building:parts (heights 117-165 m) and the terminal as three
// multipolygon storeys with a central opening; all of them are replaced here.
//
// Heights are metres above the water datum (y = 0), land is +2: ring top 165 m (spec), hub 90 m, ring bottom 15 m,
// terminal 3 storeys of 7 m on the land (top at y = 23, OSM relations 7227092-4 give 7/14/21 m).
import { LEVELS } from '../config';
import type { Landmark, Vec2 } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

const HUB_Y = 90;
const RIM_R = 69.5; // rim tube centre line
const CAPSULE_R = 72.6; // capsule centres; outer edge 72.6 + 2.7 = 75.3 -> top at 165
const CAPSULES = 28;
const SPOKES = 16;
const RIM_Z = 2; // two rim trusses at z = +-2 m, braced across

// OSM terminal outlines in the local frame (metres from the hub, rotated by rotY). Simplified to 1.5 m.
const STOREY1: Vec2[] = [[59.4, 21.3], [57.6, 35.6], [43.5, 54.5], [26.2, 63.1], [10.7, 62.8], [-12.8, 51.6], [-43.1, 30.1], [-61.0, 12.0], [-63.7, -3.6], [-61.3, -9.1], [-48.1, -20.2], [-23.9, -26.8], [7.2, -39.7], [28.5, -39.8], [43.8, -32.8], [52.7, -20.0], [54.3, 2.2]];
const STOREY2: Vec2[] = [[8.6, -36.4], [19.1, -37.8], [36.5, -33.3], [45.5, -25.7], [50.3, -12.9], [50.1, 1.8], [55.2, 20.7], [53.6, 33.0], [40.9, 49.9], [25.7, 57.5], [12.0, 57.3], [2.3, 53.5], [-25.3, 37.1], [-50.9, 15.8], [-56.7, 8.8], [-58.9, 2.0], [-57.3, -7.6], [-45.6, -17.3], [-22.4, -23.5]];
const STOREY3: Vec2[] = [[10.4, -33.3], [19.2, -34.5], [33.9, -30.7], [40.8, -24.9], [44.5, -14.9], [44.4, -0.9], [49.0, 16.5], [47.8, 26.2], [37.1, 40.3], [24.7, 46.6], [13.5, 46.4], [5.2, 43.2], [-19.8, 28.3], [-43.0, 8.9], [-49.4, -1.9], [-48.5, -8.0], [-38.9, -15.9], [-18.2, -21.4]];
const OPENING: Vec2[] = [[13.6, -22.7], [29.1, -20.8], [33.4, -14.1], [33.5, 0.8], [37.6, 14.6], [37.3, 22.5], [30.1, 31.7], [22.6, 35.7], [15.9, 35.6], [-0.5, 27.6], [-26.9, 10.4], [-34.6, 4.1], [-38.0, -2.1], [-33.5, -6.2], [-15.2, -10.8]];

const WHEEL_PARTS = [
  492119925, 492119928, 492119930, 492119932, 492119933, 492119935, 492119937, 492119939, 492119940, 492119942,
  492119944, 492119946, 492119948, 492119949, 492119951, 492119953, 492119954, 492119956, 492119958, 492119959,
  492119961, 492119963, 492119964, 492119966, 492119968, 492119969, 492119971, 492119973, 492119974,
];

function buildFlyer(w: VoxelWriter): void {
  const land = LEVELS.land;

  // Terminal: three storeys around a central opening the wheel passes through.
  w.prism(STOREY1, land, land + 7, M.Concrete);
  w.prism(STOREY2, land + 7, land + 14, M.Stone);
  w.prism(STOREY3, land + 14, land + 20, M.Stone);
  w.prism(STOREY3, land + 20, land + 21, M.Roof);
  w.prism(OPENING, land, land + 22, M.Air);

  // Rim: two trusses with cross braces every 7.5 degrees.
  const SEG = 96;
  const rim = (a: number, z: number): [number, number, number] => [RIM_R * Math.cos(a), HUB_Y + RIM_R * Math.sin(a), z];
  for (let i = 0; i < SEG; i++) {
    const a0 = (i / SEG) * Math.PI * 2;
    const a1 = ((i + 1) / SEG) * Math.PI * 2;
    for (const z of [-RIM_Z, RIM_Z]) w.tube(rim(a0, z), rim(a1, z), 1.2, M.White);
    if (i % 4 === 0) w.tube(rim(a0, -RIM_Z), rim(a0, RIM_Z), 0.8, M.White);
  }

  // Spokes: offset half a step so none runs level with the hub.
  for (let k = 0; k < SPOKES; k++) {
    const a = ((k + 0.5) / SPOKES) * Math.PI * 2;
    w.tube([3 * Math.cos(a), HUB_Y + 3 * Math.sin(a), 0], [RIM_R * Math.cos(a), HUB_Y + RIM_R * Math.sin(a), 0], 0.8, M.Steel);
  }

  // Hub and axle.
  w.sphere([0, HUB_Y, 0], 4, M.Steel);
  w.tube([0, HUB_Y, -7], [0, HUB_Y, 7], 2.5, M.Steel);

  // Two support legs from the axle down to the ground, splayed apart (the real wheel hangs off an A-frame).
  for (const s of [-1, 1]) w.tube([0, HUB_Y - 2, s * 6], [30, land, s * 24], 2.2, M.White);

  // 28 glass capsules on the outer rim, one straight up.
  const sx = 2.7; // radial semi-axis
  const st = 3.8; // tangential
  const sz = 2.6; // across the ring
  for (let k = 0; k < CAPSULES; k++) {
    const a = Math.PI / 2 - (k / CAPSULES) * Math.PI * 2;
    const rx = Math.cos(a), ry = Math.sin(a);
    const cx = CAPSULE_R * rx, cy = HUB_Y + CAPSULE_R * ry;
    w.fill([cx - 4.5, cy - 4.5, -3.5], [cx + 4.5, cy + 4.5, 3.5], (p) => {
      const dx = p[0] - cx, dy = p[1] - cy;
      const rad = dx * rx + dy * ry;
      const tan = -dx * ry + dy * rx;
      return (rad / sx) ** 2 + (tan / st) ** 2 + (p[2] / sz) ** 2 <= 1 ? M.Glass : 0;
    });
  }
}

export const flyer: Landmark = {
  id: 'singapore-flyer',
  layer: 'backdrop',
  placement: {
    lat: 1.28941,
    lon: 103.863125,
    rotY: 0.6631,
    replacesOsm: [
      'way/230082125', // big_wheel outline
      'way/51761904', // "Singapore Flyer" retail building, height 0
      'relation/7227092', // terminal storeys
      'relation/7227093',
      'relation/7227094',
      ...WHEEL_PARTS.map((id) => `way/${id}`), // the ring as 29 building:parts
    ],
  },
  build: buildFlyer,
};
