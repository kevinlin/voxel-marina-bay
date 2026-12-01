import { unproject } from '../../geo/project';
import { toLocal } from './geometry';
import { OUTLINES } from './marina-centre.outlines';
import type { FacadeFamily, Polygon, Section, TowerConfig } from './types';

// Marina Centre, the north shore of the bay: Mandarin Oriental, Parkroyal on its Marina Square podium, Pan Pacific,
// the Ritz-Carlton, Conrad and Millenia Tower. Heights follow 3.3 m a floor plus the podium where only floors are
// sourced (see docs/research/bay-frontage-buildings.md section 3). Coordinates below are world metres (x east, z south).

type Pt = [number, number];

const outline = (id: number): Polygon => OUTLINES[`way/${id}`].polygons[0];
const poly = (...pts: Pt[]): Polygon => ({ outer: pts, holes: [] });
const mid = (p: Polygon): Pt => {
  const n = p.outer.length;
  return [p.outer.reduce((s, q) => s + q[0], 0) / n, p.outer.reduce((s, q) => s + q[1], 0) / n];
};
const originAt = ([x, z]: Pt) => {
  const [lat, lon] = unproject(x, z);
  return { lat, lon };
};
/** A rectangle `length` along the bearing `angle` (degrees from +x toward +z) and `width` across it. */
function rect([cx, cz]: Pt, length: number, width: number, angle: number): Polygon {
  const a = angle * Math.PI / 180;
  const [ux, uz] = [Math.cos(a), Math.sin(a)];
  const corner = (s: number, t: number): Pt => [cx + ux * s * length / 2 - uz * t * width / 2, cz + uz * s * length / 2 + ux * t * width / 2];
  return poly(corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1));
}
function scaled(p: Polygon, k: number): Polygon {
  const [cx, cz] = mid(p);
  return poly(...p.outer.map(([x, z]): Pt => [cx + (x - cx) * k, cz + (z - cz) * k]));
}

/** A section whose outline is given in world metres and moved into the tower's local frame. */
function part(origin: TowerConfig['origin'], p: Polygon, base: number, top: number, facade: string, extra: Partial<Section> = {}): Section {
  return { outline: toLocal(p, origin), base, top, facade, ...extra };
}

export const FAMILIES: FacadeFamily[] = [
  // White tower with dark horizontal window bands: Mandarin Oriental and Parkroyal.
  { name: 'mo-white-bands', base: 'Concrete', layer: 'mo-white-bands', rgb: [206, 208, 204], tile: 13.2, roughness: 0.7, metalness: 0 },
  // The pale mint top band and the full-height green corner stripe of Mandarin Oriental.
  { name: 'mo-mint-green', base: 'Concrete', layer: 'mo-mint-green', rgb: [143, 199, 176], tile: 12, roughness: 0.6, metalness: 0 },
  // Pan Pacific: white concrete with tight vertical pilasters.
  { name: 'pan-pacific-pilaster', base: 'Concrete', layer: 'pan-pacific-pilaster', rgb: [224, 222, 214], tile: 12, roughness: 0.75, metalness: 0 },
  // The Ritz-Carlton slab: a regular grid of small deep windows in off-white.
  { name: 'ritz-window-grid', base: 'Concrete', layer: 'ritz-window-grid', rgb: [212, 198, 192], tile: 12, roughness: 0.8, metalness: 0 },
  // Conrad and Millenia Tower: stone slabs with punched square windows.
  { name: 'millenia-stone', base: 'Stone', layer: 'millenia-stone', rgb: [170, 156, 146], tile: 12, roughness: 0.8, metalness: 0 },
];

// ---------------------------------------------------------------- Mandarin Oriental

// A triangular fan plan: the hotel's bay slab runs from the west corner B to the south tip A, the second leg to the
// east corner D, and the landward side is the long cut D2-B2. The rectangle w46594816 owns the whole block.
const moB: Pt = [-313.6, -767.6], moA: Pt = [-252.8, -731.9], moD: Pt = [-215, -795.5];
const moWedge = poly(moB, moA, moD, [-229.4, -804], [-306.4, -779.9]);
const moOrigin = originAt([-263, -775]);
// The green stripe covers the west end of the bay face (B toward A, 10 m wide, 12 m deep).
const moLegLength = Math.hypot(moA[0] - moB[0], moA[1] - moB[1]);
const moAlong: Pt = [(moA[0] - moB[0]) / moLegLength, (moA[1] - moB[1]) / moLegLength];
const moIn: Pt = [moAlong[1], -moAlong[0]]; // across the leg toward the building (north-east)
const moStripe = poly(
  moB,
  [moB[0] + moAlong[0] * 10, moB[1] + moAlong[1] * 10],
  [moB[0] + moAlong[0] * 10 + moIn[0] * 12, moB[1] + moAlong[1] * 10 + moIn[1] * 12],
  [moB[0] + moIn[0] * 12, moB[1] + moIn[1] * 12],
);
// The bay face B-A looks out toward 210 degrees (south-south-west), the Esplanade side.
const moBay = 210;

// The fan's bay face bows out and steps back in eight terraces, each 7 m higher, toward the long slab.
const parkroyalSteps: [number, number][] = [
  [742205661, 24.5], [742205662, 31.5], [742205659, 38.5], [742205663, 45.5], [742205658, 52.5], [742205664, 59.5], [742205657, 66.5], [742205665, 73.5],
];
const parkroyalPolygons = [742205647, 742205648, 742205656, ...parkroyalSteps.map(([id]) => id)].map(outline);


// Marina Square mall parts that lie under or beside a hotel are drawn by that hotel, as a shell cut around every
// hotel footprint (grown by 0.4% so a cell centre exactly on a shared edge belongs to the hotel and not to the mall).
const mallCutouts: Polygon[] = [...parkroyalPolygons, outline(393090482), outline(743776032), moWedge].map((c) => scaled(c, 1.004));
const mallPart = (origin: TowerConfig['origin'], id: number, top: number): Section => {
  const p = outline(id);
  return part(origin, { outer: p.outer, holes: [...p.holes, ...mallCutouts.map((c) => c.outer)] }, 0, top, 'Concrete');
};

const mandarinOriental: TowerConfig = {
  id: 'mandarin-oriental',
  osm: [46594816, 743776032, 741934150, 741934151, 741934152, 741934153, 741934154, 741934155, 741934156, 741934157,
    741934158, 741934159, 741934160, 741934161, 741934162, 741934163, 741934164, 741934165, 741934166, 393090402]
    .map((n) => `way/${n}`),
  origin: moOrigin,
  sections: [
    // The low hall around the fan, then the stepped terraces behind the slab, rising toward it.
    part(moOrigin, outline(743776032), 0, 17.5, 'Concrete'),
    part(moOrigin, outline(741934150), 0, 21, 'Concrete'),
    ...[[741934165, 24.5], [741934162, 35], [741934159, 45.5], [741934156, 56], [741934154, 59.5], [741934152, 63], [741934153, 70]]
      .map(([id, top]) => part(moOrigin, outline(id), 0, top, 'Concrete')),
    // 9: the fan slab (24 floors), 10: its green corner stripe, 11: the mint top band that carries the wordmark, 12: the tip.
    part(moOrigin, moWedge, 0, 80, 'mo-white-bands'),
    part(moOrigin, moStripe, 0, 80, 'mo-mint-green'),
    part(moOrigin, moWedge, 76, 80, 'mo-mint-green'),
    part(moOrigin, outline(741934151), 0, 83, 'White'),
  ],
  crown: { kind: 'flat', section: 9 },
  logos: [
    // Wordmark in the white part of the band (30 m of a 70 m face), fan above the green stripe.
    { layer: 'logo-mandarin-oriental', section: 11, facing: moBay, along: 7, centre: 77.9, width: 30, aspect: 14.578 },
    { layer: 'logo-mandarin-oriental-fan', section: 11, facing: moBay, along: -30, centre: 77.9, width: 5, aspect: 1.981 },
  ],
};

// ---------------------------------------------------------------- Parkroyal and Marina Square

const parkroyalOrigin = originAt([-430, -860]);
const parkroyal: TowerConfig = {
  id: 'parkroyal-marina-bay',
  osm: [742205653, 742205647, 742205648, 742205656, ...parkroyalSteps.map(([id]) => id)].map((n) => `way/${n}`),
  origin: parkroyalOrigin,
  sections: [
    ...parkroyalSteps.map(([id, top]) => part(parkroyalOrigin, outline(id), 0, top, 'mo-white-bands')),
    part(parkroyalOrigin, outline(742205647), 0, 77, 'mo-white-bands'),
    part(parkroyalOrigin, outline(742205656), 0, 80, 'mo-white-bands'),
    part(parkroyalOrigin, outline(742205648), 0, 80, 'White'),
  ],
  crown: { kind: 'flat', section: 10 },
};


// Marina Square: the low mall that joins the hotels. The mall parts wrap the hotel footprints, so each section is cut
// around the hotels, which stand on their own footings.
const mallOrigin = originAt([-390, -870]);
const mallParts: [number, number][] = [
  [742205655, 10.5], [742205649, 14], [742205650, 14], [742205651, 17.5], [742205652, 17.5], [742205654, 3.5],
  [743776028, 14], [743776029, 14], [743776030, 10.5], [743776031, 14], [743776033, 17.5], [743776034, 17.5], [743776035, 17.5],
  [393090491, 10.5],
];

const marinaSquare: TowerConfig = {
  id: 'marina-square',
  osm: [303311927, ...mallParts.map(([id]) => id)].map((n) => `way/${n}`),
  origin: mallOrigin,
  sections: mallParts.map(([id, top]) => mallPart(mallOrigin, id, top)),
  crown: { kind: 'flat' },
};

// ---------------------------------------------------------------- Pan Pacific

const ppOrigin = originAt([-226, -989]);
// The white slab: 37 floors on a 17.5 m podium. Its south face is covered by the lower stone block up to 129.5 m.
const ppSlab = poly([-214.4, -1007.9], [-207.1, -977.7], [-238.4, -970.1], [-245.8, -1000.3]);

const panPacific: TowerConfig = {
  id: 'pan-pacific',
  osm: [...[393090482, 393090400, 393090488, 172373822, 741940347, 155987124].map((n) => `way/${n}`), 'relation/5901695'],
  origin: ppOrigin,
  sections: [
    part(ppOrigin, outline(741940347), 0, 17.5, 'White'),
    part(ppOrigin, outline(172373822), 0, 115.5, 'Stone'),
    part(ppOrigin, outline(393090488), 0, 129.5, 'Stone'),
    part(ppOrigin, ppSlab, 0, 140, 'pan-pacific-pilaster'),
  ],
  crown: { kind: 'disc', radius: 13, at: 141, thickness: 2.5, section: 3 },
  // The crest and wordmark sit in the 10 m band of the south face that shows above the stone block.
  logos: [{ layer: 'logo-pan-pacific', section: 3, facing: 166, centre: 134.5, width: 18, aspect: 4.827 }],
};

// The covered walkway that wraps the hotel (w393090492): its own config, cut around the hotel's drawn footprints.
const panPacificWalkway: TowerConfig = {
  id: 'pan-pacific-walkway',
  osm: ['way/393090492'],
  origin: ppOrigin,
  sections: [
    (() => {
      const w = outline(393090492);
      return part(ppOrigin, { outer: w.outer, holes: [...w.holes, outline(393090482).outer, outline(393090400).outer, ppSlab.outer] }, 0, 6, 'Concrete', { solid: true });
    })(),
  ],
  crown: { kind: 'flat' },
};

// ---------------------------------------------------------------- Ritz-Carlton Millenia

const ritzOrigin = originAt([-68, -768]);
// A plain slab of 32 floors, lifted 30 m on four piers over a 10 m base.
const ritzSlab = rect([-68.3, -768.5], 106.5, 16.2, 30.5);

const ritz: TowerConfig = {
  id: 'ritz-carlton-millenia',
  osm: [...[326926564, 591619207, 591301847, 591301835, 1413217015, 591301844, 46594815].map((n) => `way/${n}`), 'relation/9964358'],
  origin: ritzOrigin,
  sections: [
    part(ritzOrigin, outline(591619207), 0, 10, 'Concrete'),
    ...[591301847, 591301835, 1413217015, 591301844].map((id) => part(ritzOrigin, outline(id), 10, 30, 'Concrete', { solid: true })),
    part(ritzOrigin, ritzSlab, 30, 136, 'ritz-window-grid'),
  ],
  crown: { kind: 'flat' },
};

// ---------------------------------------------------------------- Conrad

const conradOrigin = originAt([-205, -1090]);
// Overlapping stone slabs on a 24 m podium, stepping up from 92 to 108 to 115 m, along the 30-degree grid of the block.
const conrad: TowerConfig = {
  id: 'conrad-marina-bay',
  osm: [46595138, 172373821, 460264270].map((n) => `way/${n}`),
  origin: conradOrigin,
  sections: [
    part(conradOrigin, outline(46595138), 0, 24, 'Stone'),
    part(conradOrigin, rect([-208.6, -1081.2], 40, 12, 30.4), 0, 92, 'millenia-stone'),
    part(conradOrigin, rect([-204, -1089], 68, 14.5, 30.4), 0, 108, 'millenia-stone'),
    part(conradOrigin, rect([-207.5, -1095.3], 17, 14, 30.4), 0, 115.5, 'millenia-stone'),
  ],
  crown: { kind: 'flat' },
};

// ---------------------------------------------------------------- Millenia Tower

const milOrigin = originAt([-43, -1000]);
const milSquare = poly([-34.2, -972], [-71.3, -991.5], [-52, -1027.6], [-15, -1008.2]);
const milCentre = mid(milSquare);
// Four cylinders frame a 5-storey glass lobby; the tower stands on them, under a steep pyramid roof.
const columnAt = ([x, z]: Pt): [number, number] => {
  const d = Math.hypot(milCentre[0] - x, milCentre[1] - z);
  const [lx, lz] = toLocal(poly([x + (milCentre[0] - x) * 7 / d, z + (milCentre[1] - z) * 7 / d]), milOrigin).outer[0];
  return [lx, lz];
};

const millenia: TowerConfig = {
  id: 'millenia-tower',
  osm: ['way/48035153'],
  origin: milOrigin,
  sections: [
    part(milOrigin, scaled(milSquare, 0.72), 0, 20, 'Glass'),
    part(milOrigin, milSquare, 20, 183, 'millenia-stone'),
  ],
  crown: { kind: 'pyramid', apex: 223 },
  custom: milSquare.outer.map((corner, i) => ({
    name: `column ${i}`,
    build(p) {
      const [x, z] = columnAt(corner);
      p.cylinder([x, 0, z], 2.6, 20, 'Concrete');
    },
  })),
};

export const TOWERS: TowerConfig[] = [mandarinOriental, parkroyal, marinaSquare, panPacific, panPacificWalkway, ritz, conrad, millenia];
