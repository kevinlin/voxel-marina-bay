// Construction sites as of November 2026 (backdrop, 1 m voxels): NS Square and Skywaters Residences.
// Both are OSM building=construction elements, so each landmark replaces the OSM element (and, for Skywaters, the
// five building:parts that model the finished 305 m tower) with what is on site: a platform, part-built floors, a
// crane. OSM has no progress data; everything about how far construction has got is a GUESS and marked as such.
import { LEVELS } from '../config';
import type { Landmark, Vec2 } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

function inPolygon(poly: Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Distance from (x, z) to the polygon outline. */
function edgeDistance(poly: Vec2[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, az] = poly[j];
    const [bx, bz] = poly[i];
    const ex = bx - ax, ez = bz - az;
    const len2 = ex * ex + ez * ez;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / len2));
    best = Math.min(best, Math.hypot(x - (ax + t * ex), z - (az + t * ez)));
  }
  return best;
}

/**
 * Tower crane: 3 m square mast, jib and counter-jib with a counterweight, apex with tie lines, hook cable.
 * `heading` turns the jib: local +x of the crane maps to the parent frame as in VoxelWriter.at.
 */
function towerCrane(w: VoxelWriter, x: number, y: number, z: number, mast: number, jib: number, counter: number, heading: number): void {
  const top = y + mast;
  w.box([x - 1.5, y, z - 1.5], [x + 1.5, top, z + 1.5], M.Frame);
  for (let yy = y + 4; yy < top; yy += 6) w.box([x - 2, yy, z - 2], [x + 2, yy + 1, z + 2], M.Steel);
  const c = w.at([x, 0, z], heading);
  c.box([0, top, -1], [jib, top + 2, 1], M.Steel);
  c.box([-counter, top, -1], [0, top + 2, 1], M.Steel);
  c.box([-counter, top - 4, -2], [-counter + 5, top, 2], M.Stone); // counterweight
  c.box([1.5, top - 3, -3], [4.5, top, -1], M.Frame); // operator cab
  c.box([-1, top + 2, -1], [1, top + 10, 1], M.Frame); // apex
  c.tube([0, top + 10, 0], [jib - 1, top + 2, 0], 0.9, M.Steel);
  c.tube([0, top + 10, 0], [-counter + 1, top + 2, 0], 0.9, M.Steel);
  c.tube([jib * 0.7, top, 0], [jib * 0.7, top - 18, 0], 0.6, M.Steel); // hook cable
}

// ---- NS Square --------------------------------------------------------------------------------

// OSM way/1492514975, metres from its centroid (world axes), simplified to 3 m.
const NS_OUTLINE: Vec2[] = [[-165.0, -67.4], [-183.1, -51.3], [-156.5, -32.8], [-154.0, -1.1], [-57.3, -0.7], [37.5, 38.6], [58.7, 117.0], [91.6, 114.5], [74.5, 51.4], [94.6, 19.5], [78.8, 9.5], [67.7, 27.2], [62.6, 7.7], [74.5, -12.9], [90.0, -24.3], [84.9, -30.6], [90.1, -40.6], [87.2, -45.3], [96.1, -59.9], [66.5, -80.6], [3.1, -84.4], [-43.3, -96.0], [-58.5, -87.8], [-169.8, -94.1], [-175.5, -87.5]];

function buildNsSquare(w: VoxelWriter): void {
  const land = LEVELS.land;
  w.prism(NS_OUTLINE, land, land + 2, M.Concrete);

  // GUESS: foundation slab poured, column stubs on a 16 m grid, one suspended slab over the west part.
  for (let i = 0, gx = -176; gx <= 96; gx += 16, i++) {
    for (let j = 0, gz = -96; gz <= 116; gz += 16, j++) {
      if (!inPolygon(NS_OUTLINE, gx, gz) || edgeDistance(NS_OUTLINE, gx, gz) < 4) continue;
      const west = gx < -60;
      const h = west ? 12 : 8 + 4 * ((i * 7 + j * 3) % 3);
      w.box([gx - 1, land + 2, gz - 1], [gx + 1, h, gz + 1], M.Concrete);
      if (west) w.box([gx - 8, 12, gz - 8], [gx + 8, 13, gz + 8], M.Concrete);
    }
  }

  // two tower cranes on the slab (guess: positions)
  towerCrane(w, -110, land + 2, -45, 52, 46, 16, 0.5);
  towerCrane(w, 30, land + 2, -40, 46, 42, 14, 2.4);
}

export const nsSquare: Landmark = {
  id: 'ns-square',
  layer: 'backdrop',
  placement: { lat: 1.288753, lon: 103.859333, rotY: 0, replacesOsm: ['way/1492514975'] },
  build: buildNsSquare,
};

// ---- Skywaters Residences (8 Shenton Way) -----------------------------------------------------

// Local frame: x along the tower slabs' long axis (74.6 m), origin at the OSM 15 m podium's centroid.
const SKY_PODIUM: Vec2[] = [[44.6, -38.2], [-48.4, -36.0], [-52.4, -33.9], [-56.0, -27.5], [-52.0, 39.7], [-48.7, 43.7], [-41.5, 46.5], [51.8, 46.4], [54.6, 44.4], [51.5, -32.0]];

// OSM models the tower as four stepped slabs (way/1455780797-800, finished heights 58, 111, 155, 305 m). Slab centre
// z and width come from OSM; x centre 6.4, length 74.6. `built` is a GUESS: how high each slab's floors have got
// in Nov 2026 (completion is 2028), and the tallest slab's core leads its floors.
const SLABS = [
  { z: -17.0, width: 14.8, built: 30 },
  { z: -2.7, width: 14.0, built: 50 },
  { z: 11.2, width: 13.7, built: 84 },
  { z: 27.1, width: 18.2, built: 110 },
];
const SKY_CORE_TOP = 150; // GUESS (~150 m): the spec's part-built core height, not in OSM
const SLAB_X0 = 6.4 - 37.3;
const SLAB_X1 = 6.4 + 37.3;

function buildSkywaters(w: VoxelWriter): void {
  const land = LEVELS.land;
  w.prism(SKY_PODIUM, land, land + 4, M.Concrete); // podium raft

  SLABS.forEach((s, i) => {
    const z0 = s.z - s.width / 2;
    const z1 = s.z + s.width / 2;
    const last = i === SLABS.length - 1;
    // floors every 4 m, perimeter columns every 8 m a floor higher than the slab (rebar-topped stubs)
    for (let y = land + 4; y <= s.built; y += 4) w.box([SLAB_X0, y, z0], [SLAB_X1, y + 1, z1], M.Concrete);
    for (let x = SLAB_X0; x < SLAB_X1; x += 8) {
      for (const z of [z0, z1 - 2]) w.box([x, land + 4, z], [x + 2, s.built + 5, z + 2], M.Concrete);
    }
    // concrete core, hollow, climbing ahead of the floors
    const coreTop = last ? SKY_CORE_TOP : s.built + 8;
    const cx = 6.4;
    const half = last ? 12 : 9;
    const hz = Math.min(5, s.width / 2 - 2);
    w.box([cx - half, land + 4, s.z - hz], [cx + half, coreTop, s.z + hz], M.Concrete);
    w.box([cx - half + 2, land + 6, s.z - hz + 2], [cx + half - 2, coreTop, s.z + hz - 2], M.Air);
  });

  // tower crane on the podium, beside the tallest slab, jib across all four slabs
  towerCrane(w, 6.4, land + 4, 40.5, 172, 70, 24, Math.PI / 2);
}

export const skywaters: Landmark = {
  id: 'skywaters-residences',
  layer: 'backdrop',
  placement: {
    lat: 1.275804,
    lon: 103.847295,
    rotY: -2.2931,
    replacesOsm: [
      'way/1455780795', // "Skywater Residences", building=construction
      'way/1455780796', // 15 m podium part
      'way/1455780797', // finished-tower slabs 58 / 111 / 155 / 305 m
      'way/1455780798',
      'way/1455780799',
      'way/1455780800',
    ],
  },
  build: buildSkywaters,
};
