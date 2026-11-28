# Voxel Marina Bay Implementation Plan

> **For agentic workers:** Tasks are delegated through `/agent-handoff`; the driver (Claude Code) reviews every diff and makes every commit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A public browser game where the player knocks down a breakable voxel Marina Bay Sands inside a static voxel Marina Bay skyline.

**Architecture:** One sparse voxel grid at 0.5 m holds the breakable zone; a Web Worker owns it, carves it, runs the collapse check and meshes changed chunks, and the main thread keeps a mirror copy for queries. Islands that break free become Rapier rigid bodies on the main thread, and heavy impacts send carve requests back to the worker. The backdrop is generated at load, one small grid per building or landmark at 1 m, meshed and then discarded.

**Tech Stack:** TypeScript, Vite, three.js (WebGLRenderer), `@dimforge/rapier3d-compat`, Vitest, Playwright (headed Chrome) for e2e.

**Spec:** [design_voxel-marina-bay-design.md](design_voxel-marina-bay-design.md). Research: [../research/marina-bay-landmarks.md](../research/marina-bay-landmarks.md).

## Global Constraints

- Frontend tasks load the `threejs-webgl` and `modern-web-guidance` skills (or read their guidance) before writing code. Library APIs (three.js addons, Rapier) are checked against current docs via `ctx7`, not memory.
- Only T1 edits `package.json`, `tsconfig.json` and `vite.config.ts`. Other tasks touch only the files listed in their task.
- Coordinates: local metres, Y up, x east, z south. `project()` in `src/geo/project.ts` is the only lat/lon conversion.
- Zone voxel 0.5 m, backdrop voxel 1 m, chunk 32³. Water surface y = 0, land y = +2, bay floor y = -6.
- `Anchor` material is the only thing that never breaks and the only thing collapse treats as ground.
- Performance: 60 fps idle, ≥ 30 fps during a full tower collapse, playable ≤ 15 s after load, on the user's M5 Pro in Chrome. Render scale adapts; full Retina not required.
- No SharedArrayBuffer. Worker messages pass `ArrayBuffer`s as transferables.
- No API key in `src/`, `public/` or git. Only `scripts/gen-audio.mjs` reads `.env.local`.
- Start screen shows "© OpenStreetMap contributors" and "Fan-made. Not affiliated with Marina Bay Sands." No MBS logo or wordmark anywhere.
- Workers never commit; the driver commits after review. Every task leaves `npx tsc --noEmit` and `npx vitest run` green.

## Review Focus

1. Firing a rocket at a backdrop building (outside the zone): visible explosion, no grid change, no error. Test in T8.
2. Spamming rockets or charges while the worker is still busy with a collapse: operations queue in order, none dropped or applied twice, mirror stays equal to the worker grid. Test in T7.
3. Pressing R mid-collapse: bodies, particles, pending carves and sounds all cleared; grid back to its initial contents, and late worker replies can't bring anything back. Tests in T7 (stale replies), T16 (reset wiring), MB-07 (end to end).
4. Pointer lock refused or lost (Esc, alt-tab): game pauses, start screen returns with "Click to play" and a one-line reason. Test in T10.
5. Runaway debris (falls below -50 m, flies out of the world box, or gets a NaN transform): removed within one step, stats stay finite. Test in T9.

---

## Shared interfaces (written in T1, used by everyone)

All shared types live in `src/types.ts`, written by T1, so every task typechecks on its own. Modules below import their types from there and implement the functions.

```ts
// src/config.ts
export const ORIGIN: { lat: number; lon: number };          // T1: 1.2834, 103.8607; T2 replaces with MBS Tower 2 base from OSM
export const WORLD_BOX: { s: 1.2740; n: 1.2950; w: 103.8440; e: 103.8730 };
export const LEVELS: { water: 0; land: 2; bayFloor: -6 };
export const ZONE: { voxel: 0.5; min: Vec3; max: Vec3 };     // metres; T1 placeholder [-300,-6,-560]..[300,230,250]; T7 finalises
export const BACKDROP: { voxel: 1 };
export type Vec3 = [number, number, number]; export type Vec2 = [number, number];

// src/geo/project.ts
export function project(lat: number, lon: number, origin?: {lat:number;lon:number}): Vec2;   // [x, z]
export function unproject(x: number, z: number, origin?: {lat:number;lon:number}): [lat: number, lon: number];

// src/voxel/materials.ts
export const M = { Air: 0, Anchor: 1, Concrete: 2, Steel: 3, Glass: 4, Frame: 5, Stone: 6, White: 7,
                   Foliage: 8, Paving: 9, Roof: 10, Trunk: 11, Soil: 12 } as const;
export interface MaterialDef { name: string; rgb: [number, number, number]; strength: number;
                               rocketResist: number; shatters: boolean; density: number; price: number }
export const MATERIALS: MaterialDef[];   // indexed by id; strength/price values are T4/T10's to tune

// src/voxel/grid.ts
export const CHUNK = 32;
export class SparseGrid {
  constructor(voxelSize: number, origin: Vec3, dims: [number, number, number]);   // origin = metres of voxel (0,0,0)'s min corner
  readonly voxelSize: number; readonly origin: Vec3; readonly dims: [number, number, number];
  get(x: number, y: number, z: number): number;          // 0 outside dims
  set(x: number, y: number, z: number, m: number): void; // marks chunk dirty; allocates on first non-air write
  getChunk(cx: number, cy: number, cz: number): Uint8Array | undefined;
  setChunk(cx: number, cy: number, cz: number, data: Uint8Array | undefined): void;
  chunkKeys(): number[];  key(cx: number, cy: number, cz: number): number;  unkey(k: number): [number, number, number];
  takeDirty(): number[];
  toVoxel(p: Vec3): Vec3;  toMetres(v: Vec3): Vec3;     // toMetres gives the voxel's min corner
  count(pred?: (m: number) => boolean): number;
  bounds(pred?: (m: number) => boolean): { min: Vec3; max: Vec3 } | null;   // voxel indices, inclusive
}

// src/voxel/writer.ts — generators draw in metres; the writer rasterises at the grid's voxel size
export class VoxelWriter {
  constructor(grid: SparseGrid, offset?: Vec3, rotY?: number);
  at(offset: Vec3, rotY?: number): VoxelWriter;            // nested local frame
  box(min: Vec3, max: Vec3, m: number): void;
  prism(poly: Vec2[], y0: number, y1: number, m: number, opts?: { shell?: number }): void;   // poly in local x,z
  cylinder(base: Vec3, r: number, h: number, m: number, opts?: { shell?: number }): void;
  sphere(c: Vec3, r: number, m: number): void;
  tube(a: Vec3, b: Vec3, r: number, m: number): void;
  fill(aabbMin: Vec3, aabbMax: Vec3, inside: (p: Vec3) => number /* material or 0 */): void; // escape hatch for odd shapes
}
// Approach: each primitive is an inside-test plus a local AABB; the writer walks grid cells in the transformed AABB
// and tests each cell centre after inverse rotate/translate. Same generator works at 0.5 m and 1 m.

// src/types.ts (landmarks)
export interface Placement { lat: number; lon: number; rotY: number; replacesOsm: string[] }  // "way/123" | "relation/456"
export interface Landmark { id: string; layer: 'zone' | 'backdrop'; placement: Placement; build(w: VoxelWriter): void }

// src/types.ts (world data, produced by T2)
export interface Footprint { osm: string; name?: string; outer: Vec2[]; holes: Vec2[][]; height: number; minHeight: number; kind: string; seed: number }
export interface Polygon { outer: Vec2[]; holes: Vec2[][] }
export interface GroundData { land: Polygon[]; water: Polygon[]; parks: Polygon[]; construction: Polygon[]; roads: { pts: Vec2[]; width: number }[] }
// land = world box minus water. It is the ONE definition of solid ground: T6 renders it, T9 collides with it.
// src/world/ground.ts (T2): export function landTriangles(g: GroundData): Float32Array  // x,z triangles of land, holes respected

// src/voxel/mesher.ts
export interface MeshBuffers { positions: Float32Array; normals: Int8Array; colors: Uint8Array; indices: Uint32Array }
export function meshChunk(grid: SparseGrid, cx: number, cy: number, cz: number): MeshBuffers;
export function meshGrid(grid: SparseGrid): MeshBuffers;   // whole small grid (backdrop objects)

// src/sim/collapse.ts
export type CarveShape =
  | { kind: 'sphere'; c: Vec3; r: number }
  | { kind: 'slot'; c: Vec3; normal: Vec3; width: number; depth: number; height: number };
export interface CarveResult { removed: number; byMaterial: Record<number, number>; region: { min: Vec3; max: Vec3 } }
export interface Island { min: Vec3; size: Vec3; data: Uint8Array; voxelSize: number; mass: number; com: Vec3; tip?: Vec3 }
export function carve(grid: SparseGrid, shape: CarveShape, resist?: boolean): CarveResult;
export function findFailures(grid: SparseGrid, region: { min: Vec3; max: Vec3 }): Island[];   // removes island voxels from grid

// src/types.ts (worker protocol; src/sim/protocol.ts re-exports)
export type ToSim =
  | { t: 'init'; gen: number; zone: typeof ZONE }
  | { t: 'carve'; gen: number; id: number; shapes: CarveShape[]; cause: 'rocket' | 'charge' | 'impact' }   // batch: carve all, findFailures once
  | { t: 'reset'; gen: number };                     // gen = new generation number
export interface ChunkUpdate { key: number; data?: Uint8Array; mesh?: MeshBuffers }   // data undefined = chunk now empty
export type FromSim =
  | { t: 'ready'; gen: number; chunks: ChunkUpdate[]; voxels: number; hash: number }
  | { t: 'carved'; gen: number; id: number; result: CarveResult; chunks: ChunkUpdate[]; islands: Island[] }
  | { t: 'reset-done'; gen: number; chunks: ChunkUpdate[]; voxels: number; hash: number };
// Rules (T7 implements, T4/T9 rely on them):
// - reset builds a NEW SparseGrid in the worker: collapse.ts keeps per-grid damage state in a WeakMap.
// - Every reply carries the gen of the request. The client drops any reply whose gen != current gen.
// - reset: client bumps gen, rejects queued requests (their promises resolve to { stale: true }), clears debris,
//   then waits for 'reset-done'. Late 'carved' replies from the old gen are dropped, so they cannot revive state.
// - Buffers: the worker keeps its own grid. It sends COPIES (data.slice(), new mesh arrays) as transferables;
//   the main thread owns whatever it receives.
// - Remesh set for a carve = chunks with changed voxels + face-adjacent chunks of any changed voxel on a chunk border
//   (faces and AO change across the border).
// - hash = FNV-1a over all chunk keys + data, sorted by key. Same function on worker grid and mirror.

// src/types.ts (test hook; T7 owns src/game/hook.ts and composes parts exported by T8/T9/T16; e2e uses it)
type Tower = 'T1' | 'T2' | 'T3';
interface MarinaTestHook {
  ready: Promise<void>;          // resolves when zone meshes + all backdrop tiles are uploaded AND input is enabled
  readyAt: number;               // ms since navigation start when ready resolved
  placeCharge(p: Vec3, n: Vec3): void; detonate(): void; fireRocket(from: Vec3, dir: Vec3): void;
  advance(seconds: number): Promise<void>;      // fixed 1/60 steps, waits for worker replies; correctness only, not timing
  legRing(tower: Tower, leg: 'west' | 'east', count: number): { p: Vec3; n: Vec3 }[];
  trackedTop(tower: Tower): number;   // max y (m) over grid voxels in the tower's original footprint AND debris bodies tagged with that tower
  towerVoxels(tower: Tower): number;  // grid voxels inside the tower's original footprint
  deckVoxelsAbove(tower: Tower): number; // grid voxels at SkyPark deck height above that tower's footprint
  gridHash(): number;                 // hash of the mirror grid (same function as the worker)
  lastHit(): { backdrop: boolean; p: Vec3 } | null;
  stats(): { destroyed: number; bill: number; bodies: number; voxels: number; explosions: number; impactCarves: number;
             zoneDrawCalls: number; backdropTiles: { loaded: number; expected: number } };
  frameTimes(): number[];             // last 1,200 real requestAnimationFrame deltas in ms
  reset(): Promise<void>;             // resolves after 'reset-done' is applied
}
// declared as window.__marina
```

---

### Task 1: Scaffold, contracts, raw OSM data

**Identity:** fast_worker. **Depends:** none.

**Files:** Create `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts` (base `'./'`; Vitest `test.include: ['tests/**/*.test.ts']` so `e2e/` is never picked up), `index.html`, `src/main.ts` (placeholder canvas), `src/types.ts` (every type in Shared interfaces), `src/config.ts`, `src/geo/project.ts`, `src/voxel/materials.ts`, `src/voxel/grid.ts`, `src/voxel/writer.ts`, `src/sim/protocol.ts` (re-export of protocol types), `scripts/fetch-osm.mjs`, `data/osm/raw.json`, tests `tests/geo/project.test.ts`, `tests/voxel/grid.test.ts`, `tests/voxel/writer.test.ts`.

**Interfaces:** Produces every type in Shared interfaces, plus `project`, `SparseGrid`, `VoxelWriter`, `MATERIALS`.

- [ ] Install deps once and commit the lockfile: `three`, `@types/three`, `@dimforge/rapier3d-compat`, `vite`, `typescript`, `vitest`, `@playwright/test`, `tsx`. Scripts: `dev`, `build`, `preview`, `test` (vitest run), `typecheck` (tsc --noEmit), `e2e` (playwright test), `fetch-osm`, `build-osm` (tsx scripts/build-osm.ts), `gen-audio`.
- [ ] Tests first:
  - `project`: origin maps to [0,0]; 0.001° lon east of origin → x ≈ 111.3 m (±0.2); 0.001° lat north → z ≈ -110.6 m; `unproject(project(p)) ≈ p` to 1e-9.
  - `SparseGrid`: get on unallocated → 0; set/get round trip across a chunk border (x = 31, 32); `count()` and `bounds()` on three voxels; `takeDirty()` returns the touched chunk keys once then `[]`; setting all voxels of a chunk to air then `setChunk(..., undefined)` drops it; out-of-dims set is ignored.
  - `VoxelWriter`: `box([0,0,0],[2,1,1])` at 0.5 m sets exactly 4×2×2 = 16 voxels; same box at 1 m sets 2; `prism` square 10×10 with `shell: 1` at 1 m, 3 tall → 36 per layer × 3; writer with `rotY = π/2` maps local +x to world -z (three.js `rotation.y` convention) and keeps the voxel count equal; `tube` from [0,0,0] to [10,0,0] r 0.5 at 0.5 m sets between 20 and 120 voxels, all with y index 0 or -1 relative to the axis.
- [ ] Implement to pass. Materials get placeholder strengths; colours from the spec's look (concrete warm grey, glass blue-grey, frame dark, white, foliage green, paving light grey).
- [ ] `scripts/fetch-osm.mjs`: one Overpass query for the world box returning `building`, `building:part` (ways + relations, `out geom`), `natural=water`, `water=*`, `place=sea`/coastline, `leisure=park|garden`, `landuse=grass|construction`, `highway=*` (ways, geom). Try `https://maps.mail.ru/osm/tools/overpass/api/interpreter` first, then `overpass-api.de`, with a generic User-Agent. Write `data/osm/raw.json`. Run it once; commit the output.
- [ ] Verify: `npm run typecheck && npm test` green; `data/osm/raw.json` has > 2,000 building elements with geometry.

### Task 2: OSM processing

**Identity:** fast_worker. **Depends:** T1.

**Files:** Create `scripts/build-osm.ts`, `src/world/osm.ts` (pure parsing, used by the script), `src/world/ground.ts`, `data/height-overrides.json`, output `public/data/buildings.json`, `public/data/ground.json`; modify `src/config.ts` (ORIGIN only); tests `tests/world/osm.test.ts`, `tests/world/ground.test.ts`.

**Interfaces:**
- Produces `Footprint[]` and `GroundData` (types in `src/types.ts`), `resolveHeight(tags: Record<string,string>, overrides: Record<string, number>, osm: string): number` in `src/world/osm.ts`, and `landTriangles(g: GroundData): Float32Array` in `src/world/ground.ts`.

- [ ] Tests: `resolveHeight` — `height=50` → 50; `height=0` + `building:levels=10` → 35; no tags → 12; `height="45 m"` → 45; override by `"way/123"` wins over tags; `min_height` carried. Relation multipolygon with an inner ring keeps the hole. Footprints whose centroid is outside WORLD_BOX are dropped. `land` = world box minus water: a point mid-bay is not in land, a point at Raffles Place is, a point on the Merlion Park shore edge 5 m inland is; `landTriangles` area equals land polygon area within 0.5%.
- [ ] Overrides from the research doc, keyed by OSM id (look ids up in `raw.json`): Guoco Tower 284, One Raffles Place 280, UOB Plaza One 280, Republic Plaza 280, CapitaSpring 280, Asia Square T1 229 / T2 221, The Sail 245 / 215, Marina One towers 225, IOI Central Boulevard 245, MBFC T1–T3 per research, Ocean Financial Centre 245, One Raffles Quay N 245, Capital Tower 254. Where OSM splits a tower into parts, override the tall part, not the podium.
- [ ] Set `ORIGIN` to the centroid of the "Marina Bay Sands Tower 2" footprint.
- [ ] Verify: `npm run build-osm` writes both files and prints raw vs kept counts; `buildings.json` keeps ≥ 90% of raw building elements, every height > 0; `ground.json` water contains project(1.2850, 103.8580) (mid-bay). Unit tests green.

### Task 3: Greedy mesher

**Identity:** fast_worker. **Depends:** T1.

**Files:** Create `src/voxel/mesher.ts`; test `tests/voxel/mesher.test.ts`.

- [ ] Tests: single voxel → 6 quads (24 verts, 36 indices); 4×1×1 bar of one material → 6 quads; same bar with two materials alternating → more than 6 quads and correct colours; two voxels in adjacent chunks share no internal face (meshChunk on each, total quads = 10); an enclosed voxel contributes no faces; AO: a voxel on a floor next to a wall has darker vertex colours on the wall-side edge than the open edge; positions are in metres (`origin + index * voxelSize`).
- [ ] Implement greedy meshing per axis/direction; merge only faces with equal material and equal 4-corner AO. Colours = material rgb × AO level (4 levels). Per-voxel colour noise is NOT baked (it is a shader effect in T6).
- [ ] Verify: tests green; meshing a 32³ chunk of a hollow 30×30×30 box takes < 15 ms in Node (`it` with a timing assert).

### Task 4: Collapse engine (carve, connectivity, load check)

**Identity:** deep_reasoner. **Depends:** T1.

**Files:** Create `src/sim/collapse.ts` (+ helpers under `src/sim/` as needed); tests `tests/sim/collapse.test.ts`, fixtures `tests/sim/fixtures.ts`.

**Interfaces:** Produces `carve`, `findFailures`, `CarveShape`, `CarveResult`, `Island` as in Shared interfaces. Tunes `strength` in `src/voxel/materials.ts` (only that field).

- [ ] Fixtures (built with `VoxelWriter` at 0.5 m, anchor layer under every ground contact): `neckBlock` (block hanging off an anchored column by a 1-voxel neck); `span` (deck between two pillars); `aFrameTower` (two 6×6-voxel legs, 40 tall, one straight and one leaning in, joined into a 20-tall body); `threeTowers` (three aFrameTowers in a row, a deck across all three tops, overhanging the last by 10 m).
- [ ] Tests:
  - `intact fixtures produce no islands` (each fixture, region = whole grid). The no-false-collapse guard.
  - `neck cut detaches exactly the block` (island voxel count = block volume).
  - `span cut at both ends detaches the deck as one island`.
  - `one leg fully cut at the base fails the tower`: island(s) contain ≥ 90% of voxels above the leg-join height.
  - `30% of a leg's cross-section removed holds`; `70% removed fails` (spec: a leg fails once most of its cross-section is gone, core included).
  - `threeTowers: both legs of tower 1 cut` → tower 1's body detaches and no deck voxel remains above tower 1's footprint (the deck breaks, it does not hang).
  - `threeTowers intact still holds after tower 3's legs are cut` for towers 1 and 2 (no runaway collapse).
  - `island com and mass are consistent` (com inside island AABB, mass = Σ density).
  - Perf: carve + findFailures on a 100×400×80-voxel tower fixture finishes < 150 ms in Node.
- [ ] Implement. Connectivity to `Anchor` is required. The load check is the implementer's design (e.g. load flow / max-flow on a coarse cell graph, or slice-based support analysis per connected column); it must satisfy the tests above, analyse only around the carved region where possible, and set `Island.tip` when a body should start falling with a rotation.
- [ ] Verify: `npx vitest run tests/sim` green, timings printed.

### Task 5a: Marina Bay Sands generator (zone)

**Identity:** fast_worker. **Depends:** T1.

**Files:** Create `src/landmarks/mbs.ts`; test `tests/landmarks/mbs.test.ts`.

- [ ] Read the three "Marina Bay Sands Tower N" footprints and the podium/Expo/Shoppes buildings from `data/osm/raw.json` for placement, rotation and podium outline. Placement anchor = Tower 2 base centre; `rotY` aligns the tower row with the OSM footprints; `replacesOsm` lists every MBS building id.
- [ ] Spec values: 3 towers, 55 floors at ~3.5 m, roof 195 m (± 3), two legs per tower (west straight, east curving in to meet around floor 23), floor slabs every floor, concrete core and perimeter columns in each leg (≥ 25% of a leg's slice filled at y = 20 m), glass + frame facade banding, SkyPark ~340 m long, ~38 m wide, deck at ~191–200 m, 66.5 m cantilever past the north tower, pool strip on the deck, podium/Shoppes along Bayfront Avenue from OSM outlines (~ 30 m), Event Plaza (paving) on the water side, anchor layer under every ground contact.
- [ ] Tests (build at 0.5 m): three separate tower blobs at y = 100 m; each tower has two separate blobs at y = 20 m and one at y = 120 m; max y within 195 ± 3 m (deck top ≤ 200); deck length along the tower axis 340 ± 4 m; overhang beyond the north tower 66.5 ± 3 m; anchors under every leg; core fill ratio ≥ 25%. (The "intact MBS stands" check lives in T7, once T4 exists.)
- [ ] Verify: tests green; write a screenshot-free sanity print of voxel count (expect ~1–3 M voxels).

### Task 5b: Zone extras (ArtScience, LV Island Maison, Helix Bridge, IR2 site)

**Identity:** fast_worker. **Depends:** T1.

**Files:** Create `src/landmarks/artscience.ts`, `src/landmarks/lv-maison.ts`, `src/landmarks/helix.ts`, `src/landmarks/ir2-site.ts`; test `tests/landmarks/zone-extras.test.ts`.

- [ ] Placement from `raw.json` footprints/ways (Helix by its bridge way). Spec values: ArtScience 10 fingers around a central bowl, tallest ~60 m, white, on a base; LV pavilion glass + steel on the water with a link to the promenade; Helix 280 m double helix of steel tubes around a walkway deck, anchored at both ends and at piers; IR2 a fenced excavation with 2 tower cranes (steel lattice) east of the existing towers (construction landuse polygon if present, else note the guess).
- [ ] Tests: ArtScience max y 60 ± 4 and 10 distinct finger blobs in a horizontal slice near the top; Helix length 280 ± 5 along its axis and walkway continuous end to end; every landmark has anchors.

### Task 5c: Backdrop landmarks, west and river mouth

**Identity:** fast_worker. **Depends:** T1.

**Files:** Create `src/landmarks/esplanade.ts`, `merlion.ts`, `fullerton.ts`, `lau-pa-sat.ts`, `bridges.ts` (Esplanade Bridge, Jubilee Bridge, Benjamin Sheares Bridge); test `tests/landmarks/backdrop-west.test.ts`.

- [ ] Spec values: Esplanade two spiky domes (sunshade spikes as a regular stepped pattern) on a base; Merlion 8.6 m on a plinth with a water spout (white), cub statue; Fullerton neo-classical block 37 m with colonnade and portico (grey granite); Lau Pa Sat octagonal hall with lantern and clock tower; bridges from OSM ways (Benjamin Sheares ~29 m peak arch, 1.8 km long).
- [ ] Tests at 1 m: Esplanade has 2 dome blobs; Merlion max y 8.6 + plinth ± 1.5; Fullerton height 37 ± 2; Lau Pa Sat 8-sided footprint (slice has 8 corners within tolerance — or assert bounding square vs octagon area ratio 0.83 ± 0.05); Sheares peak 29 ± 3.

### Task 5d: Backdrop landmarks, east and gardens

**Identity:** fast_worker. **Depends:** T1.

**Files:** Create `src/landmarks/flyer.ts`, `supertrees.ts`, `domes.ts` (Flower Dome + Cloud Forest), `barrage.ts`, `construction.ts` (NS Square platform, Skywaters core + crane); test `tests/landmarks/backdrop-east.test.ts`.

- [ ] Spec values: Flyer ring 150 m diameter, top 165 m, 28 capsules, support legs, terminal 3 storeys; 18 Supertrees 25–50 m (trunk + flared canopy, dark trunk + green), OCBC Skyway between two of the tall ones at ~22 m; Flower Dome + Cloud Forest glass shells (Cloud Forest with a 42 m mountain inside); Barrage 350 m with green roof; NS Square low platform with cranes; Skywaters part-built core (~150 m, a guess, mark in code) + tower crane.
- [ ] Tests at 1 m: Flyer max y 165 ± 3 and ring hole present at the hub height; Supertrees count 18 trunks at y = 5 m, tallest 50 ± 2; Barrage length 350 ± 5.

### Task 6: Renderer core

**Identity:** fast_worker. **Depends:** T1, T2, T3.

**Files:** Create `src/render/scene.ts`, `src/render/voxel-material.ts`, `src/render/chunks.ts`, `src/render/ground.ts`, `src/render/quality.ts`; modify `src/main.ts` (a demo scene; T7 takes this file over afterwards); test `tests/render/chunks.test.ts` (pure parts only).

**Interfaces:**
- `createScene(canvas): { renderer, scene, camera, sun, update(dt), render() }`
- `createVoxelMaterial(voxelSize: number): THREE.Material` — MeshStandardMaterial with `onBeforeCompile`: per-voxel colour noise from `floor(worldPos / voxelSize)` hash (±6% brightness), faint edge darkening.
- `class ChunkMeshes { constructor(scene, material, regionSize = 4); apply(updates: ChunkUpdate[]): void; dispose(): void; drawCalls(): number }` — chunk meshes merged per 4×4×4-chunk region; a changed chunk rebuilds only its region.
- `buildGround(ground: GroundData): THREE.Object3D` — land surface at +2 built from `landTriangles(ground)` (so the water shows through where there is no land), with a canvas texture rasterised from parks/roads/construction at 1 px per m; vertical skirt from +2 down to -6 along every land edge; water plane at 0 using three's `Water` addon (normals texture shipped under `public/tex/`); bay floor plane at -6; an outer sea plane to the horizon.
- `class Quality { constructor(renderer); sample(dt): void }` — adjusts pixel ratio between 0.6 and min(devicePixelRatio, 1.5) to hold 60 fps.
- [ ] Sky (`Sky` addon), late-afternoon sun from the west (elevation ~25°), hemisphere light, fog, CSM shadows (`CSM` addon) covering the zone, ACES tone mapping.
- [ ] Tests: ChunkMeshes region keying (chunk (5,1,9) → region (1,0,2)); applying an update with no mesh removes that chunk's contribution; `drawCalls()` equals number of non-empty regions.
- [ ] Verify: `npm run dev` shows sky, water, ground texture and a test MBS-sized block placeholder with shadows; screenshot saved under `.handoff/evidence/T6/`.

### Task 7: World assembly, sim worker, mirror grid

**Identity:** fast_worker. **Depends:** T2, T3, T4, T5a–d, T6.

**Files:** Create `src/world/registry.ts` (all landmarks), `src/world/zone.ts` (build zone grid), `src/world/backdrop.ts` + `src/world/backdrop.worker.ts` (per-object grids → meshes, merged per 256 m tile), `src/sim/sim.worker.ts`, `src/sim/client.ts` (main-thread queue + mirror grid), `src/sim/hash.ts`, `src/game/hook.ts` (`createHook(parts: Partial<MarinaTestHook>[]): MarinaTestHook`; methods no part provides throw "not wired"), modify `src/main.ts` (takes it over from T6: loads world, shows the static scene), `src/config.ts` (ZONE final bounds); tests `tests/world/zone.test.ts`, `tests/sim/client.test.ts`.

**Interfaces:**
- `class SimClient { constructor(worker: Worker | FakeWorker); init(): Promise<void>; carve(shapes: CarveShape[], cause): Promise<CarvedReply | { stale: true }>; reset(): Promise<void>; mirror: SparseGrid; gen: number; pending(): number; onChunks(cb: (u: ChunkUpdate[]) => void): void }` — one request in flight at a time, FIFO queue, mirror updated from `ChunkUpdate.data` before the promise resolves; implements the protocol rules in Shared interfaces (generation, stale drop, buffer copies, neighbour remesh).
- `buildZone(osm: Footprint[]): SparseGrid`, `buildBackdrop(...)` in the worker posting `{ tile, mesh: MeshBuffers }`.
- [ ] Zone ownership: an OSM building belongs to the zone when its centroid is inside the zone box; ZONE bounds = union of zone landmark AABBs and those buildings' full extents, + 20 m margin, y from -6 to 230. A building crossing the edge is therefore wholly in one layer. Landmarks replace OSM elements by `"way/<id>"` / `"relation/<id>"`.
- [ ] Zone OSM extrusion: bottom layer of every ground-touching building is `Anchor`. A `building:part` with `min_height > 0` whose underside touches no other solid voxel gets `min_height` set to 0 (no floating parts).
- [ ] Tests: zone build contains MBS and no OSM element a landmark replaces; `findFailures` over the whole intact zone returns no islands (the real-MBS no-false-collapse guard; if it fails, retune T4's strengths, never the test); backdrop excludes every zone-owned building; SimClient with an in-process fake worker: 20 carves issued back-to-back resolve in order, each applied once, mirror hash equals worker hash afterwards (Review Focus 2); reset issued while a carve is in flight: the late old-gen reply is dropped, queued carves resolve `{ stale: true }`, mirror hash equals the initial hash; a carve on a chunk-border voxel remeshes the neighbour chunk too.
- [ ] Verify: page loads to a static scene with full skyline; time-to-ready logged; ≤ 15 s on the M5 Pro.

### Task 8: Player and tools

**Identity:** fast_worker. **Depends:** T7.

**Files:** Create `src/game/player.ts`, `src/game/raycast.ts` (voxel DDA on the mirror grid + footprint/height test for backdrop), `src/game/tools.ts` (exports `toolsHookPart(): Partial<MarinaTestHook>` with placeCharge, detonate, fireRocket, legRing, lastHit, explosions counter); tests `tests/game/raycast.test.ts`, `tests/game/tools.test.ts`. Does not edit `hook.ts` or `main.ts`.

- [ ] Pointer-lock first person, WASD, Space jump, F fly toggle, Shift fast; collision against the mirror grid and backdrop footprints; spawn on the Event Plaza promenade facing the towers.
- [ ] Rocket: visible projectile (~120 m/s), DDA hit → `carve({kind:'sphere', r: 2.5})` with `resist` for steel; backdrop hit → explosion effect only (Review Focus 1). Cutting charge: place on hit surface along its normal (max 24 live), detonate key `G` fires all as `slot` carves (width 4, depth 1, height 1.5). Keys: 1 rocket, 2 charge, LMB use, G detonate, R reset, Esc menu.
- [ ] `legRing(tower, leg, count)` returns evenly spaced surface points + outward normals around that leg at 3 m above its anchor (computed from the mirror grid).
- [ ] Tests: DDA hits the first solid voxel and reports the face normal; ray through air returns null; rocket at a backdrop footprint returns `{ backdrop: true }` and issues no carve; 8 charges from `legRing` on a fixture leg remove > 60% of its cross-section when detonated.

### Task 9: Debris physics

**Identity:** deep_reasoner. **Depends:** T4, T7.

**Files:** Create `src/sim/debris.ts`, `src/sim/debris-mesh.ts`, `src/sim/static-colliders.ts`; `debris.ts` exports `debrisHookPart(...): Partial<MarinaTestHook>` with trackedTop, towerVoxels, deckVoxelsAbove, stats.bodies, stats.impactCarves; tests `tests/sim/debris.test.ts`, `tests/sim/static-colliders.test.ts` (Rapier runs in Node via the compat build). Does not edit `hook.ts` or `main.ts`.

**Interfaces:** `class Debris { constructor(rapier, world, scene, material); spawn(island: Island, tag?: Tower): void; step(dt: number): CarveShape[] /* impact carves within budget */; clear(): void; count(): number; onEvent(cb: (e: {kind:'impact'|'splash'|'shatter'; p: Vec3; energy: number}) => void) }`; `class StaticColliders { constructor(rapier, world, ground: GroundData); applyChunks(grid: SparseGrid, keys: number[]): void; clear(): void }`

- [ ] Standing structure is solid to debris: `StaticColliders` keeps one fixed Rapier collider per non-empty zone chunk, built from the mirror grid (voxel collider shape if the installed Rapier has one, else greedy boxes), rebuilt for exactly the chunk keys in each `ChunkUpdate` batch. Land collider: trimesh from `landTriangles(ground)` at +2 plus the bay floor at -6 (same ground definition the renderer uses).
- [ ] Contact-force events between a debris body and a chunk collider are the impact source: above a threshold they return a `sphere` carve at the contact point (radius from impact energy).
- [ ] When an island spawns with its AABB reaching above y = 150 m inside a tower's footprint, the body is tagged with that tower (for `trackedTop`).

- [ ] `spawn()` strips `Glass` voxels from the island first and emits a `shatter` event per glass cluster (spec: glass shatters into particles, never becomes debris).
- [ ] Island → rigid body: mesh via `meshGrid` on a `SparseGrid` wrapping the island's dense data, collider from voxels (check whether the installed Rapier has a voxel collider shape; else compound cuboids from greedy boxes). Initial angular velocity from `Island.tip`.
- [ ] Below y = 0: linear/angular damping up, `splash` event on entry.
- [ ] Impact carves: budget 6 grid carves per frame, weakest dropped; each counted in `stats().impactCarves`. Bodies above a size threshold split on hard impact (cut the island's data in two along its longest axis, both halves respawn).
- [ ] Cap 300 live bodies; past it, the smallest become dust (`shatter` event) and are removed. Bodies with y < -50, outside WORLD_BOX, or NaN transforms are removed (Review Focus 5).
- [ ] Tests: a 10×10×10 island dropped from 20 m sleeps on the land collider within 5 s sim; a body dropped into water emits one `splash`; 400 spawns leave `count() ≤ 300`; a NaN velocity body is removed in one step; a body placed outside WORLD_BOX is removed in one step; an island with glass spawns a body without glass voxels plus `shatter` events; `clear()` leaves zero bodies; traced impact: a heavy body dropped onto a fixture tower whose chunks went through `StaticColliders.applyChunks` makes `step()` return a sphere carve within 2 m of the tower's top surface, and the carve count stays within budget; a body dropped on a land/water edge lands on land on one side and sinks to -6 on the other; `applyChunks` with an emptied chunk removes its collider.
- [ ] Reset part: `clear()` removes all bodies and colliders it spawned, and `StaticColliders` rebuilds from the reset grid (Review Focus 3; end-to-end check in MB-07).

### Task 10: Effects, audio playback, HUD, start screen

**Identity:** fast_worker. **Depends:** T6. Does not wait for T11: a missing audio file is skipped with one `console.info`, never an error.

**Files:** Create `src/fx/particles.ts`, `src/audio/audio.ts`, `src/ui/start-screen.ts`, `src/ui/hud.ts`, `src/ui/styles.css`; tests `tests/ui/hud.test.ts`, `tests/audio/audio.test.ts`.

- [ ] Particles: dust/smoke (instanced, billboards), glass shards, splash plume; driven by Debris events and carves.
- [ ] Audio: `createAudio(listener: THREE.AudioListener): { play(name: SfxName, p?: Vec3, gain?: number): void; ambience(on: boolean): void }`, voice cap 24, distance falloff; AudioContext resumed on the "Click to play" gesture. `SfxName` = the 14 file names in T11.
- [ ] HUD: crosshair, current tool, charges placed, voxels destroyed, bill in S$ (`removed × MATERIALS[m].price`, formatted `S$1,234,000`). Start screen: title art (`public/img/title.webp` when present), controls list, "Click to play", reason line when pointer lock fails or is lost (Review Focus 4), OSM credit, disclaimer line from Global Constraints.
- [ ] Tests: bill formatting and accumulation; audio voice cap drops the quietest; start screen shows the reason text after a `pointerlockerror`.

### Task 11: Sound effects generation (paid: ElevenLabs)

**Identity:** operator. **Depends:** none. **Spend:** within the allocation in `.handoff/goal.md`.

**Files:** Create `scripts/gen-audio.mjs`, `scripts/audio-prompts.json`; outputs `public/audio/<name>.mp3` (new directory); evidence `.handoff/evidence/T11/` (`spend.jsonl`, `ffprobe` JSON per file).

- [ ] Names: `rocket_launch, explosion_near, explosion_far, charge_place, charge_detonate, crumble_small, crumble_large, steel_groan, glass_shatter, collapse_rumble, splash_small, splash_large, ambience_bay (loopable, 20 s), wind_high (loopable, 15 s)`.
- [ ] Script reads `ELEVENLABS_API_KEY` from `.env.local` only, calls the sound-generation endpoint once per name, never prints the key, logs each call to `spend.jsonl` before and after, skips names whose file exists.
- [ ] Verify: 14 files, each decodes (`ffprobe`), durations sensible; driver listens to a contact list and the user judges the sound.

### Task 12: Title art and social card (paid: image generation)

**Identity:** - (driver, via the `baoyu-image-gen` skill). **Depends:** T1 (edits `index.html`).

- [ ] Title art 16:9 (`public/img/title.webp`) and social card 1200×630 (`public/img/social.png`): voxel-style Marina Bay skyline at golden hour with debris and dust around the three towers; no logos, no "Marina Bay Sands" text. Add `og:image` meta in `index.html`.

### Task 16: Game wiring

**Identity:** fast_worker. **Depends:** T8, T9, T10.

**Files:** Modify `src/main.ts` (owner from here on); create `src/game/loop.ts` (fixed 1/60 sim step, render each rAF, frame-time ring buffer of 1,200 entries), `src/game/hook-wiring.ts` (composes T7's `createHook` with `toolsHookPart`, `debrisHookPart`, and its own `ready`, `readyAt`, `advance`, `reset`, `frameTimes`, `gridHash`, `stats` aggregation); test `tests/game/loop.test.ts`.

- [ ] Wires: SimClient chunk updates → ChunkMeshes + StaticColliders; tool carves and debris impact carves → SimClient; islands → Debris.spawn (tagged); Debris events → particles + audio; HUD from stats; R → `reset()` (bumps gen, clears debris, particles, audio voices, charges; awaits `reset-done`).
- [ ] `ready` resolves only when zone meshes and every backdrop tile are uploaded and pointer input is enabled; `readyAt` = `performance.now()` then.
- [ ] Tests: loop runs exactly N fixed steps for an `advance(N/60)`; frame-time buffer keeps the last 1,200 entries; `reset()` resolves after a fake `reset-done` and leaves zero bodies.

### Task 15a: Integration and tuning

**Identity:** - (driver). **Depends:** T16, T11, T12, T13.

- [ ] Integrate all rows and T13's gate on one feature commit. Tune strengths and thresholds until MB-04, MB-04b, MB-05 and MB-08/09 pass locally; check the look against the anti-goals (MBS, Supertrees, Flyer and Esplanade recognisable at a glance, screenshots saved). Any change to scenario text or expected values is a driver re-review with a new `.feature` hash. Pin the final commit as `<sha1>`.

### Task 13: E2E gate — write (specifier)

**Identity:** e2e_tester. **Depends:** T1 (hook types). Worktree off the commit after T1.

**Files:** `e2e/features/demolition.feature`, `e2e/demolition.spec.ts`, `playwright.config.ts` (headed Chrome, `channel: 'chrome'`, webServer `npm run preview` after build), `e2e/QA.md`.

- [ ] Scenarios (all through `window.__marina`; collapse correctness via `advance()`, timing only via real frames):
  - `MB-01` ready: `readyAt ≤ 15000`, `stats().zoneDrawCalls > 0`, `backdropTiles.loaded === backdropTiles.expected`, no console errors.
  - `MB-02` start screen shows "© OpenStreetMap contributors" and "Fan-made. Not affiliated with Marina Bay Sands."
  - `MB-03` rocket at a T1 leg: `stats().destroyed` increases and `gridHash()` changes.
  - `MB-04` ring of 8 charges on both legs of T1, detonate, `advance(20)`: `trackedTop('T1') < 60` and lower than before detonation; `deckVoxelsAbove('T1') === 0` (SkyPark separated).
  - `MB-04b` ring of 8 charges on one leg of T1 only, detonate, `advance(25)`: `trackedTop('T1') < 60` (topple, spec criterion 2).
  - `MB-05` T1's legs cut so it falls toward T2 (charges on the side FACING T2 first, like a felling notch; the tower tips toward the side that loses support): with no tool used on T2, `stats().impactCarves > 0` and `towerVoxels('T2')` decreased.
  - `MB-06` rocket at the Esplanade: `lastHit().backdrop === true`, `stats().explosions` increased, `gridHash()` unchanged, no console errors.
  - `MB-07` R mid-collapse: after `reset()`, `gridHash()` equals the initial hash and `stats().bodies === 0`; after a further `advance(2)` both still hold (no stale reply revived state).
  - `MB-08` real-time collapse window (detonate T1 ring, record `frameTimes()` for 10 s): p50 ≤ 33.3 ms, p95 ≤ 50 ms, max ≤ 250 ms.
  - `MB-09` idle window in the zone, 10 s: p50 ≤ 16.9 ms, p95 ≤ 20 ms.
- [ ] Runs on the user's M5 Pro in headed Chrome; timing scenarios record the machine and browser version in their output.

### Task 14: E2E gate — run (verifier)

**Identity:** e2e_tester. **Depends:** T13, T15a. Fresh submit pinned to `<sha1>` from T15a. Writes `.handoff/e2e/<jobId>/verdict.json` per the agent-handoff skill's `assets/verdict-schema.json`; the driver validates it with `validate-verdict.py --expect-scenarios-sha256 <hash of reviewed .feature files>`. Acceptance: PASS with `scenarios.ids` = MB-01..MB-09 (incl. MB-04b), none skipped, `tested_commit` = `<sha1>`.

### Task 15b: Deploy

**Identity:** - (driver). **Depends:** T14 PASS.

- [ ] Build writes `public/version.json` with the git commit; `vercel` preview deploy of `<sha1>` via CLI; record the deployment URL and commit in `.handoff/goal.md`.
- [ ] Check the preview as the user would open it: `version.json` matches `<sha1>`, every `public/audio/*.mp3` and `public/img/*` path returns 200, the game reaches ready. User reviews screenshots and sound; record the answer.
- [ ] Production deploy (`vercel --prod`) only after the user's OK.
