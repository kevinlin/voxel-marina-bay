// Row V3a probe for session C: plays the whole session prelude (C1's frames, C2's actions) and then the topple of a candidate tower
// with C3's and C4's planned windows in place, on the real built game, and measures what happens.
//
//   npx tsx trailer/probe-c.ts --run t3:m3-c24 [--run t2:m0-c24 ...]   # one fresh page per run, in one browser
//   npx tsx trailer/probe-c.ts --merge                                   # runs/*.json -> probe.json
//   npx tsx trailer/probe-c.ts --run 't3:ring-s40#real'                   # V3b: the session as `windowsC()` has it (#real-noprimer: without the primer)
//   PROBE_OUT=<dir> ...                                                  # write there instead of .handoff/evidence/V3a
//
// Serves the existing dist/ with `vite preview` on a free port (never 4173), opens headed Chrome at 1280x720 and drives
// window.__marina as trailer/capture.ts does: view(), the window's actions, stepFrame(), per frame. It builds nothing.
// Output (only under .handoff/evidence/V3a/): runs/<cand>-<layout>.json and the strips as JPG contact sheets, 10 fps per camera:
// the camera alternates between the street-level view and the wide view on every third frame (the camera does not change the
// simulation), the session frame number drawn on each tile.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from '@playwright/test';
import sharp from 'sharp';
import { add, dist, inCentralView, lookPose, normalize, sampleCamera, scale, screenOf, sub, type CameraPath, type Key, type Vec3 } from './camera';
import { attributeImpacts, evaluateImpacts, evaluateSpread, type AttributedImpact } from './payoff';
import { candidate, dominoNeighbours, LAYOUTS, planC2, streetKey, toppleActions, wideKey, windowsC, C2_PLAN, PRIMER, type CandidateId } from './shots-c';
import { hudAt, poseAt, resolveUse, type ShotWindow } from './shots';
import { buildingFootprints } from './places';
import { TOWERS } from '../src/landmarks/towers/marina-south';
import { HANDLE, WARMUP, cutFrames, cutRange, scheduleActions, sessionLength, windowFrames, windowRange } from './timeline';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.env.PROBE_OUT ? path.resolve(process.env.PROBE_OUT) : path.join(ROOT, '.handoff', 'evidence', 'V3a');
const HOST = '127.0.0.1';
const E2E_PORT = 4173;
const VIEWPORT = { width: 1280, height: 720 };
/** debris.ts BODY_LIMIT */
const BODY_CAP = 150;
const RUN_CAP_MS = 30 * 60_000;
const REPORT_EVERY = 6;
const SNAP_EVERY = 2;

/**
 * Session C as this probe runs it (V3a's draft, moved here from shots-c.ts when V3b built the real session): C1 as `windowsC()`
 * has it, C2 as planned (no primer), C3 (a street-level camera that pushes in 20 m; the topple of the candidate is prepared in the
 * unsaved frames before it, `layout.settle` frames after C2 ends, and G falls at window frame `layout.g`) and C4 (the wide view, no
 * actions), C4 starting 6 unsaved frames after C3.
 */
function windowsCDraft(id: CandidateId, layoutId: string): ShotWindow[] {
  const c = candidate(id), layout = LAYOUTS[layoutId];
  if (!layout) throw new Error(`no layout "${layoutId}"`);
  const c1 = windowsC()[0];
  const c2 = planC2();
  const topple = toppleActions(c, layout);
  const street = streetKey(c), wide = wideKey(c);
  const push = (k: Key, m: number): Key => {
    const d = normalize(sub(k.target, k.eye));
    return { eye: add(k.eye, scale([d[0], 0, d[2]] as Vec3, m)), target: k.target };
  };
  const c3Frames = windowFrames(cutFrames(8)), c4Frames = windowFrames(cutFrames(4));
  const c3Camera: CameraPath = { frames: c3Frames, keys: [{ frame: 0, ...street }, { frame: c3Frames - 1, ...push(street, 20) }] };
  const c4Camera: CameraPath = { frames: c4Frames, keys: [{ frame: 0, ...wide }, { frame: c4Frames - 1, eye: add(wide.eye, [0, 20, 0]), target: wide.target }] };
  const defs: Omit<ShotWindow, 'start'>[] = [
    { ...c1, label: 'Central Boulevard street flight' },
    { id: 'C2', session: 'C', kind: 'pov', label: 'Max mayhem, POV (draft)', camera: c2.camera, cut: cutFrames(6), actions: c2.actions, checks: c2.checks, impacts: c2.impacts },
    { id: 'C3', session: 'C', kind: 'drone', label: `${c.label} topples across ${c.streetName} (draft, ${layoutId}; G at window frame ${topple.timing.detonate})`, camera: c3Camera, cut: cutFrames(8), actions: topple.actions, checks: [] },
    { id: 'C4', session: 'C', kind: 'drone', label: 'The end of the fall (draft)', camera: c4Camera, cut: cutFrames(4), actions: [], checks: [] },
  ];
  const gaps = [6, layout.settle - topple.timing.first, 6];
  let start = 0;
  return defs.map((d, i) => {
    const w: ShotWindow = { ...d, start };
    start = windowRange(w).end + gaps[i];
    return w;
  });
}

const t0 = Date.now();
const log = (m: string) => console.log(`[probe-c +${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const withTimeout = <T,>(p: Promise<T>, ms: number, what: string): Promise<T> => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timed out after ${ms / 1000}s: ${what}`)), ms))]);

async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen(0, HOST, () => { const { port: p } = server.address() as { port: number }; server.close(() => resolve(p)); });
    });
    if (port !== E2E_PORT) return port;
  }
}
async function startPreview(port: number): Promise<ChildProcess> {
  const vite = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(process.execPath, [vite, 'preview', '--host', HOST, '--port', String(port), '--strictPort'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
  let exited = false;
  child.once('exit', () => (exited = true));
  for (let i = 0; i < 100; i++) {
    if (exited) throw new Error('vite preview exited before it answered');
    try { if ((await fetch(`http://${HOST}:${port}/`)).ok) return child; } catch { /* not listening yet */ }
    await sleep(300);
  }
  child.kill();
  throw new Error('vite preview did not answer');
}

// ---- the page side -------------------------------------------------------------------------------------------------

const PAGE_SOURCE = `
window.__pp = { sets: [], lastHit: null, problems: [] };
(() => {
  const push = (m) => window.__pp.problems.push(m);
  const Native = window.Worker;
  window.Worker = class extends Native {
    constructor(...args) { super(...args); this.addEventListener('error', (e) => push('worker error: ' + e.message)); }
  };
  document.addEventListener('webglcontextlost', () => push('WebGL context lost'), true);
})();
window.__ppSets = (sets) => { window.__pp.sets = sets.map((s) => ({ key: s.key, item: s.item, pts: s.pts, auto: s.auto, ref: null, solid: 0, gone: 0, firstAir: null, refFrame: null })); };
function ppRead(s, frame, refNow) {
  const m = window.__marina;
  if (s.ref === null) {
    if (s.auto ? !m.activated().includes(s.item) : !refNow) return;
    const v = s.pts.map((p) => (m.voxelAt(p) !== 0 ? 1 : 0));
    const n = v.reduce((a, b) => a + b, 0);
    if (n === 0) return;
    s.ref = v; s.solid = n; s.refFrame = frame;
    return;
  }
  let gone = 0; const fresh = [];
  for (let i = 0; i < s.pts.length; i++) {
    if (s.ref[i] && m.voxelAt(s.pts[i]) === 0) { gone++; if (s.firstAir === null && fresh.length < 6) fresh.push(s.pts[i]); }
  }
  s.gone = gone;
  if (gone > 0 && s.firstAir === null) s.firstAir = { frame, gone, points: fresh };
}
function ppRefine(a) {
  const m = window.__marina;
  const [nx, nz] = [a.n[0], a.n[2]];
  for (let t = a.reach; t > -8; t -= 0.1) {
    const q = [a.p[0] + nx * t, a.p[1], a.p[2] + nz * t];
    if (m.voxelAt(q) !== 0) return [a.p[0] + nx * (t + 0.1), a.p[1], a.p[2] + nz * (t + 0.1)];
  }
  return null;
}
window.__ppFrame = async (p) => {
  const m = window.__marina, pp = window.__pp;
  if (p.hud !== undefined) m.capture({ hud: p.hud });
  m.view(p.eye, p.target);
  const acts = [];
  for (const a of p.acts) {
    if (a.kind === 'select') { m.select(a.tool); acts.push({ kind: a.kind, tool: a.tool }); }
    else if (a.kind === 'use') { m.useTool(a.tool, a.from, a.dir); acts.push({ kind: a.kind, tool: a.tool }); }
    else if (a.kind === 'place') {
      const q = a.refine ? ppRefine(a) : a.p;
      acts.push({ kind: a.kind, ok: q ? m.placeCharge(q, a.n) : false, refined: !!a.refine && !!q, at: q || a.p });
    }
    else if (a.kind === 'detonate') { m.detonate(); acts.push({ kind: a.kind }); }
  }
  await m.stepFrame();
  const out = { f: p.f, acts };
  const lh = m.lastHit();
  if (lh && (!pp.lastHit || lh.item !== pp.lastHit.item || lh.p.some((v, i) => v !== pp.lastHit.p[i]))) { pp.lastHit = lh; out.hit = { p: lh.p, item: lh.item, backdrop: lh.backdrop }; }
  for (const s of pp.sets) if (p.read.includes(s.key)) ppRead(s, p.f, p.refKey === s.key);
  if (p.report) out.sets = pp.sets.map((s) => ({ key: s.key, solid: s.solid, gone: s.gone, ref: s.ref !== null, refFrame: s.refFrame, firstAir: s.firstAir }));
  if (p.stats) { const st = m.stats(); out.stats = { bodies: st.bodies, awake: st.awake }; }
  if (p.refKey || p.report) out.activated = m.activated();
  if (p.dump) out.dump = window.__ppDump(p.dump.box, p.dump.ys);
  if (p.snap) out.jpg = document.querySelector('canvas').toDataURL('image/jpeg', 0.6);
  return out;
};
window.__ppDump = (box, ys) => {
  const m = window.__marina, out = {};
  for (const y of ys) {
    const lines = [];
    for (let z = box[2]; z <= box[3]; z += 2) { let r = ''; for (let x = box[0]; x <= box[1]; x += 2) { const v = m.voxelAt([x, y, z]); r += v === 0 ? '.' : String.fromCharCode(48 + (v % 40)); } lines.push(r); }
    out['y' + y] = lines;
  }
  return out;
};
window.__ppColumn = (x, z, y0, y1) => {
  const m = window.__marina, runs = [];
  let start = null;
  for (let y = y0; y <= y1; y += 0.5) {
    const solid = m.voxelAt([x, y, z]) !== 0;
    if (solid && start === null) start = y;
    if (!solid && start !== null) { runs.push([start, y - 0.5]); start = null; }
  }
  if (start !== null) runs.push([start, y1]);
  return runs;
};
window.__ppBatch = async (plans) => { const out = []; for (const p of plans) out.push(await window.__ppFrame(p)); return out; };
`;

// ---- sample points ---------------------------------------------------------------------------------------------------

type V2 = [number, number];
const inside = (poly: readonly V2[], x: number, z: number): boolean => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
};
const area = (o: readonly V2[]): number => Math.abs(o.reduce((s, [x0, z0], i) => { const [x1, z1] = o[(i + 1) % o.length]; return s + x0 * z1 - x1 * z0; }, 0)) / 2;

/**
 * A fixed set of points inside a footprint: a grid on the slab planes (y = 2 + 4k + 0.25) and points 0.5 m inside the skin at
 * mid-floor, at six heights evenly spaced between `lo` and `hi` of the height. Only the points solid at the reference count.
 */
function samplePoints(outline: readonly V2[], height: number, lo: number, hi: number): Vec3[] {
  const ks = Array.from({ length: 6 }, (_, i) => Math.round((((lo + ((hi - lo) * i) / 5) * height) - 2) / 4));
  const xs = outline.map((p) => p[0]), zs = outline.map((p) => p[1]);
  const step = Math.min(5, Math.max(2.5, Math.sqrt(area(outline) / 60)));
  const pts: Vec3[] = [];
  for (let x = Math.min(...xs); x <= Math.max(...xs); x += step) for (let z = Math.min(...zs); z <= Math.max(...zs); z += step) if (inside(outline, x, z)) for (const k of ks) pts.push([x, 2 + 4 * k + 0.25, z]);
  const sign = Math.sign(outline.reduce((s, [x0, z0], i) => { const [x1, z1] = outline[(i + 1) % outline.length]; return s + x0 * z1 - x1 * z0; }, 0));
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const d: V2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], n: V2 = [sign * d[1], -sign * d[0]];
    for (let s = 3; s < len; s += 6) for (const k of ks) pts.push([a[0] + d[0] * s - n[0] * 0.5, 2 + 4 * k + 2, a[1] + d[1] * s - n[1] * 0.5]);
  });
  return pts;
}

// ---- strips ----------------------------------------------------------------------------------------------------------

interface Snap { f: number; cam: 'street' | 'wide' | 'top' | 'c2'; jpg: Buffer }
const TILE = { w: 256, h: 144, cols: 5, rows: 6 };

/** Straight-down view from 1000 m over the street point nearest the tower (tilted 1 degree, the fall direction up on the tile). */
function topKey(c: ReturnType<typeof candidate>): Key {
  const [fx, fz] = c.fall;
  const target: Vec3 = [c.streetPoint[0], 0, c.streetPoint[1]];
  return { eye: [target[0] - fx * 20, 1000, target[2] - fz * 20], target };
}
/** The top tile is this centred square of the 1280x720 frame (about 460 m a side at the street). */
const TOP_CROP = 640;
const TOP_TILE = { w: 288, h: 288, cols: 5, rows: 4 };

interface Overlay { (cam: Snap['cam'], w: number, h: number): string; keys: { street: Key; wide: Key; top: Key }; polylines: { street: Vec3[]; outline: Vec3[] } }
/** Street centreline (cyan, ground; magenta, 120 m up) and tower footprint (white) drawn on the street, wide and top tiles, so that a fall across the street can be read off. */
function overlayFor(cand: ReturnType<typeof candidate>, keys: { street: Key; wide: Key; top: Key }): Overlay {
  const ground = 2.2;
  const dense = (poly: readonly [number, number][], close: boolean, y = ground): Vec3[] => {
    const pts: Vec3[] = [];
    const n = poly.length - (close ? 0 : 1);
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4));
      for (let k = 0; k < steps; k++) pts.push([a[0] + ((b[0] - a[0]) * k) / steps, y, a[1] + ((b[1] - a[1]) * k) / steps]);
    }
    if (!close) pts.push([poly[poly.length - 1][0], y, poly[poly.length - 1][1]]);
    return pts;
  };
  const line = dense(cand.street as [number, number][], false), line120 = dense(cand.street as [number, number][], false, 120), foot = dense(cand.outline as [number, number][], true);
  const fn = ((cam, w, h) => {
    const key = cam === 'street' ? keys.street : cam === 'wide' ? keys.wide : cam === 'top' ? keys.top : undefined;
    if (!key) return '';
    const pose = lookPose(key.eye, key.target);
    const path = (pts: Vec3[], close: boolean) => {
      const d = pts.map((q) => screenOf(pose, q)).map((q) => (q ? `${((q.x + 1) / 2 * w).toFixed(1)},${((1 - q.y) / 2 * h).toFixed(1)}` : null));
      return d.filter((q): q is string => q !== null).map((q, i) => `${i ? 'L' : 'M'}${q}`).join(' ') + (close ? ' Z' : '');
    };
    const upper = cam === 'street' ? '' : `<path d="${path(line120, false)}" fill="none" stroke="#ff4dd2" stroke-width="${cam === 'top' ? 1.4 : 1.2}" stroke-opacity="0.85"/>`;
    return `${upper}<path d="${path(line, false)}" fill="none" stroke="#00e5ff" stroke-width="${cam === 'top' ? 1.6 : 1.5}" stroke-opacity="0.9"/><path d="${path(foot, true)}" fill="none" stroke="#ffffff" stroke-width="${cam === 'top' ? 1.6 : 1.2}" stroke-opacity="0.8"/>`;
  }) as Overlay;
  fn.keys = keys;
  fn.polylines = { street: line, outline: foot };
  return fn;
}

async function writeStrips(snaps: Snap[], prefix: string, overlay?: Overlay): Promise<string[]> {
  const files: string[] = [];
  for (const cam of ['street', 'wide', 'top', 'c2'] as const) {
    const list = snaps.filter((s) => s.cam === cam).sort((a, b) => a.f - b.f);
    const T = cam === 'top' ? TOP_TILE : TILE;
    const per = T.cols * T.rows;
    for (let page = 0; page * per < list.length; page++) {
      const chunk = list.slice(page * per, (page + 1) * per);
      const rows = Math.ceil(chunk.length / T.cols);
      const tiles = await Promise.all(chunk.map(async (s, i) => {
        const label = (w: number, h: number) => `<rect x="0" y="0" width="86" height="26" fill="#000" fill-opacity="0.78"/><text x="5" y="20" font-family="Helvetica, Arial, sans-serif" font-size="20" font-weight="bold" fill="#ffe14d">f${s.f}</text>${overlay?.(s.cam, w, h) ?? ''}`;
        let input: Buffer;
        if (cam === 'top') {
          const meta = await sharp(s.jpg).metadata();
          const W = meta.width!, H = meta.height!;
          const left = Math.round((W - TOP_CROP) / 2), topPx = Math.round((H - TOP_CROP) / 2);
          // the overlay is drawn on the full frame, then the square is cut out
          const full = await sharp(s.jpg).composite([{ input: Buffer.from(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">${overlay?.('top', W, H) ?? ''}</svg>`) }]).toBuffer();
          const crop = await sharp(full).extract({ left, top: topPx, width: TOP_CROP, height: TOP_CROP }).resize(T.w, T.h).toBuffer();
          input = await sharp(crop).composite([{ input: Buffer.from(`<svg width="${T.w}" height="${T.h}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="86" height="26" fill="#000" fill-opacity="0.78"/><text x="5" y="20" font-family="Helvetica, Arial, sans-serif" font-size="20" font-weight="bold" fill="#ffe14d">f${s.f}</text></svg>`) }]).jpeg({ quality: 80 }).toBuffer();
        } else {
          const base = await sharp(s.jpg).resize(T.w, T.h, { fit: 'fill' }).jpeg({ quality: 78 }).toBuffer();
          input = await sharp(base).composite([{ input: Buffer.from(`<svg width="${T.w}" height="${T.h}" xmlns="http://www.w3.org/2000/svg">${label(T.w, T.h)}</svg>`) }]).jpeg({ quality: 78 }).toBuffer();
        }
        return { input, left: (i % T.cols) * T.w, top: Math.floor(i / T.cols) * T.h };
      }));
      const name = `${prefix}-${cam}-${page + 1}.jpg`;
      await sharp({ create: { width: T.cols * T.w, height: rows * T.h, channels: 3, background: '#000' } }).composite(tiles).jpeg({ quality: 80 }).toFile(path.join(OUT, name));
      files.push(name);
    }
  }
  return files;
}

/**
 * When does the fallen mass cross the street centreline? On the straight-down frames (one every 6 session frames): the pixels
 * that differ from the last frame before G, inside the corridor round the fall axis and on the far side of the street line
 * (8 px margin), counted after a 4-neighbour erosion. The first frame at or over `threshold` that is followed by another
 * such frame is the crossing. The street line is the ground-level centreline, so a crown high above it reads a little late.
 */
async function crossingFromTop(snaps: Snap[], cand: ReturnType<typeof candidate>, overlay: Overlay, detonate: number): Promise<Record<string, unknown>> {
  const THRESHOLD = 200, MARGIN = 8, HALF_CORRIDOR = 100, DIFF = 45, DARK = 12;
  const lum = (b: Buffer, i: number) => 0.3 * b[i] + 0.59 * b[i + 1] + 0.11 * b[i + 2];
  const tops = snaps.filter((s) => s.cam === 'top').sort((a, b) => a.f - b.f);
  const refSnap = [...tops].reverse().find((s) => s.f < detonate);
  if (!refSnap || tops.length < 3) return { error: 'no straight-down frame before G' };
  const meta = await sharp(refSnap.jpg).metadata();
  const W = meta.width!, H = meta.height!;
  const left = Math.round((W - TOP_CROP) / 2), topPx = Math.round((H - TOP_CROP) / 2);
  const pose = lookPose(overlay.keys.top.eye, overlay.keys.top.target);
  const toPx = (p: Vec3): [number, number] | undefined => { const q = screenOf(pose, p); return q ? [((q.x + 1) / 2) * W - left, ((1 - q.y) / 2) * H - topPx] : undefined; };
  const pts = overlay.polylines.street.map(toPx).filter((q): q is [number, number] => !!q);
  const yAt = (x: number): number => {
    for (let i = 0; i + 1 < pts.length; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
      if ((x >= x0 && x <= x1) || (x >= x1 && x <= x0)) return x1 === x0 ? y0 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
    return x < Math.min(...pts.map((q) => q[0])) ? pts.reduce((a, q) => (q[0] < a[0] ? q : a))[1] : pts.reduce((a, q) => (q[0] > a[0] ? q : a))[1];
  };
  const cen = toPx([cand.centroid[0], 2, cand.centroid[1]])!;
  const x0 = Math.max(1, Math.round(cen[0] - HALF_CORRIDOR)), x1 = Math.min(TOP_CROP - 2, Math.round(cen[0] + HALF_CORRIDOR));
  const decode = async (s: Snap) => (await sharp(s.jpg).extract({ left, top: topPx, width: TOP_CROP, height: TOP_CROP }).raw().toBuffer());
  const ref = await decode(refSnap);
  const series: [number, number][] = [];
  for (const s of tops) {
    if (s.f < refSnap.f - 12) continue;
    const buf = await decode(s);
    const m = new Uint8Array(TOP_CROP * TOP_CROP);
    for (let x = x0; x <= x1; x++) {
      const yMax = Math.floor(yAt(x) - MARGIN);
      for (let y = 1; y < Math.min(yMax, TOP_CROP - 1); y++) {
        const i = (y * TOP_CROP + x) * 3;
        if (Math.max(Math.abs(buf[i] - ref[i]), Math.abs(buf[i + 1] - ref[i + 1]), Math.abs(buf[i + 2] - ref[i + 2])) > DIFF && lum(buf, i) >= lum(ref, i) - DARK) m[y * TOP_CROP + x] = 1;
      }
    }
    let count = 0;
    for (let x = x0; x <= x1; x++) for (let y = 1; y < TOP_CROP - 1; y++) { const k = y * TOP_CROP + x; if (m[k] && m[k - 1] && m[k + 1] && m[k - TOP_CROP] && m[k + TOP_CROP]) count++; }
    series.push([s.f, count]);
  }
  const after = series.filter(([f]) => f > refSnap.f);
  const hit = after.findIndex(([, n], i) => n >= THRESHOLD && (after[i + 1]?.[1] ?? 0) >= THRESHOLD);
  return {
    basis: 'pixels that differ from the last straight-down frame before G and are not darker than it (shadows excluded), beyond the ground-level street centreline, in a corridor of +-100 px (about 70 m) round the fall axis, after erosion',
    threshold: THRESHOLD, referenceFrame: refSnap.f,
    baselineMax: Math.max(0, ...series.filter(([f]) => f <= refSnap.f).map(([, n]) => n)),
    firstFrame: hit >= 0 ? after[hit][0] : null, sinceG: hit >= 0 ? after[hit][0] - detonate : null,
    series,
  };
}

/** Items the way belongs to: a hero tower's landmark id when the way is one of its footprints, else the OSM item. */
const itemOfWay = (way: string): string => { const t = TOWERS.find((x) => x.osm.includes(way)); return t ? `landmark:${t.id}` : `osm:${way}`; };
const centroidPoly = (o: readonly (readonly [number, number])[]): [number, number] => [o.reduce((a, q) => a + q[0], 0) / o.length, o.reduce((a, q) => a + q[1], 0) / o.length];
/** Buildings of 60 m and more with a real footprint, 40 to 320 m from the tower, nearest 18: anything the fall or its debris might reach. */
function reachNeighbours(c: ReturnType<typeof candidate>): { osm: string; item: string; name?: string; height: number; distance: number; outline: [number, number][] }[] {
  const skip = new Set([c.item, 'landmark:mbfc-podium']);
  const seen = new Set<string>();
  return buildingFootprints()
    .flatMap((b) => {
      const osm = (b as { osm?: string }).osm;
      if (!osm || b.height < 60) return [];
      const item = itemOfWay(osm);
      if (skip.has(item) || seen.has(item)) return [];
      const cen = centroidPoly(b.outer);
      const d = Math.hypot(cen[0] - c.centroid[0], cen[1] - c.centroid[1]);
      const area = Math.abs(b.outer.reduce((a, q, i) => { const r = b.outer[(i + 1) % b.outer.length]; return a + q[0] * r[1] - r[0] * q[1]; }, 0)) / 2;
      if (d < 40 || d > 320 || area < 400) return [];
      return [{ osm, item, name: b.name ?? (item.startsWith('landmark:') ? item.slice(9) : undefined), height: b.height, distance: d, outline: b.outer as [number, number][] }];
    })
    .sort((a, b) => a.distance - b.distance)
    .filter((n) => (seen.has(n.item) ? false : (seen.add(n.item), true)))
    .slice(0, 18);
}

// ---- the run ---------------------------------------------------------------------------------------------------------

interface Hit { f: number; p: Vec3; item?: string; backdrop: boolean }
interface PlanFrame {
  f: number; eye: Vec3; target: Vec3; hud?: boolean; acts: unknown[]; read: string[]; refKey?: string; report: boolean; stats: boolean; snap: boolean; dump?: { box: number[]; ys: number[] };
}
type Sound = { name: string; p?: Vec3; frame: number };

const tool = (windows: readonly ShotWindow[], f: number) => windows.find((w) => f >= w.start && f < w.start + windowFrames(w.cut));
const nearest = (p: Vec3, pts: readonly Vec3[]): number => pts.reduce((m, q) => Math.min(m, dist(p, q)), Infinity);

async function openGame(browser: Browser, url: string, problems: string[]): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  await context.addInitScript({ content: PAGE_SOURCE });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('crash', () => problems.push('the page crashed'));
  await page.goto(url);
  await page.waitForFunction(() => window.__marina !== undefined, undefined, { timeout: 30_000 });
  await withTimeout(page.evaluate(() => window.__marina!.ready), 180_000, 'window.__marina.ready');
  const deadline = Date.now() + 120_000;
  for (;;) {
    const t = await page.evaluate(() => window.__marina!.textures());
    if (t.state === 'failed') throw new Error('texture state is "failed"');
    if (t.state === 'bound' && t.ground === 'bound') break;
    if (Date.now() > deadline) throw new Error(`textures were not bound in time (${t.state}, ${t.ground})`);
    await sleep(200);
  }
  return page;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
async function runOne(browser: Browser, url: string, id: CandidateId, layoutId: string, tag = ''): Promise<Record<string, unknown>> {
  const started = Date.now();
  const name = `${id}-${layoutId}${tag}`;
  // a tag starting with #direct places the charges as trailer/capture.ts does: placeCharge(p, n) at the planned point, no refinement onto the first solid voxel
  const refine = !tag.startsWith('#direct') && !tag.startsWith('#real');
  // a tag starting with #real plays the session as `windowsC()` has it (V3b: the primer, the real cameras); the candidate and layout then are t3 and ring-s40
  const windows = tag.startsWith('#real') ? windowsC() : windowsCDraft(id, layoutId);
  // #real-noprimer: the same session without the primer's two actions (a diagnostic; the capture's expectations then fail)
  if (tag.startsWith('#real-noprimer')) windows[1] = { ...windows[1], actions: windows[1].actions.filter((a) => a.at !== PRIMER.select && a.at !== PRIMER.use) };
  const [c1, c2, c3, c4] = windows;
  const cand = candidate(id), layout = LAYOUTS[layoutId];
  const total = sessionLength(windows);
  const sched = scheduleActions(windows);
  const toppleFirst = c3.start + Math.min(...c3.actions.map((a) => a.at));
  const detonate = c3.start + c3.actions.find((a) => a.do.kind === 'detonate')!.at;
  // the reference: the frame before the first charge is placed, by when the tower is activated (a meteor or the primer woke it)
  const refFrame = c3.start + Math.min(...c3.actions.filter((a) => a.do.kind === 'place').map((a) => a.at)) - 1;
  const c3End = c3.start + windowFrames(c3.cut) - 1, c4End = c4.start + windowFrames(c4.cut) - 1;
  const street = streetKey(cand), wide = wideKey(cand), top = topKey(cand), overlay = overlayFor(cand, { street, wide, top });
  const chargeSkin = (c3.actions.filter((a) => a.do.kind === 'place').length) - layout.core;

  const towerPts = samplePoints(cand.outline, cand.height, 0.52, 0.85);
  const nbs = reachNeighbours(cand).map((n) => ({ ...n, pts: samplePoints(n.outline, n.height, 0.25, 0.8) }));
  const weaponPoints: Vec3[] = sched.flatMap((s): Vec3[] => {
    const a = s.action;
    if (a.kind === 'use' && Array.isArray(a.aim)) return [a.aim as Vec3];
    if (a.kind === 'place') return [a.p];
    return [];
  });

  const problems: string[] = [];
  const page = await openGame(browser, url, problems);
  const out: Record<string, unknown> = { round: 2, placement: refine ? 'refined onto the first solid voxel (probe)' : 'direct, as trailer/capture.ts', candidate: id, layout: layoutId, ...(tag ? { tag } : {}), layoutSpec: layout, label: cand.label };
  const snaps: Snap[] = [];
  const hits: Hit[] = [];
  const series: { f: number; share: number | null; solid: number; gone: number; bodies?: number; awake?: number; nb: Record<string, number | null> }[] = [];
  const placed: { f: number; ok: boolean; refined: boolean; at: Vec3 }[] = [];
  const dumps: Record<string, unknown> = {};
  const firstSeen = new Map<string, number>();
  let bodiesMax = 0, awakeMax = 0, lastSets: any[] = [], refActivated: string[] = [], bodiesAtCapFrame: number | undefined;
  try {
    await page.evaluate((a) => (window as any).__ppSets(a), [
      { key: 'tower', item: cand.item, pts: towerPts, auto: false },
      ...nbs.map((n) => ({ key: n.item, item: n.item, pts: n.pts, auto: true })),
    ]);
    const first = poseAt(windows, 0);
    await page.evaluate((hud) => window.__marina!.capture({ hud }), hudAt(windows, 0));
    for (let i = 0; i < WARMUP; i++) await page.evaluate(([e, t]) => (window as any).__ppFrame({ f: -1, eye: e, target: t, acts: [], read: [] }), [first.eye, first.target]);
    log(`${name} warm; ${total} session frames, topple from ${toppleFirst}, G at ${detonate}, ${towerPts.length} tower points, ${nbs.length} neighbours`);

    // the plan for every session frame
    const plans: PlanFrame[] = [];
    let hudNow: boolean | undefined;
    for (let f = 0; f < total; f++) {
      const key: Key = poseAt(windows, f);
      const w = tool(windows, f);
      const inC3C4 = f >= c3.start;
      let cam: Snap['cam'] | undefined;
      if (inC3C4 && f % SNAP_EVERY === 0) {
        cam = (['street', 'wide', 'top'] as const)[(f / SNAP_EVERY) % 3];
        if (cam === 'top' && (f < detonate - 18 || f > detonate + 360)) cam = undefined;
      }
      else if (w?.id === 'C2' && f % REPORT_EVERY === 0) cam = 'c2';
      const view = cam === 'street' ? street : cam === 'wide' ? wide : cam === 'top' ? top : key;
      const acts = sched.filter((s) => s.frame === f).map((s) => {
        const a = s.action;
        if (a.kind === 'use') { const r = resolveUse(a, key); return { kind: 'use', tool: a.tool, from: r.from, dir: r.dir }; }
        if (a.kind === 'place') {
          const isCore = s.window === 'C3' && (c3.actions.filter((x) => x.do.kind === 'place').findIndex((x) => x.at + c3.start === f) >= chargeSkin);
          return { kind: 'place', p: a.p, n: a.n, refine: refine && s.window === 'C3', reach: isCore ? 1.5 : 6 };
        }
        return a.kind === 'select' ? { kind: 'select', tool: a.tool } : { kind: 'detonate' };
      });
      const hud = hudAt(windows, f);
      const report = f >= toppleFirst - 1 && (f % REPORT_EVERY === 0 || f === c3End || f === c4End || f === refFrame || f === detonate || f === c3.start);
      const read: string[] = [];
      if (f >= toppleFirst - 1 && f <= c4End) read.push(...nbs.map((n) => n.item));
      if (f === refFrame || (f > refFrame && report)) read.push('tower');
      const xs = cand.outline.map((q) => q[0]), zs = cand.outline.map((q) => q[1]);
      const dump = f === refFrame || f === detonate + 60 || f === c3End ? { box: [Math.floor(Math.min(...xs)) - 6, Math.ceil(Math.max(...xs)) + 6, Math.floor(Math.min(...zs)) - 6, Math.ceil(Math.max(...zs)) + 6], ys: [2.75, 20.25] } : undefined;
      plans.push({ f, ...(dump ? { dump } : {}), eye: view.eye, target: view.target, ...(hud !== hudNow ? { hud } : {}), acts, read, ...(f === refFrame ? { refKey: 'tower' } : {}), report, stats: f >= toppleFirst - 60, snap: cam !== undefined });
      hudNow = hud;
      if (cam) (plans[plans.length - 1] as any).cam = cam;
    }

    let done = 0;
    while (done < plans.length) {
      if (Date.now() - started > RUN_CAP_MS) throw new Error(`run cap of ${RUN_CAP_MS / 60000} min reached at session frame ${done}`);
      const size = done < c1.start + windowFrames(c1.cut) ? 60 : 10;
      const batch = plans.slice(done, done + size);
      const res: any[] = await page.evaluate((b) => (window as any).__ppBatch(b), batch as any);
      res.forEach((r, i) => {
        const p = batch[i] as any;
        if (r.hit) hits.push({ f: r.f, ...r.hit });
        for (const a of r.acts) if (a.kind === 'place') placed.push({ f: r.f, ok: a.ok, refined: a.refined, at: a.at });
        if (r.activated) {
          if (r.f === refFrame) refActivated = r.activated;
          for (const it of r.activated as string[]) if (!firstSeen.has(it)) firstSeen.set(it, r.f);
        }
        if (r.dump) dumps[`f${r.f}`] = { box: p.dump.box, ...r.dump };
        if (r.stats) { bodiesMax = Math.max(bodiesMax, r.stats.bodies); awakeMax = Math.max(awakeMax, r.stats.awake); if (bodiesAtCapFrame === undefined && r.stats.bodies >= BODY_CAP) bodiesAtCapFrame = r.f; }
        if (r.jpg) snaps.push({ f: r.f, cam: p.cam, jpg: Buffer.from(String(r.jpg).split(',')[1], 'base64') });
        if (r.sets) {
          lastSets = r.sets;
          const t = r.sets.find((s: any) => s.key === 'tower');
          const nb: Record<string, number | null> = {};
          for (const s of r.sets) if (s.key !== 'tower') nb[s.key] = s.ref ? s.gone / s.solid : null;
          series.push({ f: r.f, share: t?.ref ? t.gone / t.solid : null, solid: t?.solid ?? 0, gone: t?.gone ?? 0, bodies: r.stats?.bodies, awake: r.stats?.awake, nb });
        }
      });
      done += batch.length;
      if (done % 300 < size) log(`${name} session frame ${done}/${total}`);
    }
    problems.push(...((await page.evaluate(() => (window as any).__pp.problems)) as string[]));
    const sounds = (await page.evaluate(() => window.__marina!.sounds())) as Sound[];

    // ---- C2 ----
    const pose = (rel: number) => { const k = sampleCamera(c2.camera, rel); return lookPose(k.eye, k.target); };
    const c2Sounds = sounds.map((s) => ({ name: s.name, p: s.p, rel: s.frame - WARMUP - c2.start })).filter((s) => s.rel >= 0 && s.rel < windowFrames(c2.cut));
    const att = attributeImpacts(c2.impacts!, c2Sounds, { cut: c2.cut, poseAt: pose });
    const line = (i: AttributedImpact) => ({ index: i.index, rel: i.rel, inCut: i.inCut, central: i.central, eyeDistance: +(i.eyeDistance ?? NaN).toFixed(1), offset: +i.offset.toFixed(1), screen: i.screen && { x: +i.screen.x.toFixed(2), y: +i.screen.y.toFixed(2) }, name: i.name });
    const tools = ['meteor', 'airstrike', 'rocket', 'cannon', 'satchel', 'charge'] as const;
    const perTool = Object.fromEntries(tools.map((t) => {
      const expected = c2.impacts!.map((x, i) => ({ x, i })).filter(({ x }) => x.tool === t);
      const counted = att.counted.filter((c) => c.tool === t);
      return [t, { expected: expected.length, attributed: counted.length, inCut: counted.filter((c) => c.inCut).length, central: counted.filter((c) => c.central).length, impacts: counted.map(line), missed: expected.filter(({ i }) => att.missed.includes(i)).map(({ i }) => i) }];
    }));
    const cutLast = HANDLE + c2.cut - 1;
    const strikePts = att.counted.filter((c) => c.tool === 'airstrike').map((c) => c.p);
    const detonateRel = C2_PLAN.detonate;
    const limits = { meteor: 110, satchel: 50, rocket: 40, cannon: 30, charge: 50 } as const;
    const limitOk = Object.fromEntries((Object.keys(limits) as (keyof typeof limits)[]).map((t) => [t, evaluateImpacts({ within: { [t]: limits[t] } as any, min: 1 }, att.counted.filter((c) => c.tool === t)).pass]));
    const cannonBurst = evaluateImpacts({ within: { cannon: 30 }, min: 5 }, att.counted.filter((c) => c.tool === 'cannon'));
    const chargeSites = c2.actions.filter((a) => a.do.kind === 'use' && a.do.tool === 'charge').map((a) => (a.do as any).aim as Vec3);
    const satchelHits = hits.filter((h) => h.f >= c2.start);
    const satchels = c2.actions.filter((a) => a.do.kind === 'use' && a.do.tool === 'satchel').map((a, i) => {
      const site = planC2().satchelSites[i];
      const threw = c2.start + a.at;
      const land = satchelHits.find((h) => h.f > threw && dist(h.p, site) <= 5);
      return { index: i, threw: a.at, plannedLanding: undefined as number | undefined, landedRel: land ? land.f - c2.start : null, beforeG: land ? land.f - c2.start < detonateRel : false, offset: land ? +dist(land.p, site).toFixed(1) : null };
    });
    out.c2 = {
      perTool,
      limits,
      withinLimitAndCentralAndInCut: Object.fromEntries((Object.keys(limits) as (keyof typeof limits)[]).map((t) => [t, evaluateImpacts({ within: { [t]: limits[t] } as any, eachOf: [t] }, att.counted).pass])),
      limitOk,
      airstrikeSpread: evaluateSpread({ min: 3, share: 0.12 }, strikePts, pose(cutLast)),
      airstrikeSpreadAtFirstBomb: strikePts.length ? evaluateSpread({ min: 3, share: 0.12 }, strikePts, pose(c2.impacts!.find((x) => x.tool === 'airstrike')!.from + 2)) : null,
      chargeSpread: evaluateSpread({ min: 4, share: 0.15, within: 50 }, chargeSites, pose(detonateRel)),
      cannonBurst: { pass: cannonBurst.pass, detail: cannonBurst.detail, qualifying: cannonBurst.qualifying.length },
      satchels,
      detonateRel,
      satchelLandingPlanned: undefined,
      missed: att.missed,
    };

    // ---- topple ----
    const bySet = (key: string) => lastSets.find((s: any) => s.key === key);
    const tw = bySet('tower');
    const shareAt = (f: number): number | null => { const s = [...series].reverse().find((r) => r.f <= f); return s?.share ?? null; };
    const reach60 = series.find((r) => r.f > refFrame && r.share !== null && r.share >= 0.6);
    const sets = lastSets.filter((s: any) => s.key !== 'tower');
    const neighbours = nbs.map((n) => {
      const s = sets.find((x: any) => x.key === n.item);
      const fa = s?.firstAir as { frame: number; gone: number; points: Vec3[] } | null | undefined;
      const blasts = sounds.filter((x) => x.p && x.frame - WARMUP <= (fa?.frame ?? 0)).map((x) => x.p!);
      const nearestWeapon = fa ? Math.min(nearest(fa.points[0], weaponPoints), nearest(fa.points[0], blasts)) : null;
      return {
        osm: n.osm, item: n.item, name: n.name, height: n.height, distanceFromTower: +n.distance.toFixed(0), points: n.pts.length,
        solidAtRef: s?.solid ?? 0, refFrame: s?.refFrame ?? null, activatedAtFrame: s?.refFrame ?? null,
        finalShare: s?.ref ? +(s.gone / s.solid).toFixed(3) : null,
        shareSeries: series.filter((r) => r.nb[n.item] !== null && r.nb[n.item] !== undefined).filter((_, i) => i % 2 === 0).map((r) => [r.f, +(r.nb[n.item] as number).toFixed(3)]),
        firstAir: fa ? { frame: fa.frame, sinceG: fa.frame - detonate, samplesGone: fa.gone, firstPoint: fa.points[0].map((v) => +v.toFixed(1)) } : null,
        nearestWeaponM: nearestWeapon === null ? null : +nearestWeapon.toFixed(1),
        countsAsDomino: !!fa && (nearestWeapon ?? 0) > 30,
      };
    });
    Object.assign(out, {
      windows: Object.fromEntries(windows.map((w) => [w.id, { start: w.start, cut: [cutRange(w).first, cutRange(w).end - 1], end: w.start + windowFrames(w.cut) - 1 }])),
      topple: { firstAction: toppleFirst, detonate, detonateInC3Rel: detonate - c3.start, referenceFrame: refFrame, towerActivatedAtReference: refActivated.includes(cand.item), activatedAtReference: refActivated, towerPoints: towerPts.length, towerSolidAtReference: tw?.solid ?? 0 },
      placed: { ok: placed.filter((p) => p.ok).length, refused: placed.filter((p) => !p.ok).length, refined: placed.filter((p) => p.refined).length, sites: placed.map((p) => ({ f: p.f, ok: p.ok, at: p.at.map((v) => +v.toFixed(1)) })) },
      shareEndC3: shareAt(c3End), shareEndC4: shareAt(c4End),
      reach60: reach60 ? { frame: reach60.f, sinceG: reach60.f - detonate, inC3Cut: reach60.f >= cutRange(c3).first && reach60.f < cutRange(c3).end } : null,
      bodiesMax, awakeMax, capReached: bodiesMax >= BODY_CAP, firstCapFrame: bodiesAtCapFrame ?? null, bodyCap: BODY_CAP,
      bodiesAtFirstAction: series[0]?.bodies ?? null, bodiesAtG: series.find((r) => r.f === detonate)?.bodies ?? null, capSinceG: bodiesAtCapFrame === undefined ? null : bodiesAtCapFrame - detonate,
      bodiesEndC3: [...series].reverse().find((r) => r.f <= c3End)?.bodies ?? null,
      reached: [...firstSeen].filter(([it, f]) => f > refFrame && !refActivated.includes(it)).map(([it, f]) => { const b = buildingFootprints().find((x) => `osm:${(x as { osm?: string }).osm}` === it); const cen = b ? b.outer.reduce((a, q) => [a[0] + q[0] / b.outer.length, a[1] + q[1] / b.outer.length], [0, 0]) : undefined; return { item: it, firstSeenFrame: f, sinceG: f - detonate, name: b?.name ?? null, height: b?.height ?? null, distanceFromTower: cen ? +Math.hypot(cen[0] - cand.centroid[0], cen[1] - cand.centroid[1]).toFixed(0) : null }; }),
      neighbours, dumps, bodiesAtC3Start: series.find((r) => r.f >= c3.start)?.bodies ?? null,
      series: series.map((r) => ({ f: r.f, share: r.share === null ? null : +r.share.toFixed(3), bodies: r.bodies, awake: r.awake, nb: Object.fromEntries(Object.entries(r.nb).map(([k, v]) => [k, v === null ? null : +v.toFixed(3)])) })),
      hits: hits.filter((h) => h.f >= c3.start).map((h) => ({ f: h.f, rel: h.f - c3.start, p: h.p.map((v) => +v.toFixed(1)), item: h.item, backdrop: h.backdrop })),
      blastSounds: sounds.filter((s) => s.p && /explosion|detonate|meteor|glass/.test(s.name)).map((s) => ({ name: s.name, f: s.frame - WARMUP, p: s.p!.map((v) => +v.toFixed(1)) })),
      problems,
    });
    // the straight-down frames, cut to the centred square, kept for re-reading the crossing offline
    const framesDir = path.join(OUT, 'frames', name.replace('#', '-'));
    await mkdir(framesDir, { recursive: true });
    for (const sn of snaps.filter((x) => x.cam === 'top')) {
      const meta = await sharp(sn.jpg).metadata();
      await sharp(sn.jpg).extract({ left: Math.round((meta.width! - TOP_CROP) / 2), top: Math.round((meta.height! - TOP_CROP) / 2), width: TOP_CROP, height: TOP_CROP }).jpeg({ quality: 88 }).toFile(path.join(framesDir, `f${sn.f}.jpg`));
    }
    out.strips = await writeStrips(snaps, name, overlay);
    out.crossing = await crossingFromTop(snaps, cand, overlay, detonate).catch((e) => ({ error: String(e) }));
  } catch (e) {
    out.error = e instanceof Error ? `${e.message}` : String(e);
    out.problems = problems;
    out.strips = snaps.length ? await writeStrips(snaps, name, overlay).catch(() => []) : [];
    log(`${name} failed: ${out.error}`);
  } finally {
    await page.context().close();
  }
  out.wallSeconds = Math.round((Date.now() - started) / 1000);
  await mkdir(path.join(OUT, 'runs'), { recursive: true });
  await writeFile(path.join(OUT, 'runs', `${name}.json`), JSON.stringify(out, null, 1));
  return out;
}

/** Scan mode: the prelude (C1 stepped, C2 as committed) and 90 idle frames, then a voxelAt column scan just outside the street-side faces. */
async function scan(browser: Browser, url: string): Promise<void> {
  const windows = windowsCDraft('t3', 'm3-c24');
  const [, c2] = windows;
  const sched = scheduleActions(windows).filter((a) => a.frame < windowRange(c2).end);
  const end = windowRange(c2).end + 90;
  const problems: string[] = [];
  const page = await openGame(browser, url, problems);
  const first = poseAt(windows, 0);
  await page.evaluate((hud) => window.__marina!.capture({ hud }), hudAt(windows, 0));
  const frame = (f: number): Record<string, unknown> => {
    const key = f < windowRange(c2).end ? poseAt(windows, f) : poseAt(windows, windowRange(c2).end - 1);
    const acts = sched.filter((a) => a.frame === f).map((s) => {
      const a = s.action;
      if (a.kind === 'use') { const r = resolveUse(a, key); return { kind: 'use', tool: a.tool, from: r.from, dir: r.dir }; }
      return a.kind === 'select' ? { kind: 'select', tool: a.tool } : { kind: 'detonate' };
    });
    return { f, eye: key.eye, target: key.target, hud: hudAt(windows, Math.min(f, windowRange(c2).end - 1)), acts, read: [] };
  };
  for (let i = 0; i < WARMUP; i++) await page.evaluate(([e, t]) => (window as any).__ppFrame({ f: -1, eye: e, target: t, acts: [], read: [] }), [first.eye, first.target]);
  for (let f = 0; f < end; f += 60) await page.evaluate((b) => (window as any).__ppBatch(b), Array.from({ length: Math.min(60, end - f) }, (_, i) => frame(f + i)) as any);
  // wake T2 as well: one cannon shot at its street-side face from 40 m out, then 90 frames
  const t2 = candidate('t2');
  const { edges } = { edges: t2.outline.map((a, i) => { const b = t2.outline[(i + 1) % t2.outline.length]; const len = Math.hypot(b[0] - a[0], b[1] - a[1]); const sign = Math.sign(area2(t2.outline)); return { a, b, len, n: [sign * (b[1] - a[1]) / len, -sign * (b[0] - a[0]) / len] as V2 }; }) };
  const face = edges.reduce((best, e) => (e.n[0] * t2.fall[0] + e.n[1] * t2.fall[1] > best.n[0] * t2.fall[0] + best.n[1] * t2.fall[1] ? e : best), edges[0]);
  const mid: V2 = [(face.a[0] + face.b[0]) / 2, (face.a[1] + face.b[1]) / 2];
  const aim: Vec3 = [mid[0], 30, mid[1]], from: Vec3 = [mid[0] + face.n[0] * 40, 30, mid[1] + face.n[1] * 40];
  await page.evaluate((a) => (window as any).__ppBatch(a), [
    { f: 0, eye: from, target: aim, acts: [{ kind: 'select', tool: 'cannon' }], read: [] },
    { f: 0, eye: from, target: aim, acts: [{ kind: 'use', tool: 'cannon', from, dir: normalizeDir(from, aim) }], read: [] },
    ...Array.from({ length: 90 }, () => ({ f: 0, eye: from, target: aim, acts: [], read: [] })),
  ] as any);
  const activated = (await page.evaluate(() => window.__marina!.activated())) as string[];
  const result: Record<string, unknown> = { activated, note: 'solid runs [from y, to y] (0.5 m steps, y 0..70) of columns 1, 2.5 and 5 m outside the street-side faces (outward normal within 60 degrees of the fall direction), every 4 m along the face; "top" = the end of the lowest run that starts at or below y 3' };
  for (const id of ['t3', 't2'] as const) {
    const c = candidate(id);
    const sign = Math.sign(area2(c.outline));
    const cols: { offset: number; edge: number; x: number; z: number; runs: number[][] }[] = [];
    for (let i = 0; i < c.outline.length; i++) {
      const a = c.outline[i], b = c.outline[(i + 1) % c.outline.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const d: V2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], n: V2 = [sign * d[1], -sign * d[0]];
      if (n[0] * c.fall[0] + n[1] * c.fall[1] < 0.5) continue;
      for (let s = 2; s < len; s += 4) for (const offset of [1, 2.5, 5]) {
        const x = a[0] + d[0] * s + n[0] * offset, z = a[1] + d[1] * s + n[1] * offset;
        cols.push({ offset, edge: i, x: +x.toFixed(1), z: +z.toFixed(1), runs: (await page.evaluate(([cx, cz]) => (window as any).__ppColumn(cx, cz, 0, 70), [x, z])) as number[][] });
      }
    }
    const tops = (offset: number) => cols.filter((q) => q.offset === offset).map((q) => { const r = q.runs.find((run) => run[0] <= 3); return r ? r[1] : null; });
    const stat = (v: (number | null)[]) => { const w = v.filter((x): x is number => x !== null).sort((x, y) => x - y); return { columns: v.length, solid: w.length, min: w[0] ?? null, median: w[Math.floor(w.length / 2)] ?? null, max: w[w.length - 1] ?? null }; };
    result[id] = { top: { 'offset 1': stat(tops(1)), 'offset 2.5': stat(tops(2.5)), 'offset 5': stat(tops(5)) }, columns: cols };
  }
  await writeFile(path.join(OUT, 'scan.json'), JSON.stringify(result, null, 1));
  log(`scan.json written; ${JSON.stringify((result.t3 as any).top)} ${JSON.stringify((result.t2 as any).top)}`);
  await page.context().close();
}
const area2 = (o: readonly V2[]): number => o.reduce((s, [x0, z0], i) => { const [x1, z1] = o[(i + 1) % o.length]; return s + x0 * z1 - x1 * z0; }, 0);
const normalizeDir = (a: Vec3, b: Vec3): Vec3 => { const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const l = Math.hypot(...d); return [d[0] / l, d[1] / l, d[2] / l]; };

async function merge(): Promise<void> {
  const dir = path.join(OUT, 'runs');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  const runs = await Promise.all(files.map(async (f) => JSON.parse(await readFile(path.join(dir, f), 'utf8'))));
  await writeFile(path.join(OUT, 'probe.json'), JSON.stringify({ note: 'Row V3a: session C probe. One entry per candidate x layout run; error is set where a run failed. Session frames: 0 = first frame after the 60-frame warm-up.', runs }, null, 1));
  log(`probe.json: ${runs.length} runs`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--merge')) return merge();
  const runs = args.flatMap((a, i) => (a === '--run' ? [args[i + 1]] : []));
  if (args.includes('--scan')) {
    await mkdir(OUT, { recursive: true });
    const port = await freePort();
    const preview = await startPreview(port);
    const browser = await chromium.launch({ channel: 'chrome', headless: false });
    try { await scan(browser, `http://${HOST}:${port}/`); } finally { await browser.close(); preview.kill(); }
    return;
  }
  if (!runs.length) throw new Error('usage: probe-c.ts --run <candidate>:<layout> [--run ...] | --merge');
  await mkdir(OUT, { recursive: true });
  let preview: ChildProcess | undefined, browser: Browser | undefined;
  try {
    const port = await freePort();
    preview = await startPreview(port);
    browser = await chromium.launch({ channel: 'chrome', headless: false });
    for (const r of runs) {
      const [id, rest] = r.split(':');
      const [layout, tag] = rest.split('#');
      log(`run ${r}`);
      const res = await runOne(browser, `http://${HOST}:${port}/`, id as CandidateId, layout, tag ? `#${tag}` : '');
      log(`run ${r} finished in ${res.wallSeconds} s${res.error ? ` with error: ${res.error}` : ''}`);
    }
  } finally {
    await browser?.close();
    preview?.kill();
  }
}

void main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
void screenOf; void inCentralView;
