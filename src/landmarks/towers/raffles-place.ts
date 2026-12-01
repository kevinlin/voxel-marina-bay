import { project, unproject } from '../../geo/project';
import type { Vec2 } from '../../types';
import { outlineEdges, toLocal } from './geometry';
import { OUTLINES } from './raffles-place.outlines';
import type { FacadeFamily, Polygon, Section, TowerConfig } from './types';

type Origin = TowerConfig['origin'];

function originAt(x: number, z: number): Origin {
  const [lat, lon] = unproject(x, z);
  return { lat, lon };
}

const ways = (...ids: number[]) => ids.map((id) => `way/${id}`);
const osm = (id: number, origin: Origin) => toLocal(OUTLINES[`way/${id}`].polygons[0], origin);
const world = (outer: Vec2[], origin: Origin) => toLocal({ outer, holes: [] }, origin);

function chamfered(a: number, b: number, cut: number, angle: number): Polygon {
  const cos = Math.cos(angle * Math.PI / 180);
  const sin = Math.sin(angle * Math.PI / 180);
  const corners: Vec2[] = [
    [-a + cut, -b], [a - cut, -b], [a, -b + cut], [a, b - cut],
    [a - cut, b], [-a + cut, b], [-a, b - cut], [-a, -b + cut],
  ];
  return { outer: corners.map(([x, z]) => [x * cos - z * sin, x * sin + z * cos]), holes: [] };
}

export const FAMILIES: FacadeFamily[] = [
  { name: 'orp-silver', layer: 'orp-silver', base: 'Concrete', rgb: [198, 201, 201], tile: 12, roughness: 0.65, metalness: 0.15 },
  { name: 'orp-blue-glass', layer: 'orp-blue-glass', base: 'Glass', rgb: [66, 85, 107], tile: 12, roughness: 0.26, metalness: 0.1 },
  { name: 'uob-granite', layer: 'uob-granite', base: 'Concrete', rgb: [182, 185, 186], tile: 12, roughness: 0.72, metalness: 0.05 },
  { name: 'ocbc-window-strips', layer: 'ocbc-window-strips', base: 'Concrete', rgb: [112, 125, 133], tile: 12, roughness: 0.72, metalness: 0 },
  { name: 'capitaspring-fins', layer: 'capitaspring-fins', base: 'Glass', rgb: [51, 58, 65], tile: 12, roughness: 0.35, metalness: 0.12 },
];

const orpOne = originAt(-1074, -121);
const orpTwo = originAt(-1110, -127);
const uobOne = originAt(-1166, -209);
const uobTwo = originAt(-1058.6, -203.2);
const uobPodium = originAt(-1108, -201);
const ocbc = originAt(-1265, -185);
const capita = originAt(-1189, -33);

const uobOneBase = chamfered(16.4, 16.6, 3.7, 5);
const uobTwoFootprint = osm(1075244650, uobTwo).outer;
const uobTwoBase: Polygon = {
  outer: [0, 3, 4, 8, 9, 12, 15, 18].map((i) => uobTwoFootprint[i]),
  holes: [],
};

const podiumHall = world([
  [-1138.55, -223.9], [-1076.25, -218.5], [-1079.5, -176], [-1142.2, -181.45],
], uobPodium);

// Use the shaft wall as the end of each link so they share a seam on both voxel grids.
function hallLink(outline: Polygon, origin: Origin, edge: number): Polygon {
  const { a, b, outward: [nx, nz] } = outlineEdges(outline)[edge];
  const [x, z] = project(origin.lat, origin.lon);
  const onWall = (t: number): Vec2 => [x + a[0] + t * (b[0] - a[0]), z + a[1] + t * (b[1] - a[1])];
  const start = onWall(0.25), end = onWall(0.75);
  const intoHall = ([wx, wz]: Vec2): Vec2 => [wx + 12 * nx, wz + 12 * nz];
  return world([start, end, intoHall(end), intoHall(start)], uobPodium);
}

const ocbcWindowBands: Section[] = [
  [16, 76, 325793729, 335167802],
  [85, 136, 460431823, 460431824],
  [142, 188, 460431821, 460431822],
].flatMap(([base, top, ...facades]) =>
  facades.map((id) => ({ outline: osm(id, ocbc), base, top, facade: 'ocbc-window-strips' })),
);

const capitaShaft = osm(1157548672, capita);
// The sealed service void removes interior mass without narrowing the facade or opening the roof.
const capitaOffices: Polygon = {
  ...capitaShaft,
  holes: [capitaShaft.outer.map(([x, z]): Vec2 => [x * 0.72, z * 0.72])],
};
const capitaPodiumRing = OUTLINES['way/1157548671'].polygons[0].outer;
// Stop at the start of the narrow northern spur and keep the main podium's curved street frontage.
const capitaPodium = world([
  ...capitaPodiumRing.slice(0, 11), [-1181.65, -83.62], ...capitaPodiumRing.slice(16),
], capita);
const gardenBase = 108;
const gardenTop = 128;
const crownBase = 266;

export const TOWERS: TowerConfig[] = [
  {
    id: 'one-raffles-place-t1',
    origin: orpOne,
    // The mall outline contains both shafts and its separate low-rise part.
    osm: ways(325793773, 325793737, 171999293, 407705492),
    sections: [
      { outline: osm(325793773, orpOne), base: 0, top: 280, facade: 'orp-silver' },
      { outline: osm(325793737, orpOne), base: 0, top: 215, facade: 'orp-silver' },
      { outline: osm(407705492, orpOne), base: 0, top: 17.5, facade: 'Glass' },
    ],
    crown: { kind: 'flat' },
    logos: [{ layer: 'logo-onerafflesplace', section: 0, facing: 142, centre: 274, width: 25, aspect: 6.508 }],
  },
  {
    id: 'one-raffles-place-t2',
    origin: orpTwo,
    osm: ways(407705559, 407705505, 852006883),
    sections: [
      { outline: osm(407705505, orpTwo), base: 0, top: 179, facade: 'orp-blue-glass',
        setbacks: [{ from: 164, inset: 1 }, { from: 174, inset: 2 }] },
      { outline: osm(407705559, orpTwo), base: 0, top: 179, facade: 'orp-blue-glass' },
    ],
    crown: { kind: 'sloped', bearing: 5, rise: 30 },
  },
  {
    id: 'uob-plaza-one',
    origin: uobOne,
    // The tower outline and the individually mapped shaft, piers and crown all describe this building.
    osm: ways(335167827, 1075244649, 335167781, 335167782, 335167783, 335167784, 335167786,
      335167809, 335167814, 335167823, 335167824, 335167825, 335167826,
      1566728320, 1566728321, 1566728322, 1566728323, 1566728324, 1566728325, 1566728326,
      1566728327, 1566728328, 1566728329, 1566728330, 1566728331, 1566728332, 1566728333, 1566728334, 1566728335),
    sections: [
      { outline: uobOneBase, base: 0, top: 190, facade: 'uob-granite' },
      { outline: chamfered(15.8, 15.9, 4.4, 5), base: 190, top: 226, facade: 'uob-granite' },
      { outline: chamfered(14, 14.2, 4, 10), base: 226, top: 260, facade: 'uob-granite' },
      { outline: chamfered(13.1, 12.8, 3.8, 22), base: 260, top: 270, facade: 'uob-granite' },
    ],
    crown: { kind: 'frame', rise: 10, depth: 3 },
    logos: [
      { layer: 'logo-uob', section: 3, facing: 112, centre: 278, width: 12, aspect: 3.568 },
      { layer: 'logo-uob', section: 3, facing: 22, centre: 278, width: 12, aspect: 3.568 },
    ],
    custom: [{
      name: 'vertical glazing bays',
      build(p) {
        for (const { a, b, u: [ux, uz], outward: [nx, nz], length } of outlineEdges(uobOneBase)) {
          if (length < 12) continue;
          const [x, z] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          const corner = (along: number, depth: number): Vec2 => [x + along * ux + depth * nx, z + along * uz + depth * nz];
          p.prism([corner(-1.35, -0.9), corner(1.35, -0.9), corner(1.35, 0.65), corner(-1.35, 0.65)], 45, 178, 'Glass');
        }
      },
    }],
  },
  {
    id: 'uob-plaza-two',
    origin: uobTwo,
    osm: ways(171999282, 1075244650, 335167785, 335167790, 335167791, 335167792, 335167794,
      335167795, 335167796, 335167797, 335167798, 335167805, 335167807, 335167812, 335167813,
      335167815, 335167816, 335167817, 335167818, 335167819, 335167820, 335167821, 335167822, 1479638475),
    sections: [
      { outline: uobTwoBase, base: 0, top: 128, facade: 'uob-granite' },
      { outline: osm(1479638475, uobTwo), base: 128, top: 154, facade: 'uob-granite' },
      { outline: chamfered(10.45, 10.6, 3.9, 5), base: 154, top: 156, facade: 'uob-granite' },
    ],
    crown: { kind: 'frame', rise: 6, depth: 2.5 },
    logos: [{ layer: 'logo-uob', section: 2, facing: 95, centre: 160.5, width: 8, aspect: 3.568 }],
  },
  {
    id: 'uob-plaza-podium',
    origin: uobPodium,
    osm: ways(106193385, 335574380),
    sections: [
      { outline: podiumHall, base: 22, top: 45, facade: 'uob-granite' },
      { outline: hallLink(uobOneBase, uobOne, 2), base: 26, top: 38, facade: 'Glass' },
      { outline: hallLink(uobTwoBase, uobTwo, 4), base: 26, top: 38, facade: 'Glass' },
    ],
    crown: { kind: 'flat' },
    custom: [{
      name: 'banking hall columns',
      build(p) {
        for (const [x, z] of [[-27, -16], [27, -11], [-29, 15], [25, 20]]) {
          p.box([x - 1.75, -1, z - 1.75], [x + 1.75, 0, z + 1.75], 'Anchor');
          p.box([x - 1.75, 0, z - 1.75], [x + 1.75, 23, z + 1.75], 'Concrete');
        }
      },
    }],
  },
  {
    id: 'ocbc-centre',
    origin: ocbc,
    osm: ways(171999325, 335167787, 325793729, 335167802, 460431823, 460431824, 460431821,
      460431822, 407705487, 407705497, 407705501),
    sections: [
      { outline: osm(335167787, ocbc), base: 0, top: 197.7, facade: 'Concrete' },
      ...ocbcWindowBands,
      { outline: osm(407705497, ocbc), base: 0, top: 21, facade: 'Concrete' },
      { outline: osm(407705487, ocbc), base: 0, top: 56, facade: 'Concrete' },
      { outline: osm(407705501, ocbc), base: 0, top: 24.5, facade: 'Concrete' },
    ],
    crown: { kind: 'flat' },
    logos: [{ layer: 'logo-ocbc', section: 0, facing: 27, along: -13, centre: 194.5, width: 12, aspect: 3.701 }],
  },
  {
    id: 'capitaspring',
    origin: capita,
    osm: ways(694047464, 1157548671, 1157548672),
    sections: [
      { outline: capitaPodium, base: 0, top: 28, facade: 'Frame' },
      { outline: capitaOffices, base: 28, top: gardenBase - 1, facade: 'capitaspring-fins' },
      { outline: capitaShaft, base: gardenBase - 1, top: gardenBase, facade: 'capitaspring-fins' },
      { outline: capitaShaft, base: gardenTop, top: gardenTop + 1, facade: 'capitaspring-fins' },
      { outline: capitaOffices, base: gardenTop + 1, top: crownBase - 1, facade: 'capitaspring-fins' },
      { outline: capitaShaft, base: crownBase - 1, top: crownBase, facade: 'capitaspring-fins' },
    ],
    crown: { kind: 'frame', rise: 14, depth: 1.75 },
    logos: [{ layer: 'logo-jp-morgan', section: 4, facing: 90, centre: 243, width: 24, aspect: 4.636 }],
    custom: [{
      name: 'green oasis terraces and roof screen',
      build(p) {
        p.box([-7, gardenBase - 1, -9], [7, gardenTop + 1, 9], 'Concrete');
        for (const [y, side] of [[gardenBase, 1], [115, -1], [122, 1]]) {
          const lo = side > 0 ? 3 : -17;
          const hi = side > 0 ? 17 : -3;
          p.box([lo, y - 1, -8], [hi, y, 8], 'Concrete');
          p.box([lo + 1, y, -7], [hi - 1, y + 1.5, 7], 'Foliage');
        }
        p.box([-10, crownBase, -10], [9, crownBase + 1.5, 9], 'Foliage');
        for (const { a, b, outward: [nx, nz], length } of outlineEdges(capitaShaft)) {
          if (length < 10) continue;
          for (const t of [0.2, 0.5, 0.8]) {
            const x = a[0] + (b[0] - a[0]) * t - 0.85 * nx;
            const z = a[1] + (b[1] - a[1]) * t - 0.85 * nz;
            p.tube([x, crownBase - 0.5, z], [x, 279, z], 0.7, 'Steel');
            p.tube([x, gardenBase - 0.5, z], [x - 4 * nx, 117, z - 4 * nz], 0.8, 'Steel');
            p.tube([x - 4 * nx, 117, z - 4 * nz], [x, gardenTop + 0.5, z], 0.8, 'Steel');
          }
        }
      },
    }],
  },
];
