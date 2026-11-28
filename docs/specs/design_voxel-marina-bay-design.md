# Voxel Marina Bay: design

Status: draft, 2026-11-29. Research: [marina-bay-landmarks.md](../research/marina-bay-landmarks.md), [reference-voxel-engine.md](../research/reference-voxel-engine.md).

## Intent

- A browser voxel demolition game set in Singapore's Marina Bay, modelled on Matt Shumer's Spawn "Voxel Engine" (first-person, everything breaks, falls and piles up).
- The user's words: "Knocking down MBS is the point." Marina Bay Sands is the target; the rest of the bay is the setting.
- It will be published publicly as a static site (user decision, 2026-11-29).

## Goals

1. A recognisable Marina Bay skyline as it stands in November 2026, seen from inside the bay.
2. An MBS demolition zone where collapses come out of the simulation and look convincing: cut a tower's legs and it falls; a falling tower snaps the SkyPark; debris piles up and drops into the bay.
3. Playable frame rate in a desktop browser.
4. Sound that sells the destruction.

## Non-goals (v1)

- Breaking anything outside the demolition zone.
- Interiors beyond structure (floors, columns, cores, facades). No furniture.
- Traffic, people, NPCs.
- Multiplayer, VR, touch, gamepad.
- Night mode and light shows (Spectra, Garden Rhapsody, Helix lighting). Stretch goal only.
- Contracts / missions / scoring beyond a damage counter. Stretch goal only.

## Anti-goals (fails even if it technically works)

- Scripted or pre-broken collapses. Every collapse must come from the voxel simulation.
- A generic city. If MBS, the Supertrees, the Flyer and the Esplanade domes aren't recognisable at a glance, it has failed.
- Flat single-colour Minecraft blocks. Aim for the reference's look: per-material colour with variation, ambient occlusion, sun shadows.
- Any API key reaching the browser bundle or the git history.

## Constraints

- three.js. Every task that writes frontend code loads the `threejs-webgl` and `modern-web-guidance` skills first (user requirement).
- Static site, no backend: Vite + TypeScript, Vitest for unit tests. (My call: typed module contracts make parallel work by several agents safer.)
- Rapier (`@dimforge/rapier3d-compat`) for falling debris. (My call: mature, runs in the browser via WASM.)
- Meshing and collapse checks run in Web Workers, not on the main thread.
- `.env.local` holds ELEVENLABS_API_KEY, OPENAI_API_KEY (plus FAL and TRIPO keys, unused). Only build-time scripts in `scripts/` read it. Client code never imports it. `.env*.local` is gitignored before the first commit.
- Specs live in `docs/specs`, research in `docs/research`.
- Performance target: Chrome on the user's machine (Apple M5 Pro, 3456 x 2234 Retina). 60 fps when idle in the zone, at least 30 fps during a full tower collapse, playable within 15 s of opening the page on broadband. Render resolution scales automatically; full Retina resolution is not required. (My call.)
- All tests, including end-to-end and frame-rate checks, run locally on that machine in headed Chrome. No CI. Collapse tests assert on simulation time, not wall-clock frames. (My call.)
- No dependency on SharedArrayBuffer, so any static host works without special headers. Workers pass chunks as transferable buffers. (My call.)
- OpenStreetMap credit ("© OpenStreetMap contributors") shown on the start screen. (My call: required by the licence once anyone else sees it, and costs one line.)

## Approaches

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | Demolition zone around MBS at 0.5 m voxels, rest of the bay as a static 1 m backdrop | Only the MBS block breaks; detail goes where destruction happens. Same split the reference uses (live box + far field). | **Picked by user** |
| B | Whole bay breakable at 1 m | MBS only ~200 voxels tall, collapses look like Lego, SkyPark loses its shape; tens of millions of voxels to check per collapse | Rejected |
| C | Pre-fractured meshes + physics engine | Not a voxel engine, which is the point of the reference | Rejected |
| D | Port the reference's Rust/WASM core | User asked for three.js; several times the work | Rejected |

## World

### Coordinates

- Local metres, Y up, x east, z south (three.js default: north is -z).
- Origin: base of MBS Tower 2 (about 1.2834 N, 103.8607 E; take the exact point from OSM).
- Projection: equirectangular around the origin. `x = (lon - lon0) * 111320 * cos(lat0)`, `z = -(lat - lat0) * 110574`. Error is well under 0.1% at this size.
- Levels: bay water surface y = 0, land and promenade about y = +2 m, bay floor about y = -6 m so debris sinks and piles up under water.

### Extent

- World box: S 1.2740, N 1.2950, W 103.8440, E 103.8730 (about 3.2 km east-west by 2.3 km north-south). Takes in Guoco Tower and Lau Pa Sat (west), Marina Barrage (east), Benjamin Sheares Bridge (north), Gardens by the Bay (south). Beyond the box: open sea and flat land fading into fog.
- Demolition zone: an axis-aligned box that contains the three MBS towers, SkyPark, Shoppes/podium, Event Plaza, ArtScience Museum, Louis Vuitton Island Maison and the Helix Bridge. Roughly 600 m east-west, 800 m north-south (the Helix runs north), 230 m tall. Builder sets exact bounds from OSM geometry.

### Resolution

- Zone: 0.5 m voxels. Solid structure: floor slabs, columns, cores, facades. Sparse storage, so only chunks with content are allocated (most of the zone is air or water).
- Backdrop: 1 m voxels. Hollow shells are fine. Static, never breaks.
- The ground layer is the anchor. It does not break; everything standing on it can.

## Content

### Hand-built landmarks

One generator per landmark: a TypeScript function that writes voxels into a grid from parameters (sizes from the research doc, position and footprint from OSM). Same signature for all, one file each, one unit test each that checks key dimensions.

In the zone (0.5 m, structural, breakable):

- **Marina Bay Sands.** Three towers, 55 floors (about 3.5 m each), roof about 195 m (OSM: 193 m; the research gives 207 m overall). Each tower has two legs: the west leg straight, the east leg curving in to meet it around floor 23. SkyPark about 340 m long and about 38 m wide at about 191 to 200 m, with a 66.5 m cantilever past the north tower. Podium and Shoppes along Bayfront Avenue, Event Plaza on the water. Each leg needs a real core and columns, so cutting it means cutting structure, not just facade.
- **ArtScience Museum.** Lotus of 10 "fingers" around a central bowl, tallest finger about 60 m, white.
- **Louis Vuitton Island Maison.** Glass-and-steel pavilion on the water, linked to the promenade.
- **Helix Bridge.** 280 m double helix of steel tubes, with the walkway inside the helix.
- **MBS expansion site (IR2).** Construction started July 2025. As of November 2026, show a fenced site with an excavation and cranes, not a tower (a guess: no progress report found). It goes in the zone if it fits inside the bounds, otherwise in the backdrop.

In the backdrop (1 m, static):

- Esplanade (two spiky "durian" domes), Merlion with its park and the small cub statue, Fullerton Hotel, Singapore Flyer (ring, 28 capsules, terminal), Supertree Grove (18 trees, 25 to 50 m, with the OCBC Skyway), Flower Dome and Cloud Forest, Marina Barrage (green roof), Benjamin Sheares Bridge, Esplanade and Jubilee bridges, Lau Pa Sat (octagonal hall with clock tower).
- Construction sites as of November 2026: NS Square (platform under construction where The Float was), Skywaters at 8 Shenton Way (core part-built with a crane; exact height a guess).

### OSM-built buildings (everything else)

- Fetch once from Overpass and commit the raw JSON under `data/osm/`. Build scripts never hit the network. The main Overpass servers were at capacity on 2026-11-29; the `maps.mail.ru` mirror worked.
- Use `building` and `building:part` ways and relations inside the world box (2,480 buildings; 85% have `height` or `building:levels`). Height rules: `height`, else `building:levels * 3.5 m`, else 12 m. Honour `min_height` on parts.
- Landmarks above replace their OSM footprints.
- `data/height-overrides.json` fixes the big towers where OSM tags only the podium or gives 0 (Guoco Tower shows 30 m, UOB Plaza and Asia Square show 0, CapitaSpring has none). Values from the research doc, e.g. Guoco 284, One Raffles Place 280, UOB Plaza One 280, Republic Plaza 280, CapitaSpring 280, Asia Square 229/221, The Sail 245/215, Marina One 225, IOI Central Boulevard 245.
- Also from OSM: water polygons (bay, river, sea), parks, roads and the promenade, drawn as ground voxels of different materials.
- Facades: colour by building type with a fixed per-building variation; window banding on towers (alternating glass and frame rows) to get the reference look.

## Demolition

### Tools (v1)

- **Rocket.** Fired from the camera, explodes on impact, removes a rough sphere about 2.5 m in radius, shoves nearby debris.
- **Cutting charge.** Stick several on surfaces, set them all off with one key. Each cuts a slot right through the member it's stuck to (about 4-6 m wide, through the member's full depth up to 15 m). This is the tool for legs and columns.
- **How much work a leg takes (user decision).** A ring of about 6 to 10 charges around the outside of one MBS leg, about a minute of play, is enough to fail it. The load check treats a leg as failed once most of its cross-section is gone, core included; the player never has to get inside. Legs need a core and columns so cuts look structural, but no walkable interiors or openings.

### Materials

- Concrete, steel, glass, stone/paving, foliage, anchor ground, water.
- Glass shatters into particles instead of becoming debris bodies. Steel resists rockets more than concrete. Exact strength numbers are the builder's call.

### Collapse behaviour (acceptance criteria)

1. After any removal, any group of voxels no longer connected to the anchor through solid voxels breaks free and falls as a rigid body.
2. Things topple instead of hanging. Cutting one leg of an MBS tower near the base makes the tower lean and fall; cutting both legs drops it. Connectivity alone won't do this, so some load or balance check is needed. The algorithm is the builder's call; this behaviour is the requirement.
3. When a tower falls, the SkyPark breaks instead of hanging intact off the other two towers.
4. Falling bodies break up on impact into smaller chunks and dust, then pile up. Pieces that land in the bay sink to the bay floor with a splash.
5. Heavy, fast debris smashes through standing structure it hits (user decision). It carves voxels out at the impact and re-runs the collapse checks, so one falling tower can bring down the next. Impacts that carve the grid get a per-frame budget so a chain collapse still holds the 30 fps target; past the budget, the weakest impacts just bounce.
6. Settled debris stays, as static voxels or sleeping bodies. There's a cap on live bodies; past it, the smallest pieces turn to dust.
7. The HUD shows voxels destroyed and a running damage bill in S$ (a nod to the reference's contract bill).

## Player and UI

- First person with pointer lock. Walk (WASD, Space to jump) and fly (toggle with F, Shift for speed); fly mode is needed to reach a 200 m SkyPark.
- Spawn on the promenade with the MBS towers filling the view.
- Controls: 1 rocket, 2 cutting charge, left click to fire or place, a detonate key, R to rebuild the world, Esc for the menu.
- Start screen: title art, controls, "Click to play". Same pattern as the reference.

## Look

- Per-material palette with per-voxel colour noise, vertex ambient occlusion, directional sun with soft shadows over the zone, sky light, distance fog, three.js sky, bay water with reflections, dust and smoke particles.
- Fixed late-afternoon sun from the west so the MBS towers are lit facing the bay.

## Audio

- Sound effects generated at build time through the ElevenLabs sound-effects API by a script (`scripts/gen-audio`) from a prompt list; output files committed under `public/audio/`.
- List: rocket launch, explosion (near and far), charge placed, charge detonation, concrete crumble (small and large), steel groan, glass shatter, big collapse rumble, splash (small and large), bay ambience, wind at height.
- Played through Web Audio with distance falloff and a cap on simultaneous voices.

## Images

- Title and loading art plus a social preview image, made with the `baoyu-image-gen` skill. Outputs committed under `public/img/`. Sky comes from the three.js sky shader, not an image.
- No Marina Bay Sands logo or wordmark in any art, and the title doesn't use the Marina Bay Sands name. The skyline itself is fine. (My call: the game is about blowing up a real hotel that's open for business.)

## Publishing

- Public static site (user decision). Vite builds with relative asset paths so it works from any sub-path.
- Host: Vercel, deployed with the Vercel CLI (user decision). Preview deploys during the build are fine; the production deploy waits for the user's OK at the end.
- Start screen carries the OSM credit and one line: "Fan-made. Not affiliated with Marina Bay Sands."

## Testing

- Unit (Vitest): projection; chunk addressing; greedy mesher face counts on known shapes; collapse on small fixtures (bridge cut in the middle gives two bodies; one leg cut on an L-shaped tower triggers a topple); OSM extrusion height rules and overrides; each landmark generator's key sizes (MBS: three towers, roof within 3 m of 195 m, SkyPark 340 m within 4 m).
- End-to-end smoke in a real browser: page loads with no console errors, canvas isn't blank, a rocket at an MBS leg removes voxels, and a scripted run that rings both legs of Tower 1 with charges ends with the top of Tower 1 below a set height within a set simulation time. A second scripted run drops Tower 1 north onto Tower 2 and checks Tower 2 lost voxels.
- Performance: sample FPS during the scripted collapse run.

## Left to the builder

- Algorithms: greedy meshing, connectivity, the load/balance check, debris breakup.
- Chunk size, worker layout, voxel storage format.
- Whether the backdrop is baked at build time or generated at load, as long as the 15 s load target holds.
- MBS interior detail beyond cores, columns and slabs.
- UI styling, exact sound prompts, debris caps, material strengths.
