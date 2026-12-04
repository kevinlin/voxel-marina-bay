# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Browser voxel demolition game set in Marina Bay, Singapore. Static site: Vite + TypeScript + three.js, Rapier (WASM) for debris physics, no backend. The design spec is the source of truth for requirements: `docs/specs/design_voxel-marina-bay.md` (collapse acceptance criteria, perf targets, constraints). Research notes live in `docs/research/`.

## Commands

```bash
npm run dev                      # Vite dev server
npm run build                    # writes public/version.json, then vite build
npm test                         # Vitest, collects tests/**/*.test.ts only
npx vitest run tests/sim/collapse.test.ts   # one test file
npx vitest run -t "name fragment"           # tests by name
npm run typecheck                # tsc --noEmit
npm run e2e                      # Playwright acceptance gate (see below)
npx playwright test --grep @MB-04b          # one acceptance scenario by ID
npx playwright test --grep @timing          # only the frame-time scenarios (MB-08, MB-09, MB-15)
```

Data and asset scripts (rarely needed, outputs are committed):

- `npm run fetch-osm`: pulls raw OSM from Overpass into `data/osm/raw.json` (network).
- `npm run build-osm`: turns `raw.json` into `public/data/buildings.json` and `ground.json` (no network). `data/height-overrides.json` patches building heights.
- `npm run build-streets`: builds `public/data/streets.json` and `streets.bin` offline from the committed OSM, building and ground files.
- `npx tsx scripts/hero-outlines.ts <group> <osm id>...` exports world-metre polygons from `public/data/buildings.json` to `src/landmarks/towers/<group>.outlines.ts`.
- `npm run fetch-pbr`: downloads the CC0 ambientCG 1K sets listed in `scripts/texture-sources.json` into `data/tex-src/pbr/` (network, skips existing).
- `npm run gen-textures`: generates landmark swatches `data/tex-src/gen/<surface>.png` via baoyu-image-gen (codex-cli) from `data/texture-refs/`; uses image-generation quota, don't run without asking.
- `npm run build-textures` merges `scripts/texture-sources.d/*.json` with the base sources and builds facade and logo layers in `public/tex/voxel/{albedo,normal,logo}-XX.webp` plus `public/tex/voxel-textures.json`. It runs offline, uses neutral layers for missing facade inputs, and fails over 70 MiB (all of `public/tex/`).
- `npm run gen-audio`: generates SFX via ElevenLabs from `scripts/audio-prompts.json`; reads `.env.local`. Costs money, don't run without asking.

## Acceptance gate (e2e)

- Gherkin contract: `e2e/features/demolition.feature`; Playwright implementation: `e2e/demolition.spec.ts`; human procedure and console snippets: `e2e/QA.md`. Scenario IDs (MB-01 … MB-16, MB-04b included) match across all three.
- Runs headed Chrome only, one worker, no retries. It builds and serves on `127.0.0.1:4173` itself and refuses to reuse an existing server, so the port must be free.
- Timing scenarios measure real frames on the user's machine (Apple M5 Pro). No CI. Results go to `e2e/.artifacts/`.
- Everything is observed through `window.__marina` (the `MarinaTestHook` interface in `src/types.ts`, built in `src/game/hook-wiring.ts`). Changes to game behaviour that tests check should keep this hook in sync.

## Architecture

- **Coordinates** are in metres, with Y up, x east and z south (north is -z). `src/geo/project.ts` projects lat/lon relative to `ORIGIN` in `src/config.ts`. The config also defines `ZONE` (the area built at load), `GRID` (the full 0.5 m voxel extent) and `WORLD_BOX` (lat/lon extent). Keep the copy of `WORLD_BOX` in `scripts/fetch-osm.mjs` in sync.
- **Two kinds of world:**
  - *Zone*: breakable, 0.5 m voxels in one `SparseGrid` spanning `GRID` (`src/voxel/grid.ts`, chunked by `CHUNK`). Initially populated by `src/world/zone.ts` from the `ZONE_LANDMARKS` in `src/world/registry.ts` (MBS is built last so it wins overlaps) plus OSM footprints extruded inside the zone.
  - *Backdrop*: static until hit. The backdrop worker meshes 1 m voxels into 256 m tiles with a separate index range for each building or landmark.
- On the **first hit**, `src/game/activation.ts` queues the backdrop item and its supports for the sim worker to build into `GRID`. The main thread applies all returned chunks, swaps out the backdrop render ranges and collision proxies, then re-casts within the hit item's bounds. The resulting carve queues ahead of later requests. Carve shapes and moving debris also activate overlapping items. Reset restores the backdrop and cancels pending work.
- **Sim worker owns the zone grid.** `src/sim/sim.worker.ts` (logic in `createSimCore`, testable in-process) holds the authoritative grid, carves, runs collapse checks and meshes chunks. `src/sim/client.ts` (`SimClient`) keeps a mirror grid on the main thread, applied from `ChunkUpdate`s. Messages are the `ToSim`/`FromSim` unions in `src/types.ts`. No SharedArrayBuffer: chunks move as transferable buffers. Worker grid, mirror and `hashGrid` must agree on which chunks exist (empty chunks are pruned).
- **Collapse:** `src/sim/collapse.ts` (`carve`, `findFailures`) uses `src/sim/support.ts` for connectivity to anchor ground plus load/balance checks (`checkSupports`, `checkBalance`), so towers topple instead of hanging. Detached islands become debris.
- **Debris:** `src/sim/debris.ts` runs Rapier bodies on the main thread: body cap, impact carving with a per-frame budget (falling towers carve what they hit and re-trigger collapse), fracture, crush. `src/sim/static-colliders.ts` builds colliders for standing voxels near debris; `debris-mesh.ts` meshes islands.
- **Game loop:** `src/game/loop.ts` runs fixed `STEP = 1/60` sim steps then one render; `advance(seconds)` lets tests step deterministically. Collapse tests assert on simulation time, not wall-clock frames.
- **Wiring:** `src/main.ts` creates the real parts; `src/game/hook-wiring.ts` (`Game` class, `window.__marina`) connects player, tools (`src/game/tools.ts`), raycast, debris, fx, audio, HUD. Interfaces like `AudioLike`/`ParticlesLike` exist so tests can substitute fakes.
- **Landmarks:** one hand-built module per landmark in `src/landmarks/`, each writing voxels via `VoxelWriter`. Materials and strengths: `src/voxel/materials.ts` (`M`).
- **Hero towers:** `src/landmarks/towers/` turns group configs into backdrop landmarks. The kit draws sections, crowns and custom parts on their own footing and paints logo materials last. Group configs use material names and import only types and pure geometry.
- **Rendering:** `src/render/` (chunk meshes, ground, scene, auto quality / pixel ratio). Vertex attributes are repacked to 4-byte strides because 3-byte attributes are slow. The v2 texture manifest indexes shared detail or absolute-colour facade layers and a separate padded logo array. The shader looks up surfaces by vertex material id and projects them in world metres, using original positions on debris. Missing layers use the vertex colour.

## Constraints from the spec

- Load the `threejs-webgl` and `modern-web-guidance` skills before writing frontend code (user requirement).
- Meshing and collapse checks stay in workers, not the main thread.
- Perf targets: 60 fps idle in the zone, at least 30 fps during a full tower collapse, playable within 15 s of load.
- `.env.local` holds API keys and is read only by `scripts/`. Client code never imports it.
- The start screen must keep "© OpenStreetMap contributors" and the not-affiliated-with-MBS notice (checked by MB-02).

## Deployment

Vercel, Node 24 pinned in `package.json` engines. `.vercelignore` trims the upload. `.handoff/` is gitignored working state from delegated agent jobs.
