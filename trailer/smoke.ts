// Browser smoke test for the capture controls on window.__marina (docs/specs/design_marketing-trailer.md, "Capture").
//
//   npx tsx trailer/smoke.ts
//
// Builds the game, serves it with `vite preview` on a free port (never 4173, which the e2e gate needs), opens headed
// Chrome, enters capture mode, takes three frames, saves one PNG of the canvas, then opens a fresh page and checks the
// normal start screen and real-time loop are untouched. Exit code 0 on success. Evidence goes to .handoff/evidence/T1/.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from '@playwright/test';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE = path.join(ROOT, '.handoff', 'evidence', 'T1');
const HOST = '127.0.0.1';
const E2E_PORT = 4173;
const VIEWPORT = { width: 1280, height: 720 };
const NEW_METHODS = ['view', 'select', 'capture', 'stepFrame', 'camera', 'sounds'] as const;
const MBS_EYE = [400, 260, 400];
const MBS_TARGET = [0, 150, 0];

const t0 = Date.now();
const log = (msg: string) => console.log(`[smoke +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);
function check(ok: boolean, what: string, detail?: unknown): void {
  const tail = detail === undefined ? '' : ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`;
  if (!ok) throw new Error(`FAILED: ${what}${tail}`);
  log(`ok: ${what}${tail}`);
}
const near = (a: number[], b: number[], eps: number) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= eps);
const unit = (v: number[]) => v.map((x) => x / Math.hypot(...v));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timed out after ${ms / 1000}s: ${what}`)), ms))]);
}

/** A port nobody listens on right now, other than the e2e gate's. */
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

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')} exited with ${code}`))));
  });
}

async function startPreview(port: number): Promise<ChildProcess> {
  const vite = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(process.execPath, [vite, 'preview', '--host', HOST, '--port', String(port), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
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

/** Opens the game in a fresh context and waits for `ready`. Page errors are collected into `problems`. */
async function openGame(browser: Browser, url: string, problems: string[]): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('crash', () => problems.push('the page crashed'));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console.error: ${m.text()}`);
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__marina !== undefined, undefined, { timeout: 30_000 });
  await withTimeout(page.evaluate(() => window.__marina!.ready), 120_000, 'window.__marina.ready');
  return page;
}

async function main(): Promise<void> {
  await mkdir(EVIDENCE, { recursive: true });
  const problems: string[] = [];
  let preview: ChildProcess | undefined;
  let browser: Browser | undefined;
  try {
    log('npm run build');
    await run('npm', ['run', 'build']);

    const port = await freePort();
    log(`vite preview on ${HOST}:${port}`);
    preview = await startPreview(port);
    const url = `http://${HOST}:${port}/`;

    browser = await chromium.launch({ channel: 'chrome', headless: false });
    log(`Chrome ${browser.version()}`);

    // ---- first page: capture mode ---------------------------------------------------------------------------------
    const page = await openGame(browser, url, problems);
    log('ready');

    const types = await page.evaluate(
      (names) => Object.fromEntries(names.map((n) => [n, typeof (window.__marina as unknown as Record<string, unknown>)[n]])),
      [...NEW_METHODS],
    );
    for (const name of NEW_METHODS) check(types[name] === 'function', `window.__marina.${name} is a function`, types[name]);

    const dialog = page.locator('dialog.start-screen');
    check(await dialog.isVisible(), 'start screen is visible before capture()');
    check(await page.locator('.hud').isVisible(), 'HUD is visible before capture()');

    const textures = await withTimeout(
      page.evaluate(async () => {
        while (window.__marina!.textures().state === 'loading') await new Promise((r) => setTimeout(r, 100));
        return window.__marina!.textures().state;
      }),
      60_000,
      'textures to leave "loading"',
    );
    log(`textures: ${textures}`);

    await page.evaluate(() => window.__marina!.capture({ hud: false }));
    log('capture({ hud: false })');
    check(!(await dialog.isVisible()), 'start screen is hidden after capture()');
    check(!(await page.locator('.controls-panel').isVisible()), 'controls panel is hidden after capture()');
    check(!(await page.locator('.hud').isVisible()), 'HUD is hidden after capture({ hud: false })');
    check((await page.evaluate(() => window.__marina!.stats().ao)) === true, 'ambient occlusion is on');
    const size = await page.evaluate(() => {
      const c = document.getElementById('game') as HTMLCanvasElement;
      return { width: c.width, clientWidth: c.clientWidth, height: c.height, clientHeight: c.clientHeight };
    });
    check(size.width === size.clientWidth && size.height === size.clientHeight, 'render scale is 1', size);

    await page.evaluate(([eye, target]) => window.__marina!.view(eye as [number, number, number], target as [number, number, number]), [MBS_EYE, MBS_TARGET]);
    log(`view(${JSON.stringify(MBS_EYE)}, ${JSON.stringify(MBS_TARGET)})`);
    const pose = await page.evaluate(() => window.__marina!.camera());
    const want = unit(MBS_TARGET.map((v, i) => v - MBS_EYE[i]));
    check(near(pose.eye, MBS_EYE, 1e-6), 'camera().eye is the eye', pose.eye);
    check(near(pose.forward, want, 1e-6), 'camera().forward looks at the target', pose.forward);
    check(Math.abs(Math.hypot(...pose.up) - 1) < 1e-6 && pose.up[1] > 0, 'camera().up is a unit vector leaning up', pose.up);

    // rAF must neither step nor render now: the textured-frame counter only moves when a frame is rendered
    const frames = () => page.evaluate(() => window.__marina!.textures().framesSinceBound);
    const explosionsBefore = await page.evaluate(() => window.__marina!.stats().explosions);
    const rendered0 = await frames();
    await sleep(400);
    const rendered1 = await frames();
    if (textures === 'bound') check(rendered1 === rendered0, 'rAF renders nothing in capture mode', { rendered0, rendered1 });
    else log(`skipped the rAF render check: textures are "${textures}", so framesSinceBound does not count`);

    await page.evaluate(async () => {
      for (let i = 0; i < 3; i++) await window.__marina!.stepFrame();
    });
    log('stepFrame() x3');
    const rendered2 = await frames();
    if (textures === 'bound') check(rendered2 === rendered0 + 3, 'three stepFrame() calls rendered exactly three frames', { rendered0, rendered2 });
    check((await page.evaluate(() => window.__marina!.stats().explosions)) === explosionsBefore, 'nothing blew up on its own');
    const sounds = await page.evaluate(() => window.__marina!.sounds());
    check(Array.isArray(sounds), 'sounds() is an array', sounds.length);
    const after = await page.evaluate(() => window.__marina!.camera());
    check(near(after.eye, MBS_EYE, 1e-6), 'the camera stayed put through the three steps', after.eye);

    const png = path.join(EVIDENCE, 'smoke.png');
    await page.locator('#game').screenshot({ path: png });
    const { channels } = await sharp(png).stats();
    const spread = channels.slice(0, 3).reduce((s, c) => s + c.stdev, 0) / 3;
    const meta = await sharp(png).metadata();
    check(spread > 8, `the canvas PNG is not a flat colour (${meta.width}x${meta.height}, stdev ${spread.toFixed(1)})`);
    log(`wrote ${path.relative(ROOT, png)}`);
    await page.context().close();

    // ---- second page: nothing changes without capture() -----------------------------------------------------------
    const fresh = await openGame(browser, url, problems);
    check(await fresh.locator('dialog.start-screen').isVisible(), 'a fresh page shows the start screen');
    check(await fresh.getByText('© OpenStreetMap contributors').first().isVisible(), 'the start screen keeps the OpenStreetMap credit');
    check(await fresh.locator('.hud').isVisible(), 'a fresh page shows the HUD');
    const before = await fresh.evaluate(() => window.__marina!.frameTimes().length);
    await sleep(500);
    const later = await fresh.evaluate(() => window.__marina!.frameTimes().length);
    check(later > before, 'rAF keeps running on a fresh page', { before, later });
    const rejected = await fresh.evaluate(() => window.__marina!.stepFrame().then(() => 'resolved', (e: Error) => e.message));
    check(/capture/.test(rejected), 'stepFrame() on a fresh page refuses until capture() is called', rejected);

    check(problems.length === 0, 'no page errors or console errors', problems);
    log('SMOKE OK');
  } finally {
    await browser?.close().catch(() => undefined);
    preview?.kill();
    if (problems.length) for (const p of problems) log(`problem: ${p}`);
  }
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    log(`SMOKE FAILED: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
