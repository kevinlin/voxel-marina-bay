import type { Vec2 } from '../../types';
import { OUTLINES } from './collyer-quay.outlines';
import { toLocal } from './geometry';
import type { FacadeFamily, PartWriter, Polygon, TowerConfig } from './types';

type Origin = TowerConfig['origin'];

/** The i-th polygon of an OSM element, in the tower's local metres. */
const outline = (osm: string, origin: Origin, i = 0): Polygon => toLocal(OUTLINES[osm].polygons[i], origin);
/** A hand-simplified outline given in world metres (always inside the OSM union it replaces). */
const world = (outer: Vec2[], origin: Origin): Polygon => toLocal({ outer, holes: [] }, origin);

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const unit = ([x, z]: Vec2): Vec2 => [x / Math.hypot(x, z), z / Math.hypot(x, z)];

const inRing = (ring: Vec2[], x: number, z: number): boolean => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};

/** Square columns evenly spaced along a->b, set `inset` metres toward the inside of `ring`. */
function columns(
  p: PartWriter, a: Vec2, b: Vec2, ring: Vec2[], count: number, size: number, y0: number, y1: number, inset: number, material: string,
): void {
  const [dx, dz] = unit(sub(b, a));
  let nx = -dz, nz = dx;
  const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
  if (!inRing(ring, mx + nx * 0.5, mz + nz * 0.5)) { nx = -nx; nz = -nz; }
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    const x = a[0] + (b[0] - a[0]) * t + nx * inset, z = a[1] + (b[1] - a[1]) * t + nz * inset;
    p.box([x - size / 2, y0, z - size / 2], [x + size / 2, y1, z + size / 2], material);
  }
}

const centroid = (ring: Vec2[]): Vec2 => [
  ring.reduce((s, q) => s + q[0], 0) / ring.length, ring.reduce((s, q) => s + q[1], 0) / ring.length,
];

export const FAMILIES: FacadeFamily[] = [
  // Near-black glass; the slab edges read as pale bands.
  { name: 'oue-dark-glass', base: 'Glass', layer: 'oue-dark-glass', rgb: [47, 62, 75], tile: 12, roughness: 0.12, metalness: 0.1 },
  { name: 'ofc-aqua-glass', base: 'Glass', layer: 'ofc-aqua-glass', rgb: [156, 203, 208], tile: 12, roughness: 0.15, metalness: 0.1 },
  { name: '16cq-white-grid', base: 'Glass', layer: '16cq-white-grid', rgb: [141, 164, 175], tile: 12, roughness: 0.3, metalness: 0.05 },
  { name: 'maybank-stripes', base: 'Glass', layer: 'maybank-stripes', rgb: [61, 105, 139], tile: 12, roughness: 0.2, metalness: 0.1 },
  // Clifford Pier's red tiled roof.
  { name: 'pier-red-roof', base: 'Stone', layer: 'pier-red-roof', rgb: [182, 86, 53], tile: 6, roughness: 0.75, metalness: 0 },
];

// ---------------------------------------------------------------- OUE Bayfront, OUE Link
const oueBayfrontWay = 'way/679032154';
const oueLinkWay = 'way/407951337';
const oueBayfrontOrigin = { lat: 1.2829559, lon: 103.8528527 };
const oueBlock = outline(oueBayfrontWay, oueBayfrontOrigin);
const oueLink = outline(oueLinkWay, oueBayfrontOrigin);
// The bay face runs from the block's second vertex to its third; its outward normal faces 93 degrees.
const [oueFaceA, oueFaceB] = [oueBlock.outer[1], oueBlock.outer[2]];
const oueFaceDir = unit(sub(oueFaceB, oueFaceA));
const oueIn: Vec2 = [-oueFaceDir[1], oueFaceDir[0]];

const oueBayfront: TowerConfig = {
  id: 'oue-bayfront',
  osm: [oueBayfrontWay, oueLinkWay],
  origin: oueBayfrontOrigin,
  sections: [
    // The block lifts 5 m on slender columns (custom 'pilotis'); the open top storey is the crown.
    { outline: oueBlock, base: 5, top: 94, facade: 'oue-dark-glass' },
    // OUE Link: a covered bridge over Collyer Quay, carried by its own columns at both ends.
    { outline: oueLink, base: 10, top: 15, facade: 'Glass' },
  ],
  crown: { kind: 'frame', rise: 6, depth: 2, section: 0 },
  logos: [{ layer: 'logo-oue', section: 0, facing: 93, along: -14, centre: 97, width: 12, aspect: 2.221 }],
  custom: [
    {
      name: 'pilotis',
      build(p) {
        const ring = oueBlock.outer;
        const middle = centroid(ring);
        ring.forEach((a, i) => {
          const b = ring[(i + 1) % ring.length];
          const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (length > 6) columns(p, a, b, ring, Math.max(1, Math.round(length / 9)), 2, 0, 5, 2.5, 'Concrete');
        });
        // The lift and stair core, seen through the glazed lobby.
        p.box([middle[0] - 5, 0, middle[1] - 5], [middle[0] + 5, 5, middle[1] + 5], 'Concrete');
      },
    },
    {
      name: 'loggia',
      build(p) {
        const ring = oueBlock.outer;
        // Slim posts under the loggia roof beam, and a solid fascia band on the bay face that carries the sign.
        ring.forEach((a, i) => {
          const b = ring[(i + 1) % ring.length];
          const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (length > 12) columns(p, a, b, ring, Math.round(length / 10), 1, 93, 98, 1.5, 'White');
        });
        const back: Vec2[] = [[oueFaceA[0] + oueIn[0] * 1.6, oueFaceA[1] + oueIn[1] * 1.6], [oueFaceB[0] + oueIn[0] * 1.6, oueFaceB[1] + oueIn[1] * 1.6]];
        p.prism([oueFaceA, oueFaceB, back[1], back[0]], 94, 100, 'Frame');
      },
    },
    {
      name: 'link columns',
      build(p) {
        const o = oueLink.outer;
        // West end: o[8] -> o[1]; east end: o[2] -> o[5].
        columns(p, o[8], o[1], o, 3, 2, 0, 10, 1.8, 'Concrete');
        columns(p, o[2], o[5], o, 3, 2, 0, 10, 1.8, 'Concrete');
      },
    },
  ],
};

// ---------------------------------------------------------------- OUE Tower
const oueTowerOrigin = { lat: 1.2834796, lon: 103.8530378 };
const oueTower: TowerConfig = {
  id: 'oue-tower',
  osm: ['way/986973996', 'way/172915339', 'way/407926380'],
  origin: oueTowerOrigin,
  sections: [
    // The shaft (OSM way/407926380) is a solid white core carrying the drum.
    { outline: outline('way/407926380', oueTowerOrigin), base: 0, top: 21, facade: 'White', solid: true },
    // The drum (outline way/986973996, 16 m radius): the old revolving restaurant.
    { outline: outline('way/986973996', oueTowerOrigin), base: 21, top: 28, facade: 'Glass' },
  ],
  crown: { kind: 'flat' },
  custom: [{
    name: 'rim',
    build(p) {
      p.cylinder([0, 27, 0], 16.6, 1.4, 'White', { shell: 1 });
    },
  }],
};

// ---------------------------------------------------------------- Ocean Financial Centre
const ofcOrigin = { lat: 1.2830916, lon: 103.8520171 };
// The curved bay face as three long facets (chords of the OSM arc, so inside it), so the logo sits on one flat wall.
const ofcBullet = world([
  [-963.3, 36.5], [-932.6, 32.1], [-927.8, 40.3], [-941.2, 57.8], [-962.5, 74.6], [-984, 85.7], [-986.1, 81.7], [-1000.9, 53.5],
], ofcOrigin);
const ofcWedge = world([
  [-966.8, 30.5], [-963.3, 36.5], [-1000.9, 53.5], [-986.1, 81.7], [-994, 85.7], [-1011.3, 53.7],
], ofcOrigin);
const ofc: TowerConfig = {
  id: 'ocean-financial-centre',
  osm: ['way/172915346', 'way/46595387', 'way/1566589608', 'way/1566589605', 'way/1566589606', 'way/1566589607'],
  origin: ofcOrigin,
  sections: [
    // The low colonnaded podium on the Collyer Quay side.
    { outline: outline('way/1566589605', ofcOrigin), base: 0, top: 15, facade: 'Stone' },
    // The 195 m flank behind the bullet, stepping back in narrow slices.
    { outline: ofcWedge, base: 0, top: 195, facade: 'ofc-aqua-glass', setbacks: [{ from: 150, inset: 1.5 }, { from: 175, inset: 3 }] },
    // The 245 m bullet. The last four 5 m bands each lose a metre of outline, then the roof slopes to the tip.
    {
      outline: ofcBullet, base: 0, top: 240, facade: 'ofc-aqua-glass',
      setbacks: [{ from: 225, inset: 1 }, { from: 230, inset: 2 }, { from: 235, inset: 3 }],
    },
  ],
  crown: { kind: 'sloped', bearing: 142, rise: 5 },
  logos: [{ layer: 'logo-keppel', section: 2, facing: 142, centre: 212, width: 9, aspect: 2.988 }],
};

// ---------------------------------------------------------------- Fullerton Bay Hotel
const fbhOrigin = { lat: 1.2832273, lon: 103.8535446 };
const fullertonBayHotel: TowerConfig = {
  id: 'fullerton-bay-hotel',
  osm: ['relation/13262095', 'way/184297025', 'way/406900561', 'way/986973997'],
  origin: fbhOrigin,
  sections: [
    // The six-storey glass-and-steel block with its rooftop bar terrace.
    { outline: outline('way/406900561', fbhOrigin), base: 0, top: 25, facade: 'Glass' },
    { outline: outline('way/986973997', fbhOrigin), base: 0, top: 4, facade: 'White' },
  ],
  crown: { kind: 'garden', rise: 2, section: 0 },
};

// ---------------------------------------------------------------- Clifford Pier
const pierOrigin = { lat: 1.2839507, lon: 103.8535446 };
const pierHall = outline('way/407926383', pierOrigin);
const pier: TowerConfig = {
  id: 'clifford-pier',
  osm: ['relation/13262097', 'way/99348745', 'way/986973999', 'way/407926383'],
  origin: pierOrigin,
  sections: [
    // The pier platform, with its annex and landing.
    { outline: outline('way/99348745', pierOrigin), base: 0, top: 4, facade: 'White' },
    // The 1933 hall: white walls under a red tiled gable.
    { outline: pierHall, base: 0, top: 7, facade: 'White' },
    // Draws nothing: gives the red-tile roof its texture rows (the roof planes below use `pier-red-roof@0`).
    { outline: { outer: [[0, 0], [1, 0], [1, 1], [0, 1]], holes: [] }, base: 0, top: 0, facade: 'pier-red-roof' },
  ],
  crown: { kind: 'flat', section: 1 },
  custom: [{
    name: 'gable roof',
    build(p) {
      const [a, b, c] = pierHall.outer;
      const long = unit(sub(b, a));
      const mid = centroid(pierHall.outer);
      const halfWidth = Math.hypot(c[0] - b[0], c[1] - b[1]) / 2;
      const halfLength = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
      const rise = 5;
      p.fill([mid[0] - halfLength - 2, 7, mid[1] - halfLength - 2], [mid[0] + halfLength + 2, 7 + rise, mid[1] + halfLength + 2], ([x, y, z]) => {
        const along = (x - mid[0]) * long[0] + (z - mid[1]) * long[1];
        const across = Math.abs(-(x - mid[0]) * long[1] + (z - mid[1]) * long[0]);
        if (Math.abs(along) > halfLength || across > halfWidth) return 0;
        if (y - 7 >= rise * (1 - across / halfWidth)) return 0;
        // White gable ends, red tiles between.
        return Math.abs(along) > halfLength - 1 ? 'White' : 'pier-red-roof@0';
      });
    },
  }],
};

// ---------------------------------------------------------------- Customs House
const customsOrigin = { lat: 1.2825309, lon: 103.8534458 };
const customs: TowerConfig = {
  id: 'customs-house',
  osm: ['way/395113920', 'way/406900756', 'way/406900754', 'way/986973998'],
  origin: customsOrigin,
  sections: [
    // The white two-storey block with its green roof edge.
    {
      outline: world([[-833.7, 122.3], [-837, 122.2], [-836.1, 105.7], [-833.4, 105.8], [-805, 107.25], [-805, 126.7], [-833.9, 125.2]], customsOrigin),
      base: 0, top: 9, facade: 'White',
    },
    // The glazed pavilion with a flat white roof.
    {
      outline: world([[-805, 107.25], [-784.3, 108.3], [-774.9, 108.8], [-775.9, 128.2], [-805, 126.7]], customsOrigin),
      base: 0, top: 5, facade: 'Glass',
    },
    // The 23 m control tower: a solid shaft under a glazed watch room.
    { outline: outline('way/406900754', customsOrigin), base: 0, top: 16, facade: 'White', solid: true },
    { outline: outline('way/986973998', customsOrigin), base: 16, top: 22, facade: 'Glass' },
  ],
  crown: { kind: 'garden', rise: 1.2, section: 0 },
  custom: [{
    name: 'watch room roof',
    build(p) {
      const [x, z] = centroid(outline('way/986973998', customsOrigin).outer);
      p.cylinder([x, 22, z], 4.6, 1, 'White');
    },
  }],
};

// ---------------------------------------------------------------- 16 Collyer Quay
const cqOrigin = { lat: 1.2841316, lon: 103.8525562 };
// Circle fit of the prow tower's arc (OSM way/172915353), in world metres.
const prowCentre: Vec2 = [-906.23, -55.23];
const prowLocal = toLocal({ outer: [prowCentre], holes: [] }, cqOrigin).outer[0];
const sixteen: TowerConfig = {
  id: '16-collyer-quay',
  // CIMB Plaza (the 16 m podium) and Chevron House stand on the same site and are drawn here: both are
  // elevated OSM footprints that would otherwise be extruded back on top of the tower.
  osm: ['way/172915353', 'way/172915363', 'way/407926397', 'way/171999336', 'way/106193388'],
  origin: cqOrigin,
  sections: [
    { outline: outline('way/171999336', cqOrigin), base: 0, top: 16, facade: 'Stone' },
    { outline: outline('way/106193388', cqOrigin), base: 16, top: 152, facade: 'Glass' },
    // The slab steps down to the north: 70 m, then 100 m.
    {
      outline: world([[-911.4, -76.8], [-908.3, -86.9], [-887, -80.3], [-890.2, -70.3]], cqOrigin),
      base: 16, top: 70, facade: '16cq-white-grid',
    },
    {
      outline: world([[-911.4, -76.8], [-890.2, -70.3], [-895.6, -50.7], [-913.7, -69.4]], cqOrigin),
      base: 16, top: 100, facade: '16cq-white-grid',
    },
    // The round prow tower at the south end, with its plant drum and mast on top.
    { outline: outline('way/172915353', cqOrigin), base: 16, top: 160, facade: 'White' },
  ],
  crown: { kind: 'flat' },
  logos: [{ layer: 'logo-revolut', section: 3, facing: 105, centre: 96, width: 20, aspect: 4.541 }],
  custom: [{
    name: 'plant drum and mast',
    build(p) {
      const [x, z] = prowLocal;
      p.cylinder([x, 160, z], 10.4, 6, 'White', { shell: 1.5 });
      p.tube([x, 159.5, z], [x, 178, z], 0.7, 'Steel');
    },
  }],
};

// ---------------------------------------------------------------- Maybank Tower
const maybankOrigin = { lat: 1.2859042, lon: 103.8524933 };
/** Cuts the corners `at` of a convex ring by `d` metres each; the other corners stay sharp. */
function chamfer(ring: Vec2[], d: number, at: number[]): Vec2[] {
  return ring.flatMap((p, i) => {
    if (!at.includes(i)) return [p];
    const prev = ring[(i + ring.length - 1) % ring.length], next = ring[(i + 1) % ring.length];
    const [px, pz] = unit(sub(prev, p)), [nx, nz] = unit(sub(next, p));
    return [[p[0] + px * d, p[1] + pz * d], [p[0] + nx * d, p[1] + nz * d]] as Vec2[];
  });
}
// The tower is OSM way/1075240988: the quad of way/325793730 plus the east wedge way/1075553558. The wedge's outermost
// vertex (-897.5, -258.6) is shaved off so the east wall is one flat 25 m face that can carry the 22 m logo.
// The three west corners are chamfered so the plan does not fill its bounding box.
const maybankSlab = chamfer([[-900.8, -241.4], [-911, -236.4], [-927.3, -270.1], [-917.1, -275], [-901.5, -267]], 3, [1, 2, 3]);
const maybank: TowerConfig = {
  id: 'maybank-tower',
  osm: ['way/106193386', 'way/325793730', 'way/1075240988', 'way/1075553558', 'way/1075240989'],
  origin: maybankOrigin,
  sections: [
    { outline: outline('way/1075240989', maybankOrigin), base: 0, top: 17.5, facade: 'Stone' },
    { outline: world(maybankSlab, maybankOrigin), base: 0, top: 169, facade: 'maybank-stripes' },
  ],
  crown: { kind: 'sloped', bearing: 88, rise: 6 },
  logos: [{ layer: 'logo-maybank', section: 1, facing: 88, centre: 162, width: 22, aspect: 4.239 }],
};

export const TOWERS: TowerConfig[] = [oueBayfront, oueTower, ofc, fullertonBayHotel, pier, customs, sixteen, maybank];
