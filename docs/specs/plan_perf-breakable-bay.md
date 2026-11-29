# Responsive destruction, solid world, breakable bay, ArtScience, NS Square: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the game responsive after big collapses, keep the player out of the water and out of solid walls, make every backdrop building and landmark break on its first hit, and remodel the ArtScience Museum and NS Square from current references.

**Architecture:**

- Resting debris freezes into fixed bodies. The real-time loop catches up at most 2 steps per frame.
- Backdrop tiles report per-item index ranges, so one item can be hidden without re-meshing.
- A first hit on a backdrop item is one tracked operation: activate it (through the ordered sim queue, into a world-sized sparse zone grid), apply the reply, re-cast the hit on the real voxels, then damage.
- The two landmarks are rewritten in place.

**Tech Stack:** TypeScript, three.js 0.187, Rapier 0.21 (compat), Vite workers, Vitest, Playwright (headed Chrome), `tsx` + `sharp` for the preview script.

**Spec:** [design_perf-breakable-bay.md](design_perf-breakable-bay.md) (parent: [design_voxel-marina-bay.md](design_voxel-marina-bay.md)). Revised after spec review rounds 1 and 2 (consensus: every blocking finding accepted).

## Global Constraints

- Frontend tasks load the `threejs-webgl` and `modern-web-guidance` skills before writing code.
- **MB-01 to MB-14 keep their thresholds:**
  - ready ≤ 15 s;
  - MB-08 p50 ≤ 33.3 ms, p95 ≤ 50 ms, max ≤ 250 ms;
  - MB-09 p50 ≤ 16.9 ms, p95 ≤ 20 ms.
  - MB-06 is rewritten exactly as the design says.
- The driver budgets in the design's Testing section hold (T7).
- Meshing and collapse checks stay in workers. No SharedArrayBuffer. Vertex attributes keep 4-byte strides.
- Zone voxels stay 0.5 m and backdrop voxels 1 m.
- `window.__marina` (`MarinaTestHook`) stays in sync with behaviour tests check. The contract below is frozen in C0 before any worker starts.
- The start screen keeps "© OpenStreetMap contributors" and "Fan-made. Not affiliated with Marina Bay Sands." (MB-02).
- No paid API calls. `.env.local` is untouched.
- Reference images are read at absolute paths under `/Users/keli/dev/ai-practitioner/voxel-marina-bay/` (`.handoff/refs/ns-square/`, `data/texture-refs/`). They are never copied into the repo or committed.
- Existing tests that encode behaviour this plan changes are updated in the owning task, and the change is named in the commit message: the debris crush tests (T1), the backdrop-hit tool tests (T3c), the ArtScience and NS Square tests (T4, T5), and MB-06 (T6). No other test is deleted or skipped.

## Frozen contracts (C0, driver commit before wave 1)

`src/types.ts`:

```ts
/** 'osm:<Footprint.osm>' (all polygons with that OSM id) | 'landmark:<Landmark.id>'. */
export type BackdropItemId = string;
export type ActivateItem =
  | { id: BackdropItemId; kind: 'building'; footprints: Footprint[] }   // every polygon of that OSM id
  | { id: BackdropItemId; kind: 'landmark'; landmark: string };         // Landmark.id in BACKDROP_LANDMARKS
/** One item's triangles inside one merged backdrop tile mesh, and the bounds of those triangles (metres). */
export interface BackdropItemRange { id: BackdropItemId; start: number; count: number; min: Vec3; max: Vec3 }
// ToSim gains:   | { t: 'activate'; gen: number; id: number; items: ActivateItem[] }
// FromSim gains: | { t: 'activated'; gen: number; id: number; ids: BackdropItemId[]; chunks: ChunkUpdate[] }
// MarinaTestHook changes:
//   placeCharge(p, n): boolean            // was void; false when not accepted
//   lastHit(): { backdrop: boolean; p: Vec3; item?: BackdropItemId } | null
//   stats() gains awake: number           // dynamic debris bodies that are not sleeping
//   activated(): BackdropItemId[]         // ids active now, sorted
// CarveResult gains:
//   removedBounds?: { min: Vec3; max: Vec3 } | null  // world metres: direct cuts + crushed supports + released islands; set on the worker's carved replies
```

`BackdropHit` (`src/game/raycast.ts`) gains `item: BackdropItemId`.

`src/world/backdrop.ts`: the `tile` message becomes `{ t: 'tile'; tile: [number, number]; mesh: MeshBuffers; items: BackdropItemRange[] }`. `start`/`count` index into `mesh.indices`.

`src/config.ts`:

```ts
/** Extent of the zone grid (sparse): the projected world box padded 120 m, y -8..300. ZONE stays the box built at load. */
export const GRID: { min: Vec3; max: Vec3 };
```

**C0 compatibility edits.** These keep typecheck and tests green on C0; the tasks replace them:

- `sim.worker.ts` answers `activate` with an empty `activated` reply;
- `readStats` returns `awake: this.debris.count()`;
- the hook's `placeCharge` returns the tools' boolean;
- `activated` is wired to return `[]`;
- `BackdropIndex` hits return `item: ''`;
- the worker sets `removedBounds` to `null` (T1 fills it);
- the backdrop worker sends `items: []`.

`src/game/hook.ts`: METHODS gains `activated`.

`scripts/landmark-preview.ts` (driver, C0): `npx tsx scripts/landmark-preview.ts <landmarkId> [voxel=0.5]` writes depth-shaded orthographic silhouettes to `.handoff/preview/<id>-{north,south,east,west,top}.png`. Workers use it to see their model without a browser.

## Review Focus

1. **Frozen debris left in mid-air** when its support goes, whether a slab carved under it or the piece under it thaws, fractures or is evicted. It must fall. → T1 tests `wakes when its support is carved` and `a frozen pile falls when its base piece is evicted`.
2. **Activation overlapping existing or damaged zone voxels:** existing voxels keep their material, and craters are never refilled. → T3b tests `activation never overwrites` and `activation never refills a crater`.
3. **R while a first hit is pending:** no carve, no hide, nothing applied. After reset, `activated()` is empty and every backdrop item is drawn and collidable. → T3c test `reset during a pending cannon hit`.
4. **A building activates around the player:** the player is lifted to a free height, never pushed sideways through a wall. → T2 test `starting inside solid lifts straight up`, T3c test `player on a backdrop roof survives the swap`.
5. **A second shot at an activated building** must ignore the hidden backdrop copy and hit grid voxels. → T3a test `hidden items are invisible to raycast and blocks`, T3c test `second rocket hits the grid`.

---

## Waves and routing

| Wave | Tasks | Notes |
|---|---|---|
| 0 | C0 (driver) | Branch `v3-perf-bay` off `main` 00029b3: contracts, compatibility edits, preview script, design and plan docs. |
| 1 | T1, T3b, T3a, T2 (first 4), then T6, T4, T5 as slots free up | Worktrees off C0. At most 4 jobs running at once. |
| 2 | T3c (after T1, T2, T3a, T3b) | |
| 3 | T7 (driver), T8 | T8 runs on the pinned integrated commit. It also covers the textures run's pending gate (its T9b). |

Routing:

- `deep_reasoner`: T1, T3b, T3c, T4
- `fast_worker`: T2, T3a, T5
- `e2e_tester`: T6, T8
- driver: C0, T7

---

### Task 1: Debris settles; loop catch-up cap; O(1) water test

**Files:**
- Modify: `src/sim/debris.ts`, `src/game/loop.ts`, `src/game/hook-wiring.ts` (`stats().awake`; wake on explosions and on removed bounds), `src/sim/sim.worker.ts` + `src/sim/collapse.ts` (`removedBounds` only)
- Test: `tests/sim/debris.test.ts`, `tests/game/loop.test.ts`

**Interfaces:**
- Produces:
  - `Debris.awakeCount(): number`
  - `Debris.wakeNear(p: Vec3, r: number): void`
  - `Debris.wakeInBox(min: Vec3, max: Vec3): void`
  - `Debris.movingBounds(): { min: Vec3; max: Vec3 }[]` (awake pieces, world bounds; for T3c)
  - `export const MAX_STEPS_PER_FRAME = 2` in `loop.ts`
- Rules:
  - The resting, freeze and wake rules are in design §1; that is the contract.
  - Wake happens synchronously when the trigger is applied, before the next physics step.
  - The worker (`sim.worker.ts`, carved-reply construction; `collapse.ts` if crushed cells need their bounds) fills `CarveResult.removedBounds` in world metres.
  - `Game.handleReply` wakes from `removedBounds` (padded 1 m), not from every `onChunks` entry.
  - `onExplosion` calls `wakeNear(p, 2 * radius)`.

- [ ] **Step 1: Failing tests** (`tests/sim/debris.test.ts`, the existing Rapier fixtures):
  - `a resting cube freezes`: a 4 m cube dropped on land. After 4 s of steps, `awakeCount() === 0` and the body type is Fixed.
  - `wakes when its support is carved`: a frozen piece on a zone slab; carve the slab, apply the reply and `wakeInBox(removedBounds)`. It is dynamic before the next step, and its y has dropped more than 0.5 m within 1 s.
  - `wakes when a remote cut releases its support in the same reply`: a frozen piece rests on a slab held by one column; carve the column far below. The reply's `removedBounds` covers the released island under the piece, and the piece wakes.
  - `removedBounds is in world metres and covers cuts, crushes and islands` (`createSimCore` test).
  - `a frozen pile falls when its base piece is evicted`: two stacked frozen pieces; remove the lower one through the eviction path; the upper is dynamic in the same step.
  - `an unchanged remesh neighbour wakes nothing`: a chunk update without a carve region leaves frozen pieces frozen.
  - `wakes in a blast`: `wakeNear(p, 6)` next to a frozen piece makes it dynamic.
  - `a resting heavy piece stops crushing`: a 2,000-voxel piece that has come to rest on an Anchor layer returns no carve shapes from `step()` over 5 s.
  - `water test is O(1)`: a piece straddling the surface; position reads per step for that piece are ≤ 8 (spy).
  - Existing crush tests stay green as written. If one encodes crushing by a piece that this rule calls resting, update it to the rule and say so in the commit.
- [ ] **Step 2:** `npx vitest run tests/sim/debris.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4: Failing test, then implement** (`tests/game/loop.test.ts`):
  - `a 500 ms frame runs at most 2 steps` (fake rAF);
  - `advance(1) still runs 60 steps`.
- [ ] **Step 5:**
  - `npx vitest run tests/sim tests/game` passes, including `collapse.test.ts` and `tower-fall.test.ts`.
  - `npm run typecheck` passes.
- [ ] **Step 6:** Commit `perf: freeze resting debris, cap catch-up steps, O(1) water test (T1)`.

### Task 2: Player stays above water and out of solids

**Files:**
- Modify: `src/game/player.ts`, `src/main.ts` (`groundY` over water → `LEVELS.water`)
- Test: `tests/game/player.test.ts`

**Interfaces:**
- `stepPlayer` and `PlayerWorld` keep their signatures.
- `export const SUBSTEP = 0.25` (m).
- `BackdropIndex.topsAt(min: Vec3, max: Vec3): number[]`: the `y1` of the items overlapping that x-z box. Added in `raycast.ts` here; T3a keeps it working with hidden items.
- The lift rule is in design §2. The floor is a candidate.

- [ ] **Step 1: Failing tests:**
  - `fly down over water stops at the surface`: `groundY` returns 0 there; after 3 s holding down at `flyFast`, `pos[1]` is 0 (± 1e-3).
  - `fast fly does not cross a 0.5 m wall`: a one-voxel wall in a fixture grid; fly at it for 1 s at `flyFast`. The player ends on the near side.
  - `starting inside solid lifts straight up`: start inside a 3-voxel-tall block under a 1.85 m gap and a ceiling. After one step, x and z are unchanged and y is the block top, the first free candidate.
  - `below the floor lifts to the floor`: in open water with feet at -3 m, the step ends with feet at 0.
  - `buried in a tall column lifts to its top`: inside a 200 m solid column with nothing above, the player ends on its top.
  - `overlapping does not grant free movement`: start inside a wide slab and hold forward. On the lift step, x and z are unchanged.
  - Existing step-up and walk tests stay green.
- [ ] **Step 2:** `npx vitest run tests/game/player.test.ts` → FAIL.
- [ ] **Step 3:** Implement. **Step 4:** Tests and typecheck pass.
- [ ] **Step 5:** Commit `fix: player stays above water and cannot pass through walls (T2)`.

### Task 3a: Backdrop items: ranges, hide/show, collision index

**Files:**
- Create: `src/render/backdrop-tiles.ts`
- Modify:
  - `src/world/backdrop.ts`: items contiguous per tile; ranges with bounds.
  - `src/main.ts`: `BackdropTiles` replaces `addTile`.
  - `src/game/raycast.ts`: `BackdropIndex` ids, `hide`/`showAll`; hits carry `item`.
  - `src/game/hook-wiring.ts`: `landmarkBoxes` tags each box with its landmark id.
- Test: `tests/render/backdrop-tiles.test.ts`, `tests/game/raycast.test.ts`, `tests/world/grid-extent.test.ts`

**Interfaces:**
- Produces, `BackdropTiles` (`src/render/backdrop-tiles.ts`):
  - `constructor(scene: Scene, material: Material)`
  - `add(tile: [number, number], mesh: MeshBuffers, items: BackdropItemRange[]): void`: the 4-byte repack and mesh flags move here from `main.ts` `addTile`, unchanged.
  - `hide(ids: BackdropItemId[]): void` and `showAll(): void`
  - `bounds(id: BackdropItemId): { min: Vec3; max: Vec3 } | undefined`: the union over tiles.
  - `overlapping(min: Vec3, max: Vec3): BackdropItemId[]`: visible items.
  - `visible(id): boolean`
- Produces, `BackdropIndex`:
  - constructor option `boxes?: (Aabb & { id: BackdropItemId })[]`;
  - footprint items carry `osm:<f.osm>`;
  - `hide(ids)` and `showAll()`;
  - raycast hits carry `item`.
- `landmarkBoxes()` returns `(Aabb & { id: BackdropItemId })[]`.

- [ ] **Step 1: Failing tests:**
  - `ranges partition the tile`: one tile built from a fixture with two polygons of the same OSM id, a third footprint and a small landmark. Ranges are disjoint and sorted, cover `[0, indices.length)` exactly, `count % 3 === 0`, and there is one range per id in the tile.
  - `an id split across tiles hides everywhere`: two polygons of one id in different tiles; `hide` zeroes both ranges.
  - `hide zeroes exactly the range and showAll restores bytes`: with a fake scene, the index array is 0 inside the range and untouched outside, and the index attribute's update ranges cover it. After `showAll`, the array equals the original.
  - `hidden items are invisible to raycast and blocks`: `BackdropIndex` with footprints of ids A and B. After `hide(['osm:A'])`, a ray through A hits B behind it, and `blocks` inside A is false. A hit on B reports `item: 'osm:B'`. After `showAll()`, both behave as before.
  - `every backdrop item fits GRID` (`tests/world/grid-extent.test.ts`): over `planBackdrop(buildings.json)`, the footprint bounds and each `BACKDROP_LANDMARKS` grid's solid bounds lie inside `GRID`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** The tests above, `npm run typecheck` and `npm run build` pass.
- [ ] **Step 5:** Commit `feat: backdrop item ranges with hide/show (T3a)`.

### Task 3b: Activation core: world grid, structural buildings, `activate` in the worker

**Files:**
- Create: `src/world/activate.ts`, `src/world/structure.ts`
- Modify:
  - `src/world/zone.ts`: `buildZone(footprints, zone = ZONE, grid = GRID)`; zone OSM buildings use `buildStructure`.
  - `src/sim/client.ts`: the mirror spans `GRID`; `activate()`.
  - `src/sim/sim.worker.ts`: `activate`, the removal mask.
  - `src/sim/collapse.ts`: only if the mask needs a hook where cells are removed.
- Test: `tests/world/activate.test.ts`, `tests/world/structure.test.ts`, `tests/sim/client.test.ts`, `tests/world/zone.test.ts`

**Interfaces:**
- Produces:
  - `buildStructure(grid: SparseGrid, f: Footprint, base?: number): void` (`structure.ts`), per design §3. `base` defaults to the zone's grounding rule.
  - `closure(items: ActivateItem[], all: { footprints: Footprint[]; landmarks: Landmark[] }): ActivateItem[]` (`activate.ts`): design §3 support closure.
  - `activateItems(grid: SparseGrid, items: ActivateItem[], removed: RemovedMask): void` (`activate.ts`): build order; the landmark footing (the lowest solid voxel of every column at or below `LEVELS.land + 1` becomes Anchor); the elevated-part contact check (ground it on a data gap; build it as drawn if a support activated earlier is gone); no overwrite; no refill.
  - `RemovedMask`: per-chunk bitsets, with `mark(x, y, z)`, `has(x, y, z)` and `clear()`.
  - `SimClient.activate(items: ActivateItem[], onApplied?: () => void): Promise<ActivatedReply | Stale>`, where `ActivatedReply = Extract<FromSim, { t: 'activated' }>`.
    - It is queued like `carve`, and a reset resolves pending ones as `Stale` without calling `onApplied`.
    - On a current reply, the client applies the chunks, notifies its chunk listeners, and then calls `onApplied` synchronously, before it sends the next request.
    - Carves submitted inside `onApplied` go ahead of every request already queued, in submission order.
  - A way for later operations to join a pending activation (another `onApplied` on the same request); they run in registration order. The builder picks the shape, and T3c uses it.
- The worker:
  - marks removed cells for every carve, collapse and crush;
  - replies `activated` with the remesh set (dirty chunks plus neighbours, as for carves);
  - on `reset`, rebuilds the initial zone and clears the mask.
- The closure runs on the main thread (T3c calls it) and the worker builds exactly the items it is sent.

- [ ] **Step 1: Failing tests:**
  - `structure has facade, slabs and core`: a 20 × 20 m footprint, height 40. At y = land + 4 the slab layer is full; between slabs only the facade ring and the core are solid; the top layer is roof.
  - `cutting the ground storey drops the top`: carve the storey between the first two slabs, except the anchor. `findFailures` returns one island holding the roof.
  - `activating every backdrop landmark releases no island, matches its backdrop bounds, and is non-empty`: for each `BACKDROP_LANDMARKS` entry, on an empty `GRID` grid. The occupied voxel bounds, in world metres, are within 1.5 m of the same landmark built at 1 m. The list is data-driven, so the new NS Square is covered once merged.
  - `OSM samples`: `way/116905042` (MBFC T2); `relation/16780066` (51 polygons); one footprint with `minHeight > 0` plus its closure; one bridge landmark pier standing on the bay floor; the Esplanade, whose walls start at 0 m. Each gives no island. Each requested item's bounds are within 1.5 m of its own backdrop bounds, with closure items checked against theirs.
  - `an elevated part whose earlier-activated support was destroyed falls`: activate the support, carve its top away, then activate the part. `findFailures` releases the part.
  - `activation never overwrites`: Stone cells inside an item's bounds stay Stone.
  - `activation never refills a crater`: activate, carve a sphere, then activate an overlapping item whose geometry covers the sphere. The sphere's cells stay air.
  - `activate then carve is ordered` (client test, fake worker): `activate(...)` then `carve(...)` without awaiting. The carve removes voxels from the activated item.
  - `reset resolves a pending activate as stale, without onApplied` (client).
  - `carves submitted in onApplied run before requests queued earlier` (client).
  - `zone ownership unchanged`: `zoneFootprints` returns the same set as before, and every initial occupied voxel lies inside `ZONE`. The existing zone tests that assume `ZONE.min` as the grid origin are updated to `GRID`, and the commit says so.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement.
- [ ] **Step 4:** `npm test` (all) and `npm run typecheck` pass. Report in the job log the initial zone build time in node and its voxel count, before and after the shell change.
- [ ] **Step 5:** Commit `feat: activate backdrop items into a world-sized zone grid; structural OSM buildings (T3b)`.

### Task 3c: First-hit lifecycle, triggers, reset, hook

**Files:**
- Create: `src/game/activation.ts`
- Modify: `src/game/hook-wiring.ts`, `src/game/tools.ts`, `src/main.ts`, `CLAUDE.md` (Architecture: the zone grid spans `GRID`; the backdrop is static until hit; the first-hit lifecycle)
- Test: `tests/game/activation.test.ts`, `tests/game/tools.test.ts`, `tests/game/player.test.ts`

**Interfaces:**
- Consumes:
  - T3a: `BackdropTiles`, `BackdropIndex.hide/showAll`, hits with `item`.
  - T3b: `SimClient.activate`, `closure`, `ActivateItem`.
  - T1: `Debris.movingBounds()`.
- Produces `Activator` (`src/game/activation.ts`):
  - `constructor(deps: { client: SimClient; tiles: BackdropTiles; index: () => BackdropIndex; footprints: Footprint[] })`
  - `ensure(ids: BackdropItemId[]): Promise<'ok' | 'stale'>`: closure, de-duplicated against active and pending, one `activate` request. On a current reply it hides the items in the tiles and the index; on a stale reply it does nothing.
  - `forShapes(shapes: CarveShape[]): void`: calls `ensure` for the visible items meeting the shapes' bounds, without awaiting.
  - `forBoxes(boxes: { min: Vec3; max: Vec3 }[]): void`
  - `activated(): BackdropItemId[]`
  - `reset(): void`
- Tools follow design §3's first-hit lifecycle for rocket (projectile and hitscan), charge, satchel, air strike, cannon and meteor: re-cast clipped to the hit item's bounds, miss behaviour per tool, and continuations through `SimClient.activate`'s `onApplied`, so the hit's carve goes first. Each operation is also tracked by `Game.track` (so `busy()`, `settled()` and `advance()` include it) and dropped on `'stale'`.
- `lastHit()` reports `item` for backdrop hits.
- Every carve submission calls `forShapes` first.
- `Game.step` calls `forBoxes(debris.movingBounds())`, and `reset()` calls `activator.reset()`.
- Hook part: `activated`.
- Main-thread budget: replies are applied in one piece. If T7 measures a worst frame over 100 ms, the remedy is designed then as its own reviewed change (design §3).

- [ ] **Step 1: Failing tests** (fake worker from `tests/sim/client.test.ts`):
  - `a backdrop rocket activates, re-casts, then carves`: `activate` is sent before `carve`; the carve's centre is the re-cast surface, not the proxy point. After both replies, `activated()` is `[A]`, A is hidden, and `lastHit().p` is the re-cast point.
  - `the re-cast ignores a neighbour outside the item's bounds`: item A's box, and a neighbour's voxels just beyond its far side. A ray through an opening in A does not hit the neighbour inside the re-cast; the continued world ray does.
  - `a miss through an opening`: a rocket continues and blasts what lies beyond; a charge is not placed (`placeCharge` resolves false); a satchel resumes falling.
  - `a charge on a backdrop item is placed after activation with depth from the filled mirror`: `throughDepth` sees voxels, not the 1 m fallback.
  - `hit order`: a backdrop cannon hit, a rocket at the same item, then a carve on an already-active item, all while the activation is pending. The worker receives activate, cannon carve, rocket carve, the later carve.
  - `reset during a pending cannon hit`: no carve is sent, nothing is hidden, `activated()` is `[]`, `showAll` was called, and `settled()` resolves.
  - `second rocket hits the grid`: after A is active, `raycastWorld` at A returns a voxel hit (`backdrop: false`).
  - `moving debris activates what it touches`: one `activate` for B, and none on the next call.
  - `player on a backdrop roof survives the swap`: the player stands on A's backdrop roof; after A activates, one `stepPlayer` leaves them on the voxel roof, not inside it.
  - Update the `tools.test.ts` backdrop-hit tests from "no carve" to the lifecycle.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement.
- [ ] **Step 4:** `npm test`, `npm run typecheck` and `npm run build` pass.
- [ ] **Step 5:** Commit `feat: backdrop items break on first hit (T3c)`.

### Task 4: ArtScience Museum from photos

**Files:**
- Modify: `src/landmarks/artscience.ts`
- Test: `tests/landmarks/zone-extras.test.ts` (its ArtScience block)

**References** (absolute paths under `/Users/keli/dev/ai-practitioner/voxel-marina-bay/`, view them):

- `data/texture-refs/artscience-skin/00.jpg`: side view from the bay.
- `data/texture-refs/artscience-skin/01.jpg`
- `.handoff/refs/ns-square/small-08-2024-03-13-GroundBreaking_Aerial-From-MBS_Football.jpg`: ArtScience from above, bottom left.
- `.handoff/refs/ns-square/small-01-2024-03-13-GroundBreaking_Aerial-From-Ritz.jpg`

**Shape:** design §4. Keep `placement`, `replacesOsm`, the ten `FINGERS` azimuths with their heights, and the Anchor footing. Export the petal list (`ARTSCIENCE_PETALS`, with each petal's tip position) for the test.

- [ ] **Step 1: Failing tests:**
  - `each petal reaches its tip`: ArtSkin within 2 m of each of the 10 listed tip positions.
  - `top 60 ± 2 m`
  - `lotus silhouette`: the ArtSkin extent at y = 35 is more than 1.3 × the extent at y = 12.
  - `base inside OSM outline`
  - `no island`: `findFailures` over the landmark returns `[]`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement, using `npx tsx scripts/landmark-preview.ts artscience`. Compare with the references and iterate until the east and north elevations read like `00.jpg`. Copy the final previews to `.handoff/evidence/T4/` in the main checkout path, and list them in the report.
- [ ] **Step 4:** Tests and typecheck pass. **Step 5:** Commit `feat: ArtScience Museum as curved overlapping petals (T4)`.

### Task 5: NS Square, finished design

**Files:**
- Create: `src/landmarks/ns-square.ts`
- Modify: `src/landmarks/construction.ts` (remove `nsSquare` and helpers only it uses; keep `skywaters`), `src/world/registry.ts` (import)
- Test: `tests/landmarks/backdrop-east.test.ts`: replace the "low platform … two tower cranes" test and keep its placement checks.

**References:** `.handoff/refs/ns-square/small-*.jpg` (absolute paths): aerial from MBS (football), aerial from the Ritz, bowl in NDP mode, and the lower promenade.

**Shape** (design §5):

- A round stage deck on the water, at land level, about 90-110 m across, centred on the bay side of `NS_OUTLINE`.
- A horseshoe grandstand wrapping about 270° around it, open south-west:
  - tiered seats (`M.Concrete` treads, `M.White` back facade), the top tier about 30-35 m;
  - a thin ring roof cantilevered over the upper tier (`M.Frame`).
- On the land side, a low building: 2-3 storeys, `M.Glass` atrium roofs, and roof gardens in `M.Foliage`.
- Near the Helix (east), an elevated pool on a pier (a `M.Glass` box on columns) and a water-sports building at the waterline.
- A promenade ring at land level.
- Keep `id: 'ns-square'`, layer backdrop, `replacesOsm`, the placement and `NS_OUTLINE`.

- [ ] **Step 1: Failing tests:**
  - `stage is round`: with r the stage radius found at land level, cells inside 0.9 r are solid, and the bounding square's corners (0.85 r along the diagonals) are empty.
  - `bowl opens to the south-west`: at y = land + 15, there are grandstand cells in the north, east and south-east 60° sectors around the stage centre, and none in the south-west sector.
  - `top of bowl 28-38 m`
  - `no crane`: no `M.Frame` or `M.Steel` component taller than 45 m.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement, checking with `npx tsx scripts/landmark-preview.ts ns-square 1` against the renders. Put the final previews in `.handoff/evidence/T5/` in the main checkout path.
- [ ] **Step 4:** Tests and typecheck pass. **Step 5:** Commit `feat: NS Square as designed by WOHA and Populous (T5)`.

### Task 6: Acceptance gate (write)

**Files:** `e2e/features/demolition.feature`, `e2e/demolition.spec.ts`, `e2e/QA.md`, `e2e/support/*`, `CLAUDE.md` (the e2e section's scenario list, if it lists them)

**Interfaces:** the C0 hook only. Cut from C0, so it typechecks.

- [ ] Rewrite `@MB-06`, and add `@MB-15 @timing` and `@MB-16`, exactly as the design's "Hook and acceptance changes" section states them.
  - MB-06 keeps its console-error check.
  - MB-06 and MB-16 assert that the re-cast hit cell (`lastHit().p + 0.25 × dir`) is 0 after the hit, and that a named control cell is non-zero.
  - MB-15 fails its setup if any `placeCharge` returns false. It records every rAF delta of the 20 s window in the page (extend `sampleFrames` or a sibling helper; the hook's 1,200-frame ring is too short), and reads both `roofTop()`s at the window's end, before any `advance()`.
  - MB-16 targets from `public/data/buildings.json` (centroid of `way/116905042`) and names both control ids.
- [ ] The QA procedure in `e2e/QA.md` covers the three.

### Task 7: Driver review and tuning

- [ ] Perf probe on T1 alone (fixed so placements are checked, using the MB-15 workload), then on the integrated build. Compare against the design's Testing budgets: ready, idle p50, the MB-15 thresholds, and the first-hit worst frame and latency on MBFC Tower 2. Profile and send a fix round (T1 or T3c) for any budget missed.
- [ ] Look captures of ArtScience and NS Square against the references (`.handoff/look-v2.mjs` view `artscience`, plus a new `ns-square` view), from the pinned build. One `resume` fix round per landmark if needed.
- [ ] Manual check: rocket MBFC Tower 2 and cut it at a storey; walk to the water's edge; fly fast into a wall.
- [ ] Show the user the images and numbers. Record their OK on both landmarks in the goal file.

### Task 8: Acceptance gate (run)

- [ ] On a clean checkout of the pinned `<sha1>`:
  - `npm ci && npm run build`, and the served `version.json` commit equals `<sha1>`;
  - `npm run typecheck && npm test`.
- [ ] Run the full gate (incl. `@timing`) to its own output dir. Then `--repeat-each 3 --grep "@MB-06|@MB-1[0-6]"` to a second dir: 8 scenarios × 3 = 24 executions.
- [ ] Verdict:
  - the full gate's raw Playwright JSON lists exactly MB-01 to MB-09, MB-04b and MB-10 to MB-16 (17 IDs), zero skipped, zero flaky, all passed;
  - all 24 repeat executions passed;
  - `validate-verdict.py` PASS with the reviewed scenarios hash.
- [ ] The driver checks the commit, the raw JSON and the repeat count itself, and reviews the executable assertions alongside the feature file.
