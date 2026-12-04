# IR2 tower and street ground: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the IR2 construction site with the finished 2031 IR2 as a breakable zone landmark. Replace the 1 px per metre ground canvas with real street geometry: carriageway, raised pavements, kerbs, markings, signs.

**Architecture:**

- **IR2** is one hand-built zone module, `src/landmarks/ir2.ts`, at 0.5 m.
  - It uses the same writer, structure rules and collapse code as MBS.
  - The tower and Skyloop are built and measured first (pilot P1). The arena and podium follow.
- **Streets** are computed offline from OSM by a pure module, `src/world/streets.ts`, run by `scripts/build-streets.ts`. It writes `public/data/streets.json` plus `streets.bin` (pre-triangulated surfaces).
  - The renderer, `src/render/streets.ts`, only turns that data into meshes, kerb faces, line decals and instanced signs.
  - The data contract is frozen in C0, so the build and render tasks run in parallel.
- Physics, colliders and the player keep the flat land at `LEVELS.land`.

**Tech Stack:** TypeScript, three.js 0.187, Vitest, Playwright (headed Chrome), `sharp` (sign atlas), a Clipper2 port (offline only), `baoyu-image-gen` (codex-cli) for IR2 swatches.

**Spec:** [design_ir2-and-streets.md](design_ir2-and-streets.md). Research: [ir2-and-streets.md](../research/ir2-and-streets.md) (IR2 facts, render list, OSM road stats, LTA reference).

## Global Constraints

- Frontend tasks (anything under `src/render/`, `src/main.ts`, or shader code) load the `threejs-webgl` and `modern-web-guidance` skills before writing code.
- **MB-01 to MB-16 keep their thresholds:**
  - ready ≤ 15 s;
  - MB-08 p50 ≤ 33.3 ms, p95 ≤ 50 ms, max ≤ 250 ms;
  - MB-09 p50 ≤ 16.9 ms, p95 ≤ 20 ms.
- **Driver budgets** (MiB = 2^20 bytes):
  - Ready ≤ 7.0 s: the median of 3 page loads of the production build, each reading `window.__marina.readyAt` (`.handoff/v5/ready-probe.mjs`, which the driver writes in P1). The target is 6.0 s; P1 says what happens between the two.
  - Idle GPU time at most 1 ms over the baseline, at the spawn view and at the `street-ir2` view.
    - Measured with `.handoff/t7/idle-breakdown.mjs`, which the driver extends to take the camera from a `CAM` variable.
    - Run on the dev build of the C0 commit (baseline) and of the candidate, with the same `tex=on`, the same AO and the same window size.
    - Each run needs at least 100 valid GPU timer samples. A run that returns null timing does not count.
  - On a first hit on `landmark:mbfc-t2`, with `.handoff/p1-probe.mjs perf` (its 2 s window includes the frame that spans the shot): worst frame ≤ 100 ms, and hit-to-hidden ≤ 600 ms.
  - Street draw calls ≤ 20 in the main colour pass. The water reflection pass is not counted.
  - `public/tex/` ≤ 70 MiB, every file counted.
  - `public/data/streets.*` ≤ 8 MB together.
  - GPU texture arrays ≤ 800 MiB.
- Zone voxels stay 0.5 m and backdrop voxels 1 m. Meshing and collapse checks stay in workers. No SharedArrayBuffer. Vertex attributes keep 4-byte strides.
- **Frozen landmarks.** MBS, Helix, LV Maison and ArtScience keep their frozen-test baselines. Those four entries are never edited.
  - The `ir2` entry is re-recorded by the task that changes IR2 (I1, I2), and the commit message names it. After V signs IR2 off, it is frozen like the others.
- **New IR2 materials:** at most 10 rows (I1 ≤ 6, I2 ≤ 4). Each copies the gameplay numbers of its `base`. Material ids stay under 256 (164 used).
- **OSM inputs.** `data/osm/raw.json` and `public/data/buildings.json` stay byte-identical. `public/data/ground.json` is not rewritten.
- `window.__marina` (`MarinaTestHook`) stays in sync with behaviour that tests check.
- The start screen keeps "© OpenStreetMap contributors" and "Fan-made. Not affiliated with Marina Bay Sands." (MB-02).
- **Local-only inputs.**
  - Renders live in `/Users/keli/dev/ai-practitioner/voxel-marina-bay/data/texture-refs/ir2/` (gitignored); workers read them there and never copy them into the repo.
  - `gen-textures`, `fetch-pbr`, `fetch-osm` and `build-textures` with real inputs run only in the main checkout (driver). Worker tests use fixtures.
- **Paid API.**
  - `baoyu-image-gen --provider codex-cli` first.
  - The OpenAI API is the fallback, driver only, capped at US$10 for this run. Every paid call is logged in the goal file's Spend section.
  - ElevenLabs: none.
- At most 4 jobs at once. Workers cannot launch headed Chrome: the driver runs every browser check.
- No test is deleted or skipped. Known updates, each named in its commit:
  - the IR2 site block in `tests/landmarks/zone-extras.test.ts` moves to `tests/landmarks/ir2.test.ts` with the new assertions (I1);
  - the zone ids in `tests/world/zone.test.ts` and the frozen test (I1);
  - `tests/render/ground.test.ts` skirt heights (S2).
- Never push `main`: a push deploys production. The run branch is `v5-ir2-streets`.
- Read `npm test` failures on a quiet machine. Wall-clock tests fail under browser or GPU load.

## Review Focus

1. **Cracks and z-fighting where ground layers meet.** At quay walls, bridge ends and kerbs, the bay floor must never show through a gap, and two surfaces must never flicker.
   → S1 tests `no gaps along surface boundaries` and `shore segments meet the surfaces`, with a diagonal coast crossing and a water hole in the fixture.
   → S2 tests `quay walls follow shore tops` and `kerb faces close the step`.
   → V captures the bridge ends.
2. **Thin lines shimmering at a distance or while the camera moves.** → S2 test `markingFade` (TS twin of the shader fade); V moves the camera along Bayfront Avenue at 1.6 m and from 300 m up, and records the result.
3. **Roundabouts, dual carriageways, medians, and crossroads of two equal roads that both run through.**
   - Every roundabout entry gets Give Way.
   - No sign stands in a carriageway or on a building.
   - A divided road gets no centre line.
   - Every junction in the shipped data gets a sign or signal.
   → S1 tests `roundabout entries give way`, `dual carriageway has no centre line`, `equal through-roads get a fallback control`, `signs stand on pavement`, and `every shipped junction is controlled`.
4. **A rocket at the Skyloop's cantilever tip** must break off the tip, not the whole crown or tower. → I1 test `a rocket on the Skyloop tip breaks only the tip`, which fires through the real tool path.
5. **Ground textures missing or slow** (`/tex/` 404, MB-13's case): the street layer shows flat colours and the game stays playable. → S2 tests `binds ground textures late` and `falls back without streets`. V checks `textures().ground` in the browser on the normal build and with `/tex/` blocked.

## C0 contracts (driver, before wave 1)

`src/config.ts`:

```ts
export const LEVELS = { water: 0, land: 2, bayFloor: -6, pavement: 2.15 } as const; // pavement: render only
```

`src/types.ts`:

```ts
/** public/data/streets.json (S1 writes, S2 reads). World metres, x east, z south. */
export type StreetSurface = 'carriageway' | 'kerb' | 'pavement' | 'parks' | 'construction';
export interface StreetsData {
  version: 1;
  /** Triangles in streets.bin: Float32 x,z pairs, `count` vertices from vertex `offset`, wound to face +y.
   *  carriageway at LEVELS.land; kerb (the 0.3 m kerb-stone band), pavement, parks, construction at LEVELS.pavement. */
  surfaces: Record<StreetSurface, { offset: number; count: number }>;
  /** Kerb faces: carriageway edges on land, carriageway on the left walking a→b seen from above, north up. */
  kerbs: Vec2[][];
  /** Every land edge (outer rings and holes of the committed ground.json land), split where the surface above it changes,
   *  with the height of that surface. Quay walls run from `top` down to LEVELS.bayFloor. Water is on the right walking a→b. */
  shore: { pts: Vec2[]; top: number }[];
  markings: MarkingLine[];
  signs: StreetSign[];
}
export interface MarkingLine {
  role: 'lane' | 'centre' | 'edge' | 'stop' | 'crossing';
  colour: 'white' | 'yellow';
  width: number;                     // metres across the line
  dash: [number, number] | null;     // metres on, metres off; null = solid
  pts: Vec2[];
  junction?: number;                 // OSM node id, for stop and crossing lines
}
export interface StreetSign {
  kind: 'signal' | 'stop' | 'give-way' | 'no-entry';
  p: Vec2;                           // pole foot, on pavement (never the control node itself, which may lie in the road)
  face: Vec2;                        // unit vector the sign face points to (toward the traffic it controls)
  junction: number;                  // OSM node id of the junction it serves
}
// TextureStatus gains: ground?: 'loading' | 'bound' | 'missing'   (street textures; the driver wires it in main.ts)
```

- `src/world/osm.ts`: `OsmElement` gains `nodes?: number[]` (the raw ways carry them).
- `MarinaTestHook` gains three methods. I3 adds them to `src/types.ts` and `src/game/hook-wiring.ts` with their implementation, the one exception to the driver owning those files. C0 does not add them, because typecheck would fail until they are implemented:
  - `ir2Ring(count: number): { p: Vec3; n: Vec3 }[]`: charge sites round the IR2 tower's base, with outward normals;
  - `ir2StandingTop(): number`: max y (m) of standing grid voxels inside `IR2.towerOutline`;
  - `ir2CrownTop(): number`: height (m) of the Skyloop's highest point. It follows the debris bodies made of Skyloop cells once they detach, as `roofTop` does for the MBS towers.
- C0 also commits S0's `data/osm/nodes.json` and the `clipper2-ts` devDependency, writes the goal file, creates `scripts/texture-sources.d/IR2.json` as `{ "generated": {} }`, and commits on `v5-ir2-streets`. Every wave-1 worktree is cut from that commit.

## Waves and routing

| Wave | Tasks | Consumes | Notes |
|---|---|---|---|
| 0 | S0, then C0 (driver) | - | one commit: contracts, `nodes.json`, `clipper2-ts`, IR2.json stub |
| 1 | I1 (deep_reasoner), S1 (deep_reasoner), S2 (fast_worker) | the C0 commit | worktrees `v5/<id>` off C0 |
| P1 | pilot checkpoint, TX1 (driver) | branch with I1 merged | TX1 = the tower and Skyloop swatches I1 declared |
| 2 | I2 (fast_worker), I3 (e2e_tester) | branch after P1 | S1 and S2 merge onto the branch as they pass review |
| 3 | TX2, then V (driver) | branch with I2, I3, S1, S2 merged | TX2 = arena swatches, asphalt fetch, `build-textures`, `build-signs`: the final asset build |
| 4 | G (e2e_tester) | the commit V pins | |

- The driver owns every merge and these shared files: `src/main.ts`, `src/game/hook-wiring.ts`, `src/voxel/surfaces/index.ts`, `src/types.ts`. The plan's exceptions: I1 wires `surfaces/index.ts`; I3 adds its three hook methods to `types.ts` and `hook-wiring.ts`.
- Browser checks run on the wired candidate on the branch, never in a worker tree. A row that needs one (I3's MB-17, S2's look) is marked done only after the driver's run on the branch passes.
- The pinned candidate holds every generated asset (the WebPs, `voxel-textures.json`, `signs.webp`, `streets.*`) and `package-lock.json`.

---

### Task S0 (driver): signal, stop and crossing nodes (done; committed with C0)

**Files:** Modify `scripts/fetch-osm.mjs`, `package.json` (script `fetch-osm-nodes`). Create `data/osm/nodes.json` (666 nodes: 129 traffic_signals, 533 crossing, 1 stop, 1 give_way).

- [ ] Add a second query and output behind `--nodes`:
  - `node["highway"~"^(traffic_signals|stop|give_way|crossing)$"](bbox); node["crossing"](bbox); out;`
  - It writes `data/osm/nodes.json` as `{ elements: [{ type: 'node', id, lat, lon, tags }] }`.
  - The default run and `raw.json` stay as they are.
- [ ] Run `npm run fetch-osm-nodes`. Verify `git diff --stat data/osm/raw.json public/data` is empty and `nodes.json` holds over 0 `traffic_signals` nodes. Commit.

### Task I1: IR2 tower and Skyloop (pilot)

**Files:**
- Create:
  - `src/landmarks/ir2.ts`;
  - `src/voxel/surfaces/landmark-ir2.ts`;
  - `tests/landmarks/ir2.test.ts`;
  - `tests/sim/ir2-fall.test.ts`.
- Modify:
  - `src/world/registry.ts` (`ZONE_LANDMARKS = [lvMaison, helix, ir2, artscience, mbs]`);
  - `src/config.ts` (`ZONE.max[1] = 260`, and its comment);
  - `src/game/tools.ts` (`outlineRing`);
  - `src/voxel/surfaces/index.ts` (spread `IR2_SURFACES`);
  - `scripts/texture-sources.d/IR2.json`;
  - `tests/world/zone.test.ts` (the zone ids, and its separate `ZONE.max[1] === 230` assertion, which becomes 260);
  - `tests/world/zone-landmarks-frozen.test.ts` (`ir2-site` out, provisional `ir2` in).
- Delete: `src/landmarks/ir2-site.ts` and the IR2 site block of `tests/landmarks/zone-extras.test.ts`.

**Interfaces:**
- Produces in `ir2.ts`:
  - `export const ir2: Landmark`:
    - `id: 'ir2'`, `layer: 'zone'`;
    - `placement.replacesOsm: ['way/1229470019']`;
    - lat, lon and `rotY` of the plot, as `ir2-site` had them.
  - `export const IR2: { top: number; towerOutline: Vec2[]; skyloopOutline: Vec2[]; plot: Vec2[] }`. All are world metres:
    - `towerOutline` is the ground-floor outline of both wings and the spine;
    - `skyloopOutline` is the plan outline of the upper hull;
    - `plot` is way/1229470019.
- Produces in `tools.ts`: `outlineRing(grid: SparseGrid, outline: Vec2[], count: number, charge?: Readonly<ChargeSize>): RingPoint[]`.
  - Sites are evenly spaced on the outline's perimeter, 4-10 m above land.
  - The phase is chosen as `legRing` chooses it: the most load-bearing material lost.
  - It reuses `ringSite` and `addLostAbove` by generalising them, without copying them. `legRing`'s behaviour and tests stay unchanged.
- Produces in `landmark-ir2.ts`: `export const IR2_SURFACES: Surface[]` (types only, C0 import rule).
  - Rows: `Ir2Wing`, `Ir2Spine`, `Ir2Hull`, `Ir2Glass`, and up to two more.
  - Each has a `layer` key that matches a `generated` entry in `IR2.json`, with `refs` set to `ir2/wing`, `ir2/skyloop` and so on (the driver fills those folders in TX), and a `span`.

- [ ] **Step 1: failing tests** in `ir2.test.ts`. They build `ir2` alone into a 0.5 m `SparseGrid`, as `zone-landmarks-frozen.test.ts` does.
  - `is the zone landmark ir2 on the IR2 plot`: id, layer, `replacesOsm`.
  - `Skyloop top is 240-250 m`: max solid y.
  - `has 50-60 floor slabs`: count the bands of contiguous y layers where at least 80 % of the cells inside `IR2.towerOutline` are solid. Each band counts once, so a two-layer slab is one floor.
  - `stays inside the plot`: every solid cell centre lies inside `IR2.plot` grown by 0.5 m. The plot is at least 42 m from MBS, so this also keeps IR2 at least 1 m from MBS.
  - `Skyloop overhangs both wing ends`: along the principal axis of `towerOutline`, `skyloopOutline` reaches at least 5 m past it at each end.
  - `stands at rest`: `findFailures` over the IR2-only grid returns no island.
  - `cutting under the Skyloop drops it`: carve every cell of the tower outline in the 4 m band below the lower hull. `findFailures` returns an island that holds at least 90 % of the cells above that band.
  - `a rocket on the Skyloop tip breaks only the tip`:
    - Fire one rocket at the overhang's far end through the real tool path, as `tests/game/tools.test.ts` fires rockets: raycast, the blast moved 0.5 m inward, material resistance.
    - At least 1 voxel within 5 m of the aim point is removed.
    - Afterwards, every island `findFailures` returns holds fewer than 5 % of the Skyloop's cells.
    - The standing top inside `IR2.towerOutline` is still at least 240 m.
  - Wing facades, spine and hull use the `IR2_SURFACES` rows, and every row's gameplay numbers equal its base's.
- [ ] **Step 2: failing test** in `ir2-fall.test.ts`, following `tests/sim/tower-fall.test.ts` and its fixture with the IR2 grid.
  - `a base ring of 24 charges brings the tower down`:
    - Carve the charge shapes of `outlineRing(grid, IR2.towerOutline, 24)`. Every site must give a carve.
    - Run 20 s of simulation time.
    - The crown's highest point, following the debris bodies made of Skyloop cells wherever they move, drops at least 30 m within the first 10 s.
    - At 20 s the crown's highest point is at most 60 m, and the standing top inside `IR2.towerOutline` is at most 100 m.
  - If fewer charges suffice, the test may use that count. Record it in the task's notes for I3.
- [ ] **Step 3: run** `npx vitest run tests/landmarks/ir2.test.ts tests/sim/ir2-fall.test.ts`. Expected: fail, because `ir2` is not defined.
- [ ] **Step 4: implement `ir2.ts`** from renders 001, 013, 014 and 017, with MBS as the ruler.
  - Record in the module's doc comment:
    - the plan sizes;
    - the 45° reference line and the render evidence for it;
    - the floor height;
    - each size's source.
  - The structure follows MBS: Anchor footing, slabs, cores, columns and skin.
  - Rasterise per part within the part's own bounds, never through one full-height box.
- [ ] **Step 5:** set `ZONE.max[1] = 260`, swap the registry entry and wire the surfaces.
- [ ] **Step 6:** record a provisional `ir2` baseline in the frozen test and drop `ir2-site`. The four other entries are untouched.
- [ ] **Step 7: run** `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 8: measure.** Report the node build time of `ir2` in registry order and its cell count (one line, as `.handoff/lm-time.ts` does). Commit.

### P1 (driver): pilot checkpoint

- [ ] Write `.handoff/v5/ready-probe.mjs`. It loads the production build 3 times and reads `window.__marina.readyAt` each time. Measure the C0 commit (baseline) with it.
- [ ] Merge I1. Run `npm run build` and the ready probe. Record the median, then decide:
  - ≤ 6.0 s: go on to wave 2.
  - 6.0-7.0 s: the driver tries the cheap savings first: build order (as in the registry comment) and solid interiors IR2 does not need. Record the before and after numbers, then go on.
  - Over 7.0 s after the savings: stop and report to the user with the numbers.
- [ ] Capture IR2 from the viewpoints of renders 001, 013 and 017 with `.handoff/ir2-ground/look.mjs` (add the views). Make side-by-side sheets. If the silhouette misses the renders, open I1b with the gaps listed.

### Tasks TX1 and TX2 (driver): textures

- [ ] **TX1, after I1 merges.** Make `data/texture-refs/ir2/{wing,spine,skyloop}/` and copy in the renders that show each surface. Run `npm run gen-textures` (codex-cli) for the swatches I1 declared. On a quota failure, fall back to the OpenAI API: log each call, cap US$10 for TX1 and TX2 together.
- [ ] **TX2, after I2, I3, S1 and S2 merge.**
  - Make `data/texture-refs/ir2/arena/` and generate the arena swatches.
  - Run `npm run fetch-pbr` (the new asphalt set), `npm run build-textures` and `npx tsx scripts/build-signs.ts`.
  - Commit every generated asset and the manifest.
- [ ] Verify that `public/tex/` is at most 70 MiB, that `textures().state` reaches `bound`, and that `textures().ground` reaches `bound` in the browser.

### Task S1: streets build

**Files:**
- Create:
  - `src/world/streets.ts` (pure, no DOM);
  - `scripts/build-streets.ts`;
  - `tests/world/streets.test.ts`;
  - `tests/world/streets-fixture.ts`.
- Modify:
  - `package.json` (`build-streets` script);
  - `CLAUDE.md` (data scripts list).
- Output (committed): `public/data/streets.json`, `public/data/streets.bin`.

**Interfaces:**
- Consumes:
  - C0 `StreetsData`, `MarkingLine`, `StreetSign`, `LEVELS`;
  - `OsmElement` (with C0's `nodes`) from `src/world/osm.ts`;
  - land, parks and construction from the committed, cm-rounded `public/data/ground.json`, which the runtime also reads, never rebuilt from raw OSM;
  - `data/osm/nodes.json` from S0.
- Produces in `streets.ts`:
  - `buildStreets(ways: OsmElement[], nodes: OsmNode[], ground: Pick<GroundData, 'land' | 'parks' | 'construction'>, buildings: Footprint[]): { data: StreetsData; bin: Float32Array; stats: StreetStats }`;
  - `junctions(ways: OsmElement[], land: Polygon[]): Junction[]`;
  - `roadWidth(tags: Record<string, string>): { width: number; lanes: number; lanesForward: number; lanesBackward: number }`.
  - The builder defines `OsmNode`, `Junction` and `StreetStats`.
- **Rules** (design, section 2):
  - Car classes and exclusions as the design lists them.
  - `width` tag wins; otherwise lanes × 3.5 m; otherwise the class default from a `LANE_DEFAULTS` table the builder sets.
  - Service roads are carriageway but not legs, and get no markings.
  - Junction: three or more legs on land; a way endpoint counts 1, an interior node 2.
  - Paths in parks become pavement strips.
  - Line styles and dimensions come from LTA SDRE chapter 8. The builder reads the PDF and records each number in an `LTA` constant, with the sheet it comes from.
  - Signs are placed by the design's rules: drive on the left, rank by highway class, signal within 30 m, `stop` and `give_way` from OSM where tagged.
  - **Fallback.** When those rules control no approach (for example two equal-ranked ways that both run through), the way with fewer lanes is the minor one, then the lower way id. Both its approaches get Give Way. Every junction ends with at least one control.
  - **Control node and pole are separate.** A control node (signal, stop, give way, crossing) is the OSM point, and it may lie in the road. Its poles stand on the pavement at the approach's left kerb, near the stop line, and `junction` names the junction they serve.
  - **Matching `nodes.json` to the frozen ways.**
    - By node id against each way's `nodes`.
    - Failing that, the nearest car-road way node within 5 m.
    - Failing that, the control is dropped, and `stats` counts it.
  - **Surfaces own their edges.**
    - The kerb band is `carriageway ⊕ 0.3 m − carriageway`, clipped to land, and it belongs to the `kerb` surface only. Pavement never overlaps it.
    - `shore` splits every land edge where the surface above it changes. Segment ends and kerb ends share exact vertices with the surfaces they bound.
- **Clipper2:** C0 installed `clipper2-ts@^2.0.1` as a devDependency (about 298k weekly downloads, own types, no deps; 3.0.0 was a day old, so 2.x is pinned). Use it for offsetting and booleans, with butt ends at way ends and round joins. Workers need no network.

- [ ] **Step 1: fixture.** `streets-fixture.ts` holds a small synthetic OSM set:
  - a 4-lane two-way primary road;
  - a dual carriageway (two one-way ways 12 m apart);
  - a T-junction and a 4-way signalised crossroads;
  - a 3-entry roundabout;
  - a zebra crossing node and a signalised crossing node, one of them lying in the carriageway;
  - a crossroads of two equal-ranked ways that both run through;
  - a service driveway;
  - a footway through a park;
  - a road meeting a diagonal coast mid-edge, and a water hole inside land.
- [ ] **Step 2: failing tests**, on the fixture unless they say real data:
  - `roadWidth`: `lanes=4` gives 14 m; `width=9` wins; `lanes:forward=2` + `lanes:backward=1` gives 3 lanes.
  - `car centrelines lie in the carriageway, footways do not`: samples every 2 m on land.
  - `carriageway width matches the way`: within 0.5 m at mid-segment samples.
  - `surfaces tile the land`: carriageway + kerb + pavement + parks + construction equal the land area within 0.1 %, and the pairwise overlap is under 1 m².
  - `no gaps along surface boundaries`: points 1 cm either side of every surface boundary edge lie in a surface, or in water outside land.
  - `shore segments meet the surfaces`:
    - shore segments cover every land edge exactly once;
    - each segment's `top` equals the height of the surface triangle beside its midpoint;
    - at the diagonal coast crossing, the 2.0 m and 2.15 m segments share an end vertex with the kerb.
  - `park paths are pavement`.
  - `kerbs cover every carriageway edge on land, none on the coast`.
  - `separators number lanes − 1` at the mid-segment of the 4-lane two-way road: 2 `lane` lines plus 1 `centre` line. It also has a yellow `edge` line on each kerb.
  - `dual carriageway has no centre line`.
  - `controlled approaches have a stop line`: one per approach with a signal, stop or give-way control, spanning its approach lanes.
  - `crossings at crossing nodes`: zebra stripes at the zebra node and the signalised style at the signal node, each spanning the carriageway, square to the way.
  - `no lane line inside a junction area`.
  - `every junction has a sign or signal within 20 m`.
  - `equal through-roads get a fallback control`: the crossroads gets Give Way on the minor way's two approaches.
  - `signal junctions get signal poles`: each approach of a junction with a signal node within 30 m has a `signal` sign within 20 m of the junction. The poles stand on pavement even where the node lies in the road.
  - `roundabout entries give way`.
  - `service roads have no markings, signs or junctions`.
  - `signs stand on pavement`: not in the carriageway, not in a `buildings` footprint.
  - `output is deterministic`: two runs give equal bytes.
  - Real data:
    - `real data stays under budget`: `streets.json` + `streets.bin` ≤ 8 MB.
    - `every shipped junction is controlled`: each junction has a sign or signal within 20 m, and every sign stands on pavement.
    - `markings stay on the carriageway`: each marking's full footprint (its line widened to `width`) lies inside the carriageway within 2 cm, and in no `buildings` footprint.
    - `controls are matched`: dropped controls are under 5 % of `nodes.json`, with the count printed.
- [ ] **Step 3: run** `npx vitest run tests/world/streets.test.ts`. Expected: fail (no module).
- [ ] **Step 4: implement** `streets.ts`. Triangulate offline with three's `ShapeUtils`, as `landTriangles` does. Round coordinates to cm.
- [ ] **Step 5: implement** `scripts/build-streets.ts`. It reads `raw.json`, `nodes.json` and `buildings.json`, writes both outputs, prints stats, and exits 1 on a budget breach.
- [ ] **Step 6: run** `npm run build-streets && npm test && npm run typecheck`. Expected: pass. Commit with the outputs.

### Task S2: streets render

**Files:**
- Create:
  - `src/render/streets.ts`;
  - `scripts/build-signs.ts` (writes `public/tex/signs.webp`);
  - `tests/render/streets.test.ts`.
- Modify:
  - `src/render/ground.ts`:
    - remove `paintGroundCanvas` and the land canvas mesh;
    - `buildGround` takes the streets and adds the street meshes to the same `Ground`;
    - quay walls come from `streets.shore`;
  - `scripts/texture-sources.json`: add a `"ground"` map `{ asphalt: <ambientCG id>, paving: "PavingStones128", kerb: "Concrete042A", grass: "Grass004", soil: "Ground103" }`;
  - `scripts/fetch-pbr.mjs` and `scripts/build-textures.ts`: fetch the new asphalt set, and write `public/tex/ground/<name>-{albedo,normal}.webp` at 1K;
  - `tests/render/ground.test.ts`.
- The driver wires `src/main.ts` at merge:
  - fetch `streets.json` and `.bin` alongside `ground.json`, and pass them to `buildGround`;
  - start `loadGroundTextures` without blocking ready, and call `ground.setGroundTextures` when it settles;
  - report `textures().ground`.

**Interfaces:**
- Consumes: C0 `StreetsData`, `LEVELS.pavement`. `Ground` and `buildSkirt` from `ground.ts`.
- Produces in `ground.ts`:
  - `buildGround(g: GroundData, streets?: { data: StreetsData; bin: Float32Array }): Ground`. One `Ground` holds the water, bay floor and outer sea as today, the quay walls from `streets.data.shore`, and the street meshes.
    - Without `streets` (fetch failed), it falls back to a flat land mesh at `LEVELS.land` with skirts from `buildSkirt`.
    - `shadowMaterials` holds every surface material.
  - `Ground.setGroundTextures(tex: GroundTextures | undefined): void`. Flat colours until it is called. `undefined` keeps them, and the state becomes `missing`.
  - `Ground.groundTextureState: 'loading' | 'bound' | 'missing'`.
- Produces in `streets.ts`:
  - `buildStreetMeshes(data: StreetsData, bin: Float32Array): Object3D[]`. The meshes are named `carriageway`, `kerb`, `pavement`, `parks`, `construction`, `kerb-faces`, `markings`, and `signs-<kind>`.
  - `loadGroundTextures(base: string): Promise<GroundTextures | undefined>`. It resolves `undefined` when the files are missing.
  - `markingFade(distance: number, lineWidth: number, pixelAngle: number): number`, in [0, 1]. It is the TS twin of the shader fade.
- **Heights:**
  - carriageway at `LEVELS.land`;
  - kerb band, pavement, parks and construction at `LEVELS.pavement`;
  - kerb faces from `LEVELS.pavement` down to `LEVELS.land`, facing the carriageway;
  - markings 2 cm above the carriageway with `polygonOffset`.
- **Draw calls:** at most 20 for the street meshes in the main colour pass. The water reflection pass is not counted.
- **Signs:** one `InstancedMesh` per kind and part. Raycasts ignore them, and they have no colliders. Faces come from the `signs.webp` atlas, drawn from SVG with `sharp`: Singapore Vienna-convention Stop, Give Way, No Entry, and a 3-aspect signal head.

- [ ] **Step 1: failing tests** with a small hand-made `StreetsData`:
  - `surfaces sit at their heights`;
  - `kerb faces close the step`: each kerb polyline gives quads from `LEVELS.land` to `LEVELS.pavement`, with normals facing the carriageway;
  - `quay walls follow shore tops`: each shore segment gives a wall from its `top` down to `LEVELS.bayFloor`, facing the water;
  - `one Ground holds water and streets`: `buildGround(g, streets)` has `water`, `bay-floor`, `outer-sea`, `quay-walls` and the street meshes, and `setSun` works on it;
  - `falls back without streets`: `buildGround(g)` gives a flat land mesh at `LEVELS.land`;
  - `binds ground textures late`: `groundTextureState` goes `loading` → `bound` after `setGroundTextures(tex)`, and to `missing` after `setGroundTextures(undefined)`. The materials swap maps without rebuilding the meshes;
  - `dashes follow dash`: [3, 9] on a 24 m line gives 2 dashes of 3 m;
  - `one instance per sign`, with pole feet at `LEVELS.pavement` and faces turned to `face`;
  - `at most 20 draw calls` among the street meshes;
  - `markingFade` is 1 up close, 0 once the line is under a quarter pixel wide, and never increases with distance.
- [ ] **Step 2: run** `npx vitest run tests/render/streets.test.ts tests/render/ground.test.ts`. Expected: fail.
- [ ] **Step 3: implement** `streets.ts`, the ground changes, the texture entries and `build-signs.ts`. Ground textures use world-metre UVs, anisotropy 8, and receive CSM shadows.
- [ ] **Step 4: run** `npm test && npm run typecheck`. Expected: pass. Commit. A preview screenshot is optional: workers cannot run headed Chrome, so the driver captures in V.

### Task I2: IR2 arena and podium

**Files:** Modify `src/landmarks/ir2.ts`, `src/voxel/surfaces/landmark-ir2.ts`, `scripts/texture-sources.d/IR2.json`, `tests/landmarks/ir2.test.ts`, the frozen test's `ir2` entry.

**Interfaces:**
- Consumes: I1's `ir2`, `IR2` and `IR2_SURFACES`.
- Produces: `IR2_ARENA: { outline: Vec2[]; roofTop: number; lobbyFacing: Vec2 }`, in world metres. `lobbyFacing` is the lobby wall's outward unit vector. All three are recorded from renders 001 and 010.

- [ ] **Step 1: failing tests:**
  - `arena roof top within 5 m of IR2_ARENA.roofTop`, and the roof is a single connected pillow over the outline;
  - `arena has a glazed lobby`: on the outline edges whose outward normal is within 30° of `lobbyFacing`, at least 60 % of the outer cells 4-20 m above land are `Ir2Glass`;
  - `podium has stepped planted terraces`: at least 3 distinct terrace levels between the arena and the tower, topped with Foliage;
  - `still inside the plot`, `still stands at rest`, and I1's fall test still passes.
- [ ] **Step 2: implement** from renders 001, 010 and 012. The arena seats 15,000. Walkways stay inside the plot. At most 4 new material rows.
- [ ] **Step 3: run** `npm test && npm run typecheck`, then re-record the provisional `ir2` baseline. Report the node build time and cell count. Commit.

### Task I3: IR2 test hook and MB-17

**Files:**
- Modify:
  - `src/game/tools.ts` (wire `ir2Ring` into the tool sim);
  - `src/game/hook.ts`, `src/game/hook-wiring.ts`, `src/types.ts`: only the three `MarinaTestHook` methods listed in C0;
  - `e2e/features/demolition.feature`, `e2e/demolition.spec.ts`, `e2e/QA.md`, `e2e/support/game.ts`;
  - `tests/game/tools.test.ts`.

**Interfaces:**
- Consumes: I1 `IR2.towerOutline`, `outlineRing`, the charge count from I1's notes, and the crown tracking I1's fall test uses.
- Produces:
  - `ir2Ring(count)` = `outlineRing(grid, IR2.towerOutline, count)`;
  - `ir2StandingTop()`;
  - `ir2CrownTop()`: built the way `roofTop` is for the MBS towers.

- [ ] **Step 1: failing unit tests:**
  - `ir2Ring returns count sites with outward normals on the IR2 tower`;
  - `ir2StandingTop is at least 240 on the intact zone`;
  - `ir2CrownTop follows the Skyloop once it detaches`, using the debris fixture as the `roofTop` tests do.
- [ ] **Step 2: MB-17 in the feature file** (`@MB-17 @timing`). "A ring of charges through the IR2 tower's base brings it down and holds the frame budget":
  - textures bound, and 60 frames drawn with them;
  - `ir2Ring(N)` charges placed, and every one of the N is accepted, as MB-04 checks;
  - detonation, then 10 s of real frames recorded;
  - p50 ≤ 33.3 ms, p95 ≤ 50 ms, max ≤ 250 ms (MB-08's numbers);
  - the fall is under way inside that window: `ir2CrownTop()` at its end is at least 30 m below its value before detonation;
  - then `advance(20)`, after which `ir2StandingTop()` ≤ 100 and `ir2CrownTop()` ≤ 60.
  - The header comment's gate count becomes 18 IDs.
- [ ] **Step 3:** implement the Playwright scenario with MB-08's helpers, and the human procedure in `QA.md`.
- [ ] **Step 4: run** `npm test && npm run typecheck`. The driver merges I3 onto the branch, then runs `npx playwright test --grep @MB-17` three times on that wired candidate before I3 is done.

### Task V (driver): integration, budgets, sign-off

- [ ] With S1, S2 (and the `main.ts` wiring), I2, I3 and TX2 on the branch, run `npm test` on a quiet machine, and `npm run typecheck`.
- [ ] Measure every driver budget with the probes named in Global Constraints. Record the numbers in the goal file. Check `textures().ground` with `/tex/` blocked: it reaches `missing`, and the game stays playable.
- [ ] Captures:
  - IR2 sheets against renders 001, 013, 017 and 010;
  - the four `.handoff/ir2-ground/look.mjs` views, before and after;
  - two bridge ends;
  - a camera move along Bayfront Avenue at 1.6 m and from 300 m (Review Focus 1-2).
- [ ] Get the user's OK on IR2 and the streets. Then record the final `ir2` frozen baseline. From here it is frozen.
- [ ] Repeat the timing scenarios (MB-08, MB-09, MB-15, MB-17) three times locally. Pin the commit.

### Task G: acceptance gate

- [ ] Run the full gate in a clean checkout of the pinned commit (`git status --short` is empty): 18 IDs (MB-01 to MB-09, MB-04b, MB-10 to MB-17). Use headed Chrome, one worker, no retries, and raw results in `e2e/.artifacts/`.
- [ ] Record two checks with the results:
  - the served `version.json` SHA equals the pinned SHA;
  - the feature file's hash equals the reviewed hash.
- [ ] Verdict: PASS only if every ID passes with unchanged thresholds and both checks hold.

## Spec coverage

| Design item | Task |
|---|---|
| Finished IR2 replaces the site; ZONE 260 m; frozen-test handling | I1, I2, V |
| Tower, wings, spine, Skyloop, structure, materials, textures | I1, TX |
| Arena, podium, walkways inside the plot | I2 |
| IR2 breaks from the first shot; base cut brings it down; MB-17 | I1, I3, G |
| Node fetch without touching raw.json | S0 |
| Carriageway, pavement, park paths, service roads, kerbs, heights | S1, S2 |
| Markings (LTA), junctions, crossings | S1, S2 |
| Signs and signals at every junction | S1, S2 |
| CC0 ground textures, sign atlas, no image generation for streets | S2, TX |
| Budgets: ready 7.0 s, idle GPU, first hit, 70 MiB, 8 MB | P1, V |
| Visual sign-off by the user | P1, V |
