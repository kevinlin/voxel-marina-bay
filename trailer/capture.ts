// Trailer capture runner (docs/specs/design_marketing-trailer.md, "Capture" and "Sessions and shots").
//
//   npx tsx trailer/capture.ts --preview              every window, 960x540, every second frame (30 fps clips)
//   npx tsx trailer/capture.ts                        full quality: 2560x1440, every frame (refuses a dirty git tree)
//   npx tsx trailer/capture.ts --probe                session M without saving: timings for shots.ts's START_M
//   npx tsx trailer/capture.ts --preview --session M --only S5,S6a     a subset while tuning (the rest is still stepped)
//   npx tsx trailer/capture.ts --preview --session N,C                 the v2 sessions (NS Square, the CBD) in one run
//
// Builds the game, serves it with `vite preview` on a free port (never 4173, the e2e gate's), opens headed Chrome,
// plays each session on the 60 Hz capture clock (one stepFrame() per frame, never slower) and pipes the screenshots of
// each window straight into ffmpeg. Output: trailer/build/<run-id>/<window>/{clip.mp4, contact.jpg, sounds.json,
// camera.json, stats.json} and trailer/build/<run-id>/manifest.json. Exit code 0 only when every required payoff
// check passed.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import sharp from 'sharp';
import type { CameraPose, SoundEntry, ToolId } from '../src/types';
import { MAX_DRONE_SPEED, dist, peakSpeed, type Vec3 } from './camera';
import { parseCaptureArgs, type CaptureOptions } from './capture-args';
import { clearanceProblems } from './clearance';
import { evaluateChecks, type ActionLog } from './checks';
import { FrameEncoder, contactSheet, sha256 } from './encode';
import { validateExpectations, type GoneReading } from './payoff';
import { describeProbe, summariseProbe, type ProbeSample } from './probe';
import {
  clickAxis, hudAt, poseAt, resolveUse, resolveWindows, type RingSite, type RunContext, type SessionId, type ShotAction, type ShotId, type ShotWindow,
} from './shots';
import {
  HANDLE, WARMUP, clipFps, isSaved, scheduleActions, strideOf, toRelative, validateTimeline, windowAt, windowFrames, windowRange,
} from './timeline';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = '127.0.0.1';
const E2E_PORT = 4173;
const PROBE_EVERY = 10;
/** The place a charge must land: within this many metres of the ring site it was aimed at. */
const SITE_TOLERANCE = 2;
/** Frames the S9 wait for `awake === 0` may take before the run fails (5 minutes of sim time; a straggler body has taken 1.5 to 3+ minutes to sleep). */
const SETTLE_CAP = 18000;

// ---- command line ------------------------------------------------------------------------------------------------

type Options = CaptureOptions;

// ---- small helpers -----------------------------------------------------------------------------------------------

const t0 = Date.now();
const elapsed = () => ((Date.now() - t0) / 1000).toFixed(1);
const log = (msg: string) => console.log(`[capture +${elapsed()}s] ${msg}`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timed out after ${ms / 1000}s: ${what}`)), ms))]);
}

const exec = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { cwd: ROOT }, (err, stdout, stderr) => (err ? reject(new Error(`${file} ${args.join(' ')}: ${stderr.trim() || err.message}`)) : resolve(stdout)));
  });

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')} exited with ${code}`))));
  });
}

async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen(0, HOST, () => {
        const { port: p } = server.address() as { port: number };
        server.close(() => resolve(p));
      });
    });
    if (port !== E2E_PORT) return port;
  }
}

async function startPreview(port: number): Promise<ChildProcess> {
  const vite = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(process.execPath, [vite, 'preview', '--host', HOST, '--port', String(port), '--strictPort'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
  let exited = false;
  child.once('exit', () => (exited = true));
  const url = `http://${HOST}:${port}/`;
  for (let i = 0; i < 100; i++) {
    if (exited) throw new Error('vite preview exited before it answered');
    try {
      if ((await fetch(url)).ok) return child;
    } catch {
      // not listening yet
    }
    await sleep(300);
  }
  child.kill();
  throw new Error(`vite preview did not answer on ${url}`);
}

// ---- the page side -----------------------------------------------------------------------------------------------

/**
 * Plain JavaScript run in the page before the game: records worker errors and WebGL context loss, and defines the one
 * function the runner calls per frame. (A string, not a TypeScript function: tsx wraps named closures in a helper the
 * page does not have.)
 */
const PAGE_SOURCE = `
window.__trailerProblems = [];
(() => {
  const push = (m) => window.__trailerProblems.push(m);
  const Native = window.Worker;
  window.Worker = class extends Native {
    constructor(...args) {
      super(...args);
      this.addEventListener('error', (e) => push('worker error: ' + e.message + ' ' + e.filename + ':' + e.lineno));
      this.addEventListener('messageerror', () => push('worker messageerror'));
    }
  };
  document.addEventListener('webglcontextlost', () => push('WebGL context lost'), true);
})();
window.__trailerStep = async (plan) => {
  const m = window.__marina;
  if (plan.hud !== undefined) m.capture({ hud: plan.hud });
  m.view(plan.eye, plan.target);
  const acts = [];
  for (const a of plan.acts) {
    if (a.kind === 'select') { m.select(a.tool); acts.push({ kind: a.kind }); }
    else if (a.kind === 'use') {
      m.useTool(a.tool, a.from, a.dir);
      const hit = a.expect ? m.lastHit() : null;
      acts.push({ kind: a.kind, tool: a.tool, hit: hit ? hit.p : null });
    }
    else if (a.kind === 'place') acts.push({ kind: a.kind, ok: m.placeCharge(a.p, a.n) });
    else if (a.kind === 'detonate') { m.detonate(); acts.push({ kind: a.kind }); }
  }
  await m.stepFrame();
  const out = { cam: m.camera(), awake: m.stats().awake, acts };
  if (plan.sample) { out.top = m.trackedTop('T1'); out.crown = m.ir2CrownTop(); out.stats = m.stats(); }
  if (plan.reads) out.reads = plan.reads.map((r) => ({ key: r.key, voxels: r.points.map((p) => m.voxelAt(p)), activated: r.activated ? m.activated() : undefined }));
  if (plan.health) { out.texture = m.textures().state; out.problems = window.__trailerProblems.splice(0); }
  return out;
};
`;

type ActPlan =
  | { kind: 'select'; tool: ToolId }
  | { kind: 'use'; tool: ToolId; from: Vec3; dir: Vec3; expect?: Vec3 }
  | { kind: 'place'; p: Vec3; n: Vec3 }
  | { kind: 'detonate' };

/** `voxelAt` of `points` (and `activated()`) after this frame's step: what a `gone` check reads on its reference frame and on the window's last. */
interface ReadSpec { key: string; points: Vec3[]; activated: boolean }
interface FramePlan { eye: Vec3; target: Vec3; hud?: boolean; acts: ActPlan[]; sample: boolean; health: boolean; reads?: ReadSpec[] }
interface ActResult { kind: ActPlan['kind']; tool?: ToolId; hit?: Vec3 | null; ok?: boolean }
type Stats = ReturnType<NonNullable<Window['__marina']>['stats']>;
interface ReadResult { key: string; voxels: number[]; activated?: string[] }
interface FrameResult { cam: CameraPose; awake: number; acts: ActResult[]; top?: number; crown?: number; stats?: Stats; texture?: string; problems?: string[]; reads?: ReadResult[] }

const stepPage = (page: Page, plan: FramePlan): Promise<FrameResult> =>
  page.evaluate((p) => (window as unknown as { __trailerStep(p: FramePlan): Promise<FrameResult> }).__trailerStep(p), plan);

// ---- one window's recording --------------------------------------------------------------------------------------

interface Recorder {
  w: ShotWindow;
  dir: string;
  encoder: FrameEncoder;
  poses: Map<number, CameraPose>;
  saved: { rel: number; session: number; eye: Vec3; forward: Vec3; up: Vec3 }[];
  series: { top: { rel: number; value: number }[]; crown: { rel: number; value: number }[] };
  awake: { rel: number; value: number }[];
  firstStats?: Stats;
  lastStats?: Stats;
  actions: ActionLog[];
  startedMs: number;
}

interface WindowOutcome {
  id: string;
  session: SessionId;
  dir: string;
  clip?: string;
  frames: number;
  failures: string[];
}

// ---- the main run ------------------------------------------------------------------------------------------------

interface RunState {
  opts: Options;
  runId: string;
  outDir: string;
  stride: number;
  browser: Browser;
  url: string;
  problems: string[];
  warnings: string[];
  outcomes: WindowOutcome[];
  clips: ManifestClip[];
  savedFrames: number;
  savingMs: number;
  deadline: number;
}

interface ManifestClip {
  id: string;
  session: SessionId;
  file: string;
  sha256: string;
  frames: number;
  fps: number;
  windowFrames: number;
  sessionRange: { first: number; last: number };
  stride: number;
}

async function openSession(state: RunState, session: SessionId): Promise<{ page: Page; context: BrowserContext }> {
  const { opts, browser, url, problems, warnings } = state;
  const viewport = opts.preview || opts.probe ? { width: 960, height: 540 } : { width: 2560, height: 1440 };
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addInitScript({ content: PAGE_SOURCE });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`session ${session}: page error: ${e.message}`));
  page.on('crash', () => problems.push(`session ${session}: the page crashed`));
  page.on('console', (m) => {
    if (m.type() === 'error') warnings.push(`session ${session}: console.error: ${m.text()}`);
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__marina !== undefined, undefined, { timeout: 30_000 });
  await withTimeout(page.evaluate(() => window.__marina!.ready), 180_000, 'window.__marina.ready');
  const deadline = Date.now() + 120_000;
  for (;;) {
    const t = await page.evaluate(() => window.__marina!.textures());
    if (t.state === 'failed') throw new Error('texture state is "failed"');
    if (t.state === 'bound' && t.ground === 'bound') break;
    if (Date.now() > deadline) throw new Error(`textures were not bound in time (state ${t.state}, ground ${t.ground})`);
    await sleep(200);
  }
  log(`session ${session}: ready, textures and ground bound`);
  return { page, context };
}

/** Metres from the grid's first solid voxel back out along a site's click axis (see `clickAxis`), looking 24 m out. */
const CLEAR_LOOK = 24;

async function readRings(page: Page): Promise<RunContext> {
  const rings = await page.evaluate(() => ({ t1West: window.__marina!.legRing('T1', 'west', 8), ir2: window.__marina!.ir2Ring(24) }));
  const t1West = rings.t1West as RingSite[];
  const probes = t1West.map((site) => {
    const dir = clickAxis(site.n);
    return Array.from({ length: Math.round(CLEAR_LOOK / 0.5) }, (_, i): Vec3 => [site.p[0] - dir[0] * (0.75 + i * 0.5), site.p[1], site.p[2] - dir[2] * (0.75 + i * 0.5)]);
  });
  const materials = (await page.evaluate((all) => all.map((points) => points.map((p) => window.__marina!.voxelAt(p))), probes)) as number[][];
  const clear = new Map<RingSite, number>(t1West.map((site, i) => {
    const first = materials[i].findIndex((m) => m !== 0);
    return [site, first < 0 ? Infinity : 0.75 + first * 0.5];
  }));
  log(`west-leg sites: clear air along the click axis ${t1West.map((s) => (clear.get(s)! === Infinity ? `>${CLEAR_LOOK}` : clear.get(s)!.toFixed(1))).join(', ')} m`);
  return { t1West, ir2: rings.ir2 as RingSite[], clearReachOf: (site) => clear.get(site) ?? Infinity };
}

function actionPlan(a: ShotAction, pose: { eye: Vec3; target: Vec3 }): ActPlan {
  if (a.kind === 'use') {
    const { from, dir } = resolveUse(a, pose);
    return { kind: 'use', tool: a.tool, from, dir, expect: a.expect };
  }
  return a;
}

async function runSession(state: RunState, session: SessionId): Promise<void> {
  const { opts, stride, outDir } = state;
  const { page, context } = await openSession(state, session);
  let encoderInFlight: FrameEncoder | undefined;
  try {
    const ring = session === 'M' ? await readRings(page) : undefined;
    const windows = resolveWindows(session, ring);
    const problemsFound = [...validateTimeline(windows), ...validateExpectations(windows)];
    for (const w of windows) if (peakSpeed(w.camera) > MAX_DRONE_SPEED) problemsFound.push(`${w.id}'s camera peaks at ${peakSpeed(w.camera).toFixed(0)} m/s, over ${MAX_DRONE_SPEED}`);
    // v2's camera rule: 8 m of horizontal clearance from tall footprints and the NS Square bowl, on every frame of the path (handles included)
    if (session === 'N' || session === 'C') for (const w of windows) problemsFound.push(...clearanceProblems(w.id, w.camera));
    if (problemsFound.length) throw new Error(`session ${session}'s shot list is invalid: ${problemsFound.join('; ')}`);
    const dynamic = windows.find((w) => w.startsWhenSettled);
    if (dynamic) dynamic.start = Infinity; // decided while capturing
    // `gone` checks read their points on a reference frame (the window's first unless the check says otherwise) and on the window's last
    const readsAt = new Map<number, ReadSpec[]>();
    const readings = new Map<string, ReadResult>();
    const goneKey = (id: string, index: number) => `${id}#${index}`;
    if (!opts.probe) {
      for (const w of windows) {
        if (w === dynamic || (opts.only && !opts.only.has(w.id))) continue;
        w.checks.forEach((c, index) => {
          if (c.kind !== 'gone') return;
          const key = goneKey(w.id, index);
          const add = (frame: number, spec: ReadSpec) => readsAt.set(frame, [...(readsAt.get(frame) ?? []), spec]);
          add(w.start + (c.reference ?? 0), { key: `${key}:ref`, points: c.points, activated: c.item !== undefined });
          add(w.start + windowFrames(w.cut) - 1, { key: `${key}:end`, points: c.points, activated: false });
        });
      }
    }
    const byAction = new Map<number, ReturnType<typeof scheduleActions<ShotAction>>>();
    for (const s of scheduleActions(windows)) byAction.set(s.frame, [...(byAction.get(s.frame) ?? []), s]);
    const detonateOf = (id: string) => {
      const w = windows.find((x) => x.id === id);
      const a = w?.actions.find((x) => x.do.kind === 'detonate');
      return w && a ? w.start + a.at : NaN;
    };

    log(`session ${session}: ${windows.length} windows, ${opts.probe ? 'probe (nothing saved)' : `stride ${stride}`}`);
    await page.evaluate((hud) => window.__marina!.capture({ hud }), hudAt(windows, 0));
    let hud = hudAt(windows, 0);
    const first = poseAt(windows, 0);
    for (let i = 0; i < WARMUP; i++) {
      await stepPage(page, { eye: first.eye, target: first.target, acts: [], sample: false, health: i === WARMUP - 1 });
    }

    const samples: ProbeSample[] = [];
    const probeStats: unknown[] = [];
    const actionLogs = new Map<ShotId, ActionLog[]>();
    let active: Recorder | undefined;
    let settleFrame: number | undefined;
    let lastAwake = 0;
    let sizeChecked = false;

    const finishWindow = async (rec: Recorder): Promise<void> => {
      const { w } = rec;
      rec.actions = actionLogs.get(w.id) ?? [];
      const failures: string[] = [];
      const sounds = (await page.evaluate(() => window.__marina!.sounds())) as SoundEntry[];
      const gone = new Map<number, GoneReading>();
      w.checks.forEach((c, index) => {
        if (c.kind !== 'gone') return;
        const ref = readings.get(`${goneKey(w.id, index)}:ref`), end = readings.get(`${goneKey(w.id, index)}:end`);
        gone.set(index, { activated: ref?.activated ?? [], atReference: ref?.voxels, atEnd: end?.voxels });
      });
      const verdict = evaluateChecks({ w, poses: rec.poses, series: rec.series, awake: rec.awake, actions: rec.actions, gone }, sounds);
      const checks = verdict.checks;
      for (const c of checks) {
        log(`  ${w.id} ${c.result.pass ? 'ok  ' : c.required ? 'FAIL' : 'warn'} ${c.name}: ${c.result.detail}`);
        if (!c.result.pass && c.required) failures.push(`${w.id}: ${c.name}: ${c.result.detail}`);
      }
      const frames = (await rec.encoder.finish()).frames;
      encoderInFlight = undefined;
      const clip = path.join(rec.dir, 'clip.mp4');
      await contactSheet(clip, path.join(rec.dir, 'contact.jpg'), { seconds: windowFrames(w.cut) / 60 });
      const range = windowRange(w);
      state.clips.push({
        id: w.id, session, file: path.relative(outDir, clip), sha256: await sha256(clip), frames, fps: clipFps(stride), windowFrames: windowFrames(w.cut),
        sessionRange: { first: range.first, last: range.end - 1 }, stride,
      });
      const windowSounds = sounds
        .map((s) => ({ name: s.name, p: s.p, gain: s.gain, rel: s.frame - WARMUP - w.start, session: s.frame - WARMUP }))
        .filter((s) => s.rel >= 0 && s.rel < windowFrames(w.cut));
      await writeFile(path.join(rec.dir, 'sounds.json'), JSON.stringify({ note: "rel = frames from the window's first saved frame; session = session frames (0 = first frame after the warm-up)", sounds: windowSounds }, null, 1));
      await writeFile(path.join(rec.dir, 'camera.json'), JSON.stringify({ stride, frames: rec.saved }, null, 1));
      const ms = Date.now() - rec.startedMs;
      await writeFile(path.join(rec.dir, 'stats.json'), JSON.stringify({
        id: w.id, session, kind: w.kind, label: w.label, preview: opts.preview, stride,
        start: w.start, windowFrames: windowFrames(w.cut), cutFrames: w.cut, sessionRange: { first: range.first, last: range.end - 1 },
        savedFrames: frames, elapsedMs: ms, framesPerSecond: Number(((windowFrames(w.cut) / ms) * 1000).toFixed(2)),
        checks: checks.map((c) => ({ name: c.name, required: c.required, ...c.result })),
        pass: failures.length === 0,
        actions: rec.actions,
        // v2: what each weapon action expected to hit, the blasts matched to them (tool, frame, position, screen position,
        // eye distance, central view), and the actions no blast was matched to
        expectedImpacts: w.impacts ?? [],
        impacts: verdict.impacts.counted,
        missedImpacts: verdict.impacts.missed.map((index) => ({ index, ...w.impacts![index] })),
        statsFirstFrame: rec.firstStats, statsLastFrame: rec.lastStats,
        series: { trackedTopT1: rec.series.top, ir2CrownTop: rec.series.crown },
      }, null, 1));
      state.outcomes.push({ id: w.id, session, dir: rec.dir, clip, frames, failures });
      log(`${w.id}: ${frames} frames saved, ${(windowFrames(w.cut) / (ms / 1000)).toFixed(1)} frames/s through the window${failures.length ? ' (FAILED)' : ''}`);
    };

    // Written on success and on failure: when the debris never settles, the awake counts are what shows why.
    const writeProbe = async (): Promise<void> => {
      const events = { t1Detonate: detonateOf('S5'), ir2Detonate: detonateOf('S8'), settleFrame };
      const summary = summariseProbe(samples, events, PROBE_EVERY);
      await writeFile(path.join(outDir, 'probe.json'), JSON.stringify({ events, summary, samples, stats: probeStats }, null, 1));
      for (const line of describeProbe(summary, events)) log(line);
    };

    // `--only`: nothing after the last wanted window matters (S9 is the exception: it is decided while capturing)
    const wanted = opts.only ? windows.filter((x) => opts.only!.has(x.id)) : [];
    const stopAfter = opts.only && !opts.probe && wanted.length && !wanted.includes(dynamic!) ? Math.max(...wanted.map((x) => windowRange(x).end)) : undefined;

    let f = 0;
    for (;;) {
      if (Date.now() > state.deadline) throw new Error(`runtime cap of ${opts.maxMinutes} minutes reached at session ${session} frame ${f}`);
      // S9 starts at the first settled frame at or after its earliest start
      if (dynamic && dynamic.start === Infinity && f >= dynamic.startsWhenSettled!.minStart) {
        if (lastAwake === 0) {
          dynamic.start = f;
          settleFrame = f;
          log(`session ${session}: debris settled at frame ${f}; ${dynamic.id} starts`);
        } else if (f - dynamic.startsWhenSettled!.minStart > SETTLE_CAP) {
          if (opts.probe) await writeProbe();
          throw new Error(`the debris never settled: stats().awake was still ${lastAwake} ${SETTLE_CAP} frames (${SETTLE_CAP / 60} s of sim time) after ${dynamic.id}'s earliest start (frame ${dynamic.startsWhenSettled!.minStart}); look at what is still moving`);
        }
      }
      if (opts.probe && settleFrame !== undefined) break;
      if (stopAfter !== undefined && f >= stopAfter) break;
      if (f >= Math.max(...windows.map((w) => windowRange(w).end))) break;

      const w = windowAt(windows, f);
      const rel = w ? toRelative(w, f) : -1;
      if (w && !opts.probe && (!opts.only || opts.only.has(w.id)) && !active) {
        const dir = path.join(outDir, w.id);
        await mkdir(dir, { recursive: true });
        const encoder = new FrameEncoder({ out: path.join(dir, 'clip.mp4'), fps: clipFps(stride) });
        encoderInFlight = encoder;
        active = { w, dir, encoder, poses: new Map(), saved: [], series: { top: [], crown: [] }, awake: [], actions: [], startedMs: Date.now() };
        log(`${w.id} (${w.label}): session frames ${windowRange(w).first}..${windowRange(w).end - 1}`);
      }
      const rec = active;

      const pose = poseAt(windows, f);
      const due = (byAction.get(f) ?? []).map((s) => ({ s, plan: actionPlan(s.action, pose) }));
      const lastRel = w ? windowFrames(w.cut) - 1 : -1;
      const wantsDrop = !!w && w.checks.some((c) => c.kind === 'drop');
      const sample = opts.probe ? f % PROBE_EVERY === 0 : !!rec && (rel === 0 || rel === lastRel || (wantsDrop && rel % PROBE_EVERY === 0));
      const nextHud = hudAt(windows, f);
      const plan: FramePlan = { eye: pose.eye, target: pose.target, hud: nextHud !== hud ? nextHud : undefined, acts: due.map((d) => d.plan), sample, health: f % 30 === 0, reads: readsAt.get(f) };
      hud = nextHud;
      const r = await stepPage(page, plan);
      lastAwake = r.awake;
      if (r.problems?.length) state.problems.push(...r.problems.map((p) => `session ${session} frame ${f}: ${p}`));
      for (const read of r.reads ?? []) readings.set(read.key, read);
      if (r.texture === 'failed') state.problems.push(`session ${session} frame ${f}: texture state is "failed"`);
      if (state.problems.length) throw new Error(`stopping at session ${session} frame ${f}: ${state.problems.join('; ')}`);

      due.forEach(({ s, plan: a }, i) => {
        const res = r.acts[i];
        const owner = windows.find((x) => x.id === s.window)!;
        const entry: ActionLog = { rel: toRelative(owner, f), session: f, kind: a.kind, tool: 'tool' in a ? a.tool : undefined, ok: true };
        if (a.kind === 'use' && a.expect) {
          const miss = res.hit ? dist(res.hit, a.expect) : Infinity;
          entry.ok = miss <= SITE_TOLERANCE;
          entry.detail = res.hit ? `landed ${miss.toFixed(2)} m from the site` : 'no hit recorded';
        } else if (a.kind === 'place') {
          entry.ok = res.ok === true;
          if (!entry.ok) entry.detail = 'placeCharge refused it';
        }
        if (!entry.ok && (opts.probe || !(opts.only && !opts.only.has(owner.id)))) log(`  ${s.window}: ${a.kind} at session frame ${f} did not work: ${entry.detail ?? 'refused'}`);
        actionLogs.set(s.window as ShotId, [...(actionLogs.get(s.window as ShotId) ?? []), entry]);
      });

      if (opts.probe && sample) {
        samples.push({ frame: f, top: r.top!, crown: r.crown!, awake: r.awake });
        probeStats.push({ frame: f, ...r.stats });
      }
      if (rec && w) {
        rec.poses.set(rel, r.cam);
        rec.awake.push({ rel, value: r.awake });
        if (sample) {
          rec.series.top.push({ rel, value: r.top! });
          rec.series.crown.push({ rel, value: r.crown! });
          rec.firstStats ??= r.stats;
          rec.lastStats = r.stats;
        }
        if (isSaved(w, rel, stride)) {
          const ts = Date.now();
          const png = await page.screenshot({ type: 'png' });
          if (!sizeChecked) {
            const meta = await sharp(png).metadata();
            const want = page.viewportSize()!;
            if (meta.width !== want.width || meta.height !== want.height) throw new Error(`the screenshot is ${meta.width}x${meta.height}, not ${want.width}x${want.height}`);
            sizeChecked = true;
          }
          await rec.encoder.write(png);
          rec.saved.push({ rel, session: f, eye: r.cam.eye, forward: r.cam.forward, up: r.cam.up });
          state.savedFrames++;
          state.savingMs += Date.now() - ts;
        }
        if (rel === lastRel) {
          active = undefined;
          await finishWindow(rec);
        }
      }
      if (f % 600 === 599) log(`session ${session}: frame ${f + 1}`);
      f++;
    }
    if (opts.probe) await writeProbe();
  } finally {
    encoderInFlight?.abort();
    await context.close().catch(() => undefined);
  }
}

// ---- entry -------------------------------------------------------------------------------------------------------

async function main(): Promise<number> {
  const opts = parseCaptureArgs(process.argv.slice(2));
  if (opts.skipBuild && !opts.preview && !opts.probe) throw new Error('--skip-build is for preview and probe runs only');
  if (!opts.preview && !opts.probe) {
    const dirty = (await exec('git', ['status', '--porcelain'])).trim();
    if (dirty) throw new Error(`refusing to capture from a dirty git tree (a full-quality run must be reproducible from its SHA):\n${dirty}`);
  }
  const sha = (await exec('git', ['rev-parse', 'HEAD'])).trim();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const runId = `${stamp}${opts.probe ? '-probe' : ''}${opts.preview ? '-preview' : ''}`;
  const outDir = path.join(ROOT, 'trailer', 'build', runId);
  await mkdir(outDir, { recursive: true });
  log(`run ${runId}, HEAD ${sha.slice(0, 10)}, ${opts.preview ? 'preview (960x540, every second frame)' : opts.probe ? 'probe' : 'full quality (2560x1440, every frame)'}`);

  if (opts.skipBuild) log('skipping the build (--skip-build)');
  else {
    log('npm run build');
    await run('npm', ['run', 'build']);
  }
  const port = await freePort();
  const preview = await startPreview(port);
  log(`vite preview on ${HOST}:${port}`);
  let browser: Browser | undefined;
  const state: Partial<RunState> = {};
  let failure: string | undefined;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: false });
    const chrome = browser.version();
    log(`Chrome ${chrome}`);
    const s: RunState = {
      opts, runId, outDir, stride: strideOf(opts.preview), browser, url: `http://${HOST}:${port}/`, problems: [], warnings: [], outcomes: [], clips: [],
      savedFrames: 0, savingMs: 0, deadline: Date.now() + opts.maxMinutes * 60_000,
    };
    Object.assign(state, s);
    try {
      for (const session of opts.sessions) await runSession(s, session);
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e);
    }
    const failures = [...s.outcomes.flatMap((o) => o.failures), ...(failure ? [failure] : [])];
    const totalMs = Date.now() - t0;
    const manifest = {
      runId, preview: opts.preview, probe: opts.probe, buildSha: sha, chrome, node: process.version, stride: s.stride,
      viewport: opts.preview || opts.probe ? [960, 540] : [2560, 1440], clipFps: clipFps(s.stride),
      sessions: opts.sessions, only: opts.only ? [...opts.only] : null,
      elapsedSeconds: Number((totalMs / 1000).toFixed(1)),
      savedFrames: s.savedFrames,
      saveRateFramesPerSecond: s.savingMs ? Number(((s.savedFrames / s.savingMs) * 1000).toFixed(2)) : null,
      clips: s.clips,
      windows: s.outcomes.map((o) => ({ id: o.id, session: o.session, pass: o.failures.length === 0, failures: o.failures })),
      failures, warnings: [...new Set(s.warnings)].slice(0, 50),
    };
    await writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 1));
    log(`done in ${(totalMs / 1000).toFixed(0)} s: ${s.savedFrames} frames saved${s.savingMs ? ` at ${(s.savedFrames / (s.savingMs / 1000)).toFixed(1)} saved frames/s (screenshot + encode)` : ''}; ${s.outcomes.length} windows`);
    if (s.warnings.length) log(`${new Set(s.warnings).size} distinct console error(s); see manifest.json warnings`);
    if (failures.length) {
      for (const f of failures) log(`FAILED: ${f}`);
      return 1;
    }
    log(`OK: ${path.relative(ROOT, outDir)}`);
    return 0;
  } finally {
    await browser?.close().catch(() => undefined);
    preview.kill();
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    log(`CAPTURE FAILED: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
