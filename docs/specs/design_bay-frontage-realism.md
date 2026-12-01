# Bay frontage realism, logos, lighting: design

Status: approved by the user 2026-12-01; revised after spec review round 1 (all findings accepted). Scope picked by the user ("A, keep logos, it's a personal project"). The user said "Proceed" to the approaches below. After the builder check, the user picked a late-morning sun from the east, frozen zone landmark shapes, logos only where the 2025-26 photos show them, and merging `v3-perf-bay` into `main` first (done: `main` is at `efa24ae`). Parent specs: [design_voxel-marina-bay.md](design_voxel-marina-bay.md), [design_textures-weapons-help.md](design_textures-weapons-help.md), [design_perf-breakable-bay.md](design_perf-breakable-bay.md). Everything in them still holds unless this doc says otherwise. Research: [bay-frontage-buildings.md](../research/bay-frontage-buildings.md) (hero set, shapes, logos, photos), [texture-sources.md](../research/texture-sources.md).

## Intent

- In the user's words: raise the modelling detail and how real things look. "The latest ArtScience Museum looks good and should set the bar for all building structures." Bank logos on skyscrapers and the main hotel logos (Mandarin Oriental, Ritz-Carlton) "should be recognisable". Textures come from the latest photos. "High-resolution, photo realistic (as much as possible)."
- Personal learning project. Copyright and trademarks of photos and logos are not a concern (user).

## Where it stands today

- 16 hand-built landmarks. The other ~2,480 buildings, every CBD tower and hotel included, are OSM footprints extruded into prisms.
  - `facadeMaterial()` gives a tower of 40 m or more Glass, White or Stone at random.
  - All glass towers share one texture ([after-cbd.png](../../.handoff/look-v2/after-cbd.png)).
- Textures:
  - one 1024² layer per material id, in two texture arrays (albedo detail; normal plus roughness);
  - 19 layers, 22 MB of WebP;
  - albedo stores a detail factor (byte / 128) multiplied onto the vertex colour;
  - mapping is planar on the voxel face's own axes.
- Lighting: ACES tone mapping at exposure 0.75, hemisphere light, CSM sun shadows, exponential fog, sky for reflections only. No post-processing.

## Goals

1. From the promenade, the bay frontage reads as the real skyline. Each hero building has its own massing, crown and facade.
2. Bank and hotel logos sit where the real ones are, recognisable from across the bay, and break with the wall they are on.
3. Buildings outside the hero set lose the one-glass-texture look.
4. Light and haze look closer to a daytime photo of the bay: less washed out, with contact shading in corners and under overhangs.

## Non-goals

- Finer voxels anywhere. The zone stays at 0.5 m and the backdrop at 1 m.
- Hand-modelling buildings outside the hero set.
- Reshaping the breakable zone landmarks (MBS, Helix, LV Maison, IR2 site). The collapse tests measure them, so their shapes are frozen this round (user). An MBS remodel can be its own later round.
- Logos the real buildings do not carry. The Ritz-Carlton and MBS towers stay without one, as in the 2025-26 photos (user).
- Extending `WORLD_BOX`. Suntec City, The Gateway and DUO stand just north of it and would fill the skyline behind Marina Centre (research, section 7). That is a follow-up, because it needs a new OSM fetch and a bigger `GRID` (my call).
- Interiors, night lighting, lit signage, light shows.
- Photo projection of whole facades (rejected in the textures design: baked light and perspective).
- Tool and weapon changes. Dropped from this round by the user (2026-12-01).

## Anti-goals

- A logo that reads wrong: mirrored, sheared across a voxel staircase, smeared, or floating after its wall is gone.
- Moiré or shimmer on the distant skyline from the new facade textures.
- Breaking any existing perf target: playable within 15 s, 60 fps idle, 30 fps during a full collapse.
  - No threshold in MB-01 to MB-16 loosens.
  - MB-06 and MB-16 change only as written under Testing.
- Hero buildings that drop, shift or change shape when they activate on first hit. The activation property tests apply to every hero building.
- Any change to how the zone landmarks collapse. Their solid cells and the gameplay numbers of their materials stay exactly as they are.

## Constraints

- Everything in the parent specs:
  - frontend tasks load the `threejs-webgl` and `modern-web-guidance` skills first;
  - meshing and collapse stay in workers;
  - `.env.local` stays script-only;
  - `window.__marina` stays in sync.
- Image generation:
  - `baoyu-image-gen --provider codex-cli` (ChatGPT subscription) first.
  - The OpenAI API only as a fallback, capped at US$20. That is about 100-150 high-quality 1024² images at OpenAI's listed $0.13-0.17 each. Check the price page before the first paid call.
  - Spend is logged in the goal file.
- Reference photos and logo source files stay local (`data/texture-refs/`, gitignored). Only generated or rasterised textures ship.

## Approaches

| Area | Considered | Picked |
|---|---|---|
| Scope | **A.** The bay frontage: review the 16 landmarks, hand-build 20-25 hero buildings, better generic facades for the rest. **B.** Only buildings that carry logos. **C.** Every tower over ~100 m. | **A, user.** B leaves prisms between the logos. C is several times the work, and many of those towers stand behind others. |
| Hero shapes | A tower kit (config per building, one generator, small custom functions where needed). One module per building. Voxelise real 3D models (Google photoreal tiles, Sketchfab). | **Tower kit** (my call, user OK). Per-building modules repeat the slab, core and footing code 25 times. Google's terms forbid storing or deriving from its tiles, and Sketchfab covers few of these towers. |
| Logos | Texture on the facade voxels, as an overlay layer projected along the real wall. Separate flat sign meshes in front of the facade. | **Overlay texture** (my call, user OK). Sign meshes keep floating once the wall behind them is gone, and they do not fall with debris. |
| Lighting | Tune exposure, haze and sky light, plus half-resolution screen-space AO under the quality scaler. Tune only. | **Tune plus AO** (my call, user OK). Contact shading is much of what makes the reference engine look solid. |

## 1. Hero buildings

### The set

From the research doc, section 1. Per-building shape, facade, colours, OSM ids and photos are there. Logos follow section 4 of the research doc and show what was on the building in 2025-26 photos.

| # | Building | Logo(s) |
|---|---|---|
| 1-5 | MBFC Towers 1-3, Marina Bay Residences, Marina Bay Suites | T1 Standard Chartered, T2 HSBC, T3 DBS |
| 6 | The Sail @ Marina Bay | - |
| 7 | Asia Square Towers 1 and 2 | - |
| 8 | One Raffles Quay | Deutsche Bank |
| 9 | OUE Bayfront, OUE Tower, OUE Link | OUE |
| 10 | Ocean Financial Centre | Keppel |
| 11 | Fullerton Bay Hotel, Clifford Pier, Customs House | - |
| 12 | 16 Collyer Quay | Revolut |
| 13 | One Raffles Place Towers 1 and 2 | onerafflesplace wordmark |
| 14 | UOB Plaza One and Two | UOB (both) |
| 15 | Maybank Tower | Maybank (yellow panel) |
| 16 | OCBC Centre | OCBC |
| 17 | CapitaSpring | J.P. Morgan |
| 18 | Mandarin Oriental | fan mark and wordmark |
| 19 | Parkroyal Collection Marina Bay and Marina Square | - |
| 20 | Pan Pacific | crest and wordmark |
| 21 | The Ritz-Carlton Millenia | - (none on the real building) |
| 22 | Conrad Singapore Marina Bay | CONRAD (vertical, red) |
| 23 | Millenia Tower | - |
| 24 | Raffles City (Swissôtel, Fairmont, Raffles City Tower) | - |
| 25 | South Beach (JW Marriott) | - |
| landmark | The Fullerton Hotel (already built) | "THE FULLERTON HOTEL" gilt lettering on the portico frieze |

- Republic Plaza and One Marina Boulevard (NTUC logo) are the first to add if time allows (research).
- Data gaps are resolved by the builder (my call, minor):
  - which OSM ways are Marina Bay Residences and Marina Bay Suites: check against a map and photo P1;
  - hotel heights where only floors are sourced: 3.3 m a floor plus the podium;
  - MBFC tower heights: use the Wikipedia list (T1 192, T2 245, T3 239) over OSM.

### Tower kit

Location `src/landmarks/towers/` (my call).

- **What a hero building is.** A `Landmark` in `BACKDROP_LANDMARKS`, made by one kit function from a config entry. Its `placement.replacesOsm` lists every OSM element it draws, so those are no longer extruded.
- **Config per building:**
  - sections: each an outline (OSM footprint ids, or a polygon in local metres), a base and top height, and optional setbacks per height band;
  - crown: a kind (flat, stepped, sloped, arc, pyramid, disc, open frame, garden) and its numbers;
  - podium and canopy;
  - facade material per section;
  - logos (see 3).
- **Structure** follows the same rules as the activated OSM shells: facade skin, slabs every 4 m, concrete core, anchor footing. The kit calls the existing code and does not copy it. A hero building breaks like any activated building.
- **Height.** The backdrop landmark grid stops at y = 260 m (`LANDMARK_Y` in `src/world/backdrop.ts`). Raise it to `GRID`'s 300 m so the 280 m towers fit.
- **Custom functions** cover what the kit cannot express (for example OCBC Centre's half-cylinder ends, the Sail's knife-edge tops, UOB Plaza's rotated octagons). Use them sparingly, and name each use in the config.
- **The bar is the ArtScience Museum.** From the promenade and the existing look views, the silhouette, setbacks, crown and podium match the dated photos. The driver checks this side by side with the photo, as was done for ArtScience. At 1 m (not yet hit) the silhouette must read; finer features may only appear once the building activates at 0.5 m.

### Landmark review

- The driver renders each landmark next to a recent photo from a similar viewpoint. The registry has 20 landmark ids (5 zone, 15 backdrop), and the three bridges share one sheet. NS Square is still being built, so it is compared with the architects' renders approved in the last round.
- A backdrop landmark that falls short of the bar is rebuilt from photos in its own module, as ArtScience was. The verdict per landmark goes in the goal file.
- The zone landmarks (MBS, Helix, LV Maison, IR2 site, and ArtScience, the approved bar) keep their shapes (user). They can only get new facade textures, through new material ids whose gameplay numbers equal the ones they replace. Anchor, Stone, Paving, Soil and Glass are never replaced there, because game code compares those ids by value (collapse, support, charge placement, the MB-06 helper).
- Some backdrop landmarks may only need facade textures too (the Flyer, for example).
- The Fullerton Hotel gets its lettering (section 3) whether or not it is rebuilt.

## 2. Generic facades

- Replace the Glass/White/Stone pick for non-hero buildings with 6-8 facade materials. The builder picks the set from the CBD photos. Candidates:
  - curtain walls in blue-green, dark grey and silver;
  - punched-window precast;
  - residential with balcony bands;
  - shophouse plaster;
  - older masonry.
- `facadeMaterial()` picks by height, OSM building type and seed. Roofs work as today.
- Each one is a new material id. Its gameplay numbers (strength, density, price, `shatters`) are copied from the material it replaces, and every building keeps the base it has today, so no building gets weaker or starts to shatter (spec review).

## 3. Facade and logo textures

### Sources

- **Hero and generic facades:** photo-referenced tileable swatches from `baoyu-image-gen` (codex-cli), through the same pipeline as `scripts/gen-textures.mjs` today. Each swatch:
  - is frontal, with no perspective and no baked light;
  - covers a known span (for example 4 floors by 4 bays), so its tile size in metres is known.
  - Towers with the same curtain wall share one swatch (for example the MBFC office towers).
- **Logos:** rasterised with `sharp` from the vector files in `data/texture-refs/logos/`. Always the real artwork, never generated.
  - The builder fetches the two source files the research did not save (J.P. Morgan, Keppel) and records every logo's source URL in the research doc's logo table.
  - Logos with no source file anywhere (OUE, the onerafflesplace wordmark) are redrawn as simple vectors from the photos.
  - The Fullerton lettering is set in a serif face.

### Rendering contract

The shader and `build-textures` change. The voxel and debris data contract stays as it is.

- **Several materials can share a layer.** A logo on four faces of a crown is four material ids and one texture. Today layer = material id; this adds a material-to-layer table.
- **Real colour.** Hero facade and logo layers carry their own colour. The existing detail-factor encoding cannot brighten more than 2x above the material colour, so white letters on dark glass would come out dim. These layers are flagged as absolute colour, and the shader uses their texel colour directly (my call, from the builder check). For hero facades, `MATERIALS[].rgb` is set to the layer's mean colour and stays the tone for particles, debris and the HUD. A logo material takes its wall's colour instead, so a building without textures shows no ink-coloured patch (spec review).
- **Projection along the real wall.** Hero facades and logos are projected in the building's own frame (its wall direction). Today's mapping uses the voxel face axes. The new one lets mullions and logos line up with walls that sit at an angle to the grid. A logo on a wall at 30° to the grid reads as one undistorted logo, not two sheared halves.
- **Logos are an overlay.** The logo layer's alpha holds its ink coverage. Where there is no ink, a logo voxel shows its wall's facade (colour, normal and roughness), so no rectangle shows around the logo. The logo maps once over its rectangle, with no repeat. A logo covers every outside voxel under its rectangle, slab bands included, and each keeps the gameplay numbers of what it replaced. Ink shows only on faces that point out of the wall.
- **Placement.**
  - A logo is defined by its building, face, centre height and width.
  - The kit writes logo material ids into the outside voxels under that rectangle: at 1 m in the backdrop, at 0.5 m once the building activates.
  - A logo goes on a face only if a photo dated 2025-26 shows it there (for example, CONRAD after the 2025 rename is unconfirmed).
  - Debris keeps the original position, so logos stay glued to falling pieces, as all textures do today.
- **Distance.** Detail and normal fade as texels go sub-pixel (existing). Logo colour does not fade, so logos stay readable across the bay.
- **Before textures load**, buildings show their material's mean colour, as today.

### Budgets (my calls)

- Download: `public/tex/` at most 70 MiB, every file counted (up from 30 MB). Textures keep streaming in after play starts.
- GPU memory for the texture arrays: the driver measures it. Over 800 MiB, the arrays switch to compressed textures (KTX2/Basis) as their own reviewed change. At about 10.67 MiB per 1024² layer pair with mips, that allows about 55 pairs plus the logo array; the plan splits it into allowances per task.
- Logos: at least 32 texels per metre of logo width. The widest logos are about 30 m, which is more than a 1024² layer holds at 64 texels per metre, so logos may use their own texture array size.
- Material ids stay under 256 (the id is one byte per vertex). The plan gives each task an allowance of rows.

## 4. Lighting

- **The sun moves to late morning (user).** About 50° up, from the east-south-east. This lights the CBD bay faces and their logos and the Marina Centre hotels' south faces, as in the reference photos. It replaces the parent design's "fixed late-afternoon sun from the west".
  - MBS's bay face goes into soft shade. Its glass still reflects the sky.
  - Re-fit the shadow cascades to the new direction, and check the water and sky against it.
  - ArtScience and NS Square were approved under the old sun, so they get new side-by-side sheets.
- Tune exposure, tone mapping, fog colour and density, and the hemisphere colours against daytime bay photos (P1, P5, P6 in the research doc).
- Add screen-space ambient occlusion (three.js `GTAOPass` or an equivalent) at half resolution.
- The automatic quality scaler drops AO before it lowers the render scale.
- Water and sky change only as far as needed to match the new exposure.

## Testing

### Unit (Vitest)

- **Per hero building:**
  - height within 2 m of the research height where that height is sourced;
  - voxels inside the union of its OSM outlines plus 1 m (except where the config names a custom overhang);
  - its named crown check (for example the Millenia pyramid apex above 210 m);
  - its `replacesOsm` elements are not extruded.
- **Activation property tests** (existing, run over `BACKDROP_LANDMARKS`) pass for every hero building: no falling island, bounds within 1.5 m, voxel count above 0.
- **Logos:** each logo's material ids sit on its listed face within 2 m of its listed centre height.
- **Textures:**
  - the material-to-layer table covers every material;
  - the projection maps a rectangle on a wall at 30° to the grid to one unsheared rectangle. Tested on a TypeScript twin of the shader function, kept in sync the way `faceFrame` is today.
- **Facades:** `facadeMaterial()` is deterministic and uses every generic facade at least once over the real OSM set.
- **Frozen zone landmarks:** for MBS, Helix, LV Maison, the IR2 site and ArtScience, the set of solid cells, the gameplay numbers of each cell's material, and the exact ids of Anchor, Stone, Paving, Soil and Glass equal a baseline recorded from `efa24ae`.

### Acceptance gate (e2e)

- MB-01 to MB-16 keep their thresholds and run with all the new content loaded, including the MB-08, MB-09 and MB-15 timing runs.
- **MB-16.** MBFC Tower 2 (`way/116905042`) and Marina Bay Residences (`way/116905045`) become hero landmarks, so their item ids change from `osm:way/…` to `landmark:<id>`. Its control cell keeps the same rule, applied to the hero building's outline. Nothing else in MB-16 changes.
- **MB-06.** Changes only if the Esplanade is rebuilt. Then its control cell is re-picked from the new geometry, by the same rule.
- The previous run's gate passed on `efa24ae` (archived verdict). That is the baseline evidence; this run's gate needs its own pinned build, reviewed feature hash and raw results.

### Driver budgets

Same machine, median of 3 runs, `.handoff/perf-probe.mjs`:

- ready ≤ 6.0 s (baseline 4.0 s);
- idle p50 ≤ 12 ms at the probe's spawn view with AO on;
- worst frame ≤ 100 ms within 2 s of a first hit on the hero MBFC Tower 2, and hit-to-hidden ≤ 600 ms (the perf design's first-hit budgets);
- MBFC Tower 2 is built first as a pilot, and these numbers are measured on it before the other heroes are built (spec review);
- texture download and GPU memory within the budgets above.

### Visual sign-off

- One sheet per hero building and per rebuilt landmark: the render next to its dated photo, from a matching viewpoint where the photo allows. ArtScience and NS Square get new sheets under the new sun.
- One promenade capture (1600 × 1000) per shore. The user judges whether each logo is recognisable.
- The user's OK is recorded in the goal file.

## Left to the builder

- Kit internals, crown kinds and config format, within the rules above.
- How the projection frame and the overlay reach the shader (uniforms, extra attributes, or a lookup table).
- Swatch prompts and spans, the generic facade set, WebP settings, the AO pass and its settings.
- Which landmarks fail the review (the driver records the verdicts).
