# Textures, weapons, controls help: design

Status: approved by user 2026-11-29 ("Look good. Proceed"). Extends [design_voxel-marina-bay.md](design_voxel-marina-bay.md); everything there still holds (perf targets, workers, no API keys in the bundle, acceptance gate). Reference study: [reference-voxel-engine.md](../research/reference-voxel-engine.md).

## Intent

- The user's words: improve rendering with PBR textures built from recent photos of the landmarks, "high-resolution, photo realistic (as much as possible)"; improve the weapon choice "based on the original project"; add on-screen keyboard help that expands and collapses.
- Personal learning project; copyright of reference photos is not a concern (user). Only generated textures ship, never the photos.

## Goals

1. Voxel faces show real surface detail (colour, normal, roughness) per material, with landmark-specific surfaces for MBS, ArtScience, Esplanade, Helix, Supertrees.
2. Glass and steel reflect the sky.
3. Six tools on a belt, each one useful against 200 m towers.
4. A controls panel you can open and close at any time with one key.

## Non-goals

- Projecting whole facade photos onto buildings (baked light and perspective; see Approaches).
- Reference tools that do nothing at 0.5 m voxel scale or are not demolition: sledgehammer, rifle, shotgun, gravity gun, spawner, flamethrower. Wrecking ball (needs a swinging joint; later if wanted).
- Toy box, contracts, replays, slow motion.
- Changing voxel size, collapse rules, or the backdrop/zone split.

## Anti-goals

- Textures that slide across falling debris. Detail must stay glued to the piece it was cut from (the reference does this).
- Shimmer or moiré on the distant skyline.
- Missing the existing targets: 60 fps idle, 30 fps in a full collapse, playable within 15 s of load. Textures may stream in after play starts; the game must look like today until they arrive.
- Scripted collapses from new tools. They only carve; collapse still comes from the sim.

## Constraints

- Everything in the parent design. Frontend tasks load `threejs-webgl` and `modern-web-guidance` first.
- Image generation: `baoyu-image-gen --provider codex-cli` (ChatGPT subscription, no API cost). OpenAI API only as fallback, capped at US$10 (user approved).
- ElevenLabs: about 20 generations for the new tool sounds (user approved). Through the existing `scripts/gen-audio.mjs`.
- `.env.local` stays script-only.

## Approaches

### Textures

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | Tileable PBR sets per material: scanned CC0 sets (ambientCG / Poly Haven) for generic surfaces, photo-referenced GPT images for landmark surfaces, normal and roughness derived by script | Real PBR maps for generic materials; landmark looks come from current photos; one texture array, one draw path | **Picked** |
| B | Procedural patterns in the shader, like the reference | No downloads, glued to debris for free; but not photo-based, which is what the user asked for | Rejected |
| C | Project facade photos onto each landmark | Most literal; but lighting and perspective are baked in, double-lit under our sun, breaks on carving | Rejected |

### Weapons

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | New tools as carve-shape generators (spheres and swept paths) fired through the existing `carve` path | Reuses worker, bill, collapse, tests; deterministic through the hook | **Picked** |
| B | Physical projectiles as Rapier bodies (cannon ball, meteor) using debris impact carving | Truer physics; but impact carving has a per-frame budget meant for debris, harder to test, can eat the collapse budget | Rejected for v1 |

## Textures

- **Material id reaches the GPU.** The mesher writes the material id per vertex (the colour attribute already gets a 4th byte when repacked in `src/render/chunks.ts`; use it). All mesh producers follow: zone chunks, backdrop worker, debris islands.
- **One texture array per map, layer = material id.** Albedo, normal, roughness (pack as the builder sees fit). 1024 x 1024 per layer, GPU mipmaps. Shipped as one WebP per layer per map under `public/tex/`, decoded off the main thread (`createImageBitmap` + `OffscreenCanvas` in a worker) into two `DataArrayTexture`s. About 220 MB of GPU memory at 19 layers x 2 maps, fine on the target machine. (My call, 2026-11-29: KTX2 was the first choice, but KTX-Software has no Homebrew formula and needs a manually downloaded installer. Revisit if memory or download size becomes a problem.)
- **Texture is detail, palette is tone.** Albedo layers are normalised to mean 1 and multiplied onto the vertex colour (material rgb x AO). Before textures load, detail = 1, so the game looks exactly like today. `MATERIALS[].rgb` stays the single source of tone (particles, debris, HUD use it too). (My call.)
- **Mapping.** Faces are axis-aligned, so planar mapping on the two in-face axes, per-material tile size in metres. Coordinates come from the voxel's original world position, so detail stays glued to debris: debris keeps its body-local geometry and carries the original position in a per-vertex attribute, through fractures too. Exact data contract: the plan's "Frozen contracts".
- **Lighting.** Normal map in the face's tangent frame; roughness map x table roughness; metalness per material. Sky reflections: PMREM environment from the existing `Sky`, set when the textures bind, so the fallback stays identical to today.
- **Distance.** Detail and normal fade out as texels go sub-pixel (mips plus the existing `fwidth` fade), so the 1 m backdrop stays calm.
- **Sources.**
  - Generic (scanned CC0 sets): concrete, steel, frame (dark painted aluminium), stone (granite), white (render/plaster), paving, roof, foliage, trunk (bark), soil, anchor (ground rock/concrete). Glass for ordinary towers from photo-referenced generation.
  - Landmark (photo-referenced generation, current photos 2024-2026): MBS tower glass facade, MBS SkyPark underside/edge, ArtScience white skin, Esplanade aluminium sunshades, Helix Bridge steel, Supertree vertical garden.
  - Reference photos are fetched into a gitignored folder; their URLs and dates go in `docs/research/texture-sources.md`.
- **New material ids** for the six landmark surfaces, with strength, density, price and `shatters` copied from the generic material they replace. Landmark generators switch to them. Code that checks `=== M.Glass` switches to `MATERIALS[m].shatters` (`src/sim/debris.ts`, `src/game/hook-wiring.ts`).

## Weapons

Belt modelled on the reference: number keys pick, mouse wheel steps, Q swaps to the last tool, a one-line hint shows for 6 s after a switch, the belt sits at the bottom of the HUD with the active tool marked. Damage bill and voxel count work for every tool through the existing carve result.

| Key | Tool | Behaviour (starting numbers, builder tunes) |
|---|---|---|
| 1 | Rocket | Unchanged |
| 2 | Cutting charge | Unchanged; G detonates |
| 3 | Satchel | Thrown in an arc (about 25 m/s, gravity), sticks where it lands, goes off after 3.5 s or on G; sphere about 6 m radius |
| 4 | Air strike | Click marks a surface point (rocket range); about 2 s later three bombs fall in a line away from the player, about 15 m apart, 0.4 s apart; sphere about 8 m each. Falling bombs visible |
| 5 | Cannon | Hitscan slug that bores straight through: spheres about 1.2 m radius every 1 m along the ray until a penetration budget is spent (steel spends more than concrete, glass almost nothing). Built for cutting legs from range |
| 6 | Meteor | Click marks a point; a rock falls from about 400 m and hits after about 3 s; sphere about 12 m plus a bored column below it. The SkyPark tool |

- Each blast is one `carve` batch at the moment it goes off (air strike: three batches 0.4 s apart). Blasts use the rocket rule (steel resists), the cannon and charges the charge rule. G with charges and satchels live sends the charges batch, then the satchels batch. Timed tools run on simulation time like rockets in flight. Full table: the plan's "Tool semantics".
- Test hook gains one deterministic entry point, `useTool(tool, from, dir)`, kept in sync with `MarinaTestHook`.
- New sounds via ElevenLabs: satchel throw, air-strike whistle, cannon shot, meteor incoming, meteor impact. Existing explosion sounds cover the blasts.

## Controls help

- A panel in a corner of the HUD listing every control. H opens and closes it. Collapsed it shows one chip: "H · Controls". In the menu, the start dialog already lists every control (it is modal and pointer lock blocks clicks in play, so H is the only interaction).
- Open on first play, then remembers its state (localStorage, wrapped in try/catch).
- One controls list feeds both this panel and the start screen (today it lives only in `src/ui/start-screen.ts`).
- Native `<details>`/`<summary>` unless the `modern-web-guidance` skill says otherwise.

## Testing

- Unit: mesher writes material ids; texture layer count matches `MATERIALS`; each new tool produces the expected carve shapes for a known grid; cannon penetration stops on the budget; help panel toggles and persists.
- Acceptance gate (`e2e/`): new scenarios for each new tool removing voxels through the hook, and for the help panel toggle. All existing scenarios, including the MB-08/MB-09 frame-time runs, must still pass with textures loaded.
- Visual: before/after screenshots from the existing look views (`.handoff/look.mjs`), reviewed by the user.

## Left to the builder

- Exact map packing, tile sizes, shader structure, WebP quality settings.
- Which CC0 assets; prompts for generated textures; how seams are fixed.
- Tool numbers (radii, speeds, budgets), visuals of projectiles and bombs, belt styling, icons.
