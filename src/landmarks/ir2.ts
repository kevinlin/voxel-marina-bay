import { LEVELS } from '../config';
import { project } from '../geo/project';
import type { Landmark, Vec2 } from '../types';
import { M, materialId } from '../voxel/materials';
import type { ColumnProfile, VoxelWriter } from '../voxel/writer';

/**
 * Marina Bay Sands IR2, tower and Skyloop at opening. Dimensions are estimates from concept art.
 * In the official aerial and Safdie 001 the shaft and upper deck span about 16% and 20% of the
 * 340 m MBS SkyPark in the image. Allowing for the different heading and perspective gives
 * a 66 m shaft and an 88 m deck. The white returns and curved faces in 013/014 suggest
 * a shaft depth about 0.4 times its span (27 m), and the deck in 014 is about half a shaft
 * span deep (34 m). The lower lens is about three quarters of the upper span and four
 * fifths of its depth (68 x 28 m). The pod in 014/017 is about a quarter of the upper span
 * (24 m across). Both upper tips project 11 m past the shaft in plan.
 *
 * Reference for Safdie's 45° is the plot's long side. In both south aerials the tower sits at
 * the far west end of the plot and presents a broad face to the Gardens, oblique to the long
 * site edges. That selects the -45° turn in the writer frame (long axis 13.5° north of east).
 * The published height is 245 m. The 55 hotel floors are 4 m each from land (+2) to the
 * lower hull (+222). The two hulls, restaurant levels and rooftop structures occupy the rest.
 */

const placement = {
  lat: 1.2808722519312261, lon: 103.85931420210048, rotY: 1.0210176124166828,
  replacesOsm: ['way/1229470019'],
};
const [px, pz] = project(placement.lat, placement.lon);
const turn = -Math.PI / 4;
const towerAt: Vec2 = [-73, 4];
const LAND = LEVELS.land;
const FLOORS = 55, FLOOR = 4;
const LOWER_HULL = LAND + FLOORS * FLOOR;
const UPPER_HULL = 235, UPPER_DECK = 241, TOP = 245;
const HALF_LENGTH = 33;

// way/1229470019 in the unchanged plot frame.
const SITE: Vec2[] = [
  [-127.8, -47.3], [-129.2, -7.7], [-127.9, 63.6], [129.1, 61.6], [133.1, 50.2], [132.5, -61.4], [49.4, -62.5],
  [49.7, -55.2], [-29.3, -56], [-30.7, -66.8], [-127.2, -69.7],
];

function rotateAndMove([x, z]: Vec2, angle: number, [ox, oz]: Vec2): Vec2 {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [ox + x * c + z * s, oz - x * s + z * c];
}
const towerOrigin = rotateAndMove(towerAt, placement.rotY, [px, pz]);
const worldTower = (p: Vec2) => rotateAndMove(p, placement.rotY + turn, towerOrigin);

function wingEdge(x: number, side: number): number {
  const t = x / HALF_LENGTH;
  return -4.5 * t + side * (4.5 + 8.5 * (1 - t * t));
}
const stations = Array.from({ length: 23 }, (_, i) => -HALF_LENGTH + i * 3);
const towerOutline: Vec2[] = [
  ...stations.map((x): Vec2 => [x, wingEdge(x, -1)]),
  ...[...stations].reverse().map((x): Vec2 => [x, wingEdge(x, 1)]),
];

interface Lens { x: number; z: number; halfLength: number; halfWidth: number; bow: number }
const upper: Lens = { x: 0, z: 0, halfLength: 44, halfWidth: 17, bow: 3.5 };
const lower: Lens = { x: -5, z: -1, halfLength: 34, halfWidth: 14, bow: 1.5 };
const pod: Lens = { x: 29, z: 4, halfLength: 12, halfWidth: 12, bow: 0 };

function lensCentre(lens: Lens, x: number): number {
  return lens.z + lens.bow * (1 - ((x - lens.x) / lens.halfLength) ** 2);
}
function lensWidth(lens: Lens, x: number): number {
  const t = Math.abs(x - lens.x);
  const body = lens.halfWidth * Math.sqrt(Math.max(0, 1 - (t / lens.halfLength) ** 2));
  if (lens !== upper) return body;
  const lobe = 12.5 * Math.sqrt(Math.max(0, 1 - ((t - 33) / 11) ** 2));
  return Math.max(body, lobe);
}
const skyStations = Array.from({ length: 2 * upper.halfLength + 1 }, (_, i) => i - upper.halfLength);
const skyloopOutline: Vec2[] = [
  ...skyStations.map((x): Vec2 => [x, lensCentre(upper, x) - lensWidth(upper, x)]),
  ...skyStations.slice(1, -1).reverse().map((x): Vec2 => [x, lensCentre(upper, x) + lensWidth(upper, x)]),
];

export const IR2 = {
  top: TOP,
  towerOutline: towerOutline.map(worldTower),
  skyloopOutline: skyloopOutline.map(worldTower),
  plot: SITE.map((p) => rotateAndMove(p, placement.rotY, [px, pz])),
};

/*
 * Arena and podium, in the plot frame (the writer's own frame: +x runs along the plot toward MBS, +z is the side that
 * faces the plot's long south-east road). Sizes come from renders 001, 010 and 012 with the same rulers as the tower.
 *
 * Roof outline: in the official aerial the dome spans about 185 px against 372 px for the 340 m SkyPark (170 m at the
 * SkyPark's scale), and 78 px for the tower's 66 m shaft (157 m). The dome stands nearer the camera, so the renders give
 * about 145-155 m across the image. The plot caps it: 170 m remain east of the tower, the podium takes about 40 m, and
 * the plot is 119-124 m deep. The roof is therefore the largest rounded rectangle that fits, 128 x 100 m (superellipse of
 * exponent 3.5, semi-axes 64 x 50 m), with its long axis along the plot.
 *
 * Roof height: in 010 the building spans about 225 px from road level to the crown; the glass runs about 130 px up to the
 * roof lip and the roof rises a further 95 px. Royal palms in the lobby (about 10 m) span 50 px, which gives 5 px/m:
 * crown 45 m, lip 26 m, rise 19 m. The model uses a crown 44 m above land, a lip at 23 m (the glass wall rises under it to
 * the soffit) and a rise of 21 m. In the aerial the dome's 103 px height, less the depth of its roof, agrees within 5 m.
 * The lobby faces the long road on the plot's +z side, with the tower behind it as in 010.
 *
 * Seating: 15,000 seats at 0.5 m x 0.75 m each need about 5,600 m2 of tread. The raked bowl runs from a 17 x 13 m court
 * edge to the wall (to 0.8 of the wall radius in front, where the lobby takes the rest), at 0.62 rise over run.
 *
 * Podium (012): four stepped planted terraces hug the tower's curved flank, 12 m wide each and stepping down by 6 m
 * (24, 18, 12 and 6 m above land) away from the wing. The highest carries the pool deck with palms; the others are lawns
 * and hedges with paths and trees. A covered walkway at the level of the lowest terrace runs east along the lobby front
 * to a stair core, 3-7 m inside the plot's south-east edge.
 */
const SUPER = 3.5;
const superRadius = (dx: number, dz: number, a: number, b: number): number =>
  (Math.abs(dx / a) ** SUPER + Math.abs(dz / b) ** SUPER) ** (1 / SUPER);

const ARENA = {
  x: 62, z: 3,
  roofA: 64, roofB: 50,
  wallA: 57, wallB: 43,
  lip: LAND + 23, crown: LAND + 44,
  court: 0.3, slope: 0.62, aisles: 24, piers: 40,
};
const ARENA_RISE = ARENA.crown - ARENA.lip;
const ARENA_RIB = 3;

const PODIUM = { x0: -72, x1: -5, z0: -52, z1: 55.5, near: 3, band: 12, tops: [24, 18, 12, 6] };
const WALKWAY = { x0: -8, x1: 124, z0: 55, z1: 59 };

const cosPlot = Math.cos(placement.rotY), sinPlot = Math.sin(placement.rotY);
// One grid cell step along each world axis, as a plot-frame offset.
const CELL_STEPS: Vec2[] = [[0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]].map(
  ([dx, dz]): Vec2 => [dx * cosPlot - dz * sinPlot, dx * sinPlot + dz * cosPlot]);

export const IR2_ARENA = {
  outline: Array.from({ length: 72 }, (_, i): Vec2 => {
    const t = (i / 72) * 2 * Math.PI;
    const c = Math.cos(t), s = Math.sin(t);
    return rotateAndMove([
      ARENA.x + ARENA.roofA * Math.sign(c) * Math.abs(c) ** (2 / SUPER),
      ARENA.z + ARENA.roofB * Math.sign(s) * Math.abs(s) ** (2 / SUPER),
    ], placement.rotY, [px, pz]);
  }),
  roofTop: ARENA.crown,
  lobbyFacing: [sinPlot, cosPlot] as Vec2,
};

const towerPlot = towerOutline.map((p) => rotateAndMove(p, turn, towerAt));

export const IR2_PODIUM = {
  outline: ([[PODIUM.x0, PODIUM.z0], [PODIUM.x1, PODIUM.z0], [PODIUM.x1, PODIUM.z1], [PODIUM.x0, PODIUM.z1]] as Vec2[])
    .map((p) => rotateAndMove(p, placement.rotY, [px, pz])),
  tops: PODIUM.tops.map((t) => LAND + t),
};

const WING = materialId('Ir2Wing');
const SPINE = materialId('Ir2Spine');
const HULL = materialId('Ir2Hull');
const LOWER_SKIN = materialId('Ir2HullLower');
const GLASS = materialId('Ir2Glass');
const POOL = materialId('Ir2Pool');

function buildTower(w: VoxelWriter): void {
  // Every profile is shared by all columns of the same facade or interior type.
  const profiles = new Map<string, ColumnProfile>();
  const sample = (x: number, z: number, ys: readonly number[]): ColumnProfile | undefined => {
    const station = Math.floor((x + HALF_LENGTH) / 3);
    const x0 = stations[station], x1 = stations[station + 1];
    const t = (x - x0) / 3;
    const lo = (1 - t) * wingEdge(x0, -1) + t * wingEdge(x1, -1);
    const hi = (1 - t) * wingEdge(x0, 1) + t * wingEdge(x1, 1);
    if (z < lo || z >= hi) return;
    const edge = Math.min(z - lo, hi - z);
    const end = HALF_LENGTH - Math.abs(x);
    const slot = end < 9 && (z > (lo + hi) / 2) === (x > 0);
    const recess = slot ? 2 : 0.85;
    const spine = end < 1.5;
    const skin = spine ? SPINE : edge >= recess && edge < recess + 0.85 ? WING : M.Air;
    const band = spine ? SPINE : edge < recess + 0.85 ? M.White : M.Concrete;
    const plant = !spine && edge >= 0.35 && edge < recess && (slot || Math.abs(x % 7) < 2.5);
    const key = `${skin}/${band}/${plant}`;
    const cached = profiles.get(key);
    if (cached) return cached;
    const profile: { layer: number; material: number }[] = [];
    for (let i = 0; i < ys.length; i++) {
      const y = ys[i];
      const floor = (y - LAND) % FLOOR;
      const material = y < LAND ? M.Anchor : floor < 0.5 ? band : floor < 1 && plant ? M.Foliage : skin;
      if (material) profile.push(cellOf(i, material));
    }
    profiles.set(key, profile);
    return profile;
  };
  w.fillColumns([-HALF_LENGTH, LAND - 0.5, -13], [0, LOWER_HULL, 14], sample);
  w.fillColumns([0, LAND - 0.5, -14], [HALF_LENGTH, LOWER_HULL, 13], sample);

  // Twin lift cores, with their main shear walls within reach of either facade.
  for (const x of [-13, 13]) {
    for (const z of [-4, 3]) w.box([x - 3, LAND, z], [x + 3, LOWER_HULL, z + 1], M.Concrete);
    for (const edge of [x - 3, x + 2]) w.box([edge, LAND, -3], [edge + 1, LOWER_HULL, 3], M.Concrete);
  }
  for (const x of [-26, -19, -6, 6, 19, 26]) for (const side of [-1, 1]) {
    const z = wingEdge(x, side) - side * 3.5;
    w.box([x - 0.75, LAND, z - 0.75], [x + 0.75, LOWER_HULL, z + 0.75], M.Concrete);
  }
}

function hull(w: VoxelWriter, lens: Lens, bottom: number, deck: number, skin: number): void {
  const { x, z, halfLength, halfWidth, bow } = lens;
  w.fill([x - halfLength, bottom, z - halfWidth], [x + halfLength, deck, z + halfWidth + bow], ([u, y, v]) => {
    const taper = Math.max(0, (deck - 1 - y) * 0.65);
    if (Math.abs(u - x) >= halfLength - taper) return M.Air;
    const half = lensWidth(lens, u) - taper;
    const off = Math.abs(v - lensCentre(lens, u));
    if (off >= half) return M.Air;
    if (y >= deck - 0.5) return M.Paving;
    // Close the narrow lobe ends where the curved shell changes width fastest.
    if (y < bottom + 0.5 || Math.abs(u - x) > halfLength - 5 || off >= half - 1.25) return skin;
    if (off < 0.75 || Math.abs((u - x) % 6) < 0.75) return M.Steel;
    return M.Air;
  });
}

function buildSkyloop(w: VoxelWriter): void {
  hull(w, lower, LOWER_HULL, 227, LOWER_SKIN);
  hull(w, pod, LOWER_HULL, 227, LOWER_SKIN);
  hull(w, upper, UPPER_HULL, UPPER_DECK, HULL);

  // Public restaurant floors and the round terrace under the cantilever.
  const dining: Vec2[] = [[-27, -6], [-23, -9], [9, -9], [17, -4], [17, 5], [10, 10], [-24, 9], [-27, 5]];
  w.prism(dining, 227, 236, GLASS, { shell: 1 });
  for (const y of [230.5, 234.5]) w.prism(dining, y, y + 0.5, M.White);
  w.cylinder([pod.x, 227, pod.z], 8.5, 3, GLASS, { shell: 1 });
  w.cylinder([pod.x, 230, pod.z], 9, 0.5, M.White);
  for (const z of [-5, 6]) {
    for (const x of [-20, 7]) w.box([x - 1, 226.5, z - 1], [x + 1, 236, z + 1], SPINE);
    w.tube([22, 226.5, z], [31, 237, z + 1], 1.35, SPINE);
  }

  // The water follows the convex edge of the upper deck.
  w.fill([-36, UPPER_DECK - 0.5, -17], [35, UPPER_DECK + 0.5, 3], ([x, y, z]) => {
    const inward = z - (lensCentre(upper, x) - lensWidth(upper, x));
    if (inward < 1 || inward >= 5.5) return M.Air;
    if (y < UPPER_DECK) return POOL;
    return inward < 1.5 || inward >= 5 ? M.White : M.Air;
  });
  for (const x of [-28, -18, -8, 2, 12]) {
    const z = lensCentre(upper, x) + 3;
    w.box([x - 3, UPPER_DECK, z + 1], [x + 3, TOP - 0.5, z + 1.75], GLASS);
    for (const u of [x - 2.25, x + 2.25]) w.box([u - 0.4, UPPER_DECK, z - 2.5], [u + 0.4, TOP, z - 1.7], SPINE);
    w.box([x - 3.25, TOP - 0.5, z - 3], [x + 3.25, TOP, z + 2], M.White);

    const palm = z + 4.5;
    w.box([x - 0.35, UPPER_DECK, palm - 0.35], [x + 0.35, 243.75, palm + 0.35], M.Trunk);
    for (let i = 0; i < 5; i++) {
      const angle = i * (2 * Math.PI / 5);
      w.tube([x, 243.75, palm], [x + 1.8 * Math.cos(angle), 243.25, palm + 1.8 * Math.sin(angle)], 0.5, M.Foliage);
    }
  }
  w.cylinder([28, UPPER_DECK, 3], 7, TOP - UPPER_DECK - 0.5, GLASS, { shell: 1 });
  w.cylinder([28, TOP - 0.5, 3], 7.5, 0.5, M.White);
}

// Column profiles share their cell objects: the arena alone is a quarter of a million cells.
const cellPool: { layer: number; material: number }[][] = [];
function cellOf(layer: number, material: number): { layer: number; material: number } {
  const row = cellPool[material] ??= [];
  return row[layer] ??= { layer, material };
}

const ARENA_ROOF = materialId('Ir2ArenaRoof');
const ARENA_WALL = materialId('Ir2ArenaWall');

const roofBase = (x: number, z: number): number => {
  const s = superRadius(x - ARENA.x, z - ARENA.z, ARENA.roofA, ARENA.roofB);
  return s > 1 ? NaN : ARENA.lip + ARENA_RISE * (1 - s ** 2.6) ** 0.55;
};
// The underside follows the lowest of the neighbouring cells, so a steep shell stays one connected sheet.
function roofUnderside(x: number, z: number): number {
  let low = roofBase(x, z);
  for (const [dx, dz] of CELL_STEPS) {
    const other = roofBase(x + dx, z + dz);
    if (other < low) low = other;
  }
  return low - 0.5;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
// Outer limit of the raked bowl: the lobby takes the front, so the bowl stops short there.
const bowlLimit = (dz: number) => 0.98 - 0.18 * clamp01((dz / ARENA.wallB - 0.1) / 0.5);
const rakeHeight = (s: number) => LAND + 1.5 + ARENA.slope * (s - ARENA.court) * 0.5 * (ARENA.wallA + ARENA.wallB);
function rakeTop(x: number, z: number): number {
  const dx = x - ARENA.x, dz = z - ARENA.z;
  const s = superRadius(dx, dz, ARENA.wallA, ARENA.wallB);
  return s >= ARENA.court && s <= bowlLimit(dz) ? rakeHeight(s) : NaN;
}

const LOBBY_CORES: Vec2[] = [[ARENA.x - 40, ARENA.z + 27], [ARENA.x + 40, ARENA.z + 27]];
const wrap = (v: number, period: number) => ((v % period) + period) % period;

function arenaColumn(x: number, z: number, ys: readonly number[]): ColumnProfile | undefined {
  const dx = x - ARENA.x, dz = z - ARENA.z;
  if (superRadius(dx, dz, ARENA.roofA, ARENA.roofB) > 1) return;
  const wallS = superRadius(dx, dz, ARENA.wallA, ARENA.wallB);
  const inside = wallS <= 1;
  const ring = inside && superRadius(dx, dz, ARENA.wallA - 0.8, ARENA.wallB - 0.8) > 1;
  const front = dz / ARENA.wallB;
  const glazed = front >= 0.2;
  const limit = bowlLimit(dz);
  // Metres from the nearest of `count` radial lines through the court (aisles, piers).
  const radial = (count: number) => {
    const phase = wrap((Math.atan2(front, dx / ARENA.wallA) / (2 * Math.PI) + 1) * count, 1);
    return Math.min(phase, 1 - phase) * wallS * 336 / count;
  };

  const roofLow = roofUnderside(x, z);
  const roofHigh = roofBase(x, z) + (wrap(dx, ARENA_RIB) < 0.75 ? 0.5 : 0);

  const inBowl = inside && wallS >= ARENA.court && wallS <= limit;
  let seatTop = NaN, seatLow = NaN;
  if (inBowl) {
    seatTop = rakeHeight(wallS);
    seatLow = seatTop;
    for (const [sx, sz] of CELL_STEPS) {
      const other = rakeTop(x + sx, z + sz);
      if (other < seatLow) seatLow = other;
    }
    seatLow -= 0.5;
  }
  const aisleGap = inBowl ? radial(ARENA.aisles) : Infinity;
  const beam = aisleGap < 0.4;
  const aisle = aisleGap < 0.5;
  const closed = limit < 0.93 && inside && wallS > limit && wallS <= limit + 0.02;
  const closureTop = rakeHeight(limit) + 1;
  const lobby = glazed && inside && !ring && wallS > limit + 0.02;
  const pier = lobby && wrap(x, 10) < 1.5 && wrap(z, 10) < 1.5;
  const pillar = ring && radial(ARENA.piers) < 0.5;
  const coreAt = lobby || inBowl ? LOBBY_CORES.find(([cx, cz]) => Math.abs(x - cx) <= 3 && Math.abs(z - cz) <= 3) : undefined;
  const core = coreAt !== undefined;
  const wall = coreAt !== undefined && (Math.abs(x - coreAt[0]) > 2 || Math.abs(z - coreAt[1]) > 2);
  const mullion = ring && glazed && wrap(Math.abs(front) > Math.abs(dx / ARENA.wallA) ? x : z, 4) < 0.5;
  const footed = ring || beam || closed || pier || core;

  const profile: { layer: number; material: number }[] = [];
  for (let i = 0; i < ys.length; i++) {
    const y = ys[i], h = y - LAND, storey = wrap(h, 6) < 0.5;
    let material = 0;
    if (y < LAND) {
      if (footed) material = M.Anchor;
    } else if (y >= roofLow) {
      if (y < roofHigh) material = ARENA_ROOF;
    } else if (core) {
      material = wall || storey ? M.Concrete : 0;
    } else if (ring) {
      if (pillar || (glazed && storey)) material = SPINE;
      else if (!glazed) material = ARENA_WALL;
      else material = mullion ? M.Frame : GLASS;
    } else if (closed) {
      if (y < closureTop) material = SPINE;
    } else if (inBowl) {
      if (y >= seatLow && y < seatTop) material = y >= seatTop - 0.5 && !aisle ? M.Frame : M.Concrete;
      else if (beam && y < seatLow) material = M.Concrete;
    } else if (lobby) {
      if (pier) material = SPINE;
      else if (storey && h < 20) material = h < 1 ? M.Paving : M.Concrete;
    }
    if (material) profile.push(cellOf(i, material));
  }
  return profile;
}

// Podium: signed distance to the tower footprint decides the terrace.
function polygonDistance(ring: Vec2[], x: number, z: number): number {
  let best = Infinity, inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j], [bx, bz] = ring[i];
    if (az > z !== bz > z && x < ((ax - bx) * (z - bz)) / (az - bz) + bx) inside = !inside;
    const ex = bx - ax, ez = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez)));
    best = Math.min(best, Math.hypot(x - ax - t * ex, z - az - t * ez));
  }
  return inside ? -best : best;
}

// Lift and stair cores through the podium floors (the shaft is hollow, the walls are 1 m thick).
const PODIUM_CORES: Vec2[] = [[-52, -34], [-24, 30]];

type Cover = 'lawn' | 'hedge' | 'path' | 'pool' | 'rim';
interface Terrace { top: number; edge: number; cover: Cover }
const podiumLimit = PODIUM.near + PODIUM.band * PODIUM.tops.length;
// The tower's long axis in the plot frame (unit vector): wing ends run from (-96, -19) to (-45, 18).
const AXIS: Vec2 = [0.8, 0.6];

function terraceAt(x: number, z: number): Terrace | undefined {
  if (x < PODIUM.x0 || x >= PODIUM.x1 || z < PODIUM.z0 || z >= PODIUM.z1) return;
  const d = polygonDistance(towerPlot, x, z);
  if (d < PODIUM.near || d >= podiumLimit) return;
  const band = Math.floor((d - PODIUM.near) / PODIUM.band);
  const edge = d - PODIUM.near - band * PODIUM.band;
  const along = wrap(x * AXIS[0] + z * AXIS[1], 18);
  let cover: Cover = edge < 1.5 ? 'hedge' : edge < 3 || along < 2 ? 'path' : 'lawn';
  if (band === 0 && edge >= 4 && edge < 8.5 && along >= 2 && along < 14) {
    cover = edge < 4.5 || edge >= 8 ? 'rim' : 'pool';
  }
  return { top: PODIUM.tops[band], edge, cover };
}

function podiumColumn(x: number, z: number, ys: readonly number[]): ColumnProfile | undefined {
  const here = terraceAt(x, z);
  if (!here) return;
  const { top, cover } = here;
  // Skin where a neighbour is lower (or outside): glass storeys between slab edges and piers.
  let lowest = top;
  const nearEdge = here.edge < 0.75 || here.edge > PODIUM.band - 0.75
    || x - PODIUM.x0 < 0.75 || PODIUM.x1 - x < 0.75 || z - PODIUM.z0 < 0.75 || PODIUM.z1 - z < 0.75;
  if (nearEdge) {
    for (const [sx, sz] of [[0.75, 0], [-0.75, 0], [0, 0.75], [0, -0.75]]) {
      const other = terraceAt(x + sx, z + sz);
      lowest = Math.min(lowest, other ? other.top : 0);
    }
  }
  const skinned = lowest < top;
  const u = x * AXIS[0] + z * AXIS[1], v = -x * AXIS[1] + z * AXIS[0];
  const post = wrap(u, 9) < 1 || wrap(v, 9) < 1;
  const column = wrap(x, 9) < 1.5 && wrap(z, 9) < 1.5;
  const core = PODIUM_CORES.some(([cx, cz]) => Math.abs(x - cx) <= 3 && Math.abs(z - cz) <= 3);
  const shaft = PODIUM_CORES.some(([cx, cz]) => Math.abs(x - cx) <= 2 && Math.abs(z - cz) <= 2);

  const profile: { layer: number; material: number }[] = [];
  for (let i = 0; i < ys.length; i++) {
    const y = ys[i], h = y - LAND, storey = wrap(h, 6) < 0.5;
    let material = 0;
    if (y < LAND) {
      if (skinned || column || core) material = M.Anchor;
    } else if (h >= top + 0.5) {
      if (skinned && h < top + 1.5) material = SPINE;
    } else if (h >= top) {
      material = skinned ? SPINE : cover === 'lawn' || cover === 'hedge' ? M.Foliage : cover === 'pool' ? 0 : M.Paving;
    } else if (h >= top - 0.5) {
      material = cover === 'pool' ? POOL : cover === 'path' || cover === 'rim' ? M.Paving : M.Soil;
      if (skinned) material = SPINE;
    } else if (h >= top - 1) {
      material = M.Concrete;
    } else if (core) {
      material = shaft && !storey ? 0 : M.Concrete;
    } else if (skinned) {
      if (h >= lowest) material = storey ? M.Concrete : post ? SPINE : GLASS;
      else if (storey) material = M.Concrete;
    } else if (storey || column) {
      material = M.Concrete;
    }
    if (material) profile.push(cellOf(i, material));
  }
  return profile;
}

function plantPodium(w: VoxelWriter): void {
  for (let i = Math.ceil(PODIUM.x0 / 9); i * 9 < PODIUM.x1; i++) {
    for (let j = Math.ceil(PODIUM.z0 / 9); j * 9 < PODIUM.z1; j++) {
      const x = i * 9 + 4.5, z = j * 9 + 4.5;
      const here = terraceAt(x, z);
      if (!here || here.cover !== 'lawn' || here.edge < 4 || here.edge > 10 || (i * 7 + j * 13) % 3 === 0) continue;
      const base = LAND + here.top + 0.5;
      if (here.top === PODIUM.tops[0]) {
        w.tube([x, base, z], [x, base + 6.5, z], 0.4, M.Trunk);
        for (let k = 0; k < 6; k++) {
          const a = k * (Math.PI / 3);
          w.tube([x, base + 7, z], [x + 2.4 * Math.cos(a), base + 6.3, z + 2.4 * Math.sin(a)], 0.5, M.Foliage);
        }
      } else {
        w.tube([x, base, z], [x, base + 3, z], 0.4, M.Trunk);
        w.sphere([x, base + 4.5, z], 2.2, M.Foliage);
      }
    }
  }
}

function walkwayColumn(x: number, z: number, ys: readonly number[]): ColumnProfile | undefined {
  const { x0, x1, z0, z1 } = WALKWAY;
  const edge = z - z0 < 0.5 || z1 - z <= 0.5;
  const post = wrap(x - x0, 12) < 1 && (z - z0 < 1 || z1 - z <= 1);
  const stair = x1 - x <= 6 && z0 - 1.5 < z;
  const profile: { layer: number; material: number }[] = [];
  for (let i = 0; i < ys.length; i++) {
    const y = ys[i], h = y - LAND;
    let material = 0;
    if (y < LAND) {
      if (post || stair) material = M.Anchor;
    } else if (stair) {
      const shell = x1 - x <= 1 || x1 - x > 5 || z - z0 < 1.5 || z1 - z <= 1;
      if (h < 11) material = shell ? M.Concrete : wrap(h, 6) < 0.5 ? M.Concrete : 0;
    } else if (h < 5) {
      if (post) material = SPINE;
    } else if (h < 6) {
      material = M.Concrete;
    } else if (h < 6.5) {
      material = M.Paving;
    } else if (h < 10) {
      material = post ? SPINE : edge ? GLASS : 0;
    } else if (h < 11) {
      material = M.White;
    }
    if (material) profile.push(cellOf(i, material));
  }
  return profile;
}

function buildArena(w: VoxelWriter): void {
  const { x, z, roofA, roofB, crown } = ARENA;
  w.fillColumns([x - roofA - 1, LAND - 0.5, z - roofB - 1], [x + roofA + 1, crown + 1, z + roofB + 1], arenaColumn);
  // Royal palms stand in the lobby, as in render 010.
  for (let k = -3; k <= 3; k++) {
    const px = x + k * 7;
    const pz = z + ARENA.wallB * Math.max(0, 0.86 ** SUPER - Math.abs(k * 7 / ARENA.wallA) ** SUPER) ** (1 / SUPER);
    w.tube([px, LAND + 0.5, pz], [px, LAND + 9.5, pz], 0.35, M.Trunk);
    for (let i = 0; i < 6; i++) {
      const a = i * (Math.PI / 3);
      w.tube([px, LAND + 10, pz], [px + 2.4 * Math.cos(a), LAND + 9.3, pz + 2.4 * Math.sin(a)], 0.5, M.Foliage);
    }
  }
}

function buildPodium(w: VoxelWriter): void {
  const { x0, x1, z0, z1, tops } = PODIUM;
  w.fillColumns([x0, LAND - 0.5, z0], [x1, LAND + tops[0] + 2, z1], podiumColumn);
  plantPodium(w);
  const { x0: wx0, x1: wx1, z0: wz0, z1: wz1 } = WALKWAY;
  w.fillColumns([wx0, LAND - 0.5, wz0], [wx1, LAND + 11.5, wz1], walkwayColumn);
}

export const ir2: Landmark = {
  id: 'ir2',
  layer: 'zone',
  placement,
  build(writer) {
    const w = writer.at([towerAt[0], 0, towerAt[1]], turn);
    buildTower(w);
    buildSkyloop(w);
    buildArena(writer);
    buildPodium(writer);
  },
};
