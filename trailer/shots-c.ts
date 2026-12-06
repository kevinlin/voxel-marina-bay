// Session C, the CBD: C1 (street flight), C2 (max mayhem, POV), C3 (MBFC Tower 3 topples across Central Boulevard) and C4
// (the fallen tower and the settling debris, from the wide) (docs/specs/design_trailer-v2.md, "Shot list"; V3a's probe
// picked the tower and the charge layout, .handoff/evidence/V3a/probe.md).
//
//   C1  a drone flight of 10 s: Central Boulevard from the Marina Way junction at 35-40 m, the left turn at Raffles Quay into
//       Shenton Way, the canyon, then a climb over the block to Robinson Road at 90 m, looking south-west down it.
//   C2  max mayhem, POV, as probed (`planC2`): all six tools, the shot hovers 26 m off Tower 3's street face.
//   C3  Tower 3 with `ring-s40`: 24 charges in the unsaved frames before the window, G at window frame 40, a street-level
//       camera 150+ m up Central Boulevard that pushes in a little.
//   C4  6 unsaved frames after C3: the tower lying across the boulevard, a wide hold from the sunlit side (east-south-east), 45 m up.
//
// Between C1 and C2 the gap holds a primer (see `PRIMER`), so that Tower 3 is a built item by the time its `gone` samples are
// read, before C2's weapons.
//
// Imports only leaf modules (no run-time import of ./shots, which imports this file).
import { OUTLINES } from '../src/landmarks/towers/marina-south.outlines';
import { AIRSTRIKE, METEOR, ROCKET, SATCHEL } from '../src/game/tools';
import type { ToolId } from '../src/types';
import { add, dist, lerp, normalize, progress, scale, sub, type CameraPath, type Key, type Vec3 } from './camera';
import type { ExpectedImpact } from './payoff';
import { buildingFootprints } from './places';
import type { CheckSpec, ShotWindow } from './shots';
import { HANDLE, cutFrames, windowFrames, windowRange } from './timeline';

/** Unsaved frames between consecutive windows of the session (C3 to C4 must be 6: the design's "6 unsaved frames between"). */
const GAP = 6;

type TimedAction = ShotWindow['actions'][number];
type V2 = [number, number];

/** Starts for windows in order, each following the previous by `gaps[i]` unsaved frames (default GAP). */
function chain(defs: Omit<ShotWindow, 'start'>[], gaps: number[] = []): ShotWindow[] {
  let start = 0;
  return defs.map((d, i) => {
    const w: ShotWindow = { ...d, start };
    start = windowRange(w).end + (gaps[i] ?? GAP);
    return w;
  });
}

// ---- geometry --------------------------------------------------------------------------------------------------------

const CENTRAL_BOULEVARD: V2[] = [[-609, 631], [-748, 541], [-915, 431], [-1072, 314]];
const SHENTON_WAY: V2[] = [[-1127, 403], [-1244, 594]];

const areaOf = (o: readonly V2[]): number => o.reduce((s, [x0, z0], i) => { const [x1, z1] = o[(i + 1) % o.length]; return s + x0 * z1 - x1 * z0; }, 0) / 2;
function centroidOf(o: readonly V2[]): V2 {
  let a = 0, x = 0, z = 0;
  for (let i = 0; i < o.length; i++) {
    const [x0, z0] = o[i], [x1, z1] = o[(i + 1) % o.length];
    const c = x0 * z1 - x1 * z0;
    a += c; x += (x0 + x1) * c; z += (z0 + z1) * c;
  }
  return [x / (3 * a), z / (3 * a)];
}
function nearestOnPolyline(p: V2, line: readonly V2[]): V2 {
  let best = line[0], bd = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, az] = line[i], [bx, bz] = line[i + 1];
    const ex = bx - ax, ez = bz - az;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * ex + (p[1] - az) * ez) / (ex * ex + ez * ez)));
    const q: V2 = [ax + t * ex, az + t * ez];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < bd) { bd = d; best = q; }
  }
  return best;
}

export type CandidateId = 't3' | 't2' | 'one-shenton';

/** A tower the topple could be tried on. Heights are the data's, in metres. */
export interface Candidate {
  id: CandidateId;
  label: string;
  /** The backdrop item the tower is: `landmark:<hero id>` or `osm:<way>`. */
  item: string;
  outline: V2[];
  height: number;
  street: V2[];
  streetName: string;
  /** Area centroid of the outline, x z. */
  centroid: V2;
  /** Unit horizontal vector from the centroid to the nearest point of the street: the way the tower must fall. */
  fall: V2;
  /** The nearest point of the street's centreline and the distance to it, metres. */
  streetPoint: V2;
  streetDistance: number;
}

const SOURCES: Record<CandidateId, { label: string; item: string; way: string; hero: boolean; street: V2[]; streetName: string }> = {
  t3: { label: 'MBFC Tower 3 (239 m)', item: 'landmark:mbfc-t3', way: 'way/116905041', hero: true, street: CENTRAL_BOULEVARD, streetName: 'Central Boulevard' },
  t2: { label: 'MBFC Tower 2 (245 m)', item: 'landmark:mbfc-t2', way: 'way/116905042', hero: true, street: CENTRAL_BOULEVARD, streetName: 'Central Boulevard' },
  'one-shenton': { label: 'One Shenton Tower 1 (214 m)', item: 'osm:way/325793774', way: 'way/325793774', hero: false, street: SHENTON_WAY, streetName: 'Shenton Way' },
};

const candidates = new Map<CandidateId, Candidate>();
/** The candidate's outline, centroid, street and fall direction, read from the committed outlines and footprints. */
export function candidate(id: CandidateId): Candidate {
  const hit = candidates.get(id);
  if (hit) return hit;
  const s = SOURCES[id];
  let outline: V2[], height: number;
  if (s.hero) {
    const o = OUTLINES[s.way];
    if (!o) throw new Error(`no outline for ${s.way}`);
    outline = o.polygons[0].outer as V2[];
    height = o.height;
  } else {
    const f = buildingFootprints().find((b) => (b as { osm?: string }).osm === s.way);
    if (!f) throw new Error(`no footprint ${s.way} in public/data/buildings.json`);
    outline = f.outer;
    height = f.height;
  }
  const centroid = centroidOf(outline);
  const streetPoint = nearestOnPolyline(centroid, s.street);
  const streetDistance = Math.hypot(streetPoint[0] - centroid[0], streetPoint[1] - centroid[1]);
  const fall: V2 = [(streetPoint[0] - centroid[0]) / streetDistance, (streetPoint[1] - centroid[1]) / streetDistance];
  const c: Candidate = { id, label: s.label, item: s.item, outline, height, street: s.street, streetName: s.streetName, centroid, fall, streetPoint, streetDistance };
  candidates.set(id, c);
  return c;
}

interface Edge { a: V2; b: V2; len: number; /** unit direction */ d: V2; /** outward unit normal */ n: V2 }
function edgesOf(outline: readonly V2[]): { edges: Edge[]; perimeter: number } {
  const wind = Math.sign(areaOf(outline));
  const edges = outline.map((a, i): Edge => {
    const b = outline[(i + 1) % outline.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const d: V2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    return { a, b, len, d, n: [wind * d[1], -wind * d[0]] };
  });
  return { edges, perimeter: edges.reduce((s, e) => s + e.len, 0) };
}

// ---- C2: max mayhem ---------------------------------------------------------------------------------------------------

/** C2 stands over Central Boulevard facing the street side of MBFC Tower 3: the long south face of its podium-level outline. */
export function c2Geometry(): { face: V2; along: V2; out: V2; eye: Vec3; at(a: number, b: number, y: number): Vec3 } {
  const { edges } = edgesOf(candidate('t3').outline);
  const e = edges.reduce((best, x) => (x.len > best.len && x.n[1] > 0.9 ? x : best), edges[0]);
  const face: V2 = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2];
  const along = e.d, out = e.n;
  const at = (a: number, b: number, y: number): Vec3 => [face[0] + along[0] * a + out[0] * b, y, face[1] + along[1] * a + out[1] * b];
  return { face, along, out, eye: at(0, C2_STANDOFF, C2_EYE_Y), at };
}
/** Metres off the facade the C2 eye hovers, and how high. */
const C2_STANDOFF = 26;
const C2_EYE_Y = 25;

/** Launch direction of a satchel thrown from `from` to land on `to` at the satchel's speed (the flat arc), as a point 100 m along it. */
export function arcAim(from: Vec3, to: Vec3): Vec3 {
  const g = 9.81, v = SATCHEL.speed;
  const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
  const d = Math.hypot(dx, dz), v2 = v * v;
  const disc = v2 * v2 - g * (g * d * d + 2 * dy * v2);
  if (disc < 0) throw new RangeError(`a satchel cannot reach ${d.toFixed(1)} m out and ${dy.toFixed(1)} m up`);
  const angle = Math.atan((v2 - Math.sqrt(disc)) / (g * d));
  const dir: Vec3 = [(dx / d) * Math.cos(angle), Math.sin(angle), (dz / d) * Math.cos(angle)];
  return add(from, scale(dir, 100));
}
/** Frames a satchel is in the air from `from` to `to`. */
export function satchelFlight(from: Vec3, to: Vec3): number {
  const aim = arcAim(from, to);
  const dir = normalize(sub(aim, from));
  const horizontal = Math.hypot(to[0] - from[0], to[2] - from[2]);
  return Math.round((horizontal / (SATCHEL.speed * Math.hypot(dir[0], dir[2]))) * 60);
}

/** `p` moved `d` metres horizontally away from `from` (how an air strike's bombs walk). */
function walk(p: Vec3, from: Vec3, d: number): Vec3 {
  const h = Math.hypot(p[0] - from[0], p[2] - from[2]);
  return [p[0] + ((p[0] - from[0]) / h) * d, p[1], p[2] + ((p[2] - from[2]) / h) * d];
}

/** Window frames of the C2 plan (the cut is 30..389). */
export const C2_PLAN = {
  meteor: { select: 32, use: 36 },
  airstrike: { select: 52, use: 56 },
  rocket: { select: 88, use: 92 },
  cannon: { select: 112, first: 118, gap: 8, bores: 6 },
  satchel: { select: 184, first: 188, gap: 12, count: 3 },
  charge: { select: 224, first: 232, gap: 12, count: 5 },
  detonate: 330,
} as const;

export interface C2Plan {
  eye: Vec3;
  camera: CameraPath;
  actions: TimedAction[];
  impacts: ExpectedImpact[];
  checks: CheckSpec[];
  /** The charge sites and satchel aim points, for the report. */
  chargeSites: Vec3[];
  satchelSites: Vec3[];
  satchelLanding: number[];
  airstrikeFrom: Vec3;
}

/** C2: hover 25 m up over Central Boulevard facing the street side of MBFC Tower 3; the six tools, then G. */
export function planC2(frames = windowFrames(cutFrames(6))): C2Plan {
  const g = c2Geometry();
  const eye = g.eye;
  const look = (a: number, y: number): Vec3 => g.at(a, 0, y);
  const camera: CameraPath = {
    frames,
    keys: [
      { frame: 0, eye, target: look(0, 20) },
      { frame: 200, eye, target: look(-2, 20) },
      { frame: frames - 1, eye, target: look(1, 21) },
    ],
  };
  const P = C2_PLAN;
  const actions: TimedAction[] = [];
  const impacts: ExpectedImpact[] = [];
  const use = (at: number, tool: ToolId, aim: Vec3 | 'view', from?: Vec3): void => {
    actions.push({ at, do: { kind: 'use', tool, aim, ...(from ? { from } : {}) } });
  };

  // meteor: 3 s fall
  const meteorAim = g.at(6, 0, 28);
  actions.push({ at: P.meteor.select, do: { kind: 'select', tool: 'meteor' } });
  use(P.meteor.use, 'meteor', meteorAim);
  const meteorHit = P.meteor.use + Math.round(METEOR.fall * 60);
  impacts.push({ tool: 'meteor', p: meteorAim, from: meteorHit - 3, to: meteorHit + 10 });

  // air strike, called from 75 m east of the aim and 5 m off the wall, so that the three bombs walk west along the facade
  const strikeFrom = g.at(-75, 5, 22), strikeAim = g.at(-15, 0, 22);
  actions.push({ at: P.airstrike.select, do: { kind: 'select', tool: 'airstrike' } });
  use(P.airstrike.use, 'airstrike', strikeAim, strikeFrom);
  const strikeHit = P.airstrike.use + Math.round(AIRSTRIKE.delay * 60);
  for (let i = 0; i < AIRSTRIKE.bombs; i++) {
    const at = strikeHit + Math.round(AIRSTRIKE.interval * 60 * i);
    impacts.push({ tool: 'airstrike', p: walk(strikeAim, strikeFrom, AIRSTRIKE.spacing * i), from: at - 2, to: at + 4 });
  }

  // rocket
  const rocketAim = g.at(10, 0, 22);
  actions.push({ at: P.rocket.select, do: { kind: 'select', tool: 'rocket' } });
  use(P.rocket.use, 'rocket', rocketAim);
  const rocketHit = P.rocket.use + Math.max(1, Math.round((dist(eye, rocketAim) / ROCKET.speed) * 60));
  impacts.push({ tool: 'rocket', p: rocketAim, from: rocketHit - 2, to: rocketHit + 6 });

  // a cannon burst: six bores in a line across the facade
  actions.push({ at: P.cannon.select, do: { kind: 'select', tool: 'cannon' } });
  for (let i = 0; i < P.cannon.bores; i++) {
    const aim = g.at(-9 + 3.6 * i, 0, 17), at = P.cannon.first + P.cannon.gap * i;
    use(at, 'cannon', aim);
    impacts.push({ tool: 'cannon', p: aim, from: at, to: at + 6 });
  }

  // satchels, thrown on the flat arc to land on the facade
  actions.push({ at: P.satchel.select, do: { kind: 'select', tool: 'satchel' } });
  const satchelSites: Vec3[] = [g.at(-7, 0, 12), g.at(0, 0, 15), g.at(7, 0, 12)].slice(0, P.satchel.count);
  const satchelLanding: number[] = [];
  satchelSites.forEach((site, i) => {
    const at = P.satchel.first + P.satchel.gap * i;
    use(at, 'satchel', arcAim(eye, site));
    satchelLanding.push(at + satchelFlight(eye, site));
  });
  // G blows every satchel and every charge on one frame, and the game logs one sound per kind for that frame (measured on the
  // real game: of three satchels only the first one's explosion_near is logged), so one impact stands for the three satchels
  impacts.push({ tool: 'satchel', p: satchelSites[0], from: P.detonate, to: P.detonate + 6 });

  // cutting charges, clicked on the facade along the view
  actions.push({ at: P.charge.select, do: { kind: 'select', tool: 'charge' } });
  const chargeSites: Vec3[] = [];
  for (let i = 0; i < P.charge.count; i++) {
    const site = g.at(-8 + 4 * i, 0, 9);
    chargeSites.push(site);
    use(P.charge.first + P.charge.gap * i, 'charge', site);
  }
  // one charge_detonate is logged per batch, at the charge placed first
  impacts.push({ tool: 'charge', p: chargeSites[0], from: P.detonate, to: P.detonate + 6 });
  actions.push({ at: P.detonate, do: { kind: 'detonate' } });

  // each tool within its framing limit (design, "Weapon framing"); the air strike and the charges are judged by their spread
  const checks: CheckSpec[] = [
    { kind: 'impacts', required: true, eachOf: ['meteor', 'airstrike', 'rocket', 'cannon', 'satchel', 'charge'], within: { meteor: 110, satchel: 50, rocket: 40, cannon: 30 } },
    { kind: 'spread', tool: 'airstrike', min: 3, share: 0.12, required: true },
    { kind: 'spread', tool: 'charge', min: 4, share: 0.15, within: 50, required: true },
    { kind: 'spread', tool: 'cannon', min: 5, share: 0, within: 30, required: true },
  ];
  return { eye, camera, actions, impacts, checks, chargeSites, satchelSites, satchelLanding, airstrikeFrom: strikeFrom };
}

// ---- the topple -------------------------------------------------------------------------------------------------------

/** One charge layout: meteors on the base first, then cutting charges (≤ 24), the back strip left standing. */
export interface ToppleLayout {
  id: string;
  /** Meteors spread evenly along the street-side arc of the base. */
  meteors: number;
  /** Cutting charges on the skin, from one end of the street-side arc, 5 m apart, skipping 11 m round each meteor. */
  skin: number;
  /** Cutting charges on the front of the core disc. */
  core: number;
  /** Metres of perimeter left standing at the back (the side away from the street). */
  strip: number;
  /** Instead of `strip`: this share of the perimeter (a small tower has little perimeter). */
  stripFrac?: number;
  /** Charge height (m), core charge height, meteor height. */
  y: number;
  coreY: number;
  meteorY: number;
  spacing: number;
  /** Centre the skin ring on the street side of the front arc (instead of starting at one end of it). */
  center: boolean;
  /** Window frame of C3 where G falls (30 to 60: the cut starts at frame 30). Everything else is done before C3 starts. */
  g: number;
  /** Unsaved frames between the end of C2 and the first action of the topple: C2's debris settles meanwhile. */
  settle: number;
}
const base = (id: string, o: Partial<ToppleLayout>): ToppleLayout => ({ id, meteors: 0, skin: 20, core: 4, strip: 60, y: 2.75, coreY: 2.75, meteorY: 3, spacing: 5, center: false, g: 40, settle: 60, ...o });
/** The top of the MBFC podium (`landmark:mbfc-podium`): its roof slab is y 17 to 17.5, measured with a voxelAt column scan (.handoff/evidence/V3a/scan.json). */
export const PODIUM_TOP = 17.5;
/** Ring height: 3 m above the podium roof, a clear glass band between the shaft's slabs (levels at y 18 to 19 and 22 to 23). */
export const RING_Y = PODIUM_TOP + 3;
export const LAYOUTS: Record<string, ToppleLayout> = {
  /** Three meteors and 24 charges, a 60 m back strip: felled MBFC T3 in the headless screen (street crossed 1 s after G). */
  'm3-c24': base('m3-c24', { meteors: 3, skin: 21, core: 3, strip: 60 }),
  /** Four meteors and 19 charges, a 80 m back strip. */
  'm4-c19': base('m4-c19', { meteors: 4, skin: 15, core: 4, strip: 80 }),
  /** No meteors: 24 charges, 70 m back strip (felled MBFC T2 in the headless screen). */
  'm0-c24': base('m0-c24', { meteors: 0, skin: 20, core: 4, strip: 70 }),
  /** No meteors, 40 m back strip: the slow one. */
  'm0-c24-s40': base('m0-c24-s40', { meteors: 0, skin: 20, core: 4, strip: 40 }),
  /** Three meteors and 15 charges, a 50 m back strip. */
  'm3-c15': base('m3-c15', { meteors: 3, skin: 12, core: 3, strip: 50 }),
  /** For a small tower (One Shenton, about 80 m of perimeter): no meteors, 30% of the perimeter left standing, charges 4 m apart. */
  'm0-f30': base('m0-f30', { meteors: 0, skin: 14, core: 2, strip: 0, stripFrac: 0.3, spacing: 4 }),
  /** The same with two meteors. */
  'm2-f30': base('m2-f30', { meteors: 2, skin: 12, core: 2, strip: 0, stripFrac: 0.3, spacing: 4 }),
  // round 2: the ring cuts the shaft above the podium roof (RING_Y), centred on the street side, 20 skin and 4 core charges
  /** Ring of 20 and 4 core charges, a 40 m back strip. */
  'ring-s40': base('ring-s40', { skin: 20, core: 4, strip: 40, y: RING_Y, coreY: RING_Y, meteorY: RING_Y + 1, center: true }),
  /** The same with a 60 m back strip. */
  'ring-s60': base('ring-s60', { skin: 20, core: 4, strip: 60, y: RING_Y, coreY: RING_Y, meteorY: RING_Y + 1, center: true }),
  /** Ring of 20 and 4 core charges plus three meteors on the street side above the podium, landing well before G. */
  'ring-m3': base('ring-m3', { meteors: 3, skin: 20, core: 4, strip: 60, y: RING_Y, coreY: RING_Y, meteorY: RING_Y + 1, center: true }),
  /** Ring with a longer settle (C2's debris on the ground first). */
  'ring-s40-settle': base('ring-s40-settle', { skin: 20, core: 4, strip: 40, y: RING_Y, coreY: RING_Y, meteorY: RING_Y + 1, center: true, settle: 360 }),
};

export interface Site { p: Vec3; n: Vec3 }
export interface ToppleSites {
  meteors: Site[];
  charges: Site[];
  /** Radius of the core disc, metres: 0.18 sqrt(area). */
  coreRadius: number;
  perimeter: number;
  backArc: number;
}

/** Where the layout's meteors and charges go on the candidate's base, from its outline and the street. */
export function toppleSites(c: Candidate, l: ToppleLayout): ToppleSites {
  const { edges, perimeter: P } = edgesOf(c.outline);
  const at = (s: number): { q: V2; n: V2 } => {
    s = ((s % P) + P) % P;
    for (const e of edges) { if (s <= e.len) return { q: [e.a[0] + e.d[0] * s, e.a[1] + e.d[1] * s], n: e.n }; s -= e.len; }
    throw new Error('arc out of range');
  };
  // the back point: the ray from the centroid away from the street meets the perimeter
  const [fx, fz] = c.fall;
  let sB = 0, best = Infinity, acc = 0;
  for (const e of edges) {
    const dx = -fx, dz = -fz, ex = e.b[0] - e.a[0], ez = e.b[1] - e.a[1];
    const den = dx * ez - dz * ex;
    if (Math.abs(den) > 1e-9) {
      const t = ((e.a[0] - c.centroid[0]) * ez - (e.a[1] - c.centroid[1]) * ex) / den;
      const u = ((e.a[0] - c.centroid[0]) * dz - (e.a[1] - c.centroid[1]) * dx) / den;
      if (t > 0 && u >= 0 && u <= 1 && t < best) { best = t; sB = acc + u * e.len; }
    }
    acc += e.len;
  }
  const strip = l.stripFrac !== undefined ? l.stripFrac * P : l.strip;
  const frontStart = sB + strip / 2, frontLen = P - strip;
  const site = (s: number, y: number): Site => { const { q, n } = at(s); return { p: [q[0] + n[0] * 0.1, y, q[1] + n[1] * 0.1], n: [n[0], 0, n[1]] }; };
  const meteorArcs = Array.from({ length: l.meteors }, (_, i) => ((i + 0.5) / l.meteors) * frontLen);
  const meteors = meteorArcs.map((u) => site(frontStart + u, l.meteorY));
  const charges: Site[] = [];
  const u0 = l.center ? Math.max(l.spacing / 2, (frontLen - l.skin * l.spacing) / 2 + l.spacing / 2) : l.spacing / 2;
  for (let u = u0; u < frontLen && charges.length < l.skin; u += l.spacing) {
    if (meteorArcs.some((m) => Math.abs(u - m) < 11)) continue;
    charges.push(site(frontStart + u, l.y));
  }
  const r = 0.18 * Math.sqrt(Math.abs(areaOf(c.outline)));
  const perp: V2 = [-fz, fx];
  for (let i = 0; i < l.core; i++) {
    const o = (i - (l.core - 1) / 2) * 5;
    charges.push({ p: [c.centroid[0] + perp[0] * o + fx * (r + 0.3), l.coreY, c.centroid[1] + perp[1] * o + fz * (r + 0.3)], n: [fx, 0, fz] });
  }
  return { meteors, charges: charges.slice(0, 24), coreRadius: r, perimeter: P, backArc: sB };
}

/** Frames relative to the start of C3 (negative: the unsaved frames before it) the topple's steps fall on. */
export interface ToppleTiming {
  /** A rocket that wakes the tower's backdrop item (only for a tower C2 did not touch, and only without meteors). */
  primerSelect?: number;
  primerUse?: number;
  selectMeteor: number;
  meteorCalls: number[];
  /** The last meteor's impact frame (when there are meteors). */
  lastLanding: number;
  selectCharge: number;
  placeAt: number[];
  detonate: number;
  /** The first action of the topple (negative). */
  first: number;
}
const METEOR_FRAMES = Math.round(METEOR.fall * 60);
/** The last placement is this many frames before C3 starts. */
const PLACE_END = -8;
/** Towers the C2 prelude has already woken (it hits MBFC T3). */
const WOKEN_BY_C2 = new Set<CandidateId>(['t3']);
export function toppleTiming(l: ToppleLayout, charges: number, primer: boolean): ToppleTiming {
  const placeAt = Array.from({ length: charges }, (_, i) => PLACE_END - (charges - 1 - i));
  const placeFrom = placeAt[0];
  // the carves of the meteors reach the mirror a few frames after they land; the primer needs the same
  const lastLanding = placeFrom - 30;
  const callLast = lastLanding - METEOR_FRAMES;
  const meteorCalls = Array.from({ length: l.meteors }, (_, i) => callLast - 10 * (l.meteors - 1 - i));
  const selectMeteor = (meteorCalls[0] ?? 0) - 4;
  const primerUse = primer && !l.meteors ? placeFrom - 50 : undefined;
  const selectCharge = placeFrom - 8;
  const first = Math.min(selectCharge, l.meteors ? selectMeteor : Infinity, primerUse === undefined ? Infinity : primerUse - 4);
  return {
    ...(primerUse === undefined ? {} : { primerSelect: primerUse - 4, primerUse }),
    selectMeteor,
    meteorCalls,
    lastLanding,
    selectCharge,
    placeAt,
    detonate: l.g,
    first,
  };
}

/** The topple's actions, as frames relative to the start of C3: all but G before it, G at window frame `g`. */
export function toppleActions(c: Candidate, l: ToppleLayout): { actions: TimedAction[]; sites: ToppleSites; timing: ToppleTiming } {
  const sites = toppleSites(c, l);
  const timing = toppleTiming(l, sites.charges.length, !WOKEN_BY_C2.has(c.id));
  const actions: TimedAction[] = [];
  const out = (s: Site, d: number, dy: number): Vec3 => [s.p[0] + s.n[0] * d, s.p[1] + dy, s.p[2] + s.n[2] * d];
  if (l.meteors) {
    actions.push({ at: timing.selectMeteor, do: { kind: 'select', tool: 'meteor' } });
    sites.meteors.forEach((s, i) => actions.push({ at: timing.meteorCalls[i], do: { kind: 'use', tool: 'meteor', aim: s.p, from: out(s, 14, 5) } }));
  } else if (timing.primerUse !== undefined) {
    // a primer: one rocket at the base wakes the backdrop item so that charges can be placed on its voxels
    actions.push({ at: timing.primerSelect!, do: { kind: 'select', tool: 'rocket' } });
    actions.push({ at: timing.primerUse, do: { kind: 'use', tool: 'rocket', aim: sites.charges[0].p, from: out(sites.charges[0], 12, 3) } });
  }
  actions.push({ at: timing.selectCharge, do: { kind: 'select', tool: 'charge' } });
  sites.charges.forEach((s, i) => actions.push({ at: timing.placeAt[i], do: { kind: 'place', p: s.p, n: s.n } }));
  actions.push({ at: timing.detonate, do: { kind: 'detonate' } });
  return { actions, sites, timing };
}

// ---- cameras for the topple, and the strips ---------------------------------------------------------------------------

/** The street-level view: on the tower's street, 8 to 20 m up, at least 150 m from the tower, looking up the street at the tower. */
export function streetEye(c: Candidate, y = 14): Vec3 {
  // walk the polyline, extended 40 m beyond each end, for the point whose distance to the centroid is nearest to 170 m (never under 150)
  const line = c.street;
  const extend = (a: V2, b: V2): V2 => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [b[0] + ((b[0] - a[0]) / l) * 40, b[1] + ((b[1] - a[1]) / l) * 40]; };
  const pts: V2[] = [extend(line[1], line[0]), ...line, extend(line[line.length - 2], line[line.length - 1])];
  let bestP: V2 | undefined, bestScore = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    for (let t = 0; t <= 1; t += 0.01) {
      const p: V2 = [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
      const d = Math.hypot(p[0] - c.centroid[0], p[1] - c.centroid[1]);
      if (d < 150) continue;
      const score = Math.abs(d - 170);
      if (score < bestScore) { bestScore = score; bestP = p; }
    }
  }
  if (!bestP) throw new Error(`no point of ${c.streetName} is 150 m or more from ${c.label}`);
  return [bestP[0], y, bestP[1]];
}
/** The street camera's key: eye on the street, aimed at the tower's middle. */
export function streetKey(c: Candidate): Key {
  return { eye: streetEye(c), target: [c.centroid[0], c.height * 0.45, c.centroid[1]] };
}
/** The top-down-ish wide key: high behind the tower, looking at the ground its fall covers. */
export function wideKey(c: Candidate): Key {
  const [fx, fz] = c.fall;
  return {
    eye: [c.centroid[0] - fx * 80, 480, c.centroid[1] - fz * 80],
    target: [c.centroid[0] + fx * 110, 0, c.centroid[1] + fz * 110],
  };
}

// ---- C1: the street flight ---------------------------------------------------------------------------------------------

const DEG = Math.PI / 180;

/**
 * C1's eye route, [x, y, z] metres. Down the middle of Central Boulevard from the Marina Way junction at 35-40 m, a rounded
 * left turn at Raffles Quay into Shenton Way, the canyon at 38-40 m, then out of it: a right turn that climbs over the block
 * (the 51 m block west of the canyon's end is cleared from y 57 on) and a left turn onto Robinson Road at 90 m, heading
 * south-west. trailer/clearance.ts keeps 8 m from every footprint taller than the eye minus 5 m; the test checks every frame.
 */
const C1_ROUTE: Vec3[] = [
  [-612, 35, 629], [-748, 35, 541], [-915, 38, 431], [-985, 40, 378], [-1040, 40, 336], [-1085, 40, 354], [-1118, 40, 396],
  [-1153, 38, 446], [-1205, 38, 531], [-1235, 40, 580], [-1256, 54, 586], [-1281, 68, 574], [-1298, 80, 552], [-1309, 90, 535],
  [-1303, 90, 509], [-1289, 90, 480], [-1273, 90, 452], [-1254, 90, 424],
];
/**
 * How far ahead along the route the camera looks (m), and its downward pitch (degrees) at shares `[m, pitch]` of the way from `hold`
 * to the route's end: shallow in the street, steeply down on the block (the walls beside the climb stay out of the frame), then 13
 * from 80% on so that Guoco Tower stands in the frame (its 180 m top is about 12 degrees up from 90 m, 440 m off, so it sits at
 * about 0.9 of the half height). From `hold`
 * metres along the route the heading stops following the route and settles on `yawEnd` (degrees, atan2(z, x): 122 is down the
 * canyon and Robinson Road, 145 is towards Guoco Tower), so that the eye can turn back over the block while the view stays
 * south-west.
 */
const C1_LOOK = { ahead: 100, hold: 780, yawEnd: 135, pitch: [[0, 6], [0.12, 34], [0.3, 47], [0.62, 17], [0.8, 13], [1, 13]] as [number, number][] };
/** Share of the path over which the flight slows to rest at the end (the start eases over the handle). */
const C1_EASE_OUT = 0.15;
/** Metres between the keys of C1's path. */
const C1_KEY_STEP = 12;

interface Curve { p: Vec3[]; s: number[] }

/** A centripetal Catmull-Rom curve through `pts`, sampled about `step` metres apart, with the arc length to each sample. */
function curve(pts: readonly Vec3[], step = 1): Curve {
  const mirror = (a: Vec3, b: Vec3): Vec3 => sub(scale(a, 2), b);
  const q = [mirror(pts[0], pts[1]), ...pts, mirror(pts[pts.length - 1], pts[pts.length - 2])];
  const knot = (a: Vec3, b: Vec3): number => Math.sqrt(dist(a, b));
  const p: Vec3[] = [];
  for (let i = 1; i < q.length - 2; i++) {
    const [p0, p1, p2, p3] = [q[i - 1], q[i], q[i + 1], q[i + 2]];
    const t0 = 0, t1 = knot(p0, p1), t2 = t1 + knot(p1, p2), t3 = t2 + knot(p2, p3);
    const n = Math.max(2, Math.ceil(dist(p1, p2) / step));
    for (let k = 0; k < n; k++) {
      const t = t1 + ((t2 - t1) * k) / n;
      const mix = (a: Vec3, b: Vec3, ta: number, tb: number): Vec3 => lerp(a, b, (t - ta) / (tb - ta));
      p.push(mix(mix(mix(p0, p1, t0, t1), mix(p1, p2, t1, t2), t0, t2), mix(mix(p1, p2, t1, t2), mix(p2, p3, t2, t3), t1, t3), t1, t2));
    }
  }
  p.push(pts[pts.length - 1]);
  const s = [0];
  for (let i = 1; i < p.length; i++) s.push(s[i - 1] + dist(p[i], p[i - 1]));
  return { p, s };
}

/** The point `d` metres along the curve; past its end it carries on straight along the last 8 m's direction. */
function along(c: Curve, d: number): Vec3 {
  const n = c.p.length, len = c.s[n - 1];
  if (d <= 0) return c.p[0];
  if (d >= len) return add(c.p[n - 1], scale(normalize(sub(c.p[n - 1], c.p[n - 9])), d - len));
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (c.s[mid] <= d) lo = mid; else hi = mid; }
  return lerp(c.p[lo], c.p[hi], (d - c.s[lo]) / (c.s[hi] - c.s[lo]));
}

/**
 * C1's camera: the eye walks C1_ROUTE with the flight's ease, the target is the route C1_LOOK.ahead metres further on (past its
 * end: straight on, south-west down Robinson Road), tilted down. Looking ahead along the path leaves no roll (the game has none).
 */
export function c1Path(frames = windowFrames(cutFrames(10))): CameraPath {
  const c = curve(C1_ROUTE), total = c.s[c.s.length - 1];
  const n = Math.ceil(total / C1_KEY_STEP) + 1;
  const yawAt = (s: number): { yaw: number; reach: number } => {
    const a = along(c, s), b = along(c, s + C1_LOOK.ahead);
    return { yaw: Math.atan2(b[2] - a[2], b[0] - a[0]), reach: Math.hypot(b[0] - a[0], b[2] - a[2]) };
  };
  const keys: Key[] = Array.from({ length: n }, (_, i) => {
    const d = (total * i) / (n - 1);
    const eye = along(c, d);
    const { reach, yaw: routeYaw } = yawAt(Math.min(d, C1_LOOK.hold));
    const m = Math.min(1, Math.max(0, (d - C1_LOOK.hold) / (total - C1_LOOK.hold)));
    const yaw = routeYaw + (C1_LOOK.yawEnd * DEG - routeYaw) * m * m * (3 - 2 * m);
    const j = Math.max(1, C1_LOOK.pitch.findIndex(([at]) => at >= m)), [m0, p0] = C1_LOOK.pitch[j - 1], [m1, p1] = C1_LOOK.pitch[j];
    const t = Math.min(1, Math.max(0, (m - m0) / (m1 - m0)));
    const pitch = (p0 + (p1 - p0) * t * t * (3 - 2 * t)) * DEG;
    return { eye, target: [eye[0] + Math.cos(yaw) * reach, eye[1] - Math.tan(pitch) * reach, eye[2] + Math.sin(yaw) * reach] };
  });
  return { frames, keys, easeIn: HANDLE / (frames - 1), easeOut: C1_EASE_OUT };
}

/** Length of C1's route in metres, and the eased speed it needs over the window (the cruise speed is the peak). */
export function c1Route(frames = windowFrames(cutFrames(10))): { length: number; cruise: number } {
  const length = curve(C1_ROUTE).s.at(-1)!, seconds = (frames - 1) / 60;
  return { length, cruise: length / (seconds * (1 - HANDLE / (frames - 1) / 2 - C1_EASE_OUT / 2)) };
}

// ---- C3 and C4: the fall, from the street and from the other end -----------------------------------------------------

/** The street camera pushes in this far over C3 (it starts 170 m from the tower and the rule is 150 m or more). */
const C3_PUSH = 15;
/**
 * The azimuth the tower really falls along in the sim, atan2(z, x) in degrees. The crown pixels of the V3b preview (window frames 96,
 * 108 and 126) fit 85, 86 and 93 degrees, the crown 229, 226 and 221 m up and 64, 76 and 85 m out from the tower's middle (a 219 m rod
 * leaning 17, 20 and 23 degrees), not the planned `fall` (123 degrees, towards the nearest street point).
 */
export const C3_FALL_AZIMUTH = 88;
/**
 * C3's look: the street key's eye with a slow push in toward the tower along the ground, and the aim following the fall (window
 * frames: G is at 40, the crown is over the street by about 105 and the tower is down by about 265). Low on the ring's blasts, then
 * tilting up from 45 to about 48 degrees by 100 so that the crown, 60 degrees up as seen from the eye, stays in the central 80% of the
 * frame through its swing (the crown is out of the top of the frame until about 65), down and round to the tower lying across the
 * street by 310. `y` is the height aimed at; `along` the metres from the tower's middle along the real fall azimuth, `lie` the
 * share of the way from the tower's middle to where it lies.
 */
const C3_AIM: ({ frame: number; y: number } & ({ along: number } | { lie: number }))[] = [
  { frame: 0, y: 85, along: 0 }, { frame: 45, y: 85, along: 0 }, { frame: 70, y: 144, along: 0 }, { frame: 100, y: 172, along: 30 },
  { frame: 180, y: 160, along: 70 }, { frame: 230, y: 118, along: 100 },
  { frame: 265, y: 100, lie: 0.6 }, { frame: 310, y: 40, lie: 1 }, { frame: windowFrames(cutFrames(8)) - 1, y: 35, lie: 1 },
];
export function c3Camera(c: Candidate, frames = windowFrames(cutFrames(8))): CameraPath {
  const k = streetKey(c);
  const d = normalize(sub(k.target, k.eye));
  const push = scale([d[0], 0, d[2]] as Vec3, C3_PUSH);
  const lying = lyingCentre(c);
  const az = (C3_FALL_AZIMUTH * Math.PI) / 180;
  return {
    frames,
    keys: C3_AIM.map((a) => {
      const [x, z] = 'along' in a
        ? [c.centroid[0] + Math.cos(az) * a.along, c.centroid[1] + Math.sin(az) * a.along]
        : [c.centroid[0] + (lying[0] - c.centroid[0]) * a.lie, c.centroid[1] + (lying[1] - c.centroid[1]) * a.lie];
      return { frame: a.frame, eye: add(k.eye, scale(push, a.frame / (frames - 1))), target: [x, a.y, z] as Vec3 };
    }),
  };
}

/**
 * Where the fallen tower lies, x z: the street point and 6 m on along the fall. The probe's straight-down frames (V3a, `top` strips
 * of the T3 ring-s40 runs) show the blue body lying from the tower's base across the street, its middle on the street point,
 * 120 m long, with the crown end up on the Marina One blocks.
 */
export function lyingCentre(c: Candidate): V2 {
  return [c.streetPoint[0] + c.fall[0] * 6, c.streetPoint[1] + c.fall[1] * 6];
}

/** The fallen tower's length in metres: the 219 m rod the V3b crown fit gave (it falls from its base along `C3_FALL_AZIMUTH`). */
export const LYING_LENGTH = 219;
/** Where the fallen tower's middle lies, x z: half its length out from the tower's middle along the real fall azimuth. */
export function lyingMiddle(c: Candidate): V2 {
  const az = (C3_FALL_AZIMUTH * Math.PI) / 180;
  return [c.centroid[0] + Math.cos(az) * LYING_LENGTH / 2, c.centroid[1] + Math.sin(az) * LYING_LENGTH / 2];
}

/** The game's sun, as `SUN` in src/render/scene.ts (compass bearing, 0 = north, 90 = east; elevation above the horizon), which a test keeps in sync. */
export const SUN_AT = { bearingDeg: 112.5, elevationDeg: 50 };
/** The sun's horizontal direction towards it, x z (x east, z south), a unit vector. */
export function sunward(): V2 {
  const b = (SUN_AT.bearingDeg * Math.PI) / 180;
  return [Math.sin(b), -Math.cos(b)];
}

/**
 * C4: a wide hold on the sunlit side. The sun stands east-south-east, so the camera is out over Marina Bay on the sun's side of the
 * fallen tower (its sun-facing side is the one in the light, and the sun is behind the lens), 44 m up and 215 m out, drifting in 25 m
 * and up 8 m. It aims 64 m up above the body's middle, a few degrees above the eye's level, so that the dark lawn and street take
 * only the bottom quarter of the frame and the sky and the lit towers the rest (aimed 12 m up, the first V3c run's footage averaged
 * luma 118 against C3's 134 in its last second; aimed 52 m up, 133). The 219 m body spans about 48% of the frame width at the start
 * and 54% at the end.
 */
const C4_VIEW = { distance: 215, push: 25, height: 44, rise: 8, targetY: 64 };
export function c4Camera(c: Candidate, frames = windowFrames(cutFrames(4))): CameraPath {
  const [mx, mz] = lyingMiddle(c), [sx, sz] = sunward();
  const eyeAt = (d: number, y: number): Vec3 => [mx + sx * d, y, mz + sz * d];
  const target: Vec3 = [mx, C4_VIEW.targetY, mz];
  return {
    frames,
    keys: [
      { frame: 0, eye: eyeAt(C4_VIEW.distance, C4_VIEW.height), target },
      { frame: frames - 1, eye: eyeAt(C4_VIEW.distance - C4_VIEW.push, C4_VIEW.height + C4_VIEW.rise), target },
    ],
  };
}

// ---- the primer, and C3's samples ---------------------------------------------------------------------------------------

/**
 * C3's `gone` check names Tower 3's backdrop item, which must be listed by `activated()` and 80% solid on a reference frame that
 * comes before the first action in the session aimed at the tower, and C2's weapons are aimed at it (`validateExpectations`).
 * So the gap between C1 and C2 holds a primer, as N2's does for NS Square: one cannon bore into the tower's back face 30 m up,
 * on the far side from the street, and C3's samples (see `goneSamples`) lie on the street half, 30 m beyond the bore's reach
 * (TARGET_MARGIN in payoff.ts), so the bore is not an action aimed at them. The first hit builds the tower into the grid.
 * Frames are C2 window frames: select 96 before it, fire 90 before, read the samples 20 frames in (C2's first aimed action is
 * the meteor at frame 36).
 */
export const PRIMER = { select: -96, use: -90, y: 30, standoff: 12, reference: 20, gap: 100 };

/** The point of the candidate's outline where the ray from its centroid away from the street leaves it, and the outward normal there. */
export function backSite(c: Candidate): { q: V2; n: V2 } {
  const { edges } = edgesOf(c.outline);
  const dx = -c.fall[0], dz = -c.fall[1];
  let best = Infinity, hit: { q: V2; n: V2 } | undefined;
  for (const e of edges) {
    const ex = e.b[0] - e.a[0], ez = e.b[1] - e.a[1], den = dx * ez - dz * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((e.a[0] - c.centroid[0]) * ez - (e.a[1] - c.centroid[1]) * ex) / den;
    const u = ((e.a[0] - c.centroid[0]) * dz - (e.a[1] - c.centroid[1]) * dx) / den;
    if (t > 0 && u >= 0 && u <= 1 && t < best) { best = t; hit = { q: [e.a[0] + ex * u, e.a[1] + ez * u], n: e.n }; }
  }
  if (!hit) throw new Error(`the ray away from the street never leaves ${c.label}'s outline`);
  return hit;
}

/** The primer's aim point (on the back face, PRIMER.y up). */
export function primerAim(c: Candidate): Vec3 {
  const { q, n } = backSite(c);
  return [q[0] + n[0] * 0.1, PRIMER.y, q[1] + n[1] * 0.1];
}

function primerActions(c: Candidate): TimedAction[] {
  const aim = primerAim(c), { n } = backSite(c);
  return [
    { at: PRIMER.select, do: { kind: 'select', tool: 'cannon' } },
    { at: PRIMER.use, do: { kind: 'use', tool: 'cannon', aim, from: add(aim, [n[0] * PRIMER.standoff, 8, n[1] * PRIMER.standoff]) } },
  ];
}

const insideOutline = (o: readonly V2[], x: number, z: number): boolean => {
  let inside = false;
  for (let i = 0, j = o.length - 1; i < o.length; j = i++) {
    const [xi, zi] = o[i], [xj, zj] = o[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};
const edgeDistance = (o: readonly V2[], x: number, z: number): number => {
  let d = Infinity;
  for (let i = 0; i < o.length; i++) {
    const [ax, az] = o[i], [bx, bz] = o[(i + 1) % o.length], ex = bx - ax, ez = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez)));
    d = Math.min(d, Math.hypot(x - ax - t * ex, z - az - t * ez));
  }
  return d;
};

/** Samples at six heights of 52% to 85% of the tower: on a slab level inside the outline and in the middle of the skin. */
const SAMPLE_SPAN = [0.52, 0.85] as const;
/** The slab of storey k is y 2 + 4k to 3 + 4k (0.5 m voxels); the skin is 1 m thick, 0.5 to 1.5 m inside the outline above the 15 m setback. */
const SKIN_DEPTH = 1;

/**
 * C3's `gone` points: Tower 3's street half (every point at least `margin` m south of the primer's aim, so that the primer is
 * outside the samples' bounding box grown by 30 m). Slab-level points on a grid inside the outline (1.5 m or more from its
 * edge) and skin points 6 m apart round it, at six heights of the upper shaft.
 */
export function goneSamples(c: Candidate, margin = 36): Vec3[] {
  const minZ = primerAim(c)[2] + margin;
  const ks = Array.from({ length: 6 }, (_, i) => Math.round((((SAMPLE_SPAN[0] + ((SAMPLE_SPAN[1] - SAMPLE_SPAN[0]) * i) / 5) * c.height) - 2) / 4));
  const xs = c.outline.map((p) => p[0]), zs = c.outline.map((p) => p[1]);
  const step = Math.min(5, Math.max(2.5, Math.sqrt(Math.abs(areaOf(c.outline)) / 60)));
  const out: Vec3[] = [];
  for (let x = Math.min(...xs); x <= Math.max(...xs); x += step) {
    for (let z = Math.max(minZ, Math.min(...zs)); z <= Math.max(...zs); z += step) {
      if (insideOutline(c.outline, x, z) && edgeDistance(c.outline, x, z) >= 1.5) for (const k of ks) out.push([x, 2 + 4 * k + 0.5, z]);
    }
  }
  const { edges } = edgesOf(c.outline);
  for (const e of edges) {
    for (let s = 3; s < e.len; s += 6) {
      const x = e.a[0] + e.d[0] * s - e.n[0] * SKIN_DEPTH, z = e.a[1] + e.d[1] * s - e.n[1] * SKIN_DEPTH;
      if (z >= minZ && insideOutline(c.outline, x, z)) for (const k of ks) out.push([x, 2 + 4 * k + 2, z]);
    }
  }
  return out;
}

// ---- session C ----------------------------------------------------------------------------------------------------------

/** Share of C3's samples that must have turned to air by the window's last frame. */
const C3_SHARE = 0.6;

/** Session C windows in order, with starts. */
export function windowsC(): ShotWindow[] {
  const t3 = candidate('t3'), layout = LAYOUTS['ring-s40'];
  const c2 = planC2();
  const topple = toppleActions(t3, layout);
  const samples = goneSamples(t3);
  const c2c3Gap = layout.settle - topple.timing.first;
  const c1Frames = windowFrames(cutFrames(10)), c2Frames = windowFrames(cutFrames(6));
  const c2Start = c1Frames + PRIMER.gap, c3Start = c2Start + c2Frames + c2c3Gap;
  const reference = c2Start + PRIMER.reference - c3Start;
  return chain([
    { id: 'C1', session: 'C', kind: 'drone', label: 'Central Boulevard street flight into Shenton Way and over Robinson Road', camera: c1Path(), cut: cutFrames(10), actions: [], checks: [] },
    {
      id: 'C2', session: 'C', kind: 'pov', label: 'Max mayhem, POV', camera: c2.camera, cut: cutFrames(6),
      actions: [...primerActions(t3), ...c2.actions], checks: c2.checks, impacts: c2.impacts,
    },
    {
      id: 'C3', session: 'C', kind: 'drone', label: `${t3.label} topples across ${t3.streetName}`, camera: c3Camera(t3), cut: cutFrames(8), actions: topple.actions,
      checks: [{ kind: 'gone', points: samples, min: Math.ceil(samples.length * 0.8), required: true, share: C3_SHARE, item: t3.item, reference }],
    },
    { id: 'C4', session: 'C', kind: 'drone', label: `The fallen tower across ${t3.streetName}, from the wide`, camera: c4Camera(t3), cut: cutFrames(4), actions: [], checks: [] },
  ], [PRIMER.gap, c2c3Gap, GAP]);
}

/** Buildings on the fall side the tower could bring down: tall, with a real footprint, in the sector within ±37° of the fall direction. */
export function dominoNeighbours(c: Candidate, limit = 4): { osm: string; name?: string; height: number; centroid: V2; distance: number; outline: V2[] }[] {
  const reach = c.height + 40;
  return buildingFootprints()
    .flatMap((b) => {
      const osm = (b as { osm?: string }).osm;
      if (!osm || b.height < 100 || Math.abs(areaOf(b.outer)) < 1000 || `osm:${osm}` === c.item) return [];
      const cen = centroidOf(b.outer);
      const dx = cen[0] - c.centroid[0], dz = cen[1] - c.centroid[1], d = Math.hypot(dx, dz);
      if (d < 60 || d > reach || (dx * c.fall[0] + dz * c.fall[1]) / d < 0.8) return [];
      return [{ osm, name: b.name, height: b.height, centroid: cen, distance: d, outline: b.outer }];
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit);
}

