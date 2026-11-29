// NS Square as designed (WOHA with Populous), backdrop landmark at 1 m voxels (activated at 0.5 m on its first hit).
// Replaces the OSM construction way. Sources: the 2024 ground-breaking renders and the WOHA / Populous project pages.
//
// Local frame = the placement frame: metres from the OSM way's centroid, world axes (x east, z south, y up).
// Layout, from the bay inwards:
//   - a round stage deck (about 100 m across) on piles, aligned on the bay axis;
//   - a horseshoe grandstand wrapping 270 degrees round it, open towards the south-west (the bay and the skyline):
//     stepped concrete treads on radial walls and ring walls (an open arcade underneath), a white back facade with glass
//     bands, and a thin steel ring roof cantilevered 25 m over the upper tier;
//   - a lower promenade and a quay loop around the stage and the bowl;
//   - on the land side (north-east) a low glass-and-white building with atrium roofs and roof gardens;
//   - near the Helix (east): a water-sports centre and an elevated pool on a pier.
// Dimensions are read off the renders; everything is a simplification at 1 m.
import { LEVELS } from '../config';
import type { Landmark, Vec2 } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

// OSM way/1492514975, metres from its centroid (world axes), simplified to 3 m.
export const NS_OUTLINE: Vec2[] = [[-165.0, -67.4], [-183.1, -51.3], [-156.5, -32.8], [-154.0, -1.1], [-57.3, -0.7], [37.5, 38.6], [58.7, 117.0], [91.6, 114.5], [74.5, 51.4], [94.6, 19.5], [78.8, 9.5], [67.7, 27.2], [62.6, 7.7], [74.5, -12.9], [90.0, -24.3], [84.9, -30.6], [90.1, -40.6], [87.2, -45.3], [96.1, -59.9], [66.5, -80.6], [3.1, -84.4], [-43.3, -96.0], [-58.5, -87.8], [-169.8, -94.1], [-175.5, -87.5]];

/** Stage deck: centre (local metres) and radius. The bowl opens south-west, so the stage sits on the bay side. */
export const NS_STAGE = { center: [-82, -12] as Vec2, radius: 50 };

const LAND = LEVELS.land;
const DECK = LAND + 2; // top of the stage, promenades and the land-side podium
const DEG = Math.PI / 180;
const [CX, CZ] = NS_STAGE.center;

// ---- bowl dimensions (metres from the stage centre) --------------------------------------------
const R_STAGE = NS_STAGE.radius;
const R_FRONT = 52; // first tread; the pitch-side wall stands between the stage and it
const R_BACK = 100; // last tread
const R_FACADE = 102; // outer face of the back facade
const R_ROOF_IN = 79; // ring roof: 25 m cantilever from the facade
const R_ROOF_OUT = 104;
const OPEN_FROM = 90; // the open arc runs from azimuth 90 (south) to 180 (west), centred on the south-west
const OPEN_TO = 180; // azimuth = atan2(dz, dx) in degrees: east 0, south 90, west 180, north -90
const WALL_STEP = 10; // radial walls every 10 degrees (28 over the 270), none on the diagonals
const WALL_HALF = 0.8; // half thickness; at least 0.71 voxels so diagonal walls stay face-connected

// ---- small geometry helpers ---------------------------------------------------------------------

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

/** `fill` visits a column's cells one after another: memoise what only depends on (x, z). */
function perColumn<T>(f: (x: number, z: number) => T): (x: number, z: number) => T {
  let lx = NaN, lz = NaN, v: T;
  return (x, z) => {
    if (x !== lx || z !== lz) {
      lx = x;
      lz = z;
      v = f(x, z);
    }
    return v!;
  };
}

interface Polar { r: number; a: number }
/** Radius and azimuth (degrees) of a column about the stage centre. */
const polar = perColumn<Polar>((x, z) => ({ r: Math.hypot(x - CX, z - CZ), a: Math.atan2(z - CZ, x - CX) / DEG }));

/** Lateral offset (m) of a column from the ray at azimuth `az` through the stage centre, or Infinity behind the centre. */
function lateral(r: number, a: number, az: number): number {
  const d = (a - az) * DEG;
  return Math.cos(d) > 0 ? Math.abs(r * Math.sin(d)) : Infinity;
}

// ---- stage, promenades, quay --------------------------------------------------------------------

const RING_B = [52, 56] as const; // lower promenade along the open arc
const RING_A = [104, 112] as const; // quay loop round the back of the bowl
const LINKS = [95, 175]; // azimuths of the two paths that join the lower promenade to the quay
const SPOKES = [113, 157]; // jetties from the stage to the lower promenade

/** Deck-level material at a column (y in [LAND, DECK)), or 0. */
function deck(r: number, a: number): number {
  if (r < R_STAGE) {
    if (r >= R_STAGE - 2 || (r >= 34 && r < 36)) return M.White;
    return r < 10 ? M.Stone : M.Paving;
  }
  if (r >= RING_B[0] && r < RING_B[1] && a >= OPEN_FROM - 2 && a <= OPEN_TO) return M.Paving;
  if (r >= RING_A[0] && r < RING_A[1] && (a <= OPEN_FROM + 12 || a >= OPEN_TO - 12)) return M.Paving;
  if (r >= 56 && r < 106) for (const az of LINKS) if (lateral(r, a, az) < 2.5) return M.Paving;
  if (r >= R_STAGE - 1.5 && r < RING_B[0] + 0.5) for (const az of SPOKES) if (lateral(r, a, az) < 1.5) return M.Paving;
  return 0;
}

function buildDeck(w: VoxelWriter): void {
  // land-side podium: the OSM footprint outside the quay loop
  w.fill([-190, LAND, -100], [100, DECK, 120], (p) => {
    if (!inPolygon(NS_OUTLINE, p[0], p[2])) return 0;
    return polar(p[0], p[2]).r >= RING_A[1] ? M.Concrete : 0;
  });
  // stage, lower promenade, links, quay
  const R = RING_A[1];
  w.fill([CX - R, LAND, CZ - R], [CX + R, DECK, CZ + R], (p) => {
    const { r, a } = polar(p[0], p[2]);
    return deck(r, a);
  });

  // piles to the bay floor: a lattice under the stage, polar rows under the promenade, the links and the quay
  const pile = (x: number, z: number) => w.box([x - 1, -6, z - 1], [x + 1, LAND, z + 1], M.Stone);
  for (let gx = -40; gx <= 40; gx += 10) for (let gz = -40; gz <= 40; gz += 10) if (Math.hypot(gx, gz) < R_STAGE - 4) pile(CX + gx, CZ + gz);
  const ray = (r: number, az: number) => pile(CX + r * Math.cos(az * DEG), CZ + r * Math.sin(az * DEG));
  for (let az = OPEN_FROM; az <= OPEN_TO; az += WALL_STEP) ray(55, az);
  for (const az of SPOKES) ray(51, az);
  for (const az of LINKS) for (let r = 62; r < 104; r += 12) ray(r, az);
  for (let az = -180; az < 180; az += 5) if (az <= OPEN_FROM + 12 || az >= OPEN_TO - 12) ray(108, az);
}

// ---- the grandstand -----------------------------------------------------------------------------

/** Tread top at full height (metres, absolute y) at radius r: lower, middle and upper tier with two concourses. */
function treadTop(r: number): number {
  if (r <= R_FRONT) return 7;
  if (r <= 70) return 7 + (r - 52) * 0.5;
  if (r <= 74) return 16; // lower concourse
  if (r <= 88) return 16 + (r - 74) * 0.78;
  if (r <= 90) return 26.92; // upper concourse
  if (r <= R_BACK) return 26.92 + (r - 90) * 0.608;
  return 33;
}

/** The bowl is full height round the north-east and drops to 70% at its two open ends. */
function heightScale(a: number): number {
  const u = a > OPEN_FROM ? a - 360 : a;
  const d = Math.min(u - (OPEN_TO - 360), OPEN_FROM - u); // degrees from the nearer open end
  return 0.7 + 0.3 * Math.min(1, Math.max(0, d / 60));
}

/** Material of the grandstand at height y over the column (r, a), or 0. */
function stand(y: number, r: number, a: number): number {
  const tol = WALL_HALF / r / DEG; // the end walls' own thickness belongs to the bowl
  if (a > OPEN_FROM + tol && a < OPEN_TO - tol) return 0;
  const s = heightScale(a);
  const facadeTop = Math.floor(DECK + 33 * s);
  if (r >= R_ROOF_IN && r < R_ROOF_OUT) {
    const base = facadeTop - (R_ROOF_OUT - r) * 0.18;
    if (y >= base && y < base + 2) return M.SkyPark; // ring roof: white painted metal, as in the WOHA renders
  }
  const k = Math.round(a / WALL_STEP);
  const dd = Math.abs(a - k * WALL_STEP) * DEG * r; // metres to the nearest radial wall
  if (r >= R_BACK) {
    if (r >= R_FACADE || y < LAND || y >= facadeTop) return 0;
    const band = (y - LAND) % 9;
    return band >= 5 && band < 7 && y >= LAND + 4 && dd >= 1 ? M.Glass : M.White;
  }
  if (r < R_STAGE) return 0;
  const top = Math.floor(DECK + (treadTop(r) - DECK) * s);
  if (y >= top || y < LAND) return 0;
  if (y >= top - 2) return dd < 1 ? M.Stone : M.Concrete; // tread slab, aisle stripes
  if (dd < WALL_HALF || r < R_FRONT) return M.Stone; // radial walls, pitch-side wall
  if ((r >= 69.5 && r < 71) || (r >= 87.5 && r < 89)) {
    const bay = a / WALL_STEP - Math.floor(a / WALL_STEP);
    const door = bay > 0.3 && bay < 0.7 && Math.floor(a / WALL_STEP) % 2 === 0 && y < LAND + 5;
    return door ? 0 : M.Stone; // concourse ring walls with doorways
  }
  return 0;
}

function buildStand(w: VoxelWriter): void {
  const R = R_ROOF_OUT;
  w.fill([CX - R, LAND, CZ - R], [CX + R, DECK + 38, CZ + R], (p) => {
    const { r, a } = polar(p[0], p[2]);
    return r < R_STAGE || r >= R_ROOF_OUT ? 0 : stand(p[1], r, a);
  });
}

// ---- land-side building -------------------------------------------------------------------------

const BD_R_MIN = 114; // clear of the quay loop
const BD_Z_MAX = 4; // north of the pool and water-sports leg
const ATRIA = [
  { x0: 44, x1: 72, z0: -74, z1: -46 },
  { x0: 44, x1: 72, z0: -38, z1: -10 },
];
const ATRIUM_RIDGE = 6;

/** Metres from (x, z) to the building's boundary, or -1 outside it. */
const buildingDistance = perColumn<number>((x, z) => {
  if (z > BD_Z_MAX || !inPolygon(NS_OUTLINE, x, z)) return -1;
  const r = polar(x, z).r;
  return r < BD_R_MIN ? -1 : Math.min(edgeDistance(NS_OUTLINE, x, z), r - BD_R_MIN, BD_Z_MAX - z);
});

const atriumOf = perColumn<number>((x, z) => ATRIA.findIndex((t) => x >= t.x0 && x < t.x1 && z >= t.z0 && z < t.z1));

function buildLandBuilding(w: VoxelWriter): void {
  // two storeys (4 m each) on the podium, roof slab at 13-14 m
  w.fill([-10, DECK, -97], [98, DECK + 20, BD_Z_MAX + 1], (p) => {
    const d = buildingDistance(p[0], p[2]);
    if (d < 0) return 0;
    const y = p[1];
    const row = Math.floor(y - DECK);
    const t = atriumOf(p[0], p[2]);
    const wall = d < 1.5;
    if (row < 9) {
      if (wall) return row % 5 >= 1 && row % 5 <= 3 ? M.Glass : M.White;
      return row === 4 && t < 0 ? M.Concrete : 0; // first-floor slab, open over the atria
    }
    if (row === 9) return t >= 0 && !wall ? 0 : M.Concrete; // roof slab, open over the atria
    const rel = row - 10; // 0 = first layer above the slab
    if (t >= 0) {
      // glass atrium roof: a gabled shell along z, framed along the ridge, the ends and every 7 m
      const a = ATRIA[t];
      const xc = (a.x0 + a.x1) / 2, hw = (a.x1 - a.x0) / 2;
      const roofY = ATRIUM_RIDGE * (1 - Math.abs(p[0] - xc) / hw) + 1;
      const h = rel + 0.5;
      if (h >= roofY) return 0;
      const gable = p[2] < a.z0 + 1 || p[2] >= a.z1 - 1;
      if (!gable && h < roofY - 1.4) return 0;
      const rib = Math.floor(p[2] - a.z0) % 7 === 0 || Math.abs(p[0] - xc) < 0.75;
      return gable ? (h >= roofY - 1.4 || Math.floor(p[0] - a.x0) % 7 === 0 ? M.Frame : M.Glass) : rib ? M.Frame : M.Glass;
    }
    if (wall) return rel < 2 ? M.White : 0; // parapet round the roof gardens
    if (rel === 0) return d < 12 ? M.Soil : M.Roof;
    if (rel === 1 && d < 12) return M.Foliage; // garden terrace round the roof edge
    return 0;
  });
  // trees in the roof gardens, on an 8 m lattice
  for (let gx = 0; gx < 100; gx += 8) {
    for (let gz = -96; gz < BD_Z_MAX; gz += 8) {
      const x = gx + 2 + ((gz >> 3) & 1) * 4, z = gz + 2;
      const d = buildingDistance(x, z);
      if (d < 4 || d > 11 || atriumOf(x, z) >= 0 || ((x * 7 + z * 13) & 3) === 0) continue;
      w.box([x - 0.5, DECK + 12, z - 0.5], [x + 0.5, DECK + 15, z + 0.5], M.Trunk);
      w.sphere([x, DECK + 16.5, z], 2.5, M.Foliage);
    }
  }
}

// ---- near the Helix: water-sports centre and elevated pool --------------------------------------

const WSC = { x0: 52, x1: 74, z0: 58, z1: 82 };
const POOL = { x0: 58, x1: 82, z0: 88, z1: 116 };
const POOL_DECK = 10;

function buildHelixSide(w: VoxelWriter): void {
  // water-sports centre at the water's edge: boat hall with glass bands and a roof slab; doors face the water (east)
  const mid = (WSC.z0 + WSC.z1) / 2;
  w.fill([WSC.x0, DECK, WSC.z0], [WSC.x1, DECK + 10, WSC.z1], (p) => {
    const edge = Math.min(p[0] - WSC.x0, WSC.x1 - p[0], p[2] - WSC.z0, WSC.z1 - p[2]);
    const row = Math.floor(p[1] - DECK);
    if (row === 8) return M.Roof;
    if (row === 4 && edge >= 1.2) return M.Concrete; // mezzanine
    if (row > 8 || edge >= 1.2) return 0;
    if (p[0] > WSC.x1 - 1.2 && Math.abs(p[2] - mid) < 5 && row < 4) return 0; // boat doors
    return row === 1 || row === 2 || row === 5 || row === 6 ? M.Glass : M.White;
  });

  // pool on a pier: deck on columns standing on the bay floor, a glass basin, a frame rail
  for (let x = POOL.x0 + 2; x < POOL.x1; x += 8) {
    for (let z = POOL.z0 + 2; z < POOL.z1; z += 8) w.box([x - 1, -6, z - 1], [x + 1, POOL_DECK, z + 1], M.Concrete);
  }
  w.box([POOL.x0, POOL_DECK, POOL.z0], [POOL.x1, POOL_DECK + 1, POOL.z1], M.Concrete);
  w.fill([POOL.x0, POOL_DECK + 1, POOL.z0], [POOL.x1, POOL_DECK + 4, POOL.z1], (p) => {
    const edge = Math.min(p[0] - POOL.x0, POOL.x1 - p[0], p[2] - POOL.z0, POOL.z1 - p[2]);
    if (edge < 3) return p[1] < POOL_DECK + 2 ? M.Paving : edge < 1 && p[1] < POOL_DECK + 3 ? M.Frame : 0; // walkway, rail
    return M.Glass; // the basin: 3 m of glass-blue water
  });
}

// ---- landmark -----------------------------------------------------------------------------------

function buildNsSquare(w: VoxelWriter): void {
  buildDeck(w);
  buildStand(w);
  buildLandBuilding(w);
  buildHelixSide(w);
}

export const nsSquare: Landmark = {
  id: 'ns-square',
  layer: 'backdrop',
  placement: { lat: 1.288753, lon: 103.859333, rotY: 0, replacesOsm: ['way/1492514975'] },
  build: buildNsSquare,
};
