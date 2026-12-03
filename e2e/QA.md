# Marina Bay demolition: acceptance QA procedure

Human-operator counterpart of the executable gate. Same scenarios, same IDs, same thresholds:

- Gherkin: `e2e/features/demolition.feature` (the contract; read the scenario before running it).
- Automated: `e2e/demolition.spec.ts` (Playwright), scaffolding in `playwright.config.ts` and `e2e/support/`.

Everything is observed through `window.__marina` (the test hook, `src/types.ts`) and what you can see on screen.
Coordinates are metres, Y up, x east, z south (north is -z). T1 is the southernmost MBS tower, T3 the northernmost.

## 1. Machine and browser

The gate is judged on the Apple M5 Pro in **headed Google Chrome** (stable), nothing else.

- On mains power, Low Power Mode off, other heavy apps closed, screen awake.
- The built-in display runs at 60 or 120 Hz. `frameTimes()` keeps 1,200 frames, which is a full 10 s window only up to about 120 Hz; above that the gate reports a coverage failure instead of a wrong number. (MB-15's 20 s collapse window does not use it: the page records every frame of that window itself.)
- Chrome window in the foreground and not covered. A hidden or occluded tab stops animation frames; the automated gate fails such a run on purpose.
- For timing scenarios (MB-08, MB-09, MB-15, MB-17) do not touch the machine while a window runs (10 s; MB-15's collapse window is 20 s), and keep DevTools closed or undocked.

## 2. Run the automated gate

```bash
npm ci
npm run e2e                                 # all scenarios; builds, serves on http://127.0.0.1:4173, opens headed Chrome
npx playwright test --grep @MB-04b          # one scenario by ID (tags: @MB-01 ... @MB-17, @MB-04b, @timing)
npx playwright test --grep @timing          # only the frame-time scenarios: MB-08, MB-09, MB-15 and MB-17
npx playwright test --grep @MB-17           # the IR2 tower: 24 charges round its base, real frames, then the fall checked with advance()
npx playwright test --grep "@MB-1[0-4]"     # only the textures, tools and controls scenarios (MB-10 ... MB-14)
npx playwright test --grep "@MB-06|@MB-1[5-6]"   # only the first-hit and responsiveness scenarios (MB-06, MB-15, MB-16)
E2E_OUTPUT_DIR=/tmp/gate-full npm run e2e   # write results.json, report/ and test-results/ under this directory
E2E_OUTPUT_DIR=/tmp/gate-repeat npx playwright test --repeat-each 3 --grep "@MB-06|@MB-1[0-7]"
VITE_TEX_MODE=flat npx playwright test --grep "@MB-01|@MB-07|@MB-09"   # smoke build with in-memory neutral textures
```

- The runner executes `npm run build && npm run preview` itself on port 4173 and never reuses an existing server. If the port is taken the run stops; free it first.
- One worker, no retries, a Chrome window will open and close for each scenario. Do not use the machine meanwhile.
- Results go under one output directory: `results.json`, `report/index.html` (`npx playwright show-report <dir>/report`) and `test-results/` (attachments, screenshots). It is `e2e/.artifacts` unless `E2E_OUTPUT_DIR` is set (a relative value is relative to where you run the command). Give each run its own directory, for example one for the full gate and one for the `--repeat-each 3` run, or the second run overwrites the first. Timing scenarios attach `MB-08-timing.json` / `MB-09-timing.json` with the percentiles, the OS/CPU/GPU as Chrome reports them (the GPU line names the Apple chip), the Chrome version and the texture status at the start of the window. MB-15 attaches `MB-15-collapse-timing.json` (the 20 s window's percentiles, when each step really ran, both roofs and `stats().awake` at its end), `MB-15-collapse-frames.json` (every frame delta of that window) and `MB-15-idle-timing.json` (the 10 s idle window, with the machine record, which is made only after that window so no extra WebGL context is alive during it). MB-17 attaches `MB-17-timing.json` (as MB-08's, plus `ir2Before`, the standing top and crown top read before the detonation, and `ir2CrownTopAtWindowEnd`).
- The default build uses the real textures (`VITE_TEX_MODE` unset means `on`). A build made with `VITE_TEX_MODE=flat` binds in-memory neutral textures through the same upload path: fine for a smoke run, but only a run on the default build proves the shipped texture files (MB-13 and the textured MB-08/MB-09).
- Pass means all eighteen IDs green, none skipped: MB-01 ... MB-09 including MB-04b, and MB-10 ... MB-17. With `--repeat-each 3 --grep "@MB-06|@MB-1[0-7]"` that is 9 scenarios and 27 executions, all passed.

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
| MB-06 | Reload. Note `gridHash()`, `stats().explosions` and that `activated()` is `[]`. Fly to the north-west of MBS over the bay, face the Esplanade (two spiky domes about 700 m north-west of T2's base) and fire a rocket at it, then wait a few seconds. Or snippet E, which fires the gate's own shot so the direction is known. After that, press `R` (or `await __marina.reset()`). | `lastHit().backdrop === true` and `lastHit().item === 'landmark:esplanade'`; `activated()` contains it; `gridHash()` changed; `explosions` increased; the hit point is within 200 m of the Esplanade; the cell at `lastHit().p + 0.25 × dir` (a quarter metre along your aim) reads 0 in `voxelAt`; the control cell, the middle of the other dome's glass wall 17.25 m up, reads non-zero; no console errors. On screen the dome you hit breaks like the MBS towers (the crater is real voxels) and the other dome stays standing. After the reset `activated()` is `[]` and `gridHash()` equals the value you noted. |
| MB-07 | Reload. Note `gridHash()` (snippet F step 1). Ring and detonate both T1 legs; while the tower is falling press `R`. Check, wait 2 s, check again. Then repeat, pressing `R` the instant you detonate. | After every `R`: `gridHash()` equals the noted value, `stats().bodies === 0`, the bay looks exactly as it did at load; nothing reappears or falls after 2 s. |
| MB-08 | Reload, click to play, idle 2 s, wait until `__marina.textures()` shows `state: 'bound'` and `framesSinceBound >= 60`, ring both T1 legs with 8 charges each, close DevTools or undock it, then run snippet G (it detonates and prints after 10 s). | `p50 <= 33.3 ms`, `p95 <= 50 ms`, `max <= 250 ms`. |
| MB-09 | Reload, click to play, idle 2 s, wait until `__marina.textures()` shows `state: 'bound'` and `framesSinceBound >= 60`, run snippet H (prints after 10 s of standing still in the zone). | `p50 <= 16.9 ms`, `p95 <= 20 ms`. |
| MB-10 | For each of satchel (`3`), air strike (`4`), cannon (`5`), meteor (`6`): press `R` for a fresh bay, pick the tool and use it on the west leg of T1 (the straight one) about 3 m above its base. Stand about 6 m from the leg to throw the satchel (it arcs), and about 25 m out for the others. Wait about 6 s: the satchel goes off 3.5 s after it lands, the first bomb falls 2 s after the mark, the meteor 3 s after the mark, the cannon at once. Or snippet I. | For every tool the HUD "Voxels destroyed" and the damage bill rise; in the hook, `stats().destroyed` and `stats().bill` are above their values right after the reset. |
| MB-11 | Reload. Stand 25 m out from the west leg of T1 at ring height (about 3 m above its base), face it squarely, pick the cannon (`5`) and fire once. Or snippet J. | A tunnel about 2.4 m wide goes in through the near skin and out through the far skin of the leg; the leg stays up, no debris appears (`stats().bodies` does not rise), and `towerVoxels('T1')` drops by far less than 2,000. In the hook: the first and last solid cells on the line read 0 afterwards. |
| MB-12 | Reload, click to play. Press `H` twice, watching the controls panel in the HUD corner: it collapses to the chip "H · Controls" and expands again. With it open, read it. Close it with `H`, reload, click to play: it is still closed. Open it with `H`, reload, click to play: it is still open. In the console: `document.querySelector('details').open`. | `H` toggles the panel during play (pointer lock not required); the open or closed state survives a reload (both ways); the open panel lists the arrow keys and `C`. |
| MB-13 | Reload with a stopwatch; as soon as the console is usable run `__marina.textures()` until it shows `state: 'bound'`. Then run snippet K (three resets). For the fallback: in DevTools, Network tab, block the request pattern `*/tex/*` (right-click a request > Block request URL, or the Network request blocking drawer), reload, and fire a rocket at a T1 leg. | `state` is `'bound'` within 15 s of the reload (stopwatch, plus a second or so of your reaction time; the automated gate measures it on the page's own clock); `boundMaterials === 3`; no red console errors; after each of the three resets `state` is still `'bound'` and `gpuTextures` is the same number as before. With `/tex/` blocked the game still starts, `textures().state === 'failed'` and the rocket still destroys voxels. |
| MB-14 | Reload, click to play. Press `3`, `4`, `Q`, `6`, watching the belt. Manual only (the automated gate cannot hold pointer lock on macOS): stand about 10 m from the foot of the west leg of T1 looking at the ground there, press `3`, scroll the wheel down one step (the belt moves to the air strike), press `Q` (back to the satchel), left click and wait about 6 s. | Automated part: `tool()` is satchel, airstrike, satchel, meteor after each key. Manual part: the belt follows the wheel; the satchel flies to the ground, sticks and goes off 3.5 s later; `stats().destroyed` rose. |
| MB-15 | Reload, click to play, idle 2 s, wait until `__marina.textures()` shows `state: 'bound'` and `framesSinceBound >= 60`, close DevTools or undock it. Run snippet M: it places the 16 T1 charges, detonates, 2 s later places the 16 T2 charges and detonates them, records every frame for 20 s and prints. Then run snippet M2: it advances until the debris sleeps, checks that no impact carve lands in 5 s more, and prints 10 s of idle frames. Nothing but the snippets: no clicks, no `advance()` before the first print. | All 32 `placeCharge` calls returned `true` (snippet M prints it). After the 20 s: both `roofTop`s are below 100 m, read before any `advance()`; `p50 <= 33.3 ms` and `max <= 250 ms` over the whole window. After M2: `stats().awake === 0` within 60 s of simulation, `impactCarves` unchanged over the 5 s more, then idle `p50 <= 16.9 ms` and `p95 <= 20 ms`. On screen both towers come down in real time without the game freezing, and once they have settled it feels like it did at the start. |
| MB-16 | Reload. Run snippet N: it calls the meteor straight down onto the centroid of MBFC Tower 2 (way/116905042, 245 m, centroid at x -763, z 443) from 400 m, waits for the fall and the rebuild, and reads the results. Or fly above Tower 2 and call the meteor (`6`) on its roof. | `lastHit().item === 'landmark:mbfc-t2'` and `activated()` contains it; the cell at `lastHit().p + 0.25 × (0, -1, 0)` reads 0; the facade control cell, 30 m above land at the outline's first vertex, reads non-zero (the tower stands); `landmark:marina-bay-residences` (Marina Bay Residences, about 150 m away) and `landmark:esplanade` are not in `activated()`. On screen the roof of Tower 2 has a crater and the tower stands; its neighbours are untouched. |
| MB-17 | Reload, click to play, idle 2 s, wait until `__marina.textures()` shows `state: 'bound'` and `framesSinceBound >= 60`, close DevTools or undock it. Check `__marina.ir2StandingTop() >= 240` (the finished tower, 245 m). Run snippet O: it reads the crown, places the 24 charges of `ir2Ring(24)` round the tower's base, detonates, and prints after 10 s. Then run snippet O2: it advances 20 s and prints. Nothing but the snippets: no clicks, no `advance()` before the first print. | All 24 `placeCharge` calls returned `true` (snippet O prints it). After the 10 s: `p50 <= 33.3 ms`, `p95 <= 50 ms`, `max <= 250 ms`, and `ir2CrownTop()`, read before any `advance()`, is at least 30 m below its value before the detonation (snippet O prints the drop). After O2: `ir2StandingTop() <= 100` and `ir2CrownTop() <= 60`. On screen the IR2 tower, Skyloop on top, comes down in real time without the game freezing; the crown falls with it rather than hanging in the air. |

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

// E  MB-06: reload first. The shot and the two control cells are the gate's own (eJ below is what this prints, from the repo root:
//    npx tsx -e "Promise.all([import('./e2e/support/aim.ts'), import('./e2e/support/esplanade.ts')]).then(([a, e]) => console.log(JSON.stringify({ shot: a.rocketAtEsplanade(), walls: e.theatres().map(t => t.wallCentre) })))"
//    The walls are the middle of each dome's glass wall at 17.25 m, built from landmarks/esplanade.ts at 0.5 m; paste a fresh eJ if that file changed.)
const eJ = { shot: { from: [-466.8910238433841, 30, -526.1307451077971], dir: [-0.6629154519038845, -0.049937616943892225, -0.7470269995395306] }, walls: [[-574.25, 17.25, -639.75], [-543.75, 17.25, -732.25]] };
const e0 = [h.gridHash(), h.stats().explosions, h.activated()];
h.fireRocket(eJ.shot.from, eJ.shot.dir);
for (let t = 0; t < 60 && !h.activated().includes('landmark:esplanade'); t++) await h.advance(1);
await h.advance(2);
const eHit = h.lastHit(), eDist = w => Math.hypot(w[0] - eHit.p[0], w[2] - eHit.p[2]), eFar = eJ.walls.reduce((a, b) => (eDist(b) > eDist(a) ? b : a));
[e0[2], eHit.backdrop, eHit.item, h.activated(), h.gridHash() !== e0[0], h.stats().explosions > e0[1], h.voxelAt(eHit.p.map((v, i) => v + 0.25 * eJ.shot.dir[i])), h.voxelAt(eFar)]
// [], true, 'landmark:esplanade', ['landmark:esplanade'], true, true, 0, a material id above 0
await h.reset(); [h.activated(), h.gridHash() === e0[0]]   // [], true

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

// M  MB-15: reload, click to play, idle 2 s, textures bound. Run it once, touch nothing for 20 s, read the printed line.
const ringsM = t => ['west', 'east'].flatMap(l => h.legRing(t, l, 8)), putM = ps => ps.map(c => h.placeCharge(c.p, c.n)), t2M = ringsM('T2');
const placedM = [putM(ringsM('T1'))];                               // the 16 T1 charges; every answer must be true
const framesM = []; let prevM = await new Promise(r => requestAnimationFrame(r)), liveM = true;
const tickM = ts => { if (liveM) { framesM.push(ts - prevM); prevM = ts; requestAnimationFrame(tickM); } };
requestAnimationFrame(tickM);
h.detonate();
setTimeout(() => { placedM.push(putM(t2M)); h.detonate(); }, 2000);   // the 16 T2 charges, 2 s later
setTimeout(() => {
  liveM = false; const sortedM = [...framesM].sort((x, y) => x - y), qM = p => sortedM[Math.ceil(p * sortedM.length) - 1];
  console.log('MB-15 collapse', { allPlaced: placedM.length === 2 && placedM.flat().length === 32 && placedM.flat().every(Boolean), frames: sortedM.length, p50: qM(.5), max: sortedM.at(-1), roofs: [h.roofTop('T1'), h.roofTop('T2')] });   // allPlaced true, roofs below 100, p50 <= 33.3, max <= 250
}, 20000);

// M2  MB-15, after the line above: advance until the debris sleeps, then 5 s more with no new impact carve, then 10 s of idle frames.
let simM = 0; while (h.stats().awake > 0 && simM < 60) { await h.advance(1); simM++; }
const carvesM = h.stats().impactCarves; await h.advance(5);
console.log('MB-15 settled', { simulatedSeconds: simM, awake: h.stats().awake, impactCarvesUnchanged: h.stats().impactCarves === carvesM });   // awake 0 within 60 s, true
setTimeout(() => console.log('MB-15 idle', win()), 10000);                                                                                   // p50 <= 16.9, p95 <= 20

// N  MB-16: reload first. nJ is what this prints, from the repo root (the gate's own targets from public/data/buildings.json):
//    npx tsx -e "Promise.all([import('./e2e/support/first-hit.ts'), import('node:fs')]).then(([m, fs]) => console.log(JSON.stringify(m.tower2Targets(JSON.parse(fs.readFileSync('public/data/buildings.json', 'utf8'))))))"
const nJ = { shot: { from: [-763.2815180842292, 400, 443.0342012459416], dir: [0, -1, 0] }, facade: [-732.75, 32.25, 442.25] };
const n0 = h.activated();
h.useTool('meteor', nJ.shot.from, nJ.shot.dir);
for (let t = 0; t < 15 && !(h.lastHit()?.item === 'landmark:mbfc-t2' && h.activated().includes('landmark:mbfc-t2')); t += 0.5) await h.advance(0.5);
await h.advance(2);
const nHit = h.lastHit(), nAct = h.activated();
[n0, nHit.item, nAct, h.voxelAt([nHit.p[0], nHit.p[1] - 0.25, nHit.p[2]]), h.voxelAt(nJ.facade), nAct.includes('landmark:marina-bay-residences'), nAct.includes('landmark:esplanade')]
// [], 'landmark:mbfc-t2', ['landmark:mbfc-t2'], 0, a material id above 0, false, false

// O  MB-17: reload, click to play, idle 2 s, textures bound. Run it once, touch nothing for 10 s, read the printed line.
const standO = h.ir2StandingTop(), crownO = h.ir2CrownTop(), placedO = h.ir2Ring(24).map(c => h.placeCharge(c.p, c.n));   // standO >= 240; every answer must be true
h.detonate();
setTimeout(() => { const crownEndO = h.ir2CrownTop(); console.log('MB-17', { allPlaced: placedO.length === 24 && placedO.every(Boolean), standingBefore: standO, crownBefore: crownO, crownDrop: crownO - crownEndO, ...win() }, navigator.userAgent); }, 10000);   // allPlaced true, crownDrop >= 30, p50 <= 33.3, p95 <= 50, max <= 250

// O2  MB-17, after the line above:
await h.advance(20); [h.ir2StandingTop(), h.ir2CrownTop()]   // at most 100, at most 60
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
| MB-15 collapse window p50 / max (ms), roofTop('T1') / roofTop('T2') (m) | |
| MB-15 idle window p50 / p95 (ms) | |
| MB-17 p50 / p95 / max (ms), crown drop in the window (m), ir2StandingTop() / ir2CrownTop() after 20 s more (m) | |
| MB-13 ms after navigation start when `textures().state` became `'bound'` | |

| ID | MB-01 | MB-02 | MB-03 | MB-04 | MB-04b | MB-05 | MB-06 | MB-07 | MB-08 | MB-09 | MB-10 | MB-11 | MB-12 | MB-13 | MB-14 | MB-15 | MB-16 | MB-17 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Pass / fail | | | | | | | | | | | | | | | | | | |

A failure is a product finding. Do not change thresholds, scenario text or scenario IDs to make a run pass; report the observed numbers.

## 5. If something looks wrong

- `MB-01` fails on a console error that is a 404: a missing asset or `favicon.ico`. It is a real error, fix the asset.
- `MB-08`/`MB-09`/`MB-15`/`MB-17` fail with "no animation frames" or "deltas add up" (MB-15's own window: "no animation frame within 5000 ms"): the Chrome window was hidden, minimised or covered. Bring it forward and rerun.
- `MB-17` fails with "setup failed: placeCharge returned false", or `MB-15` does: the hook turned a charge down (24 live, or bad arguments). That is a setup failure, not a frame-time result; the window is cut short when the T2 batch is refused and `MB-15-collapse-timing.json` says which placement failed.
- `MB-06` or `MB-16` fails at "the voxel the re-cast hit ... is now 0" with `activated()` not containing the item: the hit never activated the item (the first-hit lifecycle did not run), so the cell was air for the wrong reason. Look at the `lastHit()` the message prints.
- `MB-08`/`MB-09`/`MB-13` fail with "textures() ... state" `'failed'` or a wait that ran out: the texture files under `public/tex/` did not load or decode (look at the Network tab and the console warning), or textures were switched off (`?tex=off` in the URL). A timed run on textures that are not bound is not a result.
- `MB-12`/`MB-14` fail with "document.pointerLockElement did not become the canvas": the browser refused pointer lock (the message includes what the start screen says). Keep the Chrome window focused and in front, and do not click elsewhere while the run is going.
- `MB-14` fails at the wheel step with another tool than the air strike: the page received a wheel delta that the belt turned into more or fewer than one step. The test attaches `wheel-events-the-page-saw` with the deltas it got; compare them with the 50 px per step in the plan before blaming the game.
- `MB-13` fails with "the 404 route answered at least one request": the loader never asked for anything under `/tex/`, or Playwright's route cannot see its requests (for example from a worker); the "failed" state could not have come from the 404.
- `MB-08`/`MB-09`/`MB-17` fail with "lost the oldest ... frames": the display runs above ~120 Hz. Set it to 120 Hz or lower.
- The webServer will not start: something already listens on port 4173 (`lsof -nP -iTCP:4173 -sTCP:LISTEN`).
- Collapse scenarios are slow because `advance()` runs fixed 1/60 s steps and waits for the worker: minutes are normal, the per-test timeout is 15 minutes.
