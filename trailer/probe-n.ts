// Session N probe (plan row V2): plays session N exactly as `capture.ts` does (same warm-up, same camera, same actions on the
// same frames) but saves no video, and reads far more of the world than a capture does: every frame for a while after each hit
// that builds NS Square, then every few frames the share of ring-roof, back-facade and grandstand samples that have turned to air,
// the debris counts, `activated()` and the blast sounds with their frames.
//
//   npx tsx trailer/probe-n.ts --skip-build                       # the whole session, a reading every 10 frames
//   npx tsx trailer/probe-n.ts --skip-build --every 5 --stills 700,760,820 --out .handoff/evidence/V2/probe-run-3
//
// Writes <out>/probe-n.json (readings, sounds, action log) and <out>/stills/<session frame>.jpg. Never builds (the dist/ is shared).
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import type { SoundEntry, ToolId } from '../src/types';
import { LEVELS } from '../src/config';
import type { Vec3 } from './camera';
import { NS_ITEM, facadeTop, roofSamples } from './shots-n';
import { hudAt, poseAt, resolveUse, resolveWindows, type ShotAction } from './shots';
import { WARMUP, scheduleActions, sessionLength, windowRange } from './timeline';
import { nsStageCentre } from './clearance';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = '127.0.0.1';
const DEG = Math.PI / 180;

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const EVERY = Number(arg('--every', '10'));
const STILLS = new Set((arg('--stills', '') ?? '').split(',').filter(Boolean).map(Number));
const DENSE = Number(arg('--dense', '90')); // frames read one by one after each cannon shot
const UNTIL = arg('--until') ? Number(arg('--until')) : undefined;

const t0 = Date.now();
const log = (m: string) => console.log(`[probe-n +${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---- sample points -----------------------------------------------------------------------------------------------------

const [SX, SZ] = nsStageCentre();
const polar = (r: number, az: number, y: number): Vec3 => [SX + r * Math.cos(az * DEG), y, SZ + r * Math.sin(az * DEG)];
const DECK = LEVELS.land + 2;
function treadTop(r: number): number {
  if (r <= 52) return 7;
  if (r <= 70) return 7 + (r - 52) * 0.5;
  if (r <= 74) return 16;
  if (r <= 88) return 16 + (r - 74) * 0.78;
  if (r <= 90) return 26.92;
  if (r <= 100) return 26.92 + (r - 90) * 0.608;
  return 33;
}
const scaleAt = (az: number): number => {
  const a = ((((az + 180) % 360) + 360) % 360) - 180;
  const u = a > 90 ? a - 360 : a;
  return 0.7 + 0.3 * Math.min(1, Math.max(0, Math.min(u + 180, 90 - u) / 60));
};
const azimuths = (step: number): number[] => Array.from({ length: Math.floor(250 / step) + 1 }, (_, i) => 190 + i * step);

const GROUPS: Record<string, Vec3[]> = {
  roof: roofSamples(),
  // the back facade: one point in the wall at three heights below the roof every 20 degrees
  facade: azimuths(20).flatMap((az) => [6, 14, 22].filter((y) => y < facadeTop(az) - 3).map((y) => polar(101, az, y))),
  // the grandstand: a point in the tread slab at three radii every 20 degrees
  treads: azimuths(20).flatMap((az) => [60, 80, 95].map((r) => polar(r, az, Math.floor(DECK + (treadTop(r) - DECK) * scaleAt(az)) - 1))),
};

// ---- the page --------------------------------------------------------------------------------------------------------

const PAGE_SOURCE = `
window.__trailerProblems = [];
document.addEventListener('webglcontextlost', () => window.__trailerProblems.push('WebGL context lost'), true);
window.__probeStep = async (plan) => {
  const m = window.__marina;
  if (plan.hud !== undefined) m.capture({ hud: plan.hud });
  m.view(plan.eye, plan.target);
  const acts = [];
  for (const a of plan.acts) {
    if (a.kind === 'select') m.select(a.tool);
    else if (a.kind === 'use') { m.useTool(a.tool, a.from, a.dir); acts.push({ tool: a.tool, hit: m.lastHit() }); }
    else if (a.kind === 'place') m.placeCharge(a.p, a.n);
    else if (a.kind === 'detonate') m.detonate();
  }
  const t = performance.now();
  await m.stepFrame();
  const out = { ms: performance.now() - t, acts };
  if (plan.read) {
    out.stats = m.stats();
    out.activated = m.activated();
    out.last = m.lastHit();
    out.groups = {};
    for (const [k, pts] of Object.entries(plan.groups)) out.groups[k] = pts.map((p) => m.voxelAt(p));
  }
  out.problems = window.__trailerProblems.splice(0);
  return out;
};
`;

interface Plan {
  eye: Vec3; target: Vec3; hud?: boolean; read: boolean; groups: Record<string, Vec3[]>;
  acts: ({ kind: 'select'; tool: ToolId } | { kind: 'use'; tool: ToolId; from: Vec3; dir: Vec3 } | { kind: 'place'; p: Vec3; n: Vec3 } | { kind: 'detonate' })[];
}
interface Step { ms: number; acts: { tool: string; hit: unknown }[]; stats?: Record<string, unknown>; activated?: string[]; last?: unknown; groups?: Record<string, number[]>; problems: string[] }

async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen(0, HOST, () => { const { port: p } = server.address() as { port: number }; server.close(() => resolve(p)); });
    });
    if (port !== 4173) return port;
  }
}

async function startPreview(port: number): Promise<ChildProcess> {
  const vite = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(process.execPath, [vite, 'preview', '--host', HOST, '--port', String(port), '--strictPort'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://${HOST}:${port}/`)).ok) return child; } catch { /* not up yet */ }
    await sleep(300);
  }
  child.kill();
  throw new Error('vite preview did not answer');
}

async function main(): Promise<void> {
  if (!process.argv.includes('--skip-build')) throw new Error('pass --skip-build: the production build in dist/ is shared and this probe never builds');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = path.resolve(ROOT, arg('--out', `.handoff/evidence/V2/probe-${stamp}`)!);
  await mkdir(path.join(out, 'stills'), { recursive: true });
  const windows = resolveWindows('N');
  const port = await freePort();
  const preview = await startPreview(port);
  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  try {
    const context = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 });
    await context.addInitScript({ content: PAGE_SOURCE });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
    await page.goto(`http://${HOST}:${port}/`);
    await page.waitForFunction(() => window.__marina !== undefined, undefined, { timeout: 30_000 });
    await page.evaluate(() => window.__marina!.ready);
    for (;;) {
      const t = await page.evaluate(() => window.__marina!.textures());
      if (t.state === 'failed') throw new Error('textures failed');
      if (t.state === 'bound' && t.ground === 'bound') break;
      await sleep(200);
    }
    log(`ready; ${windows.map((w) => `${w.id} ${windowRange(w).first}..${windowRange(w).end - 1}`).join(', ')}`);
    const step = (plan: Plan): Promise<Step> => page.evaluate((p) => (window as unknown as { __probeStep(p: Plan): Promise<Step> }).__probeStep(p), plan);

    const byFrame = new Map<number, ReturnType<typeof scheduleActions<ShotAction>>>();
    for (const s of scheduleActions(windows)) byFrame.set(s.frame, [...(byFrame.get(s.frame) ?? []), s]);
    await page.evaluate((hud) => window.__marina!.capture({ hud }), hudAt(windows, 0));
    const first = poseAt(windows, 0);
    for (let i = 0; i < WARMUP; i++) await step({ eye: first.eye, target: first.target, acts: [], read: false, groups: {} });

    const end = UNTIL ?? sessionLength(windows);
    const readings: unknown[] = [];
    const actionLog: unknown[] = [];
    let denseUntil = -1, reference: Record<string, number[]> | undefined;
    const refFrames = new Set(windows.flatMap((w) => w.checks.flatMap((c) => (c.kind === 'gone' && c.reference !== undefined ? [w.start + c.reference] : []))));
    for (let f = 0; f < end; f++) {
      const pose = poseAt(windows, f);
      const due = (byFrame.get(f) ?? []).map((s) => {
        const a = s.action;
        if (a.kind === 'use') { const { from, dir } = resolveUse(a, pose); return { s, act: { kind: 'use' as const, tool: a.tool, from, dir } }; }
        return { s, act: a as Plan['acts'][number] };
      });
      if (due.some((d) => d.act.kind === 'use' && d.act.tool === 'cannon')) denseUntil = f + DENSE;
      const read = f % EVERY === 0 || f <= denseUntil || refFrames.has(f) || f === end - 1 || STILLS.has(f);
      const r = await step({ eye: pose.eye, target: pose.target, acts: due.map((d) => d.act), read, groups: GROUPS });
      if (r.problems.length) throw new Error(`frame ${f}: ${r.problems.join('; ')}`);
      let used = 0;
      for (const d of due) {
        if (d.act.kind === 'select') continue;
        actionLog.push({ frame: f, window: d.s.window, kind: d.act.kind, tool: 'tool' in d.act ? d.act.tool : undefined, hit: d.act.kind === 'use' ? r.acts[used++]?.hit : undefined });
      }
      if (read) {
        if (refFrames.has(f)) reference = r.groups;
        const share = (name: string) => {
          const now = r.groups![name], ref = reference?.[name] ?? now;
          const solid = ref.filter((m) => m !== 0).length;
          const gone = ref.filter((m, i) => m !== 0 && now[i] === 0).length;
          return { solid, gone, share: solid ? Number((gone / solid).toFixed(3)) : 0 };
        };
        readings.push({
          f, ms: Number(r.ms.toFixed(1)), activated: r.activated, last: r.last, stats: r.stats,
          roof: share('roof'), facade: share('facade'), treads: share('treads'),
        });
        if (f % 50 === 0 || f <= denseUntil && f % 10 === 0) log(`frame ${f}/${end}: ${JSON.stringify(readings[readings.length - 1])}`);
      }
      if (STILLS.has(f)) await page.screenshot({ path: path.join(out, 'stills', `${f}.jpg`), type: 'jpeg', quality: 85 });
    }
    const sounds = (await page.evaluate(() => window.__marina!.sounds())) as SoundEntry[];
    await writeFile(path.join(out, 'probe-n.json'), JSON.stringify({
      windows: windows.map((w) => ({ id: w.id, start: w.start, cut: w.cut, range: windowRange(w) })), every: EVERY, referenceFrames: [...refFrames], errors,
      groups: Object.fromEntries(Object.entries(GROUPS).map(([k, v]) => [k, v.length])),
      sounds: sounds.map((s) => ({ ...s, session: s.frame - WARMUP })), actions: actionLog, readings,
    }, null, 1));
    log(`wrote ${path.relative(ROOT, path.join(out, 'probe-n.json'))}`);
  } finally {
    await browser.close().catch(() => undefined);
    preview.kill();
  }
}

main().then(() => process.exit(0), (e: unknown) => { log(`PROBE FAILED: ${e instanceof Error ? e.stack : String(e)}`); process.exit(1); });
