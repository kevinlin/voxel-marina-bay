import { LEVELS } from '../config';
import type { Landmark, Vec2 } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

// The three west-side bridges, each a deck on piers swept along a centreline taken from the OSM bridge ways.
// Local frame per bridge: origin at the centre of the centreline's bounding box (= placement), rotY 0, metres.
// y is absolute: water 0, land +2, bay floor -6; decks are given by their top surface. Everything is hollow-free
// (decks are 1-2 m slabs) so it is cheap at 1 m voxels.

interface Bridge {
  path: Vec2[]; // centreline, local metres
  halfWidth: number;
  /** [station along the path in m, deck top y] key points; heights are eased between them with a cosine */
  profile: [number, number][];
  thickness: number;
  deck: number; // material
  rail: number; // parapet material (1 m high, 1 m wide at both edges)
  pier: number; // material
  pierStations: number[];
  pierAlong: number; // pier column size along the deck
}

const STEP = 2; // deck is laid in 2 m pieces

function topAt(profile: [number, number][], s: number): number {
  if (s <= profile[0][0]) return profile[0][1];
  for (let i = 1; i < profile.length; i++) {
    const [s1, y1] = profile[i];
    if (s <= s1) {
      const [s0, y0] = profile[i - 1];
      const t = (s - s0) / (s1 - s0);
      return y0 + (y1 - y0) * (1 - Math.cos(Math.PI * t)) / 2;
    }
  }
  return profile[profile.length - 1][1];
}

/** Point and heading (atan2 of dz, dx) at station s along the polyline. */
function along(path: Vec2[], s: number): { x: number; z: number; heading: number } {
  let rest = s;
  for (let i = 1; i < path.length; i++) {
    const [ax, az] = path[i - 1];
    const [bx, bz] = path[i];
    const len = Math.hypot(bx - ax, bz - az);
    if (rest <= len || i === path.length - 1) {
      const t = Math.min(1, rest / len);
      return { x: ax + (bx - ax) * t, z: az + (bz - az) * t, heading: Math.atan2(bz - az, bx - ax) };
    }
    rest -= len;
  }
  throw new Error('empty path');
}

function lengthOf(path: Vec2[]): number {
  let len = 0;
  for (let i = 1; i < path.length; i++) len += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  return len;
}

/** Local frame at station s with local +x along the deck and local z across it. */
function frame(w: VoxelWriter, path: Vec2[], s: number): VoxelWriter {
  const p = along(path, s);
  return w.at([p.x, 0, p.z], -p.heading);
}

function sweep(w: VoxelWriter, b: Bridge): void {
  const total = lengthOf(b.path);
  const hw = b.halfWidth;
  for (let s = 0; s < total; s += STEP) {
    const len = Math.min(STEP + 0.6, total - s + 0.6); // overlap pieces so bends leave no gaps
    const top = Math.round(topAt(b.profile, s + STEP / 2));
    const f = frame(w, b.path, s + 0.01);
    f.box([0, top - b.thickness, -hw], [len, top, hw], b.deck);
    f.box([0, top, -hw], [len, top + 1, -hw + 1], b.rail);
    f.box([0, top, hw - 1], [len, top + 1, hw], b.rail);
  }
  for (const s of b.pierStations) {
    const top = Math.round(topAt(b.profile, s));
    const under = top - b.thickness;
    if (under < LEVELS.land + 2) continue; // too close to the ground for a pier
    const f = frame(w, b.path, s);
    const a = b.pierAlong;
    // hammerhead: two columns to the bay floor under a cross beam
    for (const side of [-1, 1]) {
      const c = side * hw * 0.5;
      f.box([-a / 2, LEVELS.bayFloor, c - 1.5], [a / 2, under, c + 1.5], b.pier);
    }
    f.box([-a / 2, under - 2, -hw + 2], [a / 2, under, hw - 2], b.pier);
  }
}

function piersEvery(spacing: number, total: number, first = spacing): number[] {
  const out: number[] = [];
  for (let s = first; s < total - spacing / 2; s += spacing) out.push(s);
  return out;
}

function bridge(id: string, centre: { lat: number; lon: number }, replacesOsm: string[], spec: Bridge): Landmark {
  return {
    id,
    layer: 'backdrop',
    placement: { lat: centre.lat, lon: centre.lon, rotY: 0, replacesOsm },
    build: (w) => sweep(w, spec),
  };
}

// --- Benjamin Sheares Bridge ------------------------------------------------------------------
// ECP / Sheares Avenue, north-bound carriageway from the Marina Centre shore to the Marina East flyover, 1,823 m
// (OSM ways below; the layer-2 ways 122067630 / 122067629 are the raised navigation span, 608-1,035 m along).
// Deck 24 m wide covers both carriageways. Peak: deck top 28 m + 1 m parapet at the middle of the layer-2 span.
const SHEARES_PATH: Vec2[] = [
  [-495.8, 556.3], [-490.0, 238.9], [-485.5, 99.2], [-467.7, -147.9], [-457.1, -199.4], [-443.9, -238.7],
  [-434.6, -259.7], [-421.8, -282.5], [-392.7, -316.7], [-369.5, -339.5], [-331.2, -367.9], [-303.3, -382.7],
  [-275.8, -394.3], [-245.1, -404.8], [495.8, -556.3],
];
const SHEARES_LEN = lengthOf(SHEARES_PATH);

export const benjaminSheares: Landmark = bridge(
  'benjamin-sheares-bridge',
  { lat: 1.29016315, lon: 103.86587945 },
  [
    // north-bound carriageway (the centreline)
    'way/121906570', 'way/763521361', 'way/765912211', 'way/763521360', 'way/39961203', 'way/122067630', 'way/122067627',
    'way/74722812',
    // south-bound carriageway and its flyover, carried on the same deck
    'way/150396839', 'way/763519453', 'way/122067631', 'way/122067629', 'way/74722808', 'way/718881456', 'way/741164883',
    'way/754786742', 'way/173767676',
  ],
  {
    path: SHEARES_PATH,
    halfWidth: 12,
    profile: [[0, 4], [150, 9], [380, 11], [608, 12], [821, 28], [1035, 12], [1300, 11], [1650, 8], [SHEARES_LEN, 4]],
    thickness: 2,
    deck: M.Concrete,
    rail: M.Stone,
    pier: M.Concrete,
    pierStations: piersEvery(45, SHEARES_LEN),
    pierAlong: 3,
  },
);

// --- Jubilee Bridge ---------------------------------------------------------------------------
// Pedestrian bridge over the river mouth, 220 m, 6 m wide, three spans with a 95 m main span.
const JUBILEE_PATH: Vec2[] = [
  [-13.3, 104.2], [-19.3, 84.8], [-22.2, 64.6], [-24.0, 38.5], [-21.6, -2.4], [-17.8, -21.7], [-6.5, -54.3], [2.9, -73.6],
  [24.0, -104.2],
];

export const jubileeBridge: Landmark = bridge(
  'jubilee-bridge',
  { lat: 1.2879334, lon: 103.8545446 },
  ['way/315739150', 'way/688879268', 'way/688879267'],
  {
    path: JUBILEE_PATH,
    halfWidth: 3,
    profile: [[0, 4], [20, 6], [200, 6], [lengthOf(JUBILEE_PATH), 4]],
    thickness: 2,
    deck: M.White,
    rail: M.Steel,
    pier: M.White,
    pierStations: [62.5, 157.5],
    pierAlong: 2,
  },
);

// --- Esplanade Bridge -------------------------------------------------------------------------
// Esplanade Drive over the river mouth: centreline midway between the two carriageways (OSM ways below), 290 m.
const ESPLANADE_PATH: Vec2[] = [
  [27.4, -142.4], [-27.4, 142.4],
];

export const esplanadeBridge: Landmark = bridge(
  'esplanade-bridge',
  { lat: 1.287969875, lon: 103.854103125 },
  ['way/1313321640', 'way/35037536', 'way/763010995', 'way/35037538'],
  {
    path: ESPLANADE_PATH,
    halfWidth: 12,
    profile: [[0, 4], [35, 8], [255, 8], [lengthOf(ESPLANADE_PATH), 4]],
    thickness: 2,
    deck: M.Concrete,
    rail: M.Stone,
    pier: M.Concrete,
    pierStations: [75, 145, 215],
    pierAlong: 3,
  },
);

export const bridges: Landmark[] = [esplanadeBridge, jubileeBridge, benjaminSheares];
