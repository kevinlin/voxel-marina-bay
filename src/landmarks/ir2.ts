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
      if (material) profile.push({ layer: i, material });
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

export const ir2: Landmark = {
  id: 'ir2',
  layer: 'zone',
  placement,
  build(writer) {
    const w = writer.at([towerAt[0], 0, towerAt[1]], turn);
    buildTower(w);
    buildSkyloop(w);
  },
};
