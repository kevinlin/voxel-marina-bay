# Bay frontage realism, logos, lighting: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the bay frontage read as the real skyline. That means 25 hand-built hero buildings with their real logos and better facades on every other building. It also means a late-morning sun with ambient occlusion and a review of the 16 landmarks.

**Architecture:**

- Hero buildings are backdrop `Landmark`s made by one tower kit from per-building config. They break like activated OSM buildings because the kit uses the same structure rule.
- Materials gain render-only fields: a texture layer name, an absolute-colour flag, a wall angle, and a logo rectangle. Many material ids can share one texture layer. The voxel and debris data contract does not change.
- Hero and generic facade rows live in their own files and are appended to `MATERIALS` at load, so parallel tasks never edit the same table.
- Lighting moves the sun, re-tunes exposure and haze, and adds a half-resolution AO pass that the quality scaler drops first.

**Tech Stack:** TypeScript, three.js 0.187 (`GTAOPass`, `EffectComposer`), Vite workers, Vitest, Playwright (headed Chrome), `sharp` for rasterising logos, `baoyu-image-gen` (codex-cli) for swatches.

**Spec:** [design_bay-frontage-realism.md](design_bay-frontage-realism.md). Research: [bay-frontage-buildings.md](../research/bay-frontage-buildings.md) (heights, OSM ids, shapes, logos, photos per hero).

## Global Constraints

- Frontend tasks (anything under `src/render/`, `src/main.ts`, or shader code) load the `threejs-webgl` and `modern-web-guidance` skills before writing code.
- **MB-01 to MB-16 keep their thresholds:**
  - ready ≤ 15 s;
  - MB-08 p50 ≤ 33.3 ms, p95 ≤ 50 ms, max ≤ 250 ms;
  - MB-09 p50 ≤ 16.9 ms, p95 ≤ 20 ms.
  - MB-16 changes only its item ids (T9). MB-06 changes only if the Esplanade is rebuilt (T9).
- **Driver budgets** (design, Testing):
  - ready ≤ 6.0 s;
  - idle p50 ≤ 12 ms with AO on;
  - worst frame ≤ 100 ms within 2 s of a first hit on hero MBFC Tower 2;
  - `public/tex/` ≤ 70 MB;
  - GPU texture arrays ≤ 800 MB.
- Zone voxels stay 0.5 m and backdrop voxels 1 m. Meshing and collapse checks stay in workers. No SharedArrayBuffer. Vertex attributes keep 4-byte strides.
- The zone landmarks (MBS, Helix, LV Maison, IR2 site) keep their solid cells and gameplay numbers. The C0 baseline test guards this.
- Every render variant has exactly the gameplay numbers (`strength`, `rocketResist`, `shatters`, `density`, `price`) of its base material. Material ids stay under 256.
- `window.__marina` (`MarinaTestHook`) stays in sync with behaviour that tests check.
- The start screen keeps "© OpenStreetMap contributors" and "Fan-made. Not affiliated with Marina Bay Sands." (MB-02).
- No tool or weapon changes.
- **Local-only inputs.**
  - Photos, logo sources and swatches stay under `/Users/keli/dev/ai-practitioner/voxel-marina-bay/data/texture-refs/` and `.../data/tex-src/` (gitignored). Workers read them at those absolute paths and never copy them into the repo.
  - `npm run gen-textures` and `npm run build-textures` with real inputs run only in the main checkout (driver). Worker tests use fixtures.
- **Paid API.**
  - Swatches go through `baoyu-image-gen --provider codex-cli` first.
  - The OpenAI API is the fallback, driver only. It is capped at US$20 for the run, and the driver checks the price page before the first paid call.
  - Every paid call is logged in the goal file's Spend section.
- At most 4 jobs run at once.
- No test is deleted or skipped. A test that encodes behaviour this plan changes is updated in the owning task, and the commit message names it. The known ones are:
  - `OSM samples` in `tests/world/activate.test.ts` (H1);
  - the manifest-order tests in `tests/render/voxel-textures.test.ts` (T2);
  - tests that assume `facadeMaterial()` returns Glass, White or Stone (T4);
  - MB-16 (T9).

## Frozen contracts (C0, driver commit before wave 1)

`src/voxel/materials.ts`:

```ts
export interface LogoRect {
  wall: string;     // material name of the wall voxels this logo sits on; shown where the logo has no ink
  origin: Vec3;     // world metres: bottom-left corner of the artwork as seen from outside
  width: number;    // metres along the wall
  height: number;   // metres up
  outward: Vec2;    // world (x, z) unit outward normal of the wall
}
export interface MaterialDef {
  // ...existing fields unchanged...
  /** Texture layer name in public/tex/voxel-textures.json. Default: `name`. Several materials may share one. */
  layer?: string;
  /** 'absolute': the layer texel is the albedo, and `rgb` is the layer's mean colour. Default 'detail'. */
  colour?: 'detail' | 'absolute';
  /** Vertical faces map along this world direction (radians; image right = (cos a, 0, sin a)); v = world y. Default: voxel face axes. */
  wallAngle?: number;
  logo?: LogoRect;
  /** Id of the material whose gameplay numbers this row copies. Base rows point at themselves. */
  base: number;
}
/** A render variant, declared outside this file. Gameplay numbers are copied from `base`. */
export type Surface = Omit<MaterialDef, 'strength' | 'rocketResist' | 'shatters' | 'density' | 'price' | 'base'> & { base: keyof typeof M };
export function materialId(name: string): number; // throws on an unknown name
```

- `MATERIALS` becomes `[...base rows, ...SURFACES.map(resolve)]`. `SURFACES` comes from `src/voxel/surfaces/index.ts`.
- C0 creates `src/voxel/surfaces/index.ts` exporting `SURFACES: Surface[] = []`. T1, T4, T6 and the retexture TL tasks add their spreads there.
- Surface files import only types and pure geometry, never `materials.ts` at runtime, so there is no import cycle.
- `M` keeps ids 0-18 exactly.

`src/world/registry.ts`:

- `BACKDROP_LANDMARKS` gains `...HERO_LANDMARKS` (from `src/landmarks/towers/index.ts`, `[]` in C0) at the end.
- `replacedOsm` picks the heroes up automatically.

`scripts/texture-sources.json` gains these fields. C0 adds no entries, only the schema note in the build script header.

```jsonc
"generated": { "<layer>": { "surface": "...", "normalStrength": 2, "description": "...",
  "refs": "<dir under data/texture-refs/>",   // optional; default = surface
  "span": 12,                                  // metres covered by the square swatch; equals the materials' tile
  "colour": "absolute" } },                    // optional; default detail
"logos": { "<layer>": { "src": "logos/<file>.svg|png" } }   // path under data/texture-refs/; layer names start with "logo-"
```

Hero ids fixed now (MB-16 depends on them): `mbfc-t2` (OSM `way/116905042`) and `marina-bay-residences` (`way/116905045`).

C0 tests (`tests/voxel/materials.test.ts`, new):

- `ids under 256`: `MATERIALS.length < 256`.
- `variants keep their base's gameplay numbers`: data-driven over every row.
- `names are unique`, and `materialId` throws on `'nope'`.
- `zone landmarks are frozen` (`tests/world/zone-landmarks-frozen.test.ts`):
  - for each of `ZONE_LANDMARKS`, build it alone into an empty 0.5 m `GRID` grid;
  - hash its solid cells in chunk-key order as `(x, y, z, strength, rocketResist, shatters, density, price)`;
  - the cell count and FNV-1a hash equal the constants recorded at `efa24ae`.

`npm run typecheck && npm test` pass on C0.

## Review Focus

1. **An OSM outline or `building:part` of a hero that is not in its `osm` list stays extruded** inside the hero, so two shapes overlap. → T1 test `no extrudable footprint is centred inside a hero`.
2. **An elevated OSM piece resting on a hero** (OUE Link, sky bridges, canopies) floats or falls when either activates. → T1 test `elevated footprints that touch a hero activate without an island`.
3. **A logo seen from inside or above** after a carve exposes inner faces. It must not show there, mirrored or otherwise. → T2 test `ink only on outward faces`.
4. **Textures off, failed, or a swatch still missing** for an absolute-colour layer: the building must show its mean colour, not a grey 128 texel. → T2 test `a neutral layer falls back to the material colour`.
5. **A logo on a falling piece** keeps its mapping. It does not slide or tile over the debris. → T2 test `debris keeps the logo mapping`.

---

## Waves and routing

| Wave | Tasks | Notes |
|---|---|---|
| 0 | C0 (driver) | Branch `v4-bay-frontage` (docs at 79f5650): contracts, C0 tests, plan. |
| 1 | T1, T2, T3, T4 | Worktrees off C0. In parallel the driver runs T5 (logo sources) and T7 (landmark review). |
| 2 | H1-H5 (after T1), T6 (after T1, and after TL-fullerton if T7 fails the Fullerton), TL-* (after T7), T9 (after H1) | As slots free up. |
| 3 | T8, T10, T11 (driver), then T12 | T12 runs on the pinned integrated commit. |
| optional | H6 `extra`: Republic Plaza, One Marina Boulevard (NTUC logo) | Only if time allows after T11, with the H template. |

Routing:

- `deep_reasoner`: T1, T2, H1, H3
- `fast_worker`: T3, T4, H2, H4, H5, T6; each TL-* is routed by the driver when created
- `e2e_tester`: T9, T12
- driver: C0, T5, T7, T8, T10, T11

---

### Task 1: Tower kit

**Files:**
- Create:
  - `src/landmarks/towers/types.ts`, `geometry.ts`, `kit.ts`, `index.ts`;
  - empty group files `marina-south.ts`, `collyer-quay.ts`, `raffles-place.ts`, `marina-centre.ts`, `raffles-city.ts` (each `export const FAMILIES: FacadeFamily[] = []; export const TOWERS: TowerConfig[] = [];`);
  - `scripts/hero-outlines.ts`;
  - `src/world/shell.ts`: the per-cell structure rule, extracted from `structure.ts`. It imports nothing from `registry.ts`, so `kit → structure → registry → towers/index → kit` cannot form a cycle.
- Modify:
  - `src/world/structure.ts`: calls `shellCell`;
  - `src/world/backdrop.ts` and `src/game/hook-wiring.ts`: `LANDMARK_Y` becomes `[-8, 300]`;
  - `src/voxel/surfaces/index.ts`: spread `towerSurfaces` of each group;
  - `CLAUDE.md`: a Landmarks bullet for the kit; `hero-outlines` in the data scripts list.
- Test:
  - `tests/landmarks/towers-kit.test.ts` (fixtures);
  - `tests/landmarks/towers.test.ts` (data-driven over the real `HERO_LANDMARKS`; vacuous until H1-H5 land);
  - `tests/world/structure.test.ts` (unchanged, must stay green).

**Interfaces:**
- Consumes: C0 `Surface`, `materialId`, `HERO_LANDMARKS`.
- Produces, `types.ts`. The builder may add fields but not rename these:

```ts
export interface FacadeFamily {
  name: string;                       // materials are named `${name}@${bucket}`
  base: 'Glass' | 'Concrete' | 'Steel' | 'Stone' | 'White' | 'Frame';
  layer: string;                      // texture-sources.json "generated" key
  rgb: [number, number, number];      // layer mean, sRGB bytes
  tile: number;                       // = the swatch span in metres
  roughness: number;
  metalness: number;
}
export interface Section {
  outline: Vec2[];                    // local metres
  base: number;                       // metres above LEVELS.land
  top: number;
  setbacks?: { from: number; inset: number }[];   // from height `from` up, the outline shrinks by `inset` m
  facade: string;                     // FacadeFamily.name, or a base material name ('Concrete')
  solid?: boolean;                    // default false: skin, 4 m slabs, core (the structure rule)
}
export type Crown =
  | { kind: 'flat' }
  | { kind: 'stepped'; steps: { inset: number; rise: number }[] }
  | { kind: 'sloped' | 'arc'; bearing: number; rise: number }   // rises toward compass bearing (deg)
  | { kind: 'pyramid'; apex: number }                             // apex metres above land
  | { kind: 'disc'; radius: number; at: number; thickness: number }
  | { kind: 'frame'; rise: number; depth: number }                // open frame above the roof
  | { kind: 'garden'; rise: number };
export interface LogoPlacement {
  layer: string;                      // 'logo-<brand>'
  section: number;
  facing: number;                     // compass bearing of the wall's outward normal (0 = N, 90 = E)
  along?: number;                     // metres from the wall's midpoint toward image right
  centre: number;                     // metres above land
  width: number;
  aspect: number;                     // artwork width / height
  rgb: [number, number, number];      // mean ink colour
}
export interface PartWriter { /* VoxelWriter's box, prism, cylinder, sphere, tube, fill, at, with material names */ }
export interface CustomPart { name: string; overhang?: boolean; build(p: PartWriter): void }
export interface TowerConfig {
  id: string;
  osm: string[];                      // replacesOsm: every outline and part it draws
  origin: { lat: number; lon: number };
  sections: Section[];
  crown: Crown & { section?: number }; // default: the last section
  logos?: LogoPlacement[];
  custom?: CustomPart[];
}
```

- Produces, `geometry.ts` (pure: imports types, `src/geo/project`, `src/config` only):
  - `wallBucket(angle: number): number`: degrees, a multiple of 15 in [0, 180). Planner's call: at 15° buckets the mapping error on a voxel staircase stays under 0.1 m.
  - `towerSurfaces(families: FacadeFamily[], towers: TowerConfig[]): Surface[]`: one row per (family, bucket) used, plus one row per logo. Logo rows are named `logo:<tower id>:<index>`, have `colour: 'absolute'` and an exact `wallAngle`, and their `logo.wall` names the facade row under them.
  - `logoOnWall(args: { name: string; layer: string; rgb: [number, number, number]; origin: { lat: number; lon: number }; rotY: number; a: Vec2; b: Vec2; centre: number; width: number; aspect: number; wall: string }): Surface`. The wall runs from `a` to `b` in local metres, with its outside on the left of a→b seen from above with north up. T6 uses this.
- Produces, `kit.ts`:
  - `tower(c: TowerConfig): Landmark` (layer `'backdrop'`, `placement` from `origin` with `rotY: 0`, `replacesOsm: c.osm`). Constructing it must not build anything; building happens in `build`.
  - `paintLogo(w: VoxelWriter, placement: Placement, logo: Surface): void`: rewrites the voxels of material `logo.logo.wall` inside the logo rectangle (one voxel deep into the wall) to the logo's id. The kit uses it for its own logos, and T6 uses it.
- Produces, `shell.ts`: `shellCell(level: number, top: number, storey: number, edge: boolean, core: boolean, wall: number, roof: number): number`. `buildStructure` calls it, and so does the kit. It returns -1 for air.
- Produces, `scripts/hero-outlines.ts`: `npx tsx scripts/hero-outlines.ts <group> <osm>...` writes `src/landmarks/towers/<group>.outlines.ts`, exporting `OUTLINES: Record<string, { outer: Vec2[]; holes: Vec2[][]; height: number; minHeight: number }>` in world metres from `public/data/buildings.json`.
- Rules:
  - Facade voxels take the family row of the nearest outline edge's bucket. Roofs and slabs follow `shellCell`.
  - Logos are written into facade voxels inside their rectangle on the chosen edge, at both voxel sizes.
  - Group files import only types, `./geometry` and their own `.outlines` file.

- [ ] **Step 1: Failing tests.** `towers-kit.test.ts` injects a fixture group through `vi.mock` of `src/landmarks/towers/marina-south.ts`, so the fixture surfaces land in `MATERIALS`. The group has two configs: a 290 m rectangle at 30° to the grid with a stepped crown and one logo, and a podium on four columns. The fixture tests are:
  - `structure rule`: at land + 4 m the slab is full; between slabs only the skin and the core are solid. Same as `buildStructure` on the same outline.
  - `fixtures activate cleanly`: each fixture activated alone into an empty `GRID` grid gives no island, and its bounds are within 1.5 m of its 1 m backdrop bounds.
  - `reaches 290 m in the backdrop`: the 1 m backdrop mesh's max y ≥ 289.
  - `facade rows follow the wall`: every facade voxel's material is `<family>@<wallBucket(edge)>` of its nearest edge, and every row it writes exists in `MATERIALS`.
  - `logo on its face`: the logo material's voxels have a mean y within 2 m of `centre`. Each has an air neighbour on the outward side, and that side is within 45° of `facing`. This holds at 1 m and 0.5 m.
  - `towers.test.ts`, data-driven over every hero and every logo (it also repeats `logo on its face` for the real heroes):
  - `inside the OSM union`: every voxel lies within 1 m of the union of its `osm` outlines, except `overhang` custom parts. Data-driven; fixtures use their own outlines.
  - `replacesOsm not extruded`: no id in a hero's `osm` is in `extrudable(all)`.
  - `no extrudable footprint is centred inside a hero` (Review Focus 1).
  - `elevated footprints that touch a hero activate without an island` (Review Focus 2): every extrudable footprint with `minHeight > 0` whose bounds touch a hero's bounds; `closure` and then `activateItems`; `findFailures` returns `[]`.
  - `group files stay pure`: each `src/landmarks/towers/<group>.ts` has only `import type`, `./geometry` or `./<group>.outlines` imports (read the source text).
- [ ] **Step 2:** `npx vitest run tests/landmarks/towers-kit.test.ts tests/landmarks/towers.test.ts` → FAIL.
- [ ] **Step 3:** Implement. Check the fixtures in previews: register them temporarily, run `npx tsx scripts/landmark-preview.ts <id> 1` and `... 0.5`, and do not commit the registration.
- [ ] **Step 4:** `npm test`, `npm run typecheck` and `npm run build` pass.
- [ ] **Step 5:** Commit `feat: tower kit for hero buildings (T1)`.

### Task 2: Texture pipeline and shader: layer table, absolute colour, wall projection, logo overlay

**Files:**
- Modify:
  - `src/render/voxel-material.ts`, `src/render/voxel-textures.ts`, `src/render/texture-decode.worker.ts`;
  - `scripts/build-textures.ts`, `scripts/texture-math.ts`, `scripts/gen-textures.mjs` (honour `refs` and `span`, and state the span in the prompt);
  - `src/game/hook-wiring.ts` (`textures().layers` counts layers, not materials);
  - `CLAUDE.md` (Rendering bullet).
- Test: `tests/render/voxel-textures.test.ts`, `tests/render/voxel-material.test.ts` (new), `tests/scripts/texture-math.test.ts`, `tests/render/voxel-texture-contract.mjs`.

**Interfaces:**
- Consumes: C0 material fields and the texture-sources schema.
- Produces:
  - Manifest v2 (`public/tex/voxel-textures.json`): `{ size: 1024, layers: { name: string; colour: 'detail' | 'absolute'; mean: [number, number, number] }[], logos: { width: number; height: number; layers: { name: string; aspect: number; mean: [number, number, number] }[] } }`.
  - `wallUv(p: Vec3, n: Vec3, def: MaterialDef): [number, number]` and `logoUv(p: Vec3, n: Vec3, def: MaterialDef): [number, number] | null` in `voxel-textures.ts`. These are TS twins of the shader functions and sit next to `faceFrame`.
  - `surfaceTable(materials: MaterialDef[], manifest: Manifest, neutral: readonly boolean[]): Float32Array`: the per-material lookup the shader reads. Its layout is the builder's call; a data texture is likely needed, since 256 materials × 3 `vec4` exceeds safe uniform counts.
- Rules (design §3):
  - Absolute layers store sRGB colour.
  - Logo layers store ink coverage in alpha and map once over `logo` with no repeat. They live in their own array, sized for at least 32 texels per metre on the widest logo (about 30 m).
  - A neutral layer is always treated as detail with factor 1. So is a layer the manifest does not list yet (a swatch not built).
  - Logo colour does not fade with distance. Facade detail and normal keep today's behaviour.
  - `build-textures` fails over 70 MB.
- Worktrees have no `data/tex-src/`, so a `build-textures` run there would write neutral layers. T2 must not commit images under `public/tex/voxel/`. It converts `public/tex/voxel-textures.json` to v2 for the existing 19 layers (all detail, no logos, no image changes), and T8 builds the rest.

- [ ] **Step 1: Failing tests:**
  - `every material resolves to a layer or to neutral`: each material's `layer ?? name` is in the manifest's `layers` or `logos.layers`, or maps to the neutral layer.
  - `colour modes and means agree` (for layers the manifest lists): each material's `colour` equals its layer's. For absolute rows, `rgb` is within 12 per channel of the layer `mean`.
  - `logo rows match their artwork` (for logo layers the manifest lists): `width / height` is within 2 % of the layer's `aspect`.
  - `wall projection at 30°`: on a 1 m staircase wall at 30°, the x-facing and z-facing faces give `u` equal to the distance along the wall within 0.1 m and `v = y`.
  - `logo maps once and reads left to right`: the rectangle's corners map to (0,0), (1,0), (1,1), (0,1) ± 0.01, and u = 0 is on the viewer's left when facing the wall from outside. Points outside return null.
  - `ink only on outward faces` (Review Focus 3): a face normal opposite `outward`, or pointing up, returns null; the outward face returns uv.
  - `a neutral layer falls back to the material colour` (Review Focus 4): `surfaceTable` with `neutral[layer] = true` marks an absolute row as detail.
  - `debris keeps the logo mapping` (Review Focus 5): `meshIsland` on a logo voxel; `logoUv` at its `texPos` equals the standing voxel's.
  - build-textures on fixtures (temp dir):
    - an absolute swatch round-trips its colour within 3, and its mean is recorded;
    - a logo PNG's alpha equals its ink coverage, and its `aspect` is recorded;
    - over 70 MB the run exits non-zero.
  - Update the manifest-order tests to manifest v2 and say so in the commit.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm test`, `npm run typecheck`, `npm run build` pass. A browser smoke in `npm run dev` shows no shader compile errors in the console.
- [ ] **Step 5:** Commit `feat: texture layer table, absolute colour, wall-frame and logo projection (T2)`.

### Task 3: Late-morning sun, tuning hooks, AO under the quality scaler

**Files:**
- Modify: `src/render/scene.ts` (sun, CSM fit, composer with `RenderPass`, `GTAOPass` at half resolution, `OutputPass`), `src/render/quality.ts`, `src/main.ts`, `src/game/hook-wiring.ts` and `src/types.ts` (`stats().ao`)
- Test: `tests/render/quality.test.ts`, `tests/render/scene-sun.test.ts` (new)

**Interfaces:**
- Produces:
  - `export const SUN = { elevationDeg: 50, bearingDeg: 112.5 }` and `sunDirection(): Vec3` (unit, toward the sun) in `scene.ts`;
  - `QualityOptions.ao?: (on: boolean) => void` and the `Quality.ao: boolean` getter;
  - `stats().ao: boolean`.
- Exposure, fog, hemisphere and AO settings are starting values. The driver tunes them in T11, so the worker reports the knobs it exposed.

- [ ] **Step 1: Failing tests:**
  - `sun from the east-south-east at 50°`: `sunDirection()[1]` is within 0.01 of sin 50°. The compass bearing `atan2(x, -z)` is within 1° of 112.5°.
  - `a slow window turns AO off before the scale drops`: AO on, one slow window → `ao` false and the scale unchanged; the next slow window lowers the scale.
  - `AO returns only at full scale`: AO comes back on after the scale is at its maximum and fast frames have held for `upDelay`, not before.
  - `AO does not flap`: alternating slow and fast windows toggle AO at most once per `upDelay`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Tests, typecheck and build pass. In a dev-server smoke, CSM shadows still fall on the towers' west faces from the ESE sun, and `stats().ao` is true at idle.
- [ ] **Step 5:** Commit `feat: late-morning sun, AO pass dropped first by the quality scaler (T3)`.

### Task 4: Generic facades

**Files:**
- Create: `src/voxel/surfaces/facades.ts`
- Modify: `src/voxel/surfaces/index.ts`, `src/world/registry.ts` (`facadeMaterial`, `roofMaterial`), `scripts/texture-sources.json` (one `generated` entry per facade: detail colour, `refs`, `span`, description from the CBD photos)
- Test: `tests/world/facades.test.ts` (new), and existing tests that assumed the old three materials

**Interfaces:**
- Produces `FACADES: Surface[]`. Planner's default set; the builder may swap one for what the photos show, keeping the bases:

| Name | Base | Used for |
|---|---|---|
| `CurtainBlue`, `CurtainGrey`, `CurtainSilver` | Glass | towers ≥ 40 m |
| `Precast` | Concrete | punched windows, 12 m and up |
| `Residential` | White | balcony bands; `residential`, `apartments`, `hotel` kinds |
| `Shophouse` | White | under 12 m |
| `Masonry` | Stone | older low and mid-rise |

- `facadeMaterial(f)`:
  - **h ≥ 40:** residential kinds get Residential. Otherwise `seed % 5`: 0 and 1 → CurtainBlue, 2 → CurtainGrey, 3 → CurtainSilver, 4 → Precast.
  - **12 ≤ h < 40:** residential kinds get Residential. Otherwise `seed % 4`: Precast, Masonry, Residential, CurtainGrey.
  - **h < 12:** `seed % 3`: Shophouse, Shophouse, Masonry.
- `roofMaterial`: a curtain wall at 60 m or more keeps its wall material to the top (as Glass does today).

- [ ] **Step 1: Failing tests:**
  - `deterministic`: the same footprint gives the same id twice.
  - `every facade is used`: over `extrudable` of the real `buildings.json`, each of the 8 names is picked at least once.
  - `gameplay equals base`: covered by C0's data-driven test once the rows are in.
  - `no curtain wall under 12 m and no shophouse at 40 m or more`.
  - `tall curtain walls keep their wall on the roof`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm test` (the tower-fall and collapse tests must pass unchanged), typecheck pass.
- [ ] **Step 5:** Commit `feat: eight generic facades picked by height, type and seed (T4)`.

### Task 5: Logo sources (driver)

- [ ] Fetch the J.P. Morgan and Keppel vector logos into `data/texture-refs/logos/`.
- [ ] Redraw OUE and the onerafflesplace wordmark as simple SVGs from the photos.
- [ ] Set "THE FULLERTON HOTEL" in a serif face, converted to paths, as an SVG.
- [ ] Record every logo's source URL in the research doc's section 6 table.
- [ ] Add a `logos` entry per layer to `scripts/texture-sources.json`, using the names `logo-<brand>`.
- [ ] Commit `docs: logo sources and texture-sources logo entries (T5)`.

### Tasks H1-H5: Hero groups

One task per group. Each builds its towers with the T1 kit from the research doc's shape, facade and colour notes and its photos (`data/texture-refs/<slug>/`, absolute paths).

**Files (per group `<g>`):**
- Create: `src/landmarks/towers/<g>.outlines.ts` (generated)
- Modify:
  - `src/landmarks/towers/<g>.ts` (`FAMILIES`, `TOWERS`, custom parts);
  - `scripts/texture-sources.json`: one `generated` entry per family, `colour: "absolute"`, `refs` = the building's photo folder, and `span`. Families with the same curtain wall share one entry.
- Test: `tests/landmarks/towers-<g>.test.ts`

**Interfaces:** Consumes T1 (`TowerConfig`, `tower`, `towerSurfaces`, `scripts/hero-outlines.ts`) and the logo layer names from T5.

**Rules:**
- One `TowerConfig` per tower. A podium that joins towers is its own config (`<complex>-podium`), standing on its own columns.
- Every tower starts at ground level.
- Heights: use the research height marked [S]. Where only floors are sourced, use 3.3 m a floor plus the podium. For MBFC, use the Wikipedia list (T1 192, T2 245, T3 239).
- Logos follow research section 4 and the design table.
- At 1 m the silhouette must read; finer parts may appear only at 0.5 m.

**Groups, ids and checks** (each check is one test; heights ± 2 m on the top solid voxel, masts excluded):

| Group | Ids | Height checks | Crown and shape checks | Logos |
|---|---|---|---|---|
| H1 `marina-south` | `mbfc-t1`, `mbfc-t2`, `mbfc-t3`, `marina-bay-residences`, `marina-bay-suites`, `the-sail-marina-bay`, `the-sail-central-park`, `asia-square-t1`, `asia-square-t2`, `one-raffles-quay-north`, `one-raffles-quay-south` | 192, 245, 239, 227, 227, 245, 215, 229, 221, 245, 140 | T1: the bay-side half of the crown is ≥ 4 m above the landward half. T2: on the bay face the top is ≥ 3 m higher mid-face than at the ends. T3: a ≥ 1 m inset storey within 15 m of the top. Sail: each tower's top 10 m holds < 35 % of its mid-height area. ORQ North: a ≥ 1 m inset storey within 12 m of the top. | Standard Chartered (T1), HSBC (T2), DBS (T3), Deutsche Bank (ORQ) |
| H2 `collyer-quay` | `oue-bayfront`, `oue-tower`, `oue-link`, `ocean-financial-centre`, `fullerton-bay-hotel`, `clifford-pier`, `customs-house`, `16-collyer-quay`, `maybank-tower` | OFC 245, Customs House tower 23, 16 Collyer Quay 166, Maybank 175 | OUE Bayfront: solid fraction < 60 % in the top storey (loggia) and < 30 % at land + 2 m (columns). OUE Tower: drum radius > 1.3 × shaft radius. OFC: the curved face's outline area shrinks with each 5 m over the top 20 m. Clifford Pier: pitched roof (the ridge is ≥ 3 m above the eaves). 16 Collyer Quay: half-cylinder prow, and a mast ≥ 10 m above the roof. Maybank: the bounding-box corners are empty at mid-height. | OUE, Keppel (OFC), Revolut, Maybank |
| H3 `raffles-place` | `one-raffles-place-t1`, `one-raffles-place-t2`, `uob-plaza-one`, `uob-plaza-two`, `uob-plaza-podium`, `ocbc-centre`, `capitaspring` | 280, 209, 280, 162, -, 197.7, 280 | One Raffles Place T1: two prisms whose tops differ by ≥ 5 m. UOB One: the top tier's outline is turned 10-35° from the bottom tier's, and the top 8 m is < 50 % solid. UOB podium: no island when activated alone. OCBC: half-cylinder ends at mid-height, and three sections with setbacks. CapitaSpring: a ≥ 8 m band between 100 and 160 m that is < 40 % solid and holds Foliage, and an open crown. | onerafflesplace, UOB (One and Two), OCBC, J.P. Morgan (CapitaSpring) |
| H4 `marina-centre` | `mandarin-oriental`, `parkroyal-marina-bay`, `marina-square`, `pan-pacific`, `ritz-carlton-millenia`, `conrad-marina-bay`, `millenia-tower` | Millenia apex ≥ 210 | Mandarin Oriental: triangular plan (area < 0.7 × bounding box). Parkroyal: the bay face bows out ≥ 3 m. Pan Pacific: the disc is wider than the tower's half-width. Ritz-Carlton: a plain slab with a flat roof. Conrad: ≥ 2 stepped slabs. Millenia: the extent 5 m below the apex is < 25 % of the extent at the pyramid base. | Mandarin Oriental fan and wordmark, Pan Pacific crest and wordmark, CONRAD (vertical, red); none on the Ritz-Carlton |
| H5 `raffles-city` | `swissotel-stamford`, `fairmont-singapore`, `raffles-city-tower`, `raffles-city-podium`, `south-beach-north`, `south-beach-south` | 226, -, 158, -, 218, 218 | Swissôtel: at mid-height the radius from the centre varies < 15 %. Fairmont: half-cylinder ends. South Beach: an open frame crown on each tower (the top 10 m is < 50 % solid) and a canopy between the towers. | none |

- [ ] **Step 1:** Run `npx tsx scripts/hero-outlines.ts <g> <osm ids from the research doc>`. Resolve the research doc's open data gaps (for example which OSM way is Marina Bay Suites) against a map and the photos, and note each answer in the commit body.
- [ ] **Step 2: Failing tests:** the group's height and crown checks above, plus `every tower in the group is registered in HERO_LANDMARKS`.
  - H1 also updates `OSM samples` in `tests/world/activate.test.ts`: `way/116905042` is a hero now, so the sample becomes another backdrop tower over 150 m. Say so in the commit.
- [ ] **Step 3:** Run → FAIL. **Step 4:** Write the configs. Iterate with `npx tsx scripts/landmark-preview.ts <id> 1` and `... 0.5` against the photos until silhouette, setbacks, crown and podium match. Copy the final previews to `/Users/keli/dev/ai-practitioner/voxel-marina-bay/.handoff/evidence/<task>/`.
- [ ] **Step 5:** `npm test` (T1's data-driven tests and the activation `it.each` now cover the group), typecheck and build pass. Report the backdrop build time of the group and the 0.5 m activation time of its biggest tower.
- [ ] **Step 6:** Commit `feat: <group> hero buildings (H<n>)`.

### Task 6: Fullerton Hotel lettering

**Files:**
- Create: `src/landmarks/fullerton-lettering.ts`. It is pure: types and `towers/geometry` only, because `surfaces/index.ts` imports it and `fullerton.ts` imports `materials.ts`. It exports `FULLERTON_LETTERING: Surface = logoOnWall(...)`.
- Modify:
  - `src/landmarks/fullerton.ts`: `build` ends with `paintLogo(w, fullerton.placement, FULLERTON_LETTERING)`;
  - `src/voxel/surfaces/index.ts`.
- Test: `tests/landmarks/backdrop-west.test.ts` (its Fullerton block).

**Interfaces:** Consumes T1 `logoOnWall` and `paintLogo`, and the T5 layer `logo-fullerton-hotel`.

- [ ] **Step 1: Failing test** `lettering on the portico frieze`: the logo material's voxels sit on the Fullerton's bay-facing portico frieze. Their mean y is within 1 m of the frieze centre. Their width is within 2 m of the frieze's lettered span.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement (frieze position and size from the photos). **Step 4:** Tests and typecheck pass.
- [ ] **Step 5:** Commit `feat: THE FULLERTON HOTEL lettering (T6)`.

### Task 7: Landmark review (driver)

- [ ] Find a recent photo (2024-26) for each of the 16 landmarks and save it under `data/texture-refs/<landmark>/`.
- [ ] Render each landmark from a matching view (`.handoff/look-v2.mjs`; add views where needed) and put each render next to its photo.
- [ ] Record a verdict per landmark in the goal file: keep, retexture only, or rebuild. The bar is ArtScience.
- [ ] For each backdrop landmark marked rebuild, create a `TL-<id>` task following Task 4 of `plan_perf-breakable-bay.md`:
  - files: its module and its test block;
  - references: absolute photo paths;
  - 3-5 named shape checks;
  - previews in `.handoff/evidence/TL-<id>/`;
  - the activation `it.each` stays green.
- [ ] For zone landmarks and backdrop landmarks marked "retexture only", create a `TL-<id>` task too. It covers:
  - the new rows in `src/voxel/surfaces/landmarks.ts` (pure, gameplay copied from the base);
  - the `texture-sources.json` entries;
  - the module edits that write the new ids.
  For zone landmarks, the frozen test must stay green unchanged.

### Task 8: Swatches and texture build (driver)

- [ ] Run `npm run gen-textures` in the main checkout. Every swatch has its prompt in `data/tex-src/gen/prompts/`.
- [ ] Review each swatch against its photos: frontal, no perspective, no baked light, tileable, the stated span. Regenerate any that fail, at most 3 tries each.
- [ ] If codex-cli fails, check the OpenAI price page and log spend before the first paid call. Stop at US$20.
- [ ] Run `npm run build-textures`. It stays under 70 MB, and no material other than Air maps to the neutral layer. Update each family's and each logo's `rgb` to the manifest mean, so T2's `colour modes and means agree` passes.
- [ ] Commit `public/tex/` and the `rgb` updates: `feat: hero, facade and logo textures (T8)`.

### Task 9: Acceptance gate (write)

**Files:** `e2e/features/demolition.feature`, `e2e/demolition.spec.ts`, `e2e/support/first-hit.ts`, `e2e/QA.md`

- [ ] MB-16:
  - `TOWER_2.item` becomes `landmark:mbfc-t2` and `RESIDENCES.item` becomes `landmark:marina-bay-residences`.
  - The control cell rule is applied to `mbfc-t2`'s ground-section outline (imported from `src/landmarks/towers/marina-south.ts`) instead of the OSM outline.
  - Nothing else changes. Update the feature text to match.
- [ ] MB-06: only if T7 rebuilds the Esplanade. Then re-pick its control cell from the new geometry by the same rule, and touch nothing else.
- [ ] The driver reviews the scenarios against the design and records the new feature hash in `.handoff/e2e-reviewed-feature-v4.sha256`.

### Task 10: Integration and driver budgets (driver)

- [ ] Merge all branches. Run `npm run typecheck && npm test && npm run build`.
- [ ] `.handoff/perf-probe.mjs`, median of 3:
  - ready ≤ 6.0 s;
  - idle p50 ≤ 12 ms at the spawn view with `stats().ao === true`;
  - worst frame ≤ 100 ms within 2 s of a first hit on `landmark:mbfc-t2` (`.handoff/firsthit-probe.mjs`).
- [ ] Measure `public/tex/` size (≤ 70 MB). Compute the GPU texture arrays from the manifest dimensions, mips included (≤ 800 MB). Over 800 MB, KTX2/Basis is its own reviewed task.
- [ ] Profile any miss and send a fix round to the owning task.

### Task 11: Look tuning and visual sign-off (driver)

- [ ] Tune exposure, tone mapping, fog and hemisphere against photos P1, P5 and P6 (research section 5). Check the water and the sky.
- [ ] Fly the distant skyline views and check for moiré or shimmer from the new facade textures. A fix goes to T2's owner.
- [ ] Make one sheet per hero building and per rebuilt landmark: the render next to its dated photo. Make new sheets for ArtScience and NS Square under the new sun.
- [ ] Take one promenade capture per shore at 1600 × 1000.
- [ ] Show the user. Record their OK, and which logos they judged recognisable, in the goal file. Send a fix round where they say no.

### Task 12: Acceptance gate (run)

- [ ] On a clean checkout of the pinned `<sha1>`:
  - `npm ci && npm run build`, and the served `version.json` commit equals `<sha1>`;
  - `npm run typecheck && npm test`.
- [ ] Run the full gate (including `@timing`) to its own output directory. Then run `--repeat-each 3 --grep "@MB-06|@MB-1[0-6]"` to a second directory: 8 scenarios × 3 = 24 executions.
- [ ] Verdict:
  - the full gate's raw Playwright JSON lists exactly MB-01 to MB-09, MB-04b and MB-10 to MB-16 (17 IDs), with zero skipped, zero flaky and all passed;
  - all 24 repeat executions pass;
  - `validate-verdict.py` passes with the v4 reviewed feature hash.
- [ ] The driver checks the commit, the raw JSON and the repeat count itself.
