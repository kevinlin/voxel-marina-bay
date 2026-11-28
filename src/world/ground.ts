// Land vs water: the ONE definition of solid ground (rendering and physics both read it).
//
// Plane is (x east, z south). Ring orientation convention used throughout: a ring with POSITIVE signed area
// (shoelace on [x, z]) has its interior on the right of the direction of travel as seen on a north-up map
// (clockwise on the map). OSM natural=coastline has water on its right, so a sea ring made from it is positive.
import { ShapeUtils, Vector2 } from 'three';
import type { GroundData, Polygon, Vec2 } from '../types';

/** Signed shoelace area of a ring (no repeated closing vertex). Positive = interior on the right on a north-up map. */
export function ringArea(r: Vec2[]): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return a / 2;
}

/** Area of a polygon: |outer| minus the holes. */
export function polygonArea(p: Polygon): number {
  let a = Math.abs(ringArea(p.outer));
  for (const h of p.holes) a -= Math.abs(ringArea(h));
  return a;
}

export function pointInRing(r: Vec2[], x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i];
    const [xj, zj] = r[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

export function pointInPolygon(p: Polygon, x: number, z: number): boolean {
  if (!pointInRing(p.outer, x, z)) return false;
  for (const h of p.holes) if (pointInRing(h, x, z)) return false;
  return true;
}

export function pointInPolygons(ps: Polygon[], x: number, z: number): boolean {
  for (const p of ps) if (pointInPolygon(p, x, z)) return true;
  return false;
}

// ---------------------------------------------------------------- clipping to the world box

export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export function rectOf(box: Vec2[]): Rect {
  const xs = box.map((p) => p[0]);
  const zs = box.map((p) => p[1]);
  return { x0: Math.min(...xs), z0: Math.min(...zs), x1: Math.max(...xs), z1: Math.max(...zs) };
}

/** Positive-orientation ring of a rectangle: NW -> NE -> SE -> SW. */
export function rectRing(r: Rect): Vec2[] {
  return [
    [r.x0, r.z0],
    [r.x1, r.z0],
    [r.x1, r.z1],
    [r.x0, r.z1],
  ];
}

/** Sutherland-Hodgman against an axis-aligned rectangle. Keeps the ring's orientation; may return []. */
export function clipRingToRect(ring: Vec2[], r: Rect): Vec2[] {
  const planes: { inside: (p: Vec2) => boolean; cut: (a: Vec2, b: Vec2) => Vec2 }[] = [
    { inside: (p) => p[0] >= r.x0, cut: (a, b) => [r.x0, a[1] + ((b[1] - a[1]) * (r.x0 - a[0])) / (b[0] - a[0])] },
    { inside: (p) => p[0] <= r.x1, cut: (a, b) => [r.x1, a[1] + ((b[1] - a[1]) * (r.x1 - a[0])) / (b[0] - a[0])] },
    { inside: (p) => p[1] >= r.z0, cut: (a, b) => [a[0] + ((b[0] - a[0]) * (r.z0 - a[1])) / (b[1] - a[1]), r.z0] },
    { inside: (p) => p[1] <= r.z1, cut: (a, b) => [a[0] + ((b[0] - a[0]) * (r.z1 - a[1])) / (b[1] - a[1]), r.z1] },
  ];
  let out = ring;
  for (const pl of planes) {
    const inp = out;
    out = [];
    for (let i = 0; i < inp.length; i++) {
      const cur = inp[i];
      const prev = inp[(i + inp.length - 1) % inp.length];
      const ci = pl.inside(cur);
      const pi = pl.inside(prev);
      if (ci) {
        if (!pi) out.push(pl.cut(prev, cur));
        out.push(cur);
      } else if (pi) out.push(pl.cut(prev, cur));
    }
    if (out.length === 0) return [];
  }
  return out;
}

/** Clip a polygon (outer + holes) to the rectangle. Returns null when nothing of the outer ring is left. */
export function clipPolygonToRect(p: Polygon, r: Rect): Polygon | null {
  const outer = clipRingToRect(p.outer, r);
  if (outer.length < 3 || Math.abs(ringArea(outer)) < 1e-9) return null;
  const holes = p.holes.map((h) => clipRingToRect(h, r)).filter((h) => h.length >= 3 && Math.abs(ringArea(h)) > 1e-9);
  return { outer, holes };
}

/** Where `p` (on the rectangle's boundary) sits along the perimeter walked NW -> NE -> SE -> SW. */
function perimeterT(p: Vec2, r: Rect): number {
  const w = r.x1 - r.x0;
  const h = r.z1 - r.z0;
  const eps = 1e-6;
  if (Math.abs(p[1] - r.z0) < eps) return p[0] - r.x0;
  if (Math.abs(p[0] - r.x1) < eps) return w + (p[1] - r.z0);
  if (Math.abs(p[1] - r.z1) < eps) return w + h + (r.x1 - p[0]);
  return 2 * w + h + (r.z1 - p[1]); // west edge
}

/**
 * Cut an open polyline (e.g. a coastline) to the rectangle. Returns the pieces inside it; the first and last
 * point of every piece lie exactly on the rectangle boundary.
 */
export function clipPolylineToRect(pts: Vec2[], r: Rect): Vec2[][] {
  const inside = (p: Vec2) => p[0] >= r.x0 && p[0] <= r.x1 && p[1] >= r.z0 && p[1] <= r.z1;
  const pieces: Vec2[][] = [];
  let cur: Vec2[] | null = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    // parametric clip (Liang-Barsky)
    let t0 = 0;
    let t1 = 1;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const tests: [number, number][] = [
      [-dx, a[0] - r.x0],
      [dx, r.x1 - a[0]],
      [-dz, a[1] - r.z0],
      [dz, r.z1 - a[1]],
    ];
    let ok = true;
    for (const [p, q] of tests) {
      if (p === 0) {
        if (q < 0) ok = false;
      } else {
        const t = q / p;
        if (p < 0) t0 = Math.max(t0, t);
        else t1 = Math.min(t1, t);
      }
    }
    if (!ok || t0 > t1) {
      if (cur && cur.length > 1) pieces.push(cur);
      cur = null;
      continue;
    }
    const snap = (t: number): Vec2 => {
      const x = a[0] + t * dx;
      const z = a[1] + t * dz;
      // land exactly on the edge we crossed
      return [Math.abs(x - r.x0) < 1e-9 ? r.x0 : Math.abs(x - r.x1) < 1e-9 ? r.x1 : x,
        Math.abs(z - r.z0) < 1e-9 ? r.z0 : Math.abs(z - r.z1) < 1e-9 ? r.z1 : z];
    };
    const start = t0 > 0 ? snap(t0) : a;
    const end = t1 < 1 ? snap(t1) : b;
    if (!cur) cur = [start];
    cur.push(end);
    if (t1 < 1) {
      pieces.push(cur);
      cur = null;
    }
  }
  if (cur && cur.length > 1) pieces.push(cur);
  // a piece that starts or ends inside the rectangle (open end) cannot be closed; callers drop those
  return pieces.filter((pc) => !(inside(pc[0]) && !onBoundary(pc[0], r)) && !(inside(pc[pc.length - 1]) && !onBoundary(pc[pc.length - 1], r)));
}

function onBoundary(p: Vec2, r: Rect): boolean {
  return p[0] === r.x0 || p[0] === r.x1 || p[1] === r.z0 || p[1] === r.z1;
}

/**
 * Water rings (positive orientation) for open coastline chains that have water on their right.
 * Each chain is cut to the rectangle; the sea is closed along the rectangle boundary going clockwise on the map.
 */
export function seaFromCoastline(chains: Vec2[][], box: Vec2[]): Vec2[][] {
  const r = rectOf(box);
  const w = r.x1 - r.x0;
  const h = r.z1 - r.z0;
  const total = 2 * (w + h);
  const corners: [number, Vec2][] = [
    [0, [r.x0, r.z0]],
    [w, [r.x1, r.z0]],
    [w + h, [r.x1, r.z1]],
    [2 * w + h, [r.x0, r.z1]],
  ];
  const pieces: Vec2[][] = [];
  for (const c of chains) pieces.push(...clipPolylineToRect(c, r));
  const entryT = pieces.map((p) => perimeterT(p[0], r));
  const exitT = pieces.map((p) => perimeterT(p[p.length - 1], r));
  const used = new Array(pieces.length).fill(false);
  const rings: Vec2[][] = [];
  for (let s = 0; s < pieces.length; s++) {
    if (used[s]) continue;
    const ring: Vec2[] = [];
    let i = s;
    let guard = 0;
    while (!used[i] && guard++ <= pieces.length) {
      used[i] = true;
      ring.push(...pieces[i]);
      // next piece: first entry met walking clockwise from this exit
      let best = -1;
      let bestD = Infinity;
      for (let j = 0; j < pieces.length; j++) {
        let d = entryT[j] - exitT[i];
        if (d < 0) d += total;
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
      const startT = exitT[i];
      const endT = startT + bestD;
      for (let lap = 0; lap < 2; lap++) {
        for (const [ct, cp] of corners) {
          const t = ct + lap * total;
          if (t > startT + 1e-9 && t < endT - 1e-9) ring.push(cp);
        }
      }
      i = best;
    }
    if (ring.length >= 3) rings.push(ring);
  }
  return rings;
}

// ---------------------------------------------------------------- boolean ops on rings (arrangement of directed edges)

const Q = 1e4; // vertex identity at 0.1 mm
const keyOf = (p: Vec2) => `${Math.round(p[0] * Q)},${Math.round(p[1] * Q)}`;

interface Edge {
  a: Vec2;
  b: Vec2;
  ak: string;
  bk: string;
  owner: number; // index of the polygon the edge came from
  shared: boolean; // another polygon has the same edge in the same direction: it is on the union boundary
  used: boolean;
}

/** Proper crossing of segments ab and cd (interior to both). */
function crossing(a: Vec2, b: Vec2, c: Vec2, d: Vec2): Vec2 | null {
  const rx = b[0] - a[0];
  const rz = b[1] - a[1];
  const sx = d[0] - c[0];
  const sz = d[1] - c[1];
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * sz - (c[1] - a[1]) * sx) / den;
  const u = ((c[0] - a[0]) * rz - (c[1] - a[1]) * rx) / den;
  const e = 1e-9;
  if (t <= e || t >= 1 - e || u <= e || u >= 1 - e) return null;
  return [a[0] + t * rx, a[1] + t * rz];
}

/**
 * Directed edges of the rings, split wherever one ring crosses another or has a vertex on another's edge,
 * with opposite coincident pairs cancelled and same-direction duplicates merged.
 */
function arrange(rings: { ring: Vec2[]; owner: number }[]): Edge[] {
  type Raw = { a: Vec2; b: Vec2; owner: number; splits: { t: number; p: Vec2 }[] };
  const raw: Raw[] = [];
  for (const { ring, owner } of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      if (keyOf(a) === keyOf(b)) continue;
      raw.push({ a, b, owner, splits: [] });
    }
  }
  const extra: Vec2[] = [];
  // proper crossings between edges of different rings
  for (let i = 0; i < raw.length; i++) {
    const e = raw[i];
    const ex0 = Math.min(e.a[0], e.b[0]);
    const ex1 = Math.max(e.a[0], e.b[0]);
    const ez0 = Math.min(e.a[1], e.b[1]);
    const ez1 = Math.max(e.a[1], e.b[1]);
    for (let j = i + 1; j < raw.length; j++) {
      const f = raw[j];
      if (f.owner === e.owner) continue;
      if (Math.max(f.a[0], f.b[0]) < ex0 || Math.min(f.a[0], f.b[0]) > ex1) continue;
      if (Math.max(f.a[1], f.b[1]) < ez0 || Math.min(f.a[1], f.b[1]) > ez1) continue;
      const p = crossing(e.a, e.b, f.a, f.b);
      if (!p) continue;
      extra.push(p);
      const te = Math.hypot(p[0] - e.a[0], p[1] - e.a[1]) / Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]);
      const tf = Math.hypot(p[0] - f.a[0], p[1] - f.a[1]) / Math.hypot(f.b[0] - f.a[0], f.b[1] - f.a[1]);
      e.splits.push({ t: te, p });
      f.splits.push({ t: tf, p });
    }
  }
  // vertices lying on an edge (T-junctions), via a coarse grid
  const verts = new Map<string, Vec2>();
  for (const { ring } of rings) for (const p of ring) if (!verts.has(keyOf(p))) verts.set(keyOf(p), p);
  for (const p of extra) if (!verts.has(keyOf(p))) verts.set(keyOf(p), p);
  const CELL = 64;
  const cellKey = (cx: number, cz: number) => `${cx},${cz}`;
  const grid = new Map<string, Vec2[]>();
  for (const p of verts.values()) {
    const k = cellKey(Math.floor(p[0] / CELL), Math.floor(p[1] / CELL));
    const l = grid.get(k);
    if (l) l.push(p);
    else grid.set(k, [p]);
  }
  const edges: Edge[] = [];
  for (const e of raw) {
    const { a, b } = e;
    const ak = keyOf(a);
    const bk = keyOf(b);
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len2 = dx * dx + dz * dz;
    const cx0 = Math.floor((Math.min(a[0], b[0]) - 0.01) / CELL);
    const cx1 = Math.floor((Math.max(a[0], b[0]) + 0.01) / CELL);
    const cz0 = Math.floor((Math.min(a[1], b[1]) - 0.01) / CELL);
    const cz1 = Math.floor((Math.max(a[1], b[1]) + 0.01) / CELL);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        for (const p of grid.get(cellKey(cx, cz)) ?? []) {
          const pk = keyOf(p);
          if (pk === ak || pk === bk) continue;
          const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2;
          if (t <= 0 || t >= 1) continue;
          const ex = a[0] + t * dx - p[0];
          const ez = a[1] + t * dz - p[1];
          if (ex * ex + ez * ez < 1e-6) e.splits.push({ t, p }); // within 1 mm of the segment
        }
      }
    }
    e.splits.sort((s, u) => s.t - u.t);
    let prev = a;
    let prevK = ak;
    for (const s of e.splits) {
      const sk = keyOf(s.p);
      if (sk === prevK) continue;
      edges.push({ a: prev, b: s.p, ak: prevK, bk: sk, owner: e.owner, shared: false, used: false });
      prev = s.p;
      prevK = sk;
    }
    edges.push({ a: prev, b, ak: prevK, bk, owner: e.owner, shared: false, used: false });
  }
  // cancel opposite pairs, merge same-direction duplicates
  const byDir = new Map<string, Edge>();
  for (const e of edges) {
    const k = `${e.ak}>${e.bk}`;
    const first = byDir.get(k);
    if (first) first.shared = true;
    else byDir.set(k, e);
  }
  const live: Edge[] = [];
  for (const [k, e] of byDir) {
    if (byDir.has(`${e.bk}>${e.ak}`)) continue;
    live.push(e);
  }
  return live;
}

/** Walk the edges into rings, always taking the sharpest turn toward the interior (keeps pinch points apart). */
function traceRings(live: Edge[]): Vec2[][] {
  const out = new Map<string, Edge[]>();
  for (const e of live) {
    const l = out.get(e.ak);
    if (l) l.push(e);
    else out.set(e.ak, [e]);
  }
  const traced: Vec2[][] = [];
  for (const start of live) {
    if (start.used) continue;
    const ring: Vec2[] = [];
    let e: Edge | undefined = start;
    while (e && !e.used) {
      e.used = true;
      ring.push(e.a);
      const cands: Edge[] = (out.get(e.bk) ?? []).filter((c) => !c.used);
      if (cands.length === 0) break;
      const din: Vec2 = [e.b[0] - e.a[0], e.b[1] - e.a[1]];
      let best: Edge | undefined;
      let bestTurn = -Infinity;
      for (const c of cands) {
        const dout: Vec2 = [c.b[0] - c.a[0], c.b[1] - c.a[1]];
        const turn = Math.atan2(din[0] * dout[1] - din[1] * dout[0], din[0] * dout[0] + din[1] * dout[1]);
        if (turn > bestTurn) {
          bestTurn = turn;
          best = c;
        }
      }
      e = best;
    }
    if (ring.length >= 3 && Math.abs(ringArea(ring)) > 1e-6) traced.push(ring);
  }
  return traced;
}

/** Positive rings are outlines, negative rings are holes inside the smallest outline that contains them. */
function assemble(traced: Vec2[][]): Polygon[] {
  const outers: { ring: Vec2[]; area: number; holes: Vec2[][] }[] = [];
  const holes: Vec2[][] = [];
  for (const ring of traced) {
    const a = ringArea(ring);
    if (a > 0) outers.push({ ring, area: a, holes: [] });
    else holes.push(ring);
  }
  for (const h of holes) {
    let best: (typeof outers)[number] | undefined;
    for (const o of outers) {
      if (best && o.area >= best.area) continue;
      let inside = 0;
      for (const p of h) if (pointInRing(o.ring, p[0], p[1])) inside++;
      if (inside * 2 > h.length) best = o;
    }
    best?.holes.push(h);
  }
  return outers.map((o) => ({ outer: o.ring, holes: o.holes }));
}

function orient(ring: Vec2[], sign: 1 | -1): Vec2[] {
  return Math.sign(ringArea(ring)) === sign ? ring.slice() : ring.slice().reverse();
}

/** Rings of a polygon clipped to the rect: outer positive, holes negative. */
function ringsOfClipped(polys: Polygon[], r: Rect): { ring: Vec2[]; owner: number }[] {
  const rings: { ring: Vec2[]; owner: number }[] = [];
  polys.forEach((wp, owner) => {
    const c = clipPolygonToRect(wp, r);
    if (!c) return;
    rings.push({ ring: orient(c.outer, 1), owner });
    for (const hole of c.holes) rings.push({ ring: orient(hole, -1), owner });
  });
  return rings;
}

/**
 * Union of polygons clipped to `box` (outer rings positive, holes negative on input). Overlapping polygons are
 * merged; polygons that only share an edge or a corner become one. Output polygons are disjoint.
 */
export function unionPolygons(polys: Polygon[], box: Vec2[]): Polygon[] {
  const r = rectOf(box);
  const rings = ringsOfClipped(polys, r);
  const live = arrange(rings);
  // an edge strictly inside another polygon is interior to the union
  const keep = live.filter((e) => {
    if (e.shared) return true;
    const mx = (e.a[0] + e.b[0]) / 2;
    const mz = (e.a[1] + e.b[1]) / 2;
    for (let i = 0; i < polys.length; i++) {
      if (i === e.owner) continue;
      if (pointInPolygon(polys[i], mx, mz)) return false;
    }
    return true;
  });
  return assemble(traceRings(keep));
}

/**
 * Land = the box minus all water, as polygons with holes.
 *
 * Directed-edge arrangement: the box ring (interior on its right) plus every water ring reversed (land on
 * its right). Edges that coincide in opposite directions (water meeting the box edge, or two water bodies
 * sharing a shore) cancel. What is left are the land boundaries. Overlapping water polygons are merged first.
 */
export function computeLand(box: Vec2[], water: Polygon[]): Polygon[] {
  const r = rectOf(box);
  const merged = unionPolygons(water, box);
  const rings: { ring: Vec2[]; owner: number }[] = [{ ring: rectRing(r), owner: 0 }];
  merged.forEach((p, i) => {
    rings.push({ ring: orient(p.outer, 1).reverse(), owner: i + 1 });
    for (const h of p.holes) rings.push({ ring: orient(h, -1).reverse(), owner: i + 1 });
  });
  return assemble(traceRings(arrange(rings)));
}

// ---------------------------------------------------------------- triangles for rendering and physics

/**
 * Flat x,z triangles of the land, holes respected. Every triangle is wound to face +y
 * (x east, z south, so it is counter-clockwise on a north-up map).
 */
export function landTriangles(g: GroundData): Float32Array {
  const out: number[] = [];
  for (const poly of g.land) {
    if (poly.outer.length < 3) continue;
    const contour = poly.outer.map((p) => new Vector2(p[0], p[1]));
    const holes = poly.holes.map((h) => h.map((p) => new Vector2(p[0], p[1])));
    const faces = ShapeUtils.triangulateShape(contour, holes); // may drop a repeated closing vertex in place
    const pts = contour.concat(...holes);
    for (const f of faces) {
      let [a, b, c] = f.map((i) => pts[i]);
      // (b - a) x (c - a) has +y component = (bz - az) * (cx - ax) - (bx - ax) * (cz - az); flip if it is negative
      if ((b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y) < 0) [b, c] = [c, b];
      out.push(a.x, a.y, b.x, b.y, c.x, c.y);
    }
  }
  return Float32Array.from(out);
}
