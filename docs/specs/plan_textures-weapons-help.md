# Textures, weapons, controls help: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PBR texture arrays on every voxel face (landmark surfaces from current photos), a six-tool weapon belt, and a collapsible controls panel, without breaking the existing acceptance gate.

**Architecture:** Material id rides in the 4th byte of the vertex colour; one shared voxel shader samples albedo/roughness and normal texture arrays (layer = material id) in object-space planar coordinates, so detail sticks to debris. New tools are carve-shape generators on the existing `Tools` → `carve` path. Belt and controls lists live in one module that HUD, start screen and help panel read.

**Tech Stack:** TypeScript, three.js 0.187 (`DataArrayTexture`, `PMREMGenerator`), Rapier, Vitest, Playwright; build-time `sharp`; `baoyu-image-gen --provider codex-cli`; ElevenLabs via `scripts/gen-audio.mjs`.

**Spec:** [design_textures-weapons-help.md](design_textures-weapons-help.md) (parent: [design_voxel-marina-bay.md](design_voxel-marina-bay.md)).

## Global Constraints

- Frontend tasks load the `threejs-webgl` and `modern-web-guidance` skills before writing code.
- Perf: 60 fps idle in the zone, at least 30 fps during a full tower collapse, playable within 15 s of load (MB-01, MB-08, MB-09 stay green).
- Meshing and collapse checks stay in workers. No SharedArrayBuffer.
- `.env.local` is read only by `scripts/`. Never imported by client code, never committed.
- Image generation: `--provider codex-cli` only. OpenAI API fallback capped at US$10. ElevenLabs capped at 20 generations for this plan (ledger: `.handoff/evidence/spend.jsonl`).
- Vertex attributes keep 4-byte strides (see `src/render/chunks.ts` header).
- `window.__marina` (`MarinaTestHook` in `src/types.ts`) stays in sync with behaviour that tests check.
- Start screen keeps "© OpenStreetMap contributors" and "Fan-made. Not affiliated with Marina Bay Sands." (MB-02).
- Reference photos never ship and are not committed (`data/texture-refs/` gitignored). Only generated outputs under `public/tex/` ship.

## Review Focus

1. **Textures before load / load failure:** the game is playable and looks like today while the texture files are in flight, and if they 404. → T4 test `renders with detail = 1 when textures are absent`.
2. **Debris carries its pattern:** a piece that breaks off and rotates keeps the same texture on the same voxels. → T4 test `island mesh object-space positions equal source voxel world positions`.
3. **Fracture and rebuild (R):** pieces from `meshFracture` and a reset world still show textures; no leaked GPU textures after R. → T4 test on fracture output offset; T9 MB-07 still passes.
4. **New tools during pause, reset and range miss:** satchels, bombs and meteors in flight are cleared by R; a mark pointed at the sky does nothing; G with only satchels live still fires them. → T6 tests `reset clears pending timed blasts`, `mark on sky returns false`, `detonate fires satchels`.
5. **H key while typing nowhere / pointer unlocked:** H toggles the panel both in play and with the menu up; it never fires a tool or blocks Esc. → T8 tests.

---

## Waves and routing

| Wave | Tasks | Notes |
|---|---|---|
| 1 | T1 (driver), T3, T6 | Independent files except `hook-wiring.ts` (different functions). |
| 2 | T2 (after T1, T3), T4 (after T3), T7 (after T6), T8 (after T6) | T4 develops against T2's manifest format with placeholder layers until T2 lands. |
| 3 | T5 (driver + user), T9 | T9 runs on the integrated commit. |

Routing proposal: T3, T6, T7, T8 → `fast_worker`; T4 → `deep_reasoner` (shader + debris frame, cross-cutting); T2 → `fast_worker`; T1, T5 → driver (web research, image review, user screenshots); T9 → `e2e_tester`.

---

### Task 1: Reference photos and texture sources (driver)

**Files:**
- Create: `docs/research/texture-sources.md`
- Modify: `.gitignore` (add `data/texture-refs/`, `data/tex-src/`)

**Interfaces:**
- Produces: `data/texture-refs/<surface>/*.jpg` (local only) for surfaces `mbs-glass`, `mbs-skypark`, `artscience-skin`, `esplanade-fin`, `helix-steel`, `supertree`, `cbd-glass`; `docs/research/texture-sources.md` with one row per photo (URL, date taken, what it shows) and one row per chosen CC0 set (site, asset id, URL) for `concrete, steel, frame, stone, white, paving, roof, foliage, trunk, soil, anchor`.

- [ ] **Step 1:** Web-search recent (2024–2026) close-up and mid-range photos of each landmark surface; prefer Wikimedia Commons originals for dates. At least 2 per surface.
- [ ] **Step 2:** Pick one CC0 scanned PBR set per generic material from ambientCG or Poly Haven (needs Color, NormalGL, Roughness at ≥1K).
- [ ] **Step 3:** Write the doc; check every surface and generic material has a row.
- [ ] **Step 4:** Commit `docs/research/texture-sources.md` and `.gitignore`.

### Task 2: Texture build pipeline

**Files:**
- Create: `scripts/texture-sources.json`, `scripts/fetch-pbr.mjs`, `scripts/gen-textures.mjs`, `scripts/build-textures.ts`, `scripts/texture-math.ts`
- Create (outputs, committed): `public/tex/voxel/albedo-<i>.webp`, `public/tex/voxel/normal-<i>.webp` (i = material id, two digits), `public/tex/voxel-textures.json`
- Modify: `package.json` (scripts `fetch-pbr`, `gen-textures`, `build-textures`; devDependency `sharp`), `CLAUDE.md` (commands section)
- Test: `tests/scripts/texture-math.test.ts`

**Interfaces:**
- Consumes: T1's asset ids and photo folders; T3's `MATERIALS` order and names.
- Produces: `voxel-textures.json` = `{ size: 1024, layers: string[] }` where `layers[i] === MATERIALS[i].name` for every i. Albedo array RGBA: RGB = albedo normalised to mean 0.5 per channel (shader multiplies by 2), A = roughness. Normal array RGBA: RG = tangent-space normal XY (OpenGL convention), B = 0.5, A = 1. Air and untextured ids get flat layers (RGB 0.5, A = table roughness; normal 0.5,0.5).
- `texture-math.ts`: `normalFromHeight(lum: Float32Array, w: number, h: number, strength: number): Float32Array` (xy per texel, wraps at edges), `normaliseMean(rgb: Float32Array): Float32Array`, `makeTileable(rgb: Float32Array, w: number, h: number, blend: number): Float32Array`.

- [ ] **Step 1: Write failing tests** in `tests/scripts/texture-math.test.ts`: flat height → normals all (0,0); a ramp of slope +1 in x gives negative x normal everywhere including the wrapped edge; `normaliseMean` output mean is 0.5 ± 0.002 per channel; `makeTileable` output's left and right columns differ by < 2/255.
- [ ] **Step 2:** `npx vitest run tests/scripts/texture-math.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement `scripts/texture-math.ts`. Run → PASS.
- [ ] **Step 4:** `fetch-pbr.mjs` downloads the CC0 sets from `texture-sources.json` into `data/tex-src/pbr/` (skip existing files). `gen-textures.mjs` calls `baoyu-image-gen --provider codex-cli --ref <photos>` per landmark surface with a prompt for a seamless, orthographic, evenly lit 1024² surface swatch, into `data/tex-src/gen/` (skip existing). Each generated swatch is looked at before use; regenerate bad ones (driver reviews in T5 too).
- [ ] **Step 5:** `build-textures.ts` (tsx + sharp): per material id, load source maps (or derive normal from luminance and roughness from table for generated swatches), resize to 1024, tileable pass for generated ones, normalise, pack, write each layer as WebP (albedo quality 88 with alpha; normal lossless) to `public/tex/voxel/`, and write `voxel-textures.json`.
- [ ] **Step 6:** Run `npm run build-textures`; check `du -sh public/tex/voxel` is ≤ 15 MB and every layer file exists; `voxel-textures.json` layers equal MATERIALS names (one-line node check).
- [ ] **Step 7:** Commit scripts, tests, outputs, package.json, CLAUDE.md.

### Task 3: Landmark material ids and PBR table fields

**Files:**
- Modify: `src/voxel/materials.ts`, `src/landmarks/mbs.ts`, `src/landmarks/artscience.ts`, `src/landmarks/esplanade.ts`, `src/landmarks/helix.ts`, `src/landmarks/supertrees.ts`, `src/sim/debris.ts:397`, `src/game/hook-wiring.ts:217`
- Test: `tests/voxel/materials.test.ts` (new), existing `tests/landmarks/*.test.ts`

**Interfaces:**
- Produces: `M.MbsGlass = 13, M.SkyPark = 14, M.ArtSkin = 15, M.EspFin = 16, M.HelixSteel = 17, M.Supertree = 18`. `MaterialDef` gains `tile: number` (metres per texture repeat), `roughness: number`, `metalness: number`. Each new entry copies `strength, rocketResist, shatters, density, price` from Glass, Steel, White, Steel, Steel, Foliage respectively; rgb from the photos' average tone.
- Glass checks become `MATERIALS[m].shatters` (debris island "glass" flag; reply glass count = sum over shattering ids).

- [ ] **Step 1: Failing tests** in `tests/voxel/materials.test.ts`: ids 13–18 exist with the names above; every entry has finite `tile > 0`, `roughness` and `metalness` in [0,1]; MbsGlass has `shatters === true` and the same strength as Glass. In the landmark tests: MBS tower facade voxels include `M.MbsGlass` and no `M.Glass`; ArtScience uses `M.ArtSkin`; Esplanade `M.EspFin`; Helix `M.HelixSteel`; Supertrees `M.Supertree`.
- [ ] **Step 2:** `npx vitest run tests/voxel tests/landmarks` → FAIL.
- [ ] **Step 3:** Implement table + generator switches + shatters checks.
- [ ] **Step 4:** `npm test && npm run typecheck` → PASS (collapse and tower-fall tests unchanged).
- [ ] **Step 5:** Commit.

### Task 4: Material id to GPU, textured voxel shader, glued debris patterns

**Files:**
- Modify: `src/voxel/mesher.ts` (colour stride 4, A = material id), `src/render/chunks.ts` (copy A instead of 255), `src/world/backdrop.worker.ts` and wherever backdrop tiles are added, `src/sim/debris-mesh.ts`, `src/sim/debris.ts` (mesh frame), `src/render/voxel-material.ts`, `src/render/scene.ts` (PMREM environment), `src/main.ts`, `src/types.ts` (MeshBuffers doc: colours RGBA, A = id)
- Create: `src/render/voxel-textures.ts`, `src/render/texture-decode.worker.ts` (fetch + `createImageBitmap` + `OffscreenCanvas.getImageData`, transfers RGBA buffers)
- Test: `tests/voxel/mesher.test.ts`, `tests/render/chunks.test.ts`, `tests/sim/debris.test.ts`, `tests/render/voxel-textures.test.ts` (new)

**Interfaces:**
- Consumes: T3 `MaterialDef.tile/roughness/metalness`; T2 manifest format (until T2 lands, a test-only manifest with flat layers).
- Produces: `loadVoxelTextures(renderer: WebGLRenderer, base: string): Promise<VoxelTextures>`; `interface VoxelTextures { albedo: DataArrayTexture; normal: DataArrayTexture; layers: string[] }` (RGBA8, `generateMipmaps = true`, `LinearMipmapLinearFilter`, anisotropy = renderer max capped at 8; albedo array in sRGB colour space); `setVoxelTextures(material: MeshStandardMaterial, tex: VoxelTextures | null): void` (null = detail 1, flat normal). `createVoxelMaterial(voxelSize)` keeps its signature. Hook: `stats().textures: boolean` (true once both arrays are bound).
- Shader requirements: id = `round(vColor.a * 255)`; output alpha forced to 1; planar coords from object-space position on the two in-face axes divided by `MATERIALS[id].tile` (uniform float array); albedo detail ×2 multiplied onto vertex colour; roughness = map A; metalness per id (uniform array); normal in the face's tangent frame; detail and normal fade to neutral as texels go sub-pixel (keep existing fwidth fades); existing per-voxel noise and edge darkening kept but halved where textured.
- Debris frame: island geometry is built in original world coordinates and its mesh is offset so `objectPosition === original voxel world position`; the visible transform stays `bodyPose`. Fracture pieces inherit their parent's original frame.

- [ ] **Step 1: Failing tests:** mesher emits `colors.length === 4 * vertices` and `colors[4k+3] === material id` for a two-material fixture; chunks repack keeps A; `island mesh object-space positions equal source voxel world positions` (spawn an island at a known grid offset, rotate the body, read geometry positions); fracture pieces of that island satisfy the same; `voxel-textures.json` layers equal `MATERIALS.map(m => m.name)`; `renders with detail = 1 when textures are absent` (material uniforms after `setVoxelTextures(m, null)`).
- [ ] **Step 2:** Run those files → FAIL.
- [ ] **Step 3:** Implement mesher/chunks/backdrop/debris changes. Run → PASS.
- [ ] **Step 4:** Implement `voxel-textures.ts`, shader, PMREM env (`scene.environment` from the Sky once; fixed sun), main.ts wiring: textures load after `ready` is not delayed by them (start in parallel, bind when done).
- [ ] **Step 5:** `npm test && npm run typecheck`; `npm run dev`, open the postcard view (`?cam=` from `.handoff/look.mjs`), confirm in console no WebGL errors and `__marina.stats().textures === true`.
- [ ] **Step 6:** `npx playwright test --grep "@MB-01|@MB-09"` → PASS (load and idle frame time with textures).
- [ ] **Step 7:** Commit.

### Task 5: Visual tuning and user review (driver)

- [ ] **Step 1:** Run `.handoff/look.mjs` views (postcard, cbd, esplanade, flyer, gardens) before (main at T4 start) and after; save to `.handoff/look-v2-*.png`.
- [ ] **Step 2:** Tune `tile`, `roughness`, `metalness`, normal strength, fade distances; regenerate any swatch that reads wrong (seams, baked shadows, wrong scale).
- [ ] **Step 3:** Show the user before/after pairs plus one close-up per landmark and one debris pile. User OK required before T9 pins its commit.
- [ ] **Step 4:** Commit tuning.

### Task 6: Tool belt and four new tools

**Files:**
- Create: `src/game/belt.ts`
- Modify: `src/game/tools.ts`, `src/game/player.ts`, `src/game/hook-wiring.ts` (`use`, `detonate`, `onExplosion`), `src/game/hook.ts`, `src/types.ts` (`MarinaTestHook.useTool`), `src/ui/hud.ts` + `src/ui/styles.css` (belt), `src/main.ts`
- Test: `tests/game/tools.test.ts`, `tests/game/belt.test.ts` (new), `tests/ui/hud.test.ts`

**Interfaces:**
- Produces (`belt.ts`): `export const TOOL_IDS = ['rocket','charge','satchel','airstrike','cannon','meteor'] as const; export type ToolId = typeof TOOL_IDS[number]; export const BELT: { id: ToolId; key: string; name: string; hint: string }[]` (keys '1'..'6'; names Rocket, Cutting charge, Satchel, Air strike, Cannon, Meteor); `stepTool(current: ToolId, delta: 1 | -1): ToolId` (wraps). `player.ts` and `hud.ts` import `ToolId` from here (remove their local copies).
- Produces (`tools.ts`): constants `SATCHEL = { speed: 25, fuse: 3.5, radius: 6 }`, `AIRSTRIKE = { delay: 2, bombs: 3, spacing: 15, interval: 0.4, radius: 8, dropHeight: 150 }`, `CANNON = { radius: 1.2, step: 1, budget: 600, range: 2500 }` (budget spent as `MATERIALS[m].strength` per solid voxel crossed), `METEOR = { height: 400, fall: 3, radius: 12, boreDepth: 20 }`. Methods: `throwSatchel(from, dir): void`, `markAirStrike(from, dir, player: Vec3): boolean`, `fireCannon(from, dir): Promise<unknown> | null`, `markMeteor(from, dir): boolean`; `use(tool: ToolId, from, dir): boolean` dispatches; `update(dt)` advances satchels, bombs, meteor; `detonate()` also fires live satchels (one carve batch with the charges); `reset()` clears all pending. Pure helper `cannonPath(grid: SparseGrid, from: Vec3, dir: Vec3, budget: number): CarveShape[]`. `ExplosionEvent.kind` widens to `ToolId`.
- Hook: `useTool(tool: ToolId, from: Vec3, dir: Vec3): void` (timed tools then advance with `advance(seconds)`).
- Player: Digit1–6 select, wheel steps (one step per 50 px of delta), KeyQ swaps to last tool, G detonates. HUD: `setTool(tool: ToolId)` marks the belt slot and shows `BELT[i].hint` for 6 s.

- [ ] **Step 1: Failing tests:** `stepTool('meteor', 1) === 'rocket'`; `cannonPath` through a 3 m concrete wall then air ends with a shape beyond the wall's far face; through a 30 m steel block stops inside it; satchel lands on a floor fixture and explodes after 3.5 s of `update` steps with one sphere carve r = 6; G before the fuse fires it at once; air strike produces 3 sphere carves 15 m apart along the horizontal direction away from the player, the first at t = 2 s; meteor carves r = 12 at the mark after 3 s plus bore spheres below it; `mark on sky returns false`; `reset clears pending timed blasts` (no carve after reset + 10 s of updates); HUD belt marks the active slot and shows the hint.
- [ ] **Step 2:** `npx vitest run tests/game tests/ui` → FAIL.
- [ ] **Step 3:** Implement belt.ts, tools, player keys/wheel/Q, Game.use dispatch, hook `useTool`, HUD belt. Visible meshes for satchel, bombs, meteor (simple primitives, like the rocket).
- [ ] **Step 4:** `npm test && npm run typecheck` → PASS.
- [ ] **Step 5:** Browser smoke via the hook: `useTool` each new tool at T1 and `advance(5)`, `stats().destroyed` increases each time.
- [ ] **Step 6:** Commit.

### Task 7: Sounds for the new tools

**Files:**
- Modify: `scripts/audio-prompts.json`, `scripts/gen-audio.mjs` (generate only names given with `--only a,b`; never overwrite an existing file), `src/audio/audio.ts` (`SFX_NAMES`), `src/game/hook-wiring.ts` (play them)
- Create: `public/audio/{satchel_throw,airstrike_whistle,cannon_fire,meteor_incoming,meteor_impact}.mp3`
- Test: `tests/audio/audio.test.ts`

**Interfaces:**
- Consumes: T6 `use`/`onExplosion` kinds.
- Produces: SFX names above. `satchel_throw` on throw; `airstrike_whistle` at each bomb release; `cannon_fire` on fire; `meteor_incoming` at mark; `meteor_impact` on impact (in addition to `explosion_near/far`).

- [ ] **Step 1: Failing test:** every name in `SFX_NAMES` has a file in `public/audio/`.
- [ ] **Step 2:** Add prompts; run `npm run gen-audio -- --only satchel_throw,airstrike_whistle,cannon_fire,meteor_incoming,meteor_impact`. Max 2 takes per sound, 20 calls total; check the ledger count before and after.
- [ ] **Step 3:** Wire playback. `npm test` → PASS.
- [ ] **Step 4:** Commit (audio files included).

### Task 8: Controls help panel

**Files:**
- Create: `src/ui/controls.ts`
- Modify: `src/ui/start-screen.ts` (import `CONTROLS`), `src/ui/styles.css`, `src/main.ts`
- Test: `tests/ui/controls.test.ts` (new), `tests/ui/start-screen.test.ts`

**Interfaces:**
- Consumes: T6 `BELT`.
- Produces: `export const CONTROLS: [keys: string, action: string][]` built from movement keys + `BELT` + `['Mouse wheel','Next/previous tool'], ['Q','Last tool'], ['G','Detonate charges and satchels'], ['F','Fly'], ['Shift','Fast'], ['R','Rebuild'], ['H','Show/hide controls'], ['Esc','Menu']`. `createControlsPanel(opts: { doc?: Document; parent?: HTMLElement; storage?: Pick<Storage,'getItem'|'setItem'> | null }): { element: HTMLDetailsElement; readonly open: boolean; toggle(): void; dispose(): void }`. Storage key `marina.controls.open`. Default open when nothing stored. The panel listens for `keydown` KeyH itself (ignores repeats and modifier combos).

- [ ] **Step 1: Failing tests:** panel lists every `CONTROLS` row; H toggles `open`; state is written to storage and read back on a new panel; storage that throws on access still yields a working panel (open by default); start screen lists the same rows.
- [ ] **Step 2:** `npx vitest run tests/ui` → FAIL.
- [ ] **Step 3:** Implement with `<details>`/`<summary>` (summary text "H · Controls"); HUD corner opposite the stats panel; does not cover the crosshair.
- [ ] **Step 4:** `npm test && npm run typecheck` → PASS. Commit.

### Task 9: Acceptance gate

**Files:**
- Modify: `e2e/features/demolition.feature`, `e2e/demolition.spec.ts`, `e2e/QA.md`

**Interfaces:**
- Consumes: hook `useTool`, `stats().textures`, the controls panel DOM.

- [ ] **Step 1:** Add scenarios with matching IDs in all three files:
  - `@MB-10` Each new tool (satchel, air strike, cannon, meteor) used through the hook at T1 destroys voxels and raises the bill.
  - `@MB-11` A cannon shot at a T1 leg removes voxels on both faces of the leg.
  - `@MB-12` H toggles the controls panel; its state survives a reload.
  - `@MB-13` Textures bind (`stats().textures`) within 15 s of load with no console errors.
- [ ] **Step 2:** `npm run e2e` (full gate incl. `@timing`), each new scenario 3× (`--repeat-each 3 --grep "@MB-1[0-3]"`) → all PASS. Results in `e2e/.artifacts/`.
- [ ] **Step 3:** Commit.
