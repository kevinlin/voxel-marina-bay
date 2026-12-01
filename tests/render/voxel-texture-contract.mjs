import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const [baseline = 'http://127.0.0.1:4180/', current = 'http://127.0.0.1:4181/'] = process.argv.slice(2);
const smoke = baseline === '--smoke';
const headless = process.env.T4_HEADLESS === '1';
const evidence = `.handoff/evidence/${smoke ? 'T2' : 'T4'}${headless ? '/headless' : ''}`;
const postcard = process.env.T4_CAMERA ?? '-260,30,-700,0,100,0';
const viewport = headless ? { width: 960, height: 600 } : { width: 1600, height: 1000 };
const deadline = 180_000;
await mkdir(evidence, { recursive: true });

const browser = await chromium.launch(headless ? {
  headless: true,
  args: ['--single-process', '--in-process-gpu', '--disable-crash-reporter', '--disable-gpu-sandbox'],
} : {
  channel: 'chrome',
  headless: false,
  args: process.platform === 'darwin' ? ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist'] : [],
});
try {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.addInitScript(({ headless }) => {
    const raf = window.requestAnimationFrame.bind(window);
    let frame = 0;
    let gameLoop;
    // Advance the camera and water by the same amount regardless of worker startup or render speed.
    window.requestAnimationFrame = (callback) => {
      const schedule = () => raf(() => {
        callback(Math.min(++frame, 3) * 1000 / 60);
        window.__t4RenderedFrames = frame;
      });
      if (!gameLoop) {
        gameLoop = callback;
        if (headless) {
          // Leave CPU time for startup colliders when using the software renderer.
          void window.__marina.ready.then(schedule);
          return 0;
        }
      }
      return callback === gameLoop ? schedule() : raf(callback);
    };
  }, { headless });

  async function open(base, params, status) {
    const url = new URL(base);
    url.search = new URLSearchParams(params).toString();
    errors.length = 0;
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: deadline });
    await page.waitForFunction(() => window.__marina?.readyAt > 0, null, { timeout: deadline, polling: 250 });
    await page.waitForFunction(() => window.__t4RenderedFrames >= 3, null, { timeout: deadline, polling: 250 });
    await page.evaluate(() => {
      document.querySelector('dialog')?.close();
      document.querySelector('.hud')?.setAttribute('hidden', '');
    });
    if (!status) return;
    await page.waitForFunction((wanted) => window.__marina.textures().state === wanted, status, { timeout: deadline, polling: 250 });
    if (status !== 'bound') return await page.evaluate(() => window.__marina.textures());
    const first = await page.evaluate(() => window.__marina.textures());
    assert.equal(first.boundMaterials, 3);
    assert(first.layers > 0);
    await page.waitForFunction((frames) => window.__marina.textures().framesSinceBound > frames,
      first.framesSinceBound, { timeout: deadline, polling: 250 });
    return { first, later: await page.evaluate(() => window.__marina.textures()) };
  }

  async function shot(name) {
    assert.deepEqual(errors, [], `browser errors while capturing ${name}`);
    const png = await page.screenshot({ path: `${evidence}/${name}.png`, timeout: deadline });
    console.log(name);
    return png.toString('base64');
  }

  async function difference(a, b) {
    return page.evaluate(async ([left, right]) => {
      async function pixels(png) {
        const blob = await fetch(`data:image/png;base64,${png}`).then((response) => response.blob());
        const bitmap = await createImageBitmap(blob);
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
        bitmap.close();
        return data;
      }
      const [l, r] = await Promise.all([pixels(left), pixels(right)]);
      let sum = 0;
      for (let i = 0; i < l.length; i += 4) {
        for (let c = 0; c < 3; c++) sum += Math.abs(l[i + c] - r[i + c]);
      }
      return sum / (l.length / 4 * 3);
    }, [a, b]);
  }

  if (smoke) {
    const manifest = JSON.parse(await readFile(new URL('../../public/tex/voxel-textures.json', import.meta.url), 'utf8'));
    const on = await open(current, { tex: 'on', cam: postcard }, 'bound');
    assert.equal(on.first.layers, manifest.layers.length + manifest.logos.layers.length);
    await shot('on-postcard');
    const probe = await open(current, { tex: 'probe', cam: '0,126,8.5,0,126,2.5' }, 'bound');
    await shot('probe-mbs');
    await open(current, { tex: 'probe', cam: '-510,18,-589,-595,18,-655' }, 'bound');
    await shot('probe-esplanade');
    const values = { browser: browser.version(), on, probe, errors };
    await writeFile(`${evidence}/smoke.json`, JSON.stringify(values, null, 2) + '\n');
    console.log(JSON.stringify(values, null, 2));
  } else {
    await compareBaseline(page, open, shot, difference);
  }
} finally {
  await browser.close();
}

async function compareBaseline(page, open, shot, difference) {
  await open(baseline, { cam: postcard, tex: 'off' });
  const before = await shot('29ccf52-off');
  const offStatus = await open(current, { cam: postcard, tex: 'off' }, 'off');
  const off = await shot('off');
  const flatNeutral = await open(current, { cam: postcard, tex: 'flat', neutral: '1' }, 'bound');
  const neutral = await shot('flat-neutral');
  const flat = await open(current, { cam: postcard, tex: 'flat' }, 'bound');
  await shot('flat');
  const values = {
    browser: headless ? 'Chromium headless shell' : 'headed Chrome',
    browserVersion: browser.version(),
    viewport,
    postcard,
    baselineVsOffByteMAD: await difference(before, off),
    flatNeutralVsOffByteMAD: await difference(neutral, off),
    limitByteMAD: 2,
    offStatus,
    flatNeutral,
    flat,
  };
  await writeFile(`${evidence}/numbers.json`, JSON.stringify(values, null, 2) + '\n');
  console.log(JSON.stringify(values, null, 2));

  // Close views of the four sides of MBS Tower 2 and the SkyPark roof above it.
  for (const [face, cam] of [
    ['pos-x', '9,126,-4,3,126,-4'],
    ['neg-x', '-20,126,-4,-14,126,-4'],
    ['pos-z', '0,126,8.5,0,126,2.5'],
    ['neg-z', '0,126,-34,0,126,-28'],
    ['top', '0,200,0.25,0,192,0'],
  ]) {
    await open(current, { cam, tex: 'probe' }, 'bound');
    await shot(`probe-${face}`);
  }

  await open(current, { cam: '-128,102,106,-57,100,106', tex: 'probe' }, 'bound');
  const debris = await page.evaluate(async () => {
    const game = window.__marina;
    const ring = game.legRing('T1', 'west', 8);
    const aim = ring.reduce((a, b) => b.n[0] < a.n[0] ? b : a);
    game.fireRocket(aim.p.map((p, axis) => p + 25 * aim.n[axis]), aim.n.map((n) => -n));
    await game.advance(2);
    if (game.stats().bodies === 0) {
      // A rocket can leave the leg attached. Sever its support to expose a tilting piece.
      for (const point of ring) game.placeCharge(point.p, point.n);
      game.detonate();
      await game.advance(2);
    }
    return { stats: game.stats(), hit: game.lastHit(), trackedTop: game.trackedTop('T1') };
  });
  assert(debris.stats.bodies > 0, 'the probe shot needs a detached piece');
  await page.waitForFunction((frame) => window.__marina.textures().framesSinceBound > frame,
    await page.evaluate(() => window.__marina.textures().framesSinceBound), { timeout: deadline, polling: 250 });
  await shot('probe-rotated-debris');
  await writeFile(`${evidence}/numbers.json`, JSON.stringify({ ...values, debris }, null, 2) + '\n');
  assert(values.baselineVsOffByteMAD <= 2);
  assert(values.flatNeutralVsOffByteMAD <= 2);
}
