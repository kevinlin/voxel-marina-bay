# Bay frontage realism, logos, lighting: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the bay frontage read as the real skyline. That means 25 hand-built hero buildings with their real logos and better facades on every other building. It also means a late-morning sun with ambient occlusion and a review of the 20 landmarks.

**Architecture:**

- Hero buildings are backdrop `Landmark`s made by one tower kit from per-building config. Each stands on its own footing and breaks like an activated OSM building, because the kit uses the same shell rule.
- Materials gain render-only fields: a texture layer name, an absolute-colour flag, a wall angle and a logo rectangle. Many material ids can share one texture layer. The voxel and debris data contract does not change.
- Hero, facade and logo rows live in their own files and are appended to `MATERIALS` at load. Texture sources come from per-task fragment files. So parallel tasks never edit the same table.
- One pilot tower (MBFC Tower 2) proves the full path before the rest of the skyline is built: startup, first hit, reply, apply, and logo rendering.
- Lighting moves the sun, re-tunes exposure and haze, and adds a half-resolution AO pass that the quality scaler drops first.

**Tech Stack:** TypeScript, three.js 0.187 (`GTAOPass`, `EffectComposer`), Vite workers, Vitest, Playwright (headed Chrome), `sharp` for rasterising logos, `baoyu-image-gen` (codex-cli) for swatches.

**Spec:** [design_bay-frontage-realism.md](design_bay-frontage-realism.md). Research: [bay-frontage-buildings.md](../research/bay-frontage-buildings.md) (heights, OSM ids, shapes, logos, photos per hero). Spec review: round 1 (`job-2026-12-01T11-33-09-24779-spec-review`), 11 blocking findings and 1 advisory, all accepted into this version.

## Global Constraints

- Frontend tasks (anything under `src/render/`, `src/main.ts`, or shader code) load the `threejs-webgl` and `modern-web-guidance` skills before writing code.
- **MB-01 to MB-16 keep their thresholds:**
  - ready ≤ 15 s;
  - MB-08 p50 ≤ 33.3 ms, p95 ≤ 50 ms, max ≤ 250 ms;
  - MB-09 p50 ≤ 16.9 ms, p95 ≤ 20 ms.
  - MB-16 changes only its item ids (T9). MB-06 changes only as T9 says.
- **Driver budgets** (design, Testing; MiB = 2^20 bytes):
  - ready ≤ 6.0 s;
  - idle p50 ≤ 12 ms with AO on for the whole sample;
  - on a first hit on `landmark:mbfc-t2`: worst frame ≤ 100 ms within 2 s, and hit-to-hidden ≤ 600 ms (the parent design's first-hit budget);
  - `public/tex/` ≤ 70 MiB, every file counted;
  - GPU texture arrays ≤ 800 MiB.
- Zone voxels stay 0.5 m and backdrop voxels 1 m. Meshing and collapse checks stay in workers. No SharedArrayBuffer. Vertex attributes keep 4-byte strides.
- The zone landmarks (MBS, Helix, LV Maison, IR2 site, ArtScience) keep their solid cells, their gameplay numbers, and the exact ids of Anchor, Stone, Paving, Soil and Glass, which code compares by value. The C0 frozen test guards this and is never edited to pass.
- Every render variant has exactly the gameplay numbers (`strength`, `rocketResist`, `shatters`, `density`, `price`) of its base material. Generic buildings keep the base they have today.
- **Allowances.** Material ids stay under 256 and texture layers within the budgets above. Each task stays inside its allowance (below), and T8 checks the merged inventory before any generation.
- `window.__marina` (`MarinaTestHook`) stays in sync with behaviour that tests check.
- The start screen keeps "© OpenStreetMap contributors" and "Fan-made. Not affiliated with Marina Bay Sands." (MB-02).
- No tool or weapon changes.
- **Local-only inputs.**
  - Photos, logo sources and swatches stay under `/Users/keli/dev/ai-practitioner/voxel-marina-bay/data/texture-refs/` and `.../data/tex-src/` (gitignored). Workers read them at those absolute paths and never copy them into the repo.
  - `npm run gen-textures` and `npm run build-textures` with real inputs run only in the main checkout (driver). Worker tests use fixtures.
  - Workers write previews and evidence inside their own worktree, under `.handoff/evidence/<task>/`. The driver collects them.
- **Paid API.**
  - Swatches go through `baoyu-image-gen --provider codex-cli` first.
  - The OpenAI API is the fallback, driver only. It is capped at US$20 for the run, and the driver checks the price page before the first paid call.
  - Every paid call is logged in the goal file's Spend section.
- At most 4 jobs run at once.
- No test is deleted or skipped. A test that encodes behaviour this plan changes is updated in the owning task, and the commit message names it. The known ones are:
  - `OSM samples` in `tests/world/activate.test.ts` (H1a);
  - the manifest-order tests in `tests/render/voxel-textures.test.ts` (T2);
  - MB-16 ids, and the MB-06 helper if the Esplanade changes (T9).

## Definitions

- **Solid fraction** of a height band: solid 0.5 m cells in the band ÷ cells whose centres lie inside the named section's outline in that band.
- **Exterior voxel:** a solid voxel with an air neighbour across a vertical face, at build time.
- **Image right** on a wall with outward normal n = (nx, 0, nz): `up × n` = (nz, 0, −nx). Image up is world +y. The tangent basis is T = image right, B = up.

## Allowances

| Task | Material rows | 1024² texture pairs |
|---|---|---|
| existing (C0) | 19 | 19 |
| T4 generic facades | 8 | 8 |
| H1a + H1b | 40 | 4 |
| H2 | 30 | 5 |
| H3 | 30 | 5 |
| H4 | 30 | 5 |
| H5 | 20 | 3 |
| T6 Fullerton | 4 | 0 |
| TL tasks together | 20 | 6 |
| reserve | 54 | - |
| **total** | **255** | **55** |

- At about 10.67 MiB per pair with mips, 55 pairs are about 587 MiB.
- Logos share one array: 2048 × 512 (≥ 32 texels per metre on a 30 m logo, and on a 15 m vertical one), albedo with alpha, about 5.3 MiB per layer with mips. Up to 24 logo layers are about 128 MiB.
- That is about 715 MiB total, under 800 MiB. T2 may choose another logo size within the GPU budget.
- Download: today 19 pairs are about 22 MB, so 55 pairs project to about 64 MiB. WebP settings must keep `public/tex/` ≤ 70 MiB.

## Frozen contracts (C0, driver commit before wave 1)

`src/voxel/materials.ts` (done in C0):

```ts
export interface LogoRect {
  wall: string;     // material name of the substrate under the ink; shown where the logo has no ink
  origin: Vec3;     // world metres: bottom-left corner of the artwork as seen from outside
  width: number;    // metres along image right
  height: number;   // metres up
  outward: Vec2;    // world (x, z) unit outward normal of the wall
}
export interface MaterialDef {
  // ...existing fields unchanged...
  layer?: string;                    // texture layer name; default `name`; may be shared
  colour?: 'detail' | 'absolute';    // absolute: texel is the albedo (sRGB bytes); default detail
  wallAngle?: number;                // vertical faces map along (cos a, 0, sin a) = image right; v = world y
  logo?: LogoRect;
  base: number;                      // id of the base row whose gameplay numbers this row copies
}
export type Surface = Omit<MaterialDef, 'strength' | 'rocketResist' | 'shatters' | 'density' | 'price' | 'base'> & { base: keyof typeof M };
export function materialId(name: string): number; // throws on an unknown name
```

- `MATERIALS = [...base rows, ...SURFACES.map(resolve)]`, with `SURFACES` from `src/voxel/surfaces/index.ts`. `M` keeps ids 0-18.
- **Import rule.** Files under `src/voxel/surfaces/` and the tower group files import only types, `src/landmarks/towers/geometry.ts`, their own `.outlines.ts`, `src/config.ts` and `src/geo/project.ts`. They never import `materials.ts`, `kit.ts`, `towers/index.ts`, `registry.ts` or `structure.ts` at runtime.
- **Who edits `surfaces/index.ts`.** T1 wires the five group files and T4 its facades. T6 and TL rows give their exports to the driver, who wires them at merge.
- `src/config.ts`: `LANDMARK_Y = [-8, 300]`, used by `backdrop.ts` and `hook-wiring.ts` (done in C0).
- `src/world/registry.ts`: `BACKDROP_LANDMARKS` ends with `...HERO_LANDMARKS` (from `src/landmarks/towers/index.ts`).
- **Texture sources.** `scripts/texture-sources.json` keeps today's entries. Every new entry goes in a fragment `scripts/texture-sources.d/<task>.json` with the same shape, and T2 makes both scripts merge the fragments (a duplicate key is an error). Fields:

```jsonc
{ "generated": { "<layer>": { "surface": "...", "normalStrength": 2, "description": "...",
    "refs": "<dir under data/texture-refs/>",    // optional; default = surface
    "span": 12,                                   // metres covered by the square swatch; equals the materials' tile
    "colour": "absolute" } },                     // optional; default detail
  "logos": { "<layer>": { "src": "logos/building/<file>.svg" } } }   // under data/texture-refs/; names start "logo-"
```

- Hero ids fixed now (MB-16): `mbfc-t2` (OSM `way/116905042`) and `marina-bay-residences` (`way/116905045`).
- **C0 tests:**
  - `tests/voxel/materials.test.ts`: the existing tests, scoped to the 19 base rows, plus `ids under 256`, `names are unique`, `every row keeps the gameplay numbers of its base row`, and `materialId`.
  - `tests/world/zone-landmarks-frozen.test.ts`: per zone landmark, its cell count and a hash over (cell, gameplay numbers, exact id for Anchor/Stone/Paving/Soil/Glass), equal to constants recorded from the `efa24ae` code.

## Review Focus

1. **A hero piece lost or floating after activation:** a canopy, link or podium dropped by the landmark's own island pass, or one whose support activates later. → T1 tests `activation keeps the geometry`, `every hero stands on its own footing`, `hit order does not matter`.
2. **Two owners for one shape:** an OSM outline or part not listed in a hero's `osm`, or two heroes overlapping. → T1 tests `no extruded footprint overlaps a hero` and `heroes do not overlap`.
3. **A logo seen from inside, from above, on a slab band, or mirrored.** → T2 tests `ink only on exterior faces`, `logo reads left to right from outside` (both voxel sizes), T1 test `logos cover every exterior substrate`, and the P1 rendered probe check.
4. **Textures off, failed, or a layer not built yet:** buildings show their mean colour, and logos show their wall's colour, never a grey 128 texel or an ink patch. → T2 tests `a missing or neutral layer falls back to the material colour` and `logo rows carry their substrate's colour`.
5. **A logo on a falling piece** keeps its mapping. → T2 test `debris keeps the logo mapping` through `debrisMesh`, and the P1 rendered check on rotated debris.

---

## Waves and routing

| Wave | Tasks | Notes |
|---|---|---|
| 0 | C0 (driver) | On `v4-bay-frontage`. Contracts and tests; the spec review's round 2. |
| 1 | T1, T2, T3 | Worktrees off C0. In parallel, the driver runs T5 (logo inventory) and T7 (landmark review). |
| 2 | H1a (after T1, T5), T4 (after T2) | |
| P1 | Pilot checkpoint (driver) | Needs H1a and T2 merged. H1b and H2-H5 start only after its perf part passes. |
| 3 | H1b, H2-H5, T6 (after T1, T5), TL-* (after T7), T9 (after H1a) | As slots free up. |
| 4 | T8, T10, T11 (driver), T10b (driver), then T12 | T12 runs on the commit pinned after T11. |
| optional | H6 `extra`: Republic Plaza, One Marina Boulevard (NTUC logo) | Only if time allows after T11, with the H template, before T10b. |

Routing:

- `deep_reasoner`: T1, T2, H1a, H1b, H3, and T1b if P1 opens it
- `fast_worker`: T3, T4, H2, H4, H5, T6; each TL-* is routed by the driver when created
- `e2e_tester`: T9, T12
- driver: C0, T5, T7, P1, T8, T10, T10b, T11, and every merge, including the shared files `src/main.ts`, `src/game/hook-wiring.ts`, `src/voxel/surfaces/index.ts`

---

### Task 1: Tower kit

**Files:**
- Create:
  - `src/landmarks/towers/types.ts`, `geometry.ts`, `kit.ts`;
  - empty group files `marina-south.ts`, `collyer-quay.ts`, `raffles-place.ts`, `marina-centre.ts`, `raffles-city.ts` (each `export const FAMILIES: FacadeFamily[] = []; export const TOWERS: TowerConfig[] = [];`);
  - `src/world/shell.ts`;
  - `scripts/hero-outlines.ts`.
- Modify:
  - `src/landmarks/towers/index.ts`: `HERO_LANDMARKS` = every group's `TOWERS.map(tower)`;
  - `src/voxel/surfaces/index.ts`: spread `towerSurfaces(FAMILIES, TOWERS)` per group, importing the group files and `geometry.ts` directly, never `towers/index.ts`;
  - `src/world/structure.ts`: calls `shellCell`;
  - `src/voxel/writer.ts`: `voxelSize` and `paint`;
  - `CLAUDE.md`: a Landmarks bullet for the kit; `hero-outlines` in the data scripts list.
- Test:
  - `tests/landmarks/towers-kit.test.ts` (fixtures);
  - `tests/landmarks/towers.test.ts` (data-driven over the real `HERO_LANDMARKS`; vacuous until H rows land);
  - `tests/voxel/writer.test.ts`, `tests/world/structure.test.ts` (existing tests stay green).

**Interfaces:**
- Consumes: C0 `Surface`, `materialId`, `HERO_LANDMARKS`, `LANDMARK_Y`.
- Produces, `writer.ts`:
  - `get voxelSize(): number`;
  - `paint(min: Vec3, max: Vec3, sample: (p: Vec3, current: number) => number): void`: like `fill`, but `sample` also gets the cell's current material and returns the new one, or -1 to leave it.
- Produces, `shell.ts` (imports nothing from `registry.ts`): `shellCell(level: number, top: number, storey: number, edge: boolean, core: boolean, wall: number, roof: number): number`. It returns -1 for air. `buildStructure` and the kit both call it; the caller computes `level` and `top` in voxels from its voxel size, `edge` from four neighbour samples at ±voxel size, and `core` from the core radius.
- Produces, `types.ts`. The builder may add fields but not rename these:

```ts
export interface Polygon { outer: Vec2[]; holes: Vec2[][] }
export interface FacadeFamily {
  name: string;                       // materials are named `${name}@${bucket}`
  base: 'Glass' | 'Concrete' | 'Steel' | 'Stone' | 'White' | 'Frame';
  layer: string;                      // texture-sources "generated" key
  rgb: [number, number, number];      // layer mean, sRGB bytes (T8 updates it from the manifest)
  tile: number;                       // = the swatch span in metres
  roughness: number;
  metalness: number;
}
export interface Section {
  outline: Polygon;                   // local metres
  base: number;                       // metres above LEVELS.land
  top: number;
  setbacks?: { from: number; inset: number }[];   // from height `from` up, the outline shrinks by `inset` m
  facade: string;                     // FacadeFamily.name, or a base material name ('Concrete')
  solid?: boolean;                    // default false: shell rule (skin, 4 m slabs, core)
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
  layer: string;                      // 'logo-<brand>' from the T5 inventory
  section: number;
  facing: number;                     // compass bearing of the wall's outward normal (0 = N, 90 = E)
  along?: number;                     // metres from the wall's midpoint toward image right
  centre: number;                     // metres above land
  width: number;
  aspect: number;                     // artwork width / height, from the T5 inventory
}
export interface PartWriter { /* VoxelWriter's box, prism, cylinder, sphere, tube, fill, at, with material names */ }
export interface CustomPart { name: string; overhang?: boolean; build(p: PartWriter): void }
export interface TowerConfig {
  id: string;
  osm: string[];                      // replacesOsm: every outline and part it draws; each id owned by one hero only
  origin: { lat: number; lon: number };
  sections: Section[];
  crown: Crown & { section?: number }; // default: the last section
  logos?: LogoPlacement[];
  custom?: CustomPart[];
}
```

- Produces, `geometry.ts` (pure):
  - `toLocal(p: Polygon, origin: { lat: number; lon: number }): Polygon`: world metres to local (subtract `project(origin)`).
  - `wallBucket(angle: number): number`: degrees, a multiple of 15 in [0, 180).
  - `towerSurfaces(families: FacadeFamily[], towers: TowerConfig[]): Surface[]`:
    - one facade row per (family, bucket) used;
    - one logo row per (logo, substrate) for every material that has exterior voxels inside the logo rectangle (facade rows, slab Concrete, roof).
    - Logo rows are named `logo:<tower id>:<index>@<substrate name>`. Each has `colour: 'absolute'`, the exact `wallAngle`, `logo.wall` = the substrate name, `base` = the substrate's base, and `rgb` = the substrate's `rgb`.
  - `logoOnWall(args: { name: string; layer: string; origin: { lat: number; lon: number }; rotY: number; a: Vec2; b: Vec2; centre: number; width: number; aspect: number; substrates: string[] }): Surface[]`: the same rows for a hand-built landmark's wall from `a` to `b` (local metres; outside on the left of a→b seen from above with north up). T6 uses it.
- Produces, `kit.ts`:
  - `tower(c: TowerConfig): Landmark` (layer `'backdrop'`, `placement` from `origin` with `rotY: 0`, `replacesOsm: c.osm`). Constructing it builds nothing.
  - `paintLogo(w: VoxelWriter, rows: Surface[]): void`: through `paint`, turns each exterior voxel inside the rectangle whose material is a row's `logo.wall` into that row.
- Produces, `scripts/hero-outlines.ts`: `npx tsx scripts/hero-outlines.ts <group> <osm>...` writes `src/landmarks/towers/<group>.outlines.ts`. It exports `OUTLINES: Record<string, { polygons: Polygon[]; height: number; minHeight: number }>` in world metres, with every polygon of each id.
- **Build order and precedence:**
  1. Sections in config order; a later section wins where they overlap.
  2. The crown, replacing the top of its section.
  3. Custom parts.
  4. Logos, last.
  Facade voxels take the family row of the nearest outline edge's bucket. Rasterise per section through the section's own bounds, never one full-height box per tower (the pilot measures this).
- **Footing rule:** every tower and podium stands on its own footing from ground level. A link, bridge or canopy is part of one config and carries its own columns. No hero relies on another landmark or OSM building for support.

- [ ] **Step 1: Failing tests.**
  - `towers-kit.test.ts` injects a fixture group through `vi.mock` of `src/landmarks/towers/marina-south.ts`, so the fixture rows land in `MATERIALS`. Fixtures:
    - a 290 m rectangle at 37° to the grid (off-bucket) with a stepped crown and a logo spanning two slab bands;
    - a tower and a separate podium-on-columns joined by a link carried by the podium.
  - Fixture tests:
    - `writer paint sees the current material`, and `voxelSize` is 1 or 0.5.
    - `structure rule`: same cells as `buildStructure` on the same outline.
    - `reaches 290 m in the backdrop`: the 1 m backdrop mesh's max y ≥ 289.
    - `facade rows follow the wall`: every facade voxel is `<family>@<wallBucket(edge)>` of its nearest edge.
    - `logos cover every exterior substrate`: inside the rectangle, every exterior voxel on the logo's face is a logo row (facade and slab alike), its `base` equals the base of what was there before, and non-exterior voxels are untouched. Checked at 1 m and 0.5 m.
    - `logo on its face`: the logo voxels' mean y is within 2 m of `centre`, and each faces within 75° of `facing`.
    - `activation keeps the geometry`: each fixture activated alone into an empty `GRID` grid gives no island. Its bounds are within 1.5 m of its 1 m backdrop bounds, and its volume is within 10 % of the backdrop volume.
    - `hit order does not matter`: tower then podium, and podium then tower, give no island and the same final cells.
    - `every hero stands on its own footing`: carve the podium's columns, then activate the tower: no island.
  - `towers.test.ts`, data-driven over every real hero:
    - `activation keeps the geometry` (as above);
    - `inside the OSM union`: every voxel lies within 1 m of the union of its `osm` polygons, except `overhang` parts;
    - `replacesOsm not extruded`;
    - `no extruded footprint overlaps a hero`: no `extrudable` footprint's outline overlaps a hero's outline union by more than 1 m²;
    - `heroes do not overlap`: no OSM id is in two heroes' `osm`, and no 1 m cell is solid in two heroes;
    - `logo on its face` for every logo;
    - `group files stay pure`: the import rule, checked by reading each group file's source;
    - `allowance`: each group's `towerSurfaces` row count is within its allowance.
- [ ] **Step 2:** `npx vitest run tests/landmarks/towers-kit.test.ts tests/landmarks/towers.test.ts tests/voxel/writer.test.ts` → FAIL.
- [ ] **Step 3:** Implement. Check the fixtures in previews: register them temporarily, run `npx tsx scripts/landmark-preview.ts <id> 1` and `... 0.5`, and do not commit the registration.
- [ ] **Step 4:** `npm test`, `npm run typecheck` and `npm run build` pass. Report the fixture tower's 1 m build time and 0.5 m activation time.
- [ ] **Step 5:** Commit `feat: tower kit for hero buildings (T1)`.

### Task 2: Texture pipeline and shader

**Files:**
- Modify:
  - `src/render/voxel-material.ts`, `src/render/voxel-textures.ts`, `src/render/texture-decode.worker.ts`;
  - `src/main.ts`: only the texture loading and binding block;
  - `src/game/hook-wiring.ts`: only `textures()`, whose `layers` counts layers, not materials;
  - `scripts/build-textures.ts`, `scripts/texture-math.ts`, `scripts/gen-textures.mjs` (fragments, `refs`, `span` stated in the prompt);
  - `public/tex/voxel-textures.json` (converted to v2 for the existing 19 layers, no image changes);
  - `CLAUDE.md` (Rendering bullet).
- Test: `tests/render/voxel-textures.test.ts`, `tests/render/voxel-material.test.ts` (new), `tests/scripts/texture-math.test.ts`, `tests/render/voxel-texture-contract.mjs`.

**Interfaces:**
- Consumes: the C0 material fields, the Definitions, and the texture-sources fragment schema.
- Produces:
  - Manifest v2: `{ size: 1024, layers: { name: string; colour: 'detail' | 'absolute'; mean: [number, number, number] }[], logos: { width: number; height: number; pad: number; layers: { name: string; aspect: number; mean: [number, number, number] }[] } }`.
  - TS twins of the shader functions, in `voxel-textures.ts` next to `faceFrame`:
    - `wallUv(p: Vec3, n: Vec3, def: MaterialDef): [number, number]`;
    - `logoUv(p: Vec3, n: Vec3, def: MaterialDef): [number, number] | null`.
  - `surfaceTable(materials: MaterialDef[], manifest: Manifest, neutral: readonly boolean[]): Float32Array`: the per-material lookup the shader reads. Its layout is the builder's call; a data texture is likely needed, because 256 materials × 3 `vec4` exceeds safe uniform counts.
- **Rules:**
  - **Wall mapping.** With `wallAngle`, every vertical face of that material maps u along image right and v = y. There is no face cutoff, so both stair normals map continuously.
  - **Logo ink** shows only where the face normal n has `dot(n, outward) > 0.2`. That keeps both stair normals of a 30° wall (dot 0.87 and 0.5) and drops inner, top and side faces.
  - **Where the logo has no ink** (alpha 0), the fragment uses the substrate's (`logo.wall`) layer, tile, wall mapping, roughness and metalness. Where it has ink, the logo's own.
  - **Absolute layers** store sRGB bytes, and the shader converts them to linear like the vertex colour. Detail layers keep today's encoding. Both arrays stay `NoColorSpace`.
  - **Logos** sit in their own array, sized within the GPU budget for ≥ 32 texels per metre measured on the content box. They have ≥ 8 px of transparent padding and map once over `logo`, with no repeat.
  - **Logo colour** does not fade with distance. Facade detail and normal keep today's behaviour.
  - **Fallbacks.** A layer that is neutral, missing from the manifest, or failed to upload is treated as detail with factor 1. The material shows its `rgb`, and a logo row shows its substrate's colour. A GPU allocation failure sets `textures().state` to `'failed'` and keeps the mean colours.
  - **build-textures:**
    - a missing scanned input gives a neutral layer, not a crash;
    - it measures all of `public/tex/` (manifest, logos, stale files) and fails over 70 MiB;
    - it never writes images from a worktree run into the commit (T2 commits no `public/tex/voxel/` images).

- [ ] **Step 1: Failing tests:**
  - `every material resolves to a layer or to neutral`.
  - `colour modes and means agree` (for layers the manifest lists): each material's `colour` equals its layer's. Absolute non-logo rows have `rgb` within 12 per channel of the layer `mean`.
  - `logo rows carry their substrate's colour` (Review Focus 4): each logo row's `rgb` equals its `logo.wall` row's `rgb`.
  - `logo rows match their artwork` (for logo layers the manifest lists): `width / height` is within 2 % of the layer's `aspect`.
  - `wall projection off-bucket`: a material with `wallAngle` = 30° on a 1 m staircase wall at 37°. Both stair normals give continuous u, with `|du/ds − cos 7°| < 0.01` along the wall and no jump at stair steps. v = y.
  - `opposite walls`: a facade row maps both walls of a slab (mirroring allowed). A logo row on the far wall returns null.
  - `logo maps once and reads left to right from outside`: at 1 m and 0.5 m, the rectangle's corners map to (0,0), (1,0), (1,1), (0,1) ± 0.01. u = 0 is on the left of a viewer facing the wall from outside. Points outside return null.
  - `ink only on exterior faces` (Review Focus 3): normals with `dot ≤ 0.2` (inner, top, side) return null. Both stair normals of a 30° wall return uv.
  - `a missing or neutral layer falls back to the material colour` (Review Focus 4): through `surfaceTable`.
  - `debris keeps the logo mapping` (Review Focus 5): `debrisMesh` on an island holding logo voxels. `logoUv` at each vertex's `texPos` equals the standing voxel's.
  - build-textures on fixtures (temp dir):
    - an absolute swatch round-trips its colour within 3, and its mean is recorded;
    - a logo PNG's alpha equals its ink coverage, with padding; its `aspect` is recorded;
    - a missing scanned input gives a neutral layer;
    - fragments merge, and a duplicate key fails;
    - over 70 MiB in `public/tex/` the run exits non-zero.
  - Update the manifest-order tests to v2 and say so in the commit.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm test`, `npm run typecheck`, `npm run build` pass. A browser smoke in `npm run dev` with `?tex=on` and `?tex=probe` shows no shader compile errors and the probe arrows upright on the existing landmarks.
- [ ] **Step 5:** Commit `feat: texture layer table, absolute colour, wall-frame and logo projection (T2)`.

### Task 3: Late-morning sun, AO under the quality scaler

**Files:**
- Modify:
  - `src/render/scene.ts`: sun, CSM fit, composer with `RenderPass`, `GTAOPass`, `OutputPass`;
  - `src/render/quality.ts`;
  - `src/main.ts`: only the render and quality wiring;
  - `src/game/hook-wiring.ts` and `src/types.ts`: `stats().ao`.
- Test: `tests/render/quality.test.ts`, `tests/render/scene-sun.test.ts` (new), `tests/render/ao.test.ts` (new)

**Interfaces:**
- Produces:
  - `export const SUN = { elevationDeg: 50, bearingDeg: 112.5 }` and `sunDirection(): Vec3` (unit, toward the sun) in `scene.ts`;
  - `QualityOptions.ao?: (on: boolean) => void` and the `Quality.ao: boolean` getter;
  - `stats().ao: boolean`.
  - `createAoPass(...)` (name the builder's): GTAO whose render targets are half the composer's drawing-buffer size in each axis. They stay half after every `composer.setSize` and every pixel-ratio change from `Quality`.
- Exposure, fog, hemisphere and AO settings are starting values. The driver tunes them in T11, so report the knobs exposed.

- [ ] **Step 1: Failing tests:**
  - `sun from the east-south-east at 50°`: `sunDirection()[1]` is within 0.01 of sin 50°. The compass bearing `atan2(x, -z)` is within 1° of 112.5°.
  - `AO targets are half size`: built without a GL context; `setSize(1600, 1000)` gives targets of 800 × 500, and a later `setSize(1200, 750)` gives 600 × 375.
  - `a slow window turns AO off before the scale drops`: AO on, one slow window → `ao` false and the scale unchanged; the next slow window lowers the scale.
  - `AO returns only at full scale`: AO comes back on after the scale is at its maximum and fast frames have held for `upDelay`, not before.
  - `AO does not flap`: alternating slow and fast windows toggle AO at most once per `upDelay`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Tests, typecheck and build pass. In a dev-server smoke:
  - CSM shadows fall from the ESE sun;
  - `stats().ao` is true at idle;
  - the GTAO targets' width, read from the console, is half the canvas drawing-buffer width.
- [ ] **Step 5:** Commit `feat: late-morning sun, half-resolution AO dropped first by the quality scaler (T3)`.

### Task 4: Generic facades

**Files:**
- Create: `src/voxel/surfaces/facades.ts`, `scripts/texture-sources.d/T4.json` (one detail-colour swatch per facade, with `refs`, `span` and a description from the CBD photos)
- Modify: `src/voxel/surfaces/index.ts`, `src/world/registry.ts` (`facadeMaterial`, `roofMaterial`)
- Test: `tests/world/facades.test.ts` (new)

**Interfaces:**
- Consumes: T2 (manifest v2 with missing layers mapping to neutral; without it, the old one-layer-per-material check fails).
- Produces `FACADES: Surface[]`. Each footprint keeps today's base; only the look changes:

| Today's pick | Variants (base) | Rule |
|---|---|---|
| Glass | `CurtainBlue`, `CurtainGrey`, `CurtainSilver` (Glass) | `seed % 3` |
| White | `Residential` (White), `Shophouse` (White) | Shophouse under 12 m; Residential otherwise |
| Stone | `Masonry` (Stone), `StoneClad` (Stone) | StoneClad at 40 m or more; Masonry otherwise |
| Concrete | `Precast` (Concrete) | always |

- Keep today's selection as a private `legacyPick(f)`. `facadeMaterial(f)` returns the variant of `legacyPick(f)` by the rule above.
- `roofMaterial`: a curtain wall at 60 m or more keeps its wall to the top, as Glass does today.

- [ ] **Step 1: Failing tests:**
  - `gameplay unchanged per building`: for every footprint in `buildings.json`, `MATERIALS[facadeMaterial(f)].base === legacyPick(f)`.
  - `deterministic`.
  - `every facade is used`: over `extrudable` of `buildings.json`, each of the 8 names is picked at least once.
  - `tall curtain walls keep their wall on the roof`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm test` (tower-fall and collapse unchanged), typecheck pass.
- [ ] **Step 5:** Commit `feat: eight generic facades, gameplay unchanged per building (T4)`.

### Task 5: Logo inventory (driver)

- [ ] For every logo face in the design table, find a photo dated 2025-26 that shows it. A logo with no dated evidence for a face is dropped from that face. This applies, for example, to CONRAD after the 2025 rename, and to OCBC, whose photo date is doubtful.
- [ ] Fetch the missing vector files. J.P. Morgan and Keppel are done in C0.
- [ ] Redraw OUE and the onerafflesplace wordmark as simple SVGs from the photos.
- [ ] Set "THE FULLERTON HOTEL" in a serif face, converted to paths.
- [ ] Make an "as on the building" SVG per layer in `data/texture-refs/logos/building/`: the colours seen in the photos (white letters, the Maybank yellow panel, lime onerafflesplace, and so on).
- [ ] Write the inventory into the research doc's section 6:
  - layer name, building, face, dated evidence;
  - source URL ("not traced" where the hash lookup failed);
  - aspect.
- [ ] Write `scripts/texture-sources.d/T5.json` with the `logos` entries.
- [ ] Commit `docs: logo inventory with dated evidence (T5)`.

### Tasks H1a, H1b, H2-H5: Hero groups

One task per group. Each builds its towers with the T1 kit from the research doc's notes and photos (`data/texture-refs/<slug>/`, absolute paths).

**Files (per group `<g>`, task `<t>`):**
- Create:
  - `src/landmarks/towers/<g>.outlines.ts` (generated);
  - `scripts/texture-sources.d/<t>.json`: one entry per family, `colour: "absolute"`, `refs` = the building's photo folder, and `span`. Families with the same curtain wall share one entry.
- Modify: `src/landmarks/towers/<g>.ts` (`FAMILIES`, `TOWERS`, custom parts)
- Test: `tests/landmarks/towers-<g>.test.ts`

**Interfaces:** Consumes T1 (`TowerConfig`, `tower`, `towerSurfaces`, `toLocal`, `scripts/hero-outlines.ts`) and the T5 inventory (layer names, aspects, which faces).

**Rules:**
- One `TowerConfig` per tower. A podium that joins towers is its own config (`<complex>-podium`) with its own columns. Links and canopies belong to one config. The T1 footing rule applies.
- Heights: use the research height marked [S]. Where only floors are sourced, use 3.3 m a floor plus the podium. For MBFC, use the Wikipedia list (T1 192, T2 245, T3 239).
- Logos only where the T5 inventory has dated evidence for that face.
- At 1 m the silhouette must read; finer parts may appear only at 0.5 m.
- Stay within the group's allowance.

**Groups, ids and checks** (each check is one test; heights ± 2 m on the top solid voxel, masts excluded):

| Task | Ids | Height checks | Crown and shape checks | Logos (subject to T5) |
|---|---|---|---|---|
| H1a `marina-south` (pilot) | `mbfc-t2`, `marina-bay-residences` | 245, 227 | T2: on the bay face the top is ≥ 3 m higher mid-face than at the ends. `MB-16 shot hits the roof`: a ray straight down at the OSM centroid of `way/116905042` hits `mbfc-t2` above 200 m at 1 m and 0.5 m. `MB-16 control cell is solid`: the cell `e2e/support/first-hit.ts` picks is solid in the 0.5 m activated build. | HSBC (T2) |
| H1b `marina-south` | `mbfc-t1`, `mbfc-t3`, `marina-bay-suites`, `the-sail-marina-bay`, `the-sail-central-park`, `asia-square-t1`, `asia-square-t2`, `one-raffles-quay-north`, `one-raffles-quay-south` | 192, 239, 227, 245, 215, 229, 221, 245, 140 | T1: the bay-side half of the crown is ≥ 4 m above the landward half. T3: a ≥ 1 m inset storey within 15 m of the top. Sail: each tower's top 10 m holds < 35 % of its mid-height area. ORQ North: a ≥ 1 m inset storey within 12 m of the top. | Standard Chartered (T1), DBS (T3), Deutsche Bank (ORQ) |
| H2 `collyer-quay` | `oue-bayfront` (carries OUE Link on its own columns), `oue-tower`, `ocean-financial-centre`, `fullerton-bay-hotel`, `clifford-pier`, `customs-house`, `16-collyer-quay`, `maybank-tower` | OFC 245, Customs House tower 23, 16 Collyer Quay 166, Maybank 175 | OUE Bayfront: solid fraction < 60 % in the top storey (loggia) and < 30 % at land + 1-3 m (columns). OUE Tower: drum radius > 1.3 × shaft radius. OFC: the curved face's outline area shrinks with each 5 m over the top 20 m. Clifford Pier: the ridge is ≥ 3 m above the eaves. 16 Collyer Quay: a half-cylinder prow and a mast ≥ 10 m above the roof. Maybank: the bounding-box corners are empty at mid-height. | OUE, Keppel (OFC), Revolut, Maybank |
| H3 `raffles-place` | `one-raffles-place-t1`, `one-raffles-place-t2`, `uob-plaza-one`, `uob-plaza-two`, `uob-plaza-podium`, `ocbc-centre`, `capitaspring` | 280, 209, 280, 162, -, 197.7, 280 | One Raffles Place T1: two prisms whose tops differ by ≥ 5 m. UOB One: the top tier's outline is turned 10-35° from the bottom tier's, and the top 8 m is < 50 % solid. UOB podium: stands on its own four columns. OCBC: half-cylinder ends at mid-height, and three sections with setbacks. CapitaSpring: a ≥ 8 m band between 100 and 160 m that is < 40 % solid and holds Foliage, and an open crown. | onerafflesplace, UOB (One and Two), OCBC, J.P. Morgan |
| H4 `marina-centre` | `mandarin-oriental`, `parkroyal-marina-bay`, `marina-square`, `pan-pacific`, `ritz-carlton-millenia`, `conrad-marina-bay`, `millenia-tower` | Millenia apex ≥ 210 | Mandarin Oriental: triangular plan (area < 0.7 × bounding box). Parkroyal: the bay face bows out ≥ 3 m. Pan Pacific: the disc is wider than the tower's half-width. Ritz-Carlton: a plain slab with a flat roof. Conrad: ≥ 2 stepped slabs. Millenia: the extent 5 m below the apex is < 25 % of the extent at the pyramid base. | Mandarin Oriental fan and wordmark, Pan Pacific crest and wordmark, CONRAD; none on the Ritz-Carlton |
| H5 `raffles-city` | `swissotel-stamford`, `fairmont-singapore`, `raffles-city-tower`, `raffles-city-podium`, `south-beach-north`, `south-beach-south` | 226, -, 158, -, 218, 218 | Swissôtel: at mid-height the radius from the centre varies < 15 %. Fairmont: half-cylinder ends. South Beach: an open frame crown on each tower (the top 10 m is < 50 % solid) and a canopy carried by one tower's config. | none |

- [ ] **Step 1:** Run `npx tsx scripts/hero-outlines.ts <g> <osm ids from the research doc>`. H1b re-runs it for the whole group. Resolve the research doc's data gaps (for example which OSM way is Marina Bay Suites) against a map and the photos, and note each answer in the commit body.
- [ ] **Step 2: Failing tests:** the task's height and crown checks above, plus `every tower in the task is registered in HERO_LANDMARKS`.
  - H1a also updates `OSM samples` in `tests/world/activate.test.ts`: `way/116905042` is a hero now, so the sample becomes another backdrop tower over 150 m. Say so in the commit.
- [ ] **Step 3:** Run → FAIL. **Step 4:** Write the configs. Iterate with `npx tsx scripts/landmark-preview.ts <id> 1` and `... 0.5` against the photos until silhouette, setbacks, crown and podium match. Leave the final previews in the worktree's `.handoff/evidence/<t>/`.
- [ ] **Step 5:** `npm test` (T1's data-driven tests and the activation `it.each` now cover the task), typecheck and build pass. Report the 1 m build time of each tower and the 0.5 m activation time of the biggest.
- [ ] **Step 6:** Commit `feat: <group> hero buildings (<t>)`.

### Pilot checkpoint P1 (driver)

After H1a and T2 are merged:

- [ ] **Startup.** Time `landmarkBoxes` over all `BACKDROP_LANDMARKS` on the main thread, and the backdrop worker's build of `mbfc-t2`. Project both to all 40 heroes from their volumes.
  - If the projected startup pushes ready past 6.0 s, open **T1b** (`deep_reasoner`): the backdrop worker returns each landmark's column boxes with its tile, so the main thread no longer rebuilds landmarks.
- [ ] **First hit** on `mbfc-t2` (`.handoff/firsthit-probe.mjs`, updated to `landmark:mbfc-t2`):
  - the worker build and mesh time;
  - the reply size;
  - the main-thread apply time;
  - hit-to-hidden ≤ 600 ms;
  - worst frame ≤ 100 ms within 2 s;
  - confirmed hit, activation and damage.
  A miss opens T1b, or a fix round on T1, for the part that is slow.
- [ ] **Rendered logo check** with `?tex=probe`: on `mbfc-t2`'s logo face the probe arrow is upright and not mirrored. Check it before the hit, after activation, after a carve through the logo, and on a rotated surviving debris piece. Save the screenshots in `.handoff/evidence/P1/`.
- [ ] Record the numbers in the goal file. H1b and H2-H5 start when the startup and first-hit parts pass. The logo check must pass before T8.

### Task 6: Fullerton Hotel lettering

**Files:**
- Create: `src/landmarks/fullerton-lettering.ts`. It is pure under the C0 import rule and exports `FULLERTON_LETTERING: Surface[] = logoOnWall(...)`, with the frieze substrates.
- Modify: `src/landmarks/fullerton.ts`: `build` ends with `paintLogo(w, FULLERTON_LETTERING)`.
- Test: `tests/landmarks/backdrop-west.test.ts` (its Fullerton block).
- The driver wires the export into `surfaces/index.ts` at merge.

**Interfaces:** Consumes T1 `logoOnWall` and `paintLogo`, and the T5 layer `logo-fullerton-hotel`.

- [ ] **Step 1: Failing test** `lettering on the portico frieze`: the logo rows' voxels sit on the Fullerton's bay-facing portico frieze. Their mean y is within 1 m of the frieze centre. Their width is within 2 m of the frieze's lettered span.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement (frieze position and size from the photos). **Step 4:** Tests and typecheck pass.
- [ ] **Step 5:** Commit `feat: THE FULLERTON HOTEL lettering (T6)`.

### Task 7: Landmark review (driver)

- [ ] Give each of the 20 landmark ids a verdict: keep, retexture only, or rebuild. The ids are 5 zone and 15 backdrop. The three bridge ids share one sheet. The bar is ArtScience.
  - References: a photo dated 2024-26 per landmark, saved under `data/texture-refs/<landmark>/`. NS Square is compared with the architects' renders approved in v3, because it is unfinished.
  - Render each from a matching view (`.handoff/look-v2.mjs`; add views where needed) and put each render next to its reference.
- [ ] Zone landmarks can only be "keep" or "retexture only". A retexture may not replace Anchor, Stone, Paving, Soil or Glass, and the frozen test stays green unchanged.
- [ ] For each verdict other than keep, create a `TL-<id>` task following Task 4 of `plan_perf-breakable-bay.md`:
  - files: its module, its test block, its own `src/voxel/surfaces/landmark-<id>.ts` (pure; the driver wires it), and `scripts/texture-sources.d/TL-<id>.json`;
  - references: absolute photo paths;
  - 3-5 named shape checks, using the Definitions;
  - previews in the worktree's `.handoff/evidence/TL-<id>/`;
  - the activation `it.each` stays green;
  - if it is the Esplanade, T9's MB-06 step applies.

### Task 8: Swatches and texture build (driver)

- [ ] **Inventory check** on the merged branch, before any generation: material rows < 256, layer pairs ≤ 55, and each task within its allowance. Project the GPU MiB and the download MiB from the counts. Stop and re-plan if any budget would be missed.
- [ ] Run `npm run gen-textures` in the main checkout. Every swatch has its prompt in `data/tex-src/gen/prompts/`.
- [ ] Review each swatch against its photos: frontal, no perspective, no baked light, tileable, and the stated span. Regenerate any that fail, at most 3 tries each.
- [ ] If codex-cli fails, check the OpenAI price page and log spend before the first paid call. Stop at US$20.
- [ ] Run `npm run build-textures`:
  - `public/tex/` ≤ 70 MiB;
  - no material other than Air maps to neutral;
  - update each family's `rgb` to its manifest mean, so `colour modes and means agree` passes.
- [ ] Commit `public/tex/` and the `rgb` updates: `feat: hero, facade and logo textures (T8)`.

### Task 9: Acceptance gate (write)

**Files:** `e2e/features/demolition.feature`, `e2e/demolition.spec.ts`, `e2e/support/first-hit.ts`, `e2e/support/esplanade.ts`, `e2e/QA.md`

- [ ] MB-16:
  - `TOWER_2.item` becomes `landmark:mbfc-t2` and `RESIDENCES.item` becomes `landmark:marina-bay-residences`.
  - The shot and the control cell rule stay as they are; H1a's tests guarantee they hit and are solid.
  - Nothing else changes. Update the feature text to match.
- [ ] MB-06: only if T7 retextures or rebuilds the Esplanade.
  - The helper's glass test becomes "a material whose base is Glass" instead of `=== M.Glass`.
  - On a rebuild, re-pick the control cell from the new geometry by the same rule.
  - Thresholds and scenario text do not change.
- [ ] The driver reviews the scenarios against the design and records the new feature hash in `.handoff/e2e-reviewed-feature-v4.sha256`.

### Task 10: Integration and driver budgets (driver)

- [ ] Merge all branches. Run `npm run typecheck && npm test && npm run build`.
- [ ] Update `.handoff/perf-probe.mjs` to:
  - record `readyAt`;
  - require `textures().state === 'bound'`;
  - sample `stats().ao` every second of the idle window and fail if it is ever false.
- [ ] Run it, median of 3:
  - ready ≤ 6.0 s;
  - idle p50 ≤ 12 ms at the spawn view.
- [ ] Run `.handoff/firsthit-probe.mjs` on `landmark:mbfc-t2`, median of 3. Within the 2 s window, it must confirm a hit, activation and damage, with:
  - worst frame ≤ 100 ms;
  - hit-to-hidden ≤ 600 ms.
- [ ] Measure all of `public/tex/` (≤ 70 MiB). Compute the GPU arrays from the manifest dimensions, mips included (≤ 800 MiB). Over 800 MiB, KTX2/Basis is its own reviewed task.
- [ ] Profile any miss and send a fix round to the owning task.

### Task 11: Look tuning and visual sign-off (driver)

- [ ] Before tuning, define two fixed promenade views in `.handoff/look-v2.mjs`:
  - `promenade-cbd`: from the Esplanade waterfront toward the CBD;
  - `promenade-centre`: from the MBS promenade toward Marina Centre.
  Record their camera positions in the goal file.
- [ ] Tune exposure, tone mapping, fog and hemisphere against photos P1, P5 and P6 (research section 5). Check the water and the sky.
- [ ] Fly the distant skyline views and check for moiré or shimmer from the new facade textures. A fix goes to T2's owner.
- [ ] Make one sheet per hero entry (the 25 in the design table, each covering its config ids) and per non-keep landmark verdict: the render next to its dated photo. Make new sheets for ArtScience and NS Square under the new sun.
- [ ] Take both promenade captures at 1600 × 1000.
- [ ] Show the user. Record their OK, and which logos they judged recognisable, in the goal file. Send a fix round where they say no.

### Task 10b: Budgets on the final commit (driver)

- [ ] After T11 tuning (and H6, if added), pin `<sha1>` and re-run T10's probes and size checks on it. Every budget holds there.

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
