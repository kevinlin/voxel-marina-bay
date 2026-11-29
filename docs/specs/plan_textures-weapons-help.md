# Textures, weapons, controls help: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PBR texture arrays on every voxel face (landmark surfaces from current photos), a six-tool weapon belt, and a controls panel, without breaking the existing acceptance gate.

**Architecture:** Material id rides in the 4th byte of the vertex colour; one voxel shader samples two texture arrays (layer = material id) with planar coordinates from a pattern position that stays glued to debris. New tools are carve-shape generators on the existing `Tools` → `carve` path. Belt and controls lists live in one place that HUD, start screen and help panel read.

**Tech Stack:** TypeScript, three.js 0.187 (`DataArrayTexture`, `PMREMGenerator`), Rapier, Vitest, Playwright; build-time `sharp`; `baoyu-image-gen --provider codex-cli`; ElevenLabs via `scripts/gen-audio.mjs`.

**Spec:** [design_textures-weapons-help.md](design_textures-weapons-help.md) (parent: [design_voxel-marina-bay.md](design_voxel-marina-bay.md)). Revised after spec review rounds 1 and 2 (2026-11-29).

## Global Constraints

- Frontend tasks load the `threejs-webgl` and `modern-web-guidance` skills before writing code.
- Perf: 60 fps idle in the zone, at least 30 fps during a full tower collapse, playable within 15 s of load. MB-01, MB-08, MB-09 keep their thresholds and run with textures bound.
- Meshing and collapse checks stay in workers. No SharedArrayBuffer.
- `.env.local` is read only by `scripts/`. Never imported by client code, never committed.
- Image generation: `--provider codex-cli` only. OpenAI API fallback capped at US$10. ElevenLabs capped at 20 calls for this plan, spent only by the driver from the main checkout (it holds `.env.local`), one ledger and lock: `.handoff/evidence/T7/`.
- Vertex attributes keep 4-byte strides (see `src/render/chunks.ts` header).
- `window.__marina` (`MarinaTestHook` in `src/types.ts`) stays in sync with behaviour that tests check. The hook contract below is frozen in commit C0 before any worker starts.
- Start screen keeps "© OpenStreetMap contributors" and "Fan-made. Not affiliated with Marina Bay Sands." (MB-02).
- Reference photos never ship and are not committed (`data/texture-refs/` gitignored). Only generated outputs under `public/tex/` ship.

## Frozen contracts

### C0: hook and tool types (driver commit before wave 1)

In `src/types.ts`:

```ts
export type ToolId = 'rocket' | 'charge' | 'satchel' | 'airstrike' | 'cannon' | 'meteor';
export interface TextureStatus {
  state: 'off' | 'loading' | 'bound' | 'failed';
  layers: number;          // layers in each bound array (0 until bound)
  boundMaterials: number;  // voxel materials (zone, backdrop, debris) using the arrays
  framesSinceBound: number;
  gpuTextures: number;     // renderer.info.memory.textures, for leak checks across R
}
// added to MarinaTestHook:
useTool(tool: ToolId, from: Vec3, dir: Vec3): void; // same path as a left click with that tool selected
tool(): ToolId;                                       // the player's current selection
voxelAt(p: Vec3): number;                             // material id in the mirror grid at world point p (0 = air)
textures(): TextureStatus;
```

`src/game/hook.ts` METHODS gains `useTool`, `tool`, `voxelAt`, `textures` (unprovided methods throw `not wired`, as today).

### Texture data

- Files: `public/tex/voxel/albedo-XX.webp`, `public/tex/voxel/normal-XX.webp` (XX = material id, two digits), 1024 x 1024, alpha always 255. Manifest `public/tex/voxel-textures.json` = `{ "size": 1024, "layers": [MATERIALS[i].name ...] }`.
- All texture data is linear data: `colorSpace = NoColorSpace`, decoded with `createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })` then `OffscreenCanvas` `getImageData`, in a worker.
- Albedo RGB byte b → detail factor `b / 128` per channel (neutral layer: 128,128,128). Final albedo = vertex colour (linear) × factor.
- Normal R,G → tangent-space XY as `b / 255 * 2 - 1` (OpenGL convention, +v = image up), Z reconstructed. Normal B → roughness factor `b / 128` (neutral 128). Final roughness = `clamp(MATERIALS[id].roughness * factor, 0.04, 1)`; metalness = `MATERIALS[id].metalness`.
- Orientation. Decoded rows are uploaded top row first with `flipY = false`, so texture t = 0 is the image's top row. Each face has an image-right axis T and image-up axis B with `T × B = N` (image upright, never mirrored, seen from outside):

  | Face | T | B |
  |---|---|---|
  | +x | -z | +y |
  | -x | +z | +y |
  | +z | +x | +y |
  | -z | -x | +y |
  | +y | +x | -z |
  | -y | -x | -z |

  Sample at `s = dot(P, T) / tile`, `t = -dot(P, B) / tile` (P = pattern position), `RepeatWrapping`, mipmaps, anisotropy ≤ 8. Perturbed normal = `normalize(T * n.x + B * n.y + N * n.z)` with n from the map (OpenGL green = image up). For debris, T, B, N are the body-local face axes rotated with the body (the `normal` attribute is body-local).
- Pattern position: object-space `position` for zone chunks and backdrop tiles (identity transform = world). Debris keeps body-local geometry and adds a `texPos` vec3 attribute = the voxel's original world position; fracture pieces carry their parent's `texPos` origin. The debris material is its own instance with a `VOXEL_TEXPOS` define, registered with CSM like the others.
- Fallback (`setVoxelTextures(material, null)`, before load, on failure, `?tex=off`): factor 1, flat normal, roughness 0.88, metalness 0, `scene.environment` unset: identical to today. The PMREM environment is set in the same step that binds the arrays.
- `?tex=flat` binds in-memory neutral arrays through the real upload path. `?neutral=1` (debug, contract check only) also forces roughness 0.88, metalness 0 and no environment, so `?tex=flat&neutral=1` must render like `?tex=off`. `?tex=probe` binds an in-memory asymmetric layer for every material (an arrow pointing image-up with a notch on image-right in albedo, a matching ramp in the normal map) for the orientation check.
- Default mode: `import.meta.env.VITE_TEX_MODE ?? 'on'`; the URL parameter overrides it. Worker smoke runs build with `VITE_TEX_MODE=flat`; only T9b checks the real assets.
- `textures().state === 'bound'` means both arrays are uploaded to the GPU (`renderer.initTexture` done for both) and at least one voxel mesh has been drawn with them since (counted from an `onAfterRender`); `framesSinceBound` counts rendered frames after that first textured draw.

### Tool semantics (T6)

| Tool | Carve batches | Cause | When |
|---|---|---|---|
| Rocket | 1 sphere r 2.5 | `rocket` | on impact (unchanged) |
| Cutting charge | all charges, 1 batch of slots | `charge` | on G (unchanged) |
| Satchel | 1 sphere r 6 | `rocket` | fuse 3.5 s after landing, or on G |
| Air strike | 3 batches, 1 sphere r 8 each | `rocket` | first bomb hits 2 s after the mark, then every 0.4 s |
| Cannon | 1 batch: spheres r 1.2 every 1 m along the ray until the penetration budget is spent | `charge` | at fire (hitscan) |
| Meteor | 1 batch: sphere r 12 + bore spheres r 3 down 20 m | `rocket` | 3 s after the mark |

- G with charges and satchels live: one `charge` batch (charges), then one `rocket` batch (satchels).
- Timed tools advance only in `Game.step` (sim time), exactly like rockets in flight today: they keep running while the menu is open, `advance(seconds)` is deterministic, R clears all pending.
- `ToolsOptions.onToolEvent?(e: ToolEvent)`, `ToolEvent = { kind: 'throw' | 'mark' | 'release' | 'fire'; tool: ToolId; p: Vec3 }`. `release` fires per air-strike bomb at release (0.4 s before its hit) and for the meteor at the mark. SFX hang off these events and `onExplosion`.

## Review Focus

1. **Textures in flight, 404, or `?tex=off`:** the game is playable and pixel-identical to today. → T4 contract checks (`?tex=off` vs the C0 build; `?tex=flat&neutral=1` vs `?tex=off`) and the MB-13 404 run.
2. **Debris carries its pattern, the right way up:** a piece that breaks off, rotates and fractures keeps the same texture on the same voxels, its world-space geometry is unchanged, and no face shows a mirrored or upside-down texture. → T4 tests on `texPos` and `faceFrame`, `?tex=probe` screenshots.
3. **R repeated:** no GPU texture growth, textures stay bound. → MB-13 (`gpuTextures` stable over 3 resets), MB-07 unchanged.
4. **New tools during pause, reset and range miss:** R clears pending timed blasts; a mark on the sky does nothing; G with only satchels fires them. → T6 tests.
5. **Controls list vs bindings:** every key `Player` handles appears in `CONTROLS` (arrows, C / left Ctrl included). → T8 test that walks the bindings.

---

## Waves and routing

| Wave | Tasks | Notes |
|---|---|---|
| 0 | C0 (driver), T1 (driver, done) | Contract commit on `v2-look-weapons`; base for every worktree. |
| 1 | T3, T6, T9a | Worktrees off C0. |
| 2 | T2a (after T3), T4 (after T3), T7 (after T6), T8 (after T6) | T4 does not need T2 assets: `?tex=flat` covers its checks. T7 writes and tests the script; the driver spends (T7b). |
| 3 | T2b, T7b (driver), T5 (driver + user), T9b | T9b on the pinned integrated commit. |

Routing: T3, T6, T7, T8, T2a → `fast_worker`; T4 → `deep_reasoner`; T9a, T9b → `e2e_tester`; C0, T1, T2b, T5, T7b → driver.

---

### Task 1: Reference photos and texture sources (driver) — done

`docs/research/texture-sources.md`; photos in `data/texture-refs/<surface>/` (gitignored).

### Task 2a: Texture build pipeline

**Files:**
- Create: `scripts/texture-sources.json` (ambientCG ids from `docs/research/texture-sources.md`, per-material normal strength), `scripts/fetch-pbr.mjs`, `scripts/gen-textures.mjs`, `scripts/build-textures.ts`, `scripts/texture-math.ts`
- Create (committed outputs): `public/tex/voxel/*.webp`, `public/tex/voxel-textures.json`
- Modify: `package.json` + `package-lock.json` (devDependency `sharp`; scripts `fetch-pbr`, `gen-textures`, `build-textures`), `CLAUDE.md` (commands)
- Test: `tests/scripts/texture-math.test.ts`

**Interfaces:**
- Consumes: T3's `MATERIALS` (names, `roughness`); the frozen texture data contract.
- Produces: `normalFromHeight(h: Float32Array, w: number, hgt: number, strength: number): Float32Array` (xy per texel, wraps), `normaliseMean(rgb: Float32Array): Float32Array` (mean 1.0 per channel), `makeTileable(rgb: Float32Array, w: number, h: number, blend: number): Float32Array`, `encodeDetail(f: number): number` (= `clamp(round(f*128),0,255)`).
- Materials with no source yet (landmark swatches before T2b, Air) get neutral layers.

- [ ] **Step 1: Failing tests:** periodic height `sin(2πx/w)` gives normal x of opposite sign at x = 0 and x = w/2 and zero at the peaks, including across the wrap; flat height → (0,0); `normaliseMean` mean 1.0 ± 0.002; `makeTileable` left/right columns differ < 2/255; `encodeDetail(1) === 128`.
- [ ] **Step 2:** `npx vitest run tests/scripts/texture-math.test.ts` → FAIL.
- [ ] **Step 3:** Implement; → PASS.
- [ ] **Step 4:** `fetch-pbr.mjs` (1K-JPG zips from ambientCG into `data/tex-src/pbr/<id>/`, skip existing). `gen-textures.mjs`: for each landmark surface, run `baoyu-image-gen --provider codex-cli --ref <data/texture-refs/<surface>/*.jpg>` with the surface description from the research doc, output `data/tex-src/gen/<surface>.png` (skip existing). Do not run gen-textures in this task (T2b runs it).
- [ ] **Step 5:** `build-textures.ts` (tsx + sharp): per material id, build albedo detail and normal+roughness layers per the contract (scanned sets: Color → normalised detail, NormalGL → RG, Roughness → factor relative to its own mean; generated swatches: tileable pass, normal from luminance, roughness factor neutral), write WebP (albedo q90, normal lossless) and the manifest.
- [ ] **Step 6:** `npm run fetch-pbr && npm run build-textures`; check 38 files + manifest exist, manifest layers equal `MATERIALS.map(m => m.name)`, `du -sh public/tex/voxel` ≤ 15 MB. `npm test && npm run typecheck` pass.

### Task 2b: Landmark swatches (driver)

- [ ] Run `npm run gen-textures`; open every swatch; regenerate any with baked shadows, perspective, visible seams or wrong scale; `npm run build-textures`; re-check the 15 MB budget.

### Task 3: Landmark material ids and PBR table fields

**Files:**
- Modify: `src/voxel/materials.ts`, `src/landmarks/mbs.ts`, `src/landmarks/artscience.ts`, `src/landmarks/esplanade.ts`, `src/landmarks/helix.ts`, `src/landmarks/supertrees.ts`, `src/sim/debris.ts:397`, `src/game/hook-wiring.ts:217`, tests in `tests/landmarks/`
- Test: `tests/voxel/materials.test.ts` (new)

**Interfaces:**
- Produces: `M.MbsGlass = 13, M.SkyPark = 14, M.ArtSkin = 15, M.EspFin = 16, M.HelixSteel = 17, M.Supertree = 18`. `MaterialDef` gains `tile: number` (m), `roughness: number`, `metalness: number` on every entry.
- Each new entry copies `rgb, strength, rocketResist, shatters, density, price` from the material it replaces: MbsGlass ← Glass (tower facade glass only), SkyPark ← White (SkyPark underside and outer skin, not the Steel ribs/keel), ArtSkin ← White, EspFin ← Stone (the sunshades, not the glass shell), HelixSteel ← Steel, Supertree ← Foliage (the vertical-garden skin). Gameplay is unchanged; only ids differ.
- Glass checks become `MATERIALS[m].shatters` (debris island glass flag; reply glass count sums all shattering ids).

- [ ] **Step 1: Failing tests:** ids 13–18 with those names; every entry has finite `tile > 0`, `roughness` and `metalness` in [0,1]; each new entry's gameplay fields equal its source's. Existing landmark geometry assertions count the replacement id at the same thresholds (e.g. the Esplanade sunshade test counts `M.EspFin` where it counted `M.Stone`); MBS tower facade has `M.MbsGlass` and no `M.Glass`.
- [ ] **Step 2:** `npx vitest run tests/voxel tests/landmarks` → FAIL.
- [ ] **Step 3:** Implement. → PASS. `npm test && npm run typecheck` → PASS (collapse and tower-fall tests unchanged).

### Task 4: Material id to GPU, textured shader, glued debris pattern

**Files:**
- Modify: `src/voxel/mesher.ts` (colours RGBA, A = id), `src/render/chunks.ts` (copy A), `src/world/backdrop.ts` (`mergeMeshes` stride 4), `src/world/backdrop.worker.ts`, `src/sim/debris-mesh.ts` + `src/sim/debris.ts` (`texPos` attribute, origin through fracture), `src/render/voxel-material.ts`, `src/render/scene.ts` (PMREM env on bind), `src/main.ts`, `src/types.ts` (MeshBuffers doc), hook part for `textures()`
- Create: `src/render/voxel-textures.ts`, `src/render/texture-decode.worker.ts`
- Test: `tests/voxel/mesher.test.ts`, `tests/render/chunks.test.ts`, `tests/world/*` (backdrop merge), `tests/sim/debris.test.ts`, `tests/render/voxel-textures.test.ts` (new)

**Interfaces:**
- Consumes: C0 `TextureStatus`; T3 `MaterialDef.tile/roughness/metalness`; the texture data contract.
- Produces: `loadVoxelTextures(base: string, mode: 'on' | 'flat' | 'probe'): Promise<VoxelTextures>`; `faceFrame(axis: 0 | 1 | 2, sign: 1 | -1): { t: Vec3; b: Vec3 }` (the orientation table, also mirrored in GLSL); `interface VoxelTextures { albedo: DataArrayTexture; normal: DataArrayTexture; layers: string[]; dispose(): void }`; `setVoxelTextures(material: MeshStandardMaterial, tex: VoxelTextures | null): void`; `createVoxelMaterial(voxelSize: number, opts?: { texPos?: boolean })`. Hook `textures()` per C0. Load failure logs one `console.warn` (not error) and sets `state: 'failed'`.

- [ ] **Step 1: Failing tests:** `faceFrame` matches the orientation table and `cross(t, b)` equals the face normal for all six faces; mesher colours have stride 4 and `colors[4k+3]` = material id on a two-material fixture; chunks repack keeps A; backdrop `mergeMeshes` keeps A; an island spawned at a known grid offset, then rotated: world-space vertex positions unchanged vs today and `texPos` equals source voxel world positions; its fracture pieces satisfy the same; manifest layers equal `MATERIALS.map(m => m.name)` (skip if T2 manifest absent); `setVoxelTextures(m, null)` leaves roughness 0.88, metalness 0, no env.
- [ ] **Step 2:** Run those files → FAIL.
- [ ] **Step 3:** Implement buffers, backdrop, debris. → PASS.
- [ ] **Step 4:** Implement decode worker, loader (`?tex=off|flat`, default on), shader per contract (existing per-voxel noise and edge darkening use the pattern position and are halved where a non-neutral layer is bound), PMREM env on bind, `textures()` hook. Textures load in parallel and never delay `ready`.
- [ ] **Step 5:** Contract checks in headed Chrome at the postcard view (`?cam=` from `.handoff/look.mjs`), each a mean absolute pixel difference ≤ 2/255: (a) `?tex=off` on this branch vs the same view on C0 (`864bf1d`); (b) `?tex=flat&neutral=1` vs `?tex=off`. Then `?tex=probe` screenshots of a +x, -x, +z, -z and top face of one building and of a rotated debris piece (fire a rocket via the hook, `advance(2)`). Save screenshots and numbers to `.handoff/evidence/T4/`; the driver reviews the probe shots.
- [ ] **Step 6:** `npm test && npm run typecheck`; `VITE_TEX_MODE=flat npx playwright test --grep "@MB-01|@MB-07|@MB-09"` → PASS.

### Task 5: Visual tuning and user review (driver)

- [ ] Before = C0 commit, after = integrated commit. Look views postcard, cbd, esplanade, flyer, gardens; after shots wait for `textures().state === 'bound'` and 60 frames; outputs `.handoff/look-v2/{before,after}-<view>.png`, kept.
- [ ] Tune `tile`, `roughness`, `metalness`, rgb, normal strength; regenerate bad swatches.
- [ ] User sees before/after pairs plus one close-up per landmark and one debris pile; user OK before T9b pins its commit.

### Task 6: Tool belt and four new tools

**Files:**
- Create: `src/game/belt.ts`
- Modify: `src/game/tools.ts`, `src/game/player.ts`, `src/game/hook-wiring.ts`, `src/ui/hud.ts` + `src/ui/styles.css`, `src/main.ts` (hook part for `useTool`, `tool`, `voxelAt`)
- Test: `tests/game/tools.test.ts`, `tests/game/belt.test.ts` (new), `tests/ui/hud.test.ts`

**Interfaces:**
- Consumes: C0 `ToolId`; the tool semantics table.
- Produces: `belt.ts`: `BELT: { id: ToolId; key: string; name: string; hint: string }[]` (keys '1'..'6'; names Rocket, Cutting charge, Satchel, Air strike, Cannon, Meteor), `stepTool(current: ToolId, delta: 1 | -1): ToolId` (wraps). `player.ts` and `hud.ts` use `ToolId` from types (remove local copies). `tools.ts`: constants `SATCHEL`, `AIRSTRIKE`, `CANNON` (`budget` spent as `MATERIALS[m].strength` per solid voxel crossed; start at 600), `METEOR` with the table's numbers; `use(tool: ToolId, from: Vec3, dir: Vec3): boolean`; pure `cannonPath(grid: SparseGrid, from: Vec3, dir: Vec3, budget: number): CarveShape[]`; `ToolEvent` + `onToolEvent`; `ExplosionEvent.kind: ToolId`. `Game.use(tool: ToolId, ...)`.
- Player: Digit1–6 select, wheel steps (one step per 50 px of delta), KeyQ swaps to the last tool, G detonates. HUD: `setTool(tool: ToolId)` marks the belt slot and shows the hint for 6 s.

- [ ] **Step 1: Failing tests:** `stepTool('meteor', 1) === 'rocket'`; `cannonPath` through a 3 m concrete wall then air ends with a shape past the far face; through a 30 m steel block stops inside it; satchel on a floor fixture carves one `rocket` sphere r 6 after 3.5 s of updates; G before the fuse fires it at once, and with a charge also live gives a `charge` batch then a `rocket` batch; air strike: 3 `rocket` batches, centres 15 m apart along the horizontal direction away from the player, hits at 2.0, 2.4, 2.8 s, a `release` event 0.4 s before each; meteor: one batch at 3 s with r 12 at the mark plus bore spheres below; mark on sky returns false; R clears pending timed blasts (no carve in the next 10 s of updates); HUD marks the active slot and shows the hint.
- [ ] **Step 2:** `npx vitest run tests/game tests/ui` → FAIL.
- [ ] **Step 3:** Implement (simple primitive meshes for satchel, bombs, meteor, like the rocket). → PASS. `npm test && npm run typecheck` → PASS.
- [ ] **Step 4:** Browser smoke via the hook: `useTool` each new tool at T1, `advance(5)`, `stats().destroyed` rises each time.

### Task 7: Sounds for the new tools (script by worker, spend by driver)

**Files:**
- Modify: `scripts/gen-audio.mjs` (prompt count from the JSON, not 14; `--only a,b`; `--ledger <path>` with the lock file beside the ledger, not in the worktree; `--max-calls <n>` checked against the ledger under the lock before every request, retries included; never overwrite an existing audio file), `scripts/audio-prompts.json`, `src/audio/audio.ts` (`SFX_NAMES`), `src/game/hook-wiring.ts`
- Create: `public/audio/{satchel_throw,airstrike_whistle,cannon_fire,meteor_incoming,meteor_impact}.mp3`
- Test: `tests/scripts/gen-audio.test.ts` (fake caller), `tests/audio/audio.test.ts`

**Interfaces:**
- Consumes: T6 `ToolEvent` (`throw` → satchel_throw, `release` → airstrike_whistle / meteor_incoming, `fire` → cannon_fire) and `onExplosion` (meteor → meteor_impact plus the usual explosion).

- [ ] **Step 1: Failing tests:** with a fake caller, `--only` generates only named sounds, skips existing files, stops before the request that would exceed `--max-calls` (counting retries), records each attempt's outcome, and two concurrent runs sharing one ledger with one call left spend it once; every name in `SFX_NAMES` has a file (until T7b, the five new names are listed as pending in the test and the check is skipped for them only).
- [ ] **Step 2:** Implement script changes; → PASS.
- [ ] **Step 3:** Wire playback (a missing file logs once and plays nothing); `npm test && npm run typecheck` → PASS. No paid calls in this task.

### Task 7b: Generate the sounds (driver, paid)

- [ ] After T7 is integrated, from the main checkout: `npm run gen-audio -- --only satchel_throw,airstrike_whistle,cannon_fire,meteor_incoming,meteor_impact --ledger .handoff/evidence/T7/spend.jsonl --max-calls 20`; un-skip the five names in the audio test; user listens.

### Task 8: Controls help panel

**Files:**
- Create: `src/ui/controls.ts`
- Modify: `src/ui/start-screen.ts` (import `CONTROLS`), `src/ui/styles.css`, `src/main.ts`
- Test: `tests/ui/controls.test.ts` (new), `tests/ui/start-screen.test.ts`

**Interfaces:**
- Consumes: T6 `BELT`.
- Produces: `CONTROLS: [keys: string, action: string][]` covering every binding in `Player.key` (W A S D / arrows, Space, C / left Ctrl, Shift, F, 1–6 from `BELT`, mouse wheel, Q, left click, G "Detonate charges and satchels", R, H "Show/hide controls", Esc). `createControlsPanel(opts: { doc?: Document; parent?: HTMLElement; storage?: Pick<Storage,'getItem'|'setItem'> | null }): { element: HTMLDetailsElement; readonly open: boolean; toggle(): void; dispose(): void }`. Storage key `marina.controls.open`, default open.
- H (no modifiers, no repeat) toggles, handled by the panel's own `keydown` listener. Pointer lock makes the panel unclickable in play and the start dialog is modal, so H is the interaction; the start dialog keeps showing the full `CONTROLS` list.

- [ ] **Step 1: Failing tests:** panel lists every `CONTROLS` row; H toggles; state persists to storage and is read back; throwing storage still gives a working panel (open); every `e.code` handled in `Player.key` maps to a `CONTROLS` row (walk a list of codes); start screen lists the same rows.
- [ ] **Step 2:** → FAIL. **Step 3:** Implement (`<details>`/`<summary>` "H · Controls", HUD corner opposite the stats panel, clear of the crosshair). → PASS. `npm test && npm run typecheck`.

### Task 9a: Acceptance gate (write)

**Files:** `e2e/features/demolition.feature`, `e2e/demolition.spec.ts`, `e2e/QA.md`, `playwright.config.ts` (output dir from an env var so runs do not overwrite each other)

**Interfaces:** C0 hook only. Cut from C0, so it typechecks against the frozen interface.

- [ ] New scenarios, IDs matching across the three files:
  - `@MB-10` Each of satchel, air strike, cannon, meteor, used through `useTool` at T1 after a fresh `reset()`, destroys voxels and raises the bill (per tool).
  - `@MB-11` Cannon through a T1 leg at ring height (`legRing`), where one bore cannot fail the leg: find the first and last solid cells along the shot line with `voxelAt` before firing; after the carve reply both read 0, `stats().bodies` did not increase and `towerVoxels('T1')` dropped by less than 2,000 (so the removal is the bore, not a collapse).
  - `@MB-12` H toggles the controls panel during play (pointer lock not required); the state survives a reload; the panel lists arrow keys and C.
  - `@MB-13` `textures().state === 'bound'` within 15 s of navigation start, `boundMaterials === 3`, no console errors; on that page three `reset()`s each leave `state === 'bound'` and `gpuTextures` unchanged; on a second page with `/tex/` routed to 404 the game still reaches ready, `state === 'failed'`, and a rocket still destroys voxels.
  - `@MB-14` Real number keys and Q select tools (3 → satchel, 4 → airstrike, Q → satchel, 6 → meteor). Wheel stepping and a real click under pointer lock are a manual check in T5 (user decision 2026-11-29: a runner-launched Chrome on macOS does not reliably get the OS focus pointer lock needs; System Events focusing was tried and is blocked).
  - MB-08 and MB-09: before the timing window, wait for `textures().state === 'bound'` and `framesSinceBound >= 60`. Thresholds unchanged.

### Task 9b: Acceptance gate (run)

- [ ] On a clean checkout of the pinned `<sha1>`: `npm ci && npm run build`, served `version.json` commit equals `<sha1>`.
- [ ] Full gate (incl. `@timing`) to its own output dir; then `--repeat-each 3 --grep "@MB-1[0-4]"` to a second output dir.
- [ ] `npm run typecheck && npm test` on `<sha1>`.
- [ ] Verdict: raw Playwright JSON of the full gate lists exactly MB-01..MB-09, MB-04b, MB-10..MB-14 (15 IDs), zero skipped, zero flaky, every one passed; the repeat run shows all 15 executions passed; `validate-verdict.py` PASS with the reviewed scenarios hash. The driver records its review of the executable assertions (not only the Gherkin) before pinning.
