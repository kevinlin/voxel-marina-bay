# Marina Bay demolition: acceptance QA procedure

Human-operator counterpart of the executable gate. Same scenarios, same IDs, same thresholds:

- Gherkin: `e2e/features/demolition.feature` (the contract; read the scenario before running it).
- Automated: `e2e/demolition.spec.ts` (Playwright), scaffolding in `playwright.config.ts` and `e2e/support/`.

Everything is observed through `window.__marina` (the test hook, `src/types.ts`) and what you can see on screen.
Coordinates are metres, Y up, x east, z south (north is -z). T1 is the southernmost MBS tower, T3 the northernmost.

## 1. Machine and browser

The gate is judged on the Apple M5 Pro in **headed Google Chrome** (stable), nothing else.

- On mains power, Low Power Mode off, other heavy apps closed, screen awake.
- The built-in display runs at 60 or 120 Hz. `frameTimes()` keeps 1,200 frames, which is a full 10 s window only up to about 120 Hz; above that the gate reports a coverage failure instead of a wrong number.
- Chrome window in the foreground and not covered. A hidden or occluded tab stops animation frames; the automated gate fails such a run on purpose.
- For timing scenarios (MB-08, MB-09) do not touch the machine while the 10 s window runs, and keep DevTools closed or undocked.

## 2. Run the automated gate

```bash
npm ci
npm run e2e                                 # all scenarios; builds, serves on http://127.0.0.1:4173, opens headed Chrome
npx playwright test --grep @MB-04b          # one scenario by ID (tags: @MB-01 ... @MB-14, @MB-04b, @timing)
npx playwright test --grep @timing          # only MB-08 and MB-09
npx playwright test --grep "@MB-1[0-4]"     # only the textures, tools and controls scenarios (MB-10 ... MB-14)
E2E_OUTPUT_DIR=/tmp/gate-full npm run e2e   # write results.json, report/ and test-results/ under this directory
E2E_OUTPUT_DIR=/tmp/gate-repeat npx playwright test --repeat-each 3 --grep "@MB-1[0-4]"
VITE_TEX_MODE=flat npx playwright test --grep "@MB-01|@MB-07|@MB-09"   # smoke build with in-memory neutral textures
```

- The runner executes `npm run build && npm run preview` itself on port 4173 and never reuses an existing server. If the port is taken the run stops; free it first.
- One worker, no retries, a Chrome window will open and close for each scenario. Do not use the machine meanwhile.
- Results go under one output directory: `results.json`, `report/index.html` (`npx playwright show-report <dir>/report`) and `test-results/` (attachments, screenshots). It is `e2e/.artifacts` unless `E2E_OUTPUT_DIR` is set (a relative value is relative to where you run the command). Give each run its own directory, for example one for the full gate and one for the `--repeat-each 3` run, or the second run overwrites the first. Timing scenarios attach `MB-08-timing.json` / `MB-09-timing.json` with the percentiles, the OS/CPU/GPU as Chrome reports them (the GPU line names the Apple chip), the Chrome version and the texture status at the start of the window.
- The default build uses the real textures (`VITE_TEX_MODE` unset means `on`). A build made with `VITE_TEX_MODE=flat` binds in-memory neutral textures through the same upload path: fine for a smoke run, but only a run on the default build proves the shipped texture files (MB-13 and the textured MB-08/MB-09).
- Pass means all fifteen IDs green, none skipped: MB-01 ... MB-09 including MB-04b, and MB-10 ... MB-14. With `--repeat-each 3 --grep "@MB-1[0-4]"` that is 15 executions, all passed.

## 3. Manual procedure

Do these by hand when the automated run is unavailable or to look at what the numbers mean. Serve the build first:

```bash
npm run build && npm run preview -- --host 127.0.0.1 --port 4173 --strictPort
```

Open `http://127.0.0.1:4173/` in Chrome. Reload for a fresh start before each scenario. Console snippets run in the DevTools console (Cmd+Option+J).
In-game controls: `1` to `6` pick a tool from the belt (rocket, cutting charge, satchel, air strike, cannon, meteor), the mouse wheel steps along the belt, `Q` swaps back to the last tool, left click uses it, `G` detonates charges and satchels, `R` rebuilds the world, `F` toggles fly, WASD or the arrow keys and Space move, `C` or left Ctrl go down in fly mode, Shift is faster, `H` shows or hides the controls panel, Esc opens the menu.

| ID | What to do | Pass when |
| --- | --- | --- |
| MB-01 | Reload with a stopwatch. In the console: `await __marina.ready; [__marina.readyAt, __marina.stats()]`. Console filter on "Errors" and wait 2 s after ready. | `readyAt <= 15000` and your stopwatch agrees to within ~1.5 s; `zoneDrawCalls > 0`; `backdropTiles.loaded === backdropTiles.expected` and `expected > 0`; no red console errors (a 404 for `favicon.ico` counts as one). |
| MB-02 | Reload and read the start screen. | It shows "© OpenStreetMap contributors" and "Fan-made. Not affiliated with Marina Bay Sands." |
| MB-03 | Click to play, press `1`, fire a rocket at the west leg of T1 (the straight one) at its base. Or console: see snippet A. | HUD "destroyed" rises; `stats().destroyed` increased and `gridHash()` changed. |
| MB-04 | Ring 8 charges (`2`, click) around each leg of T1, detonate. Or snippet B. Wait for the fall to finish (about 20 s of play). | `trackedTop('T1') < 60` and lower than before; `deckVoxelsAbove('T1') === 0` (SkyPark broken off, not hanging). |
| MB-04b | Reload. Ring 8 charges around the west leg of T1 only, detonate. Or snippet C. Wait about 25 s. | The tower leans and falls; the uncut leg's stump may stand and a fallen chunk may rest on it. `roofTop('T1') < 60` and `standingTop('T1') < 90` (below the legs' join). |
| MB-05 | Reload. Do not touch T2. Put charges around both T1 legs, the ones on the side facing T2 first (T2 is north-north-east of T1), detonate, then place and detonate the rest. Or snippet D. | T1 falls toward T2; `impactCarves > 0` and `towerVoxels('T2')` is lower than before. |
| MB-06 | Reload. Note `gridHash()` and `stats().explosions`. Fly to the north-west of MBS over the bay, face the Esplanade (two spiky domes about 700 m north-west of T2's base) and fire a rocket at it. Or snippet E. | `lastHit().backdrop === true` and the hit point is within 200 m of the Esplanade; `explosions` increased; `gridHash()` unchanged; no console errors; the domes stay standing. |
| MB-07 | Reload. Note `gridHash()` (snippet F step 1). Ring and detonate both T1 legs; while the tower is falling press `R`. Check, wait 2 s, check again. Then repeat, pressing `R` the instant you detonate. | After every `R`: `gridHash()` equals the noted value, `stats().bodies === 0`, the bay looks exactly as it did at load; nothing reappears or falls after 2 s. |
| MB-08 | Reload, click to play, idle 2 s, wait until `__marina.textures()` shows `state: 'bound'` and `framesSinceBound >= 60`, ring both T1 legs with 8 charges each, close DevTools or undock it, then run snippet G (it detonates and prints after 10 s). | `p50 <= 33.3 ms`, `p95 <= 50 ms`, `max <= 250 ms`. |
| MB-09 | Reload, click to play, idle 2 s, wait until `__marina.textures()` shows `state: 'bound'` and `framesSinceBound >= 60`, run snippet H (prints after 10 s of standing still in the zone). | `p50 <= 16.9 ms`, `p95 <= 20 ms`. |
| MB-10 | For each of satchel (`3`), air strike (`4`), cannon (`5`), meteor (`6`): press `R` for a fresh bay, pick the tool and use it on the west leg of T1 (the straight one) about 3 m above its base. Stand about 6 m from the leg to throw the satchel (it arcs), and about 25 m out for the others. Wait about 6 s: the satchel goes off 3.5 s after it lands, the first bomb falls 2 s after the mark, the meteor 3 s after the mark, the cannon at once. Or snippet I. | For every tool the HUD "Voxels destroyed" and the damage bill rise; in the hook, `stats().destroyed` and `stats().bill` are above their values right after the reset. |
| MB-11 | Reload. Stand 25 m out from the west leg of T1 at ring height (about 3 m above its base), face it squarely, pick the cannon (`5`) and fire once. Or snippet J. | A tunnel about 2.4 m wide goes in through the near skin and out through the far skin of the leg; the leg stays up, no debris appears (`stats().bodies` does not rise), and `towerVoxels('T1')` drops by far less than 2,000. In the hook: the first and last solid cells on the line read 0 afterwards. |
| MB-12 | Reload, click to play. Press `H` twice, watching the controls panel in the HUD corner: it collapses to the chip "H · Controls" and expands again. With it open, read it. Close it with `H`, reload, click to play: it is still closed. Open it with `H`, reload, click to play: it is still open. In the console: `document.querySelector('details').open`. | `H` toggles the panel during play (pointer lock not required); the open or closed state survives a reload (both ways); the open panel lists the arrow keys and `C`. |
| MB-13 | Reload with a stopwatch; as soon as the console is usable run `__marina.textures()` until it shows `state: 'bound'`. Then run snippet K (three resets). For the fallback: in DevTools, Network tab, block the request pattern `*/tex/*` (right-click a request > Block request URL, or the Network request blocking drawer), reload, and fire a rocket at a T1 leg. | `state` is `'bound'` within 15 s of the reload (stopwatch, plus a second or so of your reaction time; the automated gate measures it on the page's own clock); `boundMaterials === 3`; no red console errors; after each of the three resets `state` is still `'bound'` and `gpuTextures` is the same number as before. With `/tex/` blocked the game still starts, `textures().state === 'failed'` and the rocket still destroys voxels. |
| MB-14 | Reload, click to play. Press `3`, `4`, `Q`, `6`, watching the belt. Manual only (the automated gate cannot hold pointer lock on macOS): stand about 10 m from the foot of the west leg of T1 looking at the ground there, press `3`, scroll the wheel down one step (the belt moves to the air strike), press `Q` (back to the satchel), left click and wait about 6 s. | Automated part: `tool()` is satchel, airstrike, satchel, meteor after each key. Manual part: the belt follows the wheel; the satchel flies to the ground, sticks and goes off 3.5 s later; `stats().destroyed` rose. |

Snippets (paste into the console; `h` is the hook; every snippet uses names of its own, so they can all be pasted into one console session). `ring(t)` places 8 charges on each leg of a tower:

```js
// shared
const h = __marina;
const ring = (t, legs = ['west', 'east']) => legs.forEach(l => h.legRing(t, l, 8).forEach(c => h.placeCharge(c.p, c.n)));
const win = () => { const a = h.frameTimes(), w = []; let t = 0; for (let i = a.length - 1; i >= 0 && t < 10000; i--) { w.push(a[i]); t += a[i]; } w.sort((x, y) => x - y); const q = p => w[Math.ceil(p * w.length) - 1]; return { frames: w.length, windowMs: Math.round(t), p50: q(.5), p95: q(.95), max: w[w.length - 1] }; };
```

```js
// A  MB-03
const r = h.legRing('T1', 'west', 8).reduce((a, b) => (b.n[0] < a.n[0] ? b : a)), n = r.n;
const a0 = [h.stats().destroyed, h.gridHash()];
h.fireRocket(r.p.map((v, i) => v + n[i] * 25), n.map(v => -v)); await h.advance(3);
[a0, [h.stats().destroyed, h.gridHash()]]

// B  MB-04
const b0 = [h.trackedTop('T1'), h.deckVoxelsAbove('T1')]; ring('T1'); h.detonate(); await h.advance(20);
[b0, [h.trackedTop('T1'), h.deckVoxelsAbove('T1')]]

// C  MB-04b
const c0 = h.trackedTop('T1'); ring('T1', ['west']); h.detonate(); await h.advance(25);
[c0, h.trackedTop('T1')]

// D  MB-05: charges facing T2 first; T1->T2 comes from the leg-ring centroids (the tower row is rotated, so not "north")
const d0 = [h.towerVoxels('T2'), h.stats().impactCarves];
const pts = t => ['west', 'east'].flatMap(l => h.legRing(t, l, 8)), mid = ps => [0, 2].map(k => ps.reduce((a, c) => a + c.p[k], 0) / ps.length);
const t1 = pts('T1'), [m1, m2] = [mid(t1), mid(pts('T2'))], dir = [m2[0] - m1[0], m2[1] - m1[1]];
const facing = t1.filter(c => c.n[0] * dir[0] + c.n[2] * dir[1] > 0), rest = t1.filter(c => !(c.n[0] * dir[0] + c.n[2] * dir[1] > 0));
facing.forEach(c => h.placeCharge(c.p, c.n)); h.detonate(); await h.advance(1);
rest.forEach(c => h.placeCharge(c.p, c.n)); h.detonate(); await h.advance(30);
[d0, [h.towerVoxels('T2'), h.stats().impactCarves]]

// E  MB-06: aim by hand (fire a rocket from the game at the domes), then read
[h.lastHit(), h.stats().explosions, h.gridHash()]

// F  MB-07: right after reload, before anything
const f0 = h.gridHash();
// then, once the collapse has started and you pressed R (repeat after 2 s):
[f0 === h.gridHash(), h.stats().bodies]

// G  MB-08 (charges already placed on both T1 legs)
h.detonate(); setTimeout(() => console.log('MB-08', win(), navigator.userAgent), 10000);

// H  MB-09
setTimeout(() => console.log('MB-09', win(), navigator.userAgent), 10000);

// I  MB-10: west leg of T1; the satchel from 6 m (it arcs), the others from 25 m. Each tool starts from a reset bay.
const ringI = h.legRing('T1', 'west', 8), outI = ringI.reduce((a, b) => (b.n[0] < a.n[0] ? b : a)), nI = outI.n;
async function tryTool(id, standoff) {
  await h.reset(); const s0 = h.stats();
  h.useTool(id, outI.p.map((v, i) => v + nI[i] * standoff), nI.map(v => -v));
  for (let t = 0; t < 15 && !(h.stats().destroyed > s0.destroyed && h.stats().bill > s0.bill); t += 0.5) await h.advance(0.5);
  const s1 = h.stats(); return [id, s1.destroyed - s0.destroyed, s1.bill - s0.bill];
}
[await tryTool('satchel', 6), await tryTool('airstrike', 25), await tryTool('cannon', 25), await tryTool('meteor', 25)]   // every number above 0

// J  MB-11: reload first. Scans the shot line for solid cells over the west leg only (to 0.5 m past its far face), fires, reads again.
const ringJ = h.legRing('T1', 'west', 8), oJ = ringJ.reduce((a, b) => (b.n[0] < a.n[0] ? b : a)), dirJ = oJ.n.map(v => -v);
const fromJ = oJ.p.map((v, i) => v + oJ.n[i] * 25), atJ = s => fromJ.map((v, i) => v + dirJ[i] * s), dotJ = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const depthJ = Math.max(...ringJ.filter(c => dotJ(c.n, dirJ) > 0.9).map(c => dotJ(c.p.map((v, i) => v - oJ.p[i]), dirJ)));
const solidJ = []; for (let s = 0; s <= 25 + depthJ + 0.5; s += 0.25) if (h.voxelAt(atJ(s))) solidJ.push(s);
const firstJ = atJ(solidJ[0]), lastJ = atJ(solidJ.at(-1)), j0 = [h.stats().bodies, h.towerVoxels('T1')];
h.useTool('cannon', fromJ, dirJ); await h.advance(0.5);
[h.voxelAt(firstJ), h.voxelAt(lastJ), h.stats().bodies - j0[0], j0[1] - h.towerVoxels('T1')]   // 0, 0, 0 or less, between 1 and 1999

// K  MB-13: after reload, once ready. Three resets; every row should read ['bound', true] and boundMaterials should be 3.
const k0 = h.textures(), ks = [];
for (let i = 0; i < 3; i++) { await h.reset(); await new Promise(r => setTimeout(r, 500)); ks.push(h.textures()); }
[k0.boundMaterials, ks.map(t => [t.state, t.gpuTextures === k0.gpuTextures])]

// L  MB-14: prints the ?cam= to reload with: eye 10 m out from the foot of the west leg of T1 at standing height (land is y = 2), looking at the ground there
const rL = h.legRing('T1', 'west', 8).reduce((a, b) => (b.n[0] < a.n[0] ? b : a)), lnL = Math.hypot(rL.n[0], rL.n[2]);
const eyeL = [rL.p[0] + rL.n[0] / lnL * 10, 2 + 1.62, rL.p[2] + rL.n[2] / lnL * 10];
'?cam=' + [...eyeL, rL.p[0], 2, rL.p[2]].map(v => v.toFixed(3)).join(',')
```

Percentiles are nearest-rank: sort the frame times ascending; p50 is the value at position `ceil(0.50 * n)`, p95 at `ceil(0.95 * n)`.

## 4. Record the run

Fill in once per run, for the timing scenarios especially.

| Field | Value |
| --- | --- |
| Date, commit (`git rev-parse HEAD`) | |
| Machine (Apple menu > About), OS version | |
| Chrome version (`chrome://version`) | |
| Display refresh rate, window size, Low Power Mode | |
| MB-08 p50 / p95 / max (ms) | |
| MB-09 p50 / p95 (ms) | |
| MB-13 ms after navigation start when `textures().state` became `'bound'` | |

| ID | MB-01 | MB-02 | MB-03 | MB-04 | MB-04b | MB-05 | MB-06 | MB-07 | MB-08 | MB-09 | MB-10 | MB-11 | MB-12 | MB-13 | MB-14 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Pass / fail | | | | | | | | | | | | | | | |

A failure is a product finding. Do not change thresholds, scenario text or scenario IDs to make a run pass; report the observed numbers.

## 5. If something looks wrong

- `MB-01` fails on a console error that is a 404: a missing asset or `favicon.ico`. It is a real error, fix the asset.
- `MB-08`/`MB-09` fail with "no animation frames" or "deltas add up": the Chrome window was hidden, minimised or covered. Bring it forward and rerun.
- `MB-08`/`MB-09`/`MB-13` fail with "textures() ... state" `'failed'` or a wait that ran out: the texture files under `public/tex/` did not load or decode (look at the Network tab and the console warning), or textures were switched off (`?tex=off` in the URL). A timed run on textures that are not bound is not a result.
- `MB-12`/`MB-14` fail with "document.pointerLockElement did not become the canvas": the browser refused pointer lock (the message includes what the start screen says). Keep the Chrome window focused and in front, and do not click elsewhere while the run is going.
- `MB-14` fails at the wheel step with another tool than the air strike: the page received a wheel delta that the belt turned into more or fewer than one step. The test attaches `wheel-events-the-page-saw` with the deltas it got; compare them with the 50 px per step in the plan before blaming the game.
- `MB-13` fails with "the 404 route answered at least one request": the loader never asked for anything under `/tex/`, or Playwright's route cannot see its requests (for example from a worker); the "failed" state could not have come from the 404.
- `MB-08`/`MB-09` fail with "lost the oldest ... frames": the display runs above ~120 Hz. Set it to 120 Hz or lower.
- The webServer will not start: something already listens on port 4173 (`lsof -nP -iTCP:4173 -sTCP:LISTEN`).
- Collapse scenarios are slow because `advance()` runs fixed 1/60 s steps and waits for the worker: minutes are normal, the per-test timeout is 15 minutes.
