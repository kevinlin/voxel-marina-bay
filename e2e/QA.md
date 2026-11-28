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
npx playwright test --grep @MB-04b          # one scenario by ID (tags: @MB-01 ... @MB-09, @MB-04b, @timing)
npx playwright test --grep @timing          # only MB-08 and MB-09
```

- The runner executes `npm run build && npm run preview` itself on port 4173 and never reuses an existing server. If the port is taken the run stops; free it first.
- One worker, no retries, a Chrome window will open and close for each scenario. Do not use the machine meanwhile.
- Results: terminal list, `e2e/.artifacts/results.json`, `e2e/.artifacts/report/index.html` (`npx playwright show-report e2e/.artifacts/report`). Timing scenarios attach `MB-08-timing.json` / `MB-09-timing.json` with the percentiles, the OS/CPU/GPU as Chrome reports them (the GPU line names the Apple chip) and the Chrome version.
- Pass means all ten tests green: MB-01 ... MB-09 including MB-04b, none skipped.

## 3. Manual procedure

Do these by hand when the automated run is unavailable or to look at what the numbers mean. Serve the build first:

```bash
npm run build && npm run preview -- --host 127.0.0.1 --port 4173 --strictPort
```

Open `http://127.0.0.1:4173/` in Chrome. Reload for a fresh start before each scenario. Console snippets run in the DevTools console (Cmd+Option+J).
In-game controls: `1` rocket, `2` cutting charge, left click fires or places, the detonate key (listed on the start screen), `R` rebuilds the world, `F` toggles fly, WASD and Space move, Shift is faster in fly mode, Esc opens the menu.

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
| MB-08 | Reload, click to play, idle 2 s, ring both T1 legs with 8 charges each, close DevTools or undock it, then run snippet G (it detonates and prints after 10 s). | `p50 <= 33.3 ms`, `p95 <= 50 ms`, `max <= 250 ms`. |
| MB-09 | Reload, click to play, idle 2 s, run snippet H (prints after 10 s of standing still in the zone). | `p50 <= 16.9 ms`, `p95 <= 20 ms`. |

Snippets (paste into the console; `h` is the hook). `ring(t)` places 8 charges on each leg of a tower:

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

| ID | MB-01 | MB-02 | MB-03 | MB-04 | MB-04b | MB-05 | MB-06 | MB-07 | MB-08 | MB-09 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Pass / fail | | | | | | | | | | |

A failure is a product finding. Do not change thresholds, scenario text or scenario IDs to make a run pass; report the observed numbers.

## 5. If something looks wrong

- `MB-01` fails on a console error that is a 404: a missing asset or `favicon.ico`. It is a real error, fix the asset.
- `MB-08`/`MB-09` fail with "no animation frames" or "deltas add up": the Chrome window was hidden, minimised or covered. Bring it forward and rerun.
- `MB-08`/`MB-09` fail with "lost the oldest ... frames": the display runs above ~120 Hz. Set it to 120 Hz or lower.
- The webServer will not start: something already listens on port 4173 (`lsof -nP -iTCP:4173 -sTCP:LISTEN`).
- Collapse scenarios are slow because `advance()` runs fixed 1/60 s steps and waits for the worker: minutes are normal, the per-test timeout is 15 minutes.
