# IR2 tower and street ground: design

Status: approved by the user 2026-12-03. Approaches picked by the user ("A" for both); load budget of 7.0 s picked by the user after the builder check. Parent specs: [design_voxel-marina-bay.md](design_voxel-marina-bay.md), [design_perf-breakable-bay.md](design_perf-breakable-bay.md), [design_textures-weapons-help.md](design_textures-weapons-help.md), [design_bay-frontage-realism.md](design_bay-frontage-realism.md). Everything in them still holds unless this doc says otherwise. Research: [ir2-and-streets.md](../research/ir2-and-streets.md).

## Intent

- In the user's words: "Create the building model for Marina Bay Sands' upcoming new project IR2", researched from the official announcement and the concept art. "Build the finished IR2 tower in 2031."
- "The road should be visually separated from the kerb and pedestrian walking area around the buildings. There should be lane marks on road to indicate how wide the road is, and traffic signs at every junction."
- Personal learning project (parent specs).

## Where it stands today

- IR2 is the zone landmark `ir2-site` (`src/landmarks/ir2-site.ts`): the Nov 2026 construction site, with hoarding, a basin, two tower cranes, spoil heaps and cabins. It has 129,190 cells at 0.5 m on OSM way/1229470019, about 260 x 130 m, south-west of the MBS towers.
- The zone box (`ZONE` in `src/config.ts`) tops out at y = 230 m. `GRID` reaches 300 m.
- Load: ready is 5.15-5.49 s on the user's machine against a driver budget of 6.0 s. MBS alone is 2.94 M cells and takes about 1.0 s to build in node. `ir2-site` takes 0.2-0.6 s, depending on build order.
- Ground: one canvas at 1 px per metre over the whole map. Roads are grey strokes of a fixed width per road class, and footways are stroked in the same grey. There are no kerbs, no markings and no signs. See the captures in `.handoff/ir2-ground/before-*.png` and section 2 of the research doc.

## Goals

1. The finished IR2 stands on its plot as in Safdie's 2025 renders. That covers the 55-storey tower with curved twin wings, the Skyloop crown, the arena and the podium. It is recognisable from the promenade and from the Gardens side.
2. IR2 is a demolition target like MBS. It breaks at 0.5 m from the first shot, and cutting its base brings the tower down out of the simulation.
3. At street level, roads read as roads:
   - dark asphalt carriageway;
   - a raised kerb;
   - paved pavements up to the buildings;
   - lane lines that show the number of lanes;
   - stop lines and crossings at junctions;
   - a traffic sign or signal at every junction.

## Non-goals

- Moving the rest of the bay to 2031. NS Square, Skywaters and every other project stay as they stand in Nov 2026.
- IR2 interiors, night lighting, the lit Skyloop.
- Elevated walkways leaving the IR2 plot (to Bayfront MRT, Gardens by the Bay or the MBS podium).
- The ribbed white vault the aerial renders show over the existing MBS podium. MBS stays frozen.
- Breakable, collidable or physics-driven signs, kerbs or road surfaces. Craters in asphalt.
- Turn arrows, street-name signs, bus-lane paint, parking bays, road text, traffic.
- Elevated roads and viaducts as 3D structures. Roads keep being drawn on the ground as today.
- A different physics ground: player, debris and colliders keep the flat land at `LEVELS.land`.

## Anti-goals

- IR2 sags, drops pieces or reports a failure at load.
- IR2 changes how MBS collapses. It touches no MBS voxel, and MB-04, MB-04b and MB-05 keep their thresholds.
- Any MB-01 to MB-16 threshold loosens.
- Any change to the solid cells or gameplay numbers of the other zone landmarks: MBS, Helix, LV Maison, ArtScience.
- Lane markings that run through junctions, across buildings or into the water.
- Shimmer or moiré from thin lines at a distance.
- Z-fighting between ground layers.
- Cracks where water or the bay floor shows between ground surfaces.
- A sign standing in a carriageway or inside a building.
- Changes to `data/osm/raw.json`, `public/data/buildings.json` or the land polygons in `public/data/ground.json` (hero ids, MB-16 and the frozen tests depend on them).

## Constraints

- Everything in the parent specs:
  - frontend tasks load the `threejs-webgl` and `modern-web-guidance` skills first;
  - meshing and collapse stay in workers;
  - `.env.local` stays script-only;
  - `window.__marina` stays in sync.
- Image generation (user, 2026-12-03):
  - `baoyu-image-gen --provider codex-cli` (ChatGPT subscription) first;
  - the OpenAI API (`gpt-image-2.5-flare`, about US$0.21 an image last round) only as a fallback, capped at US$10 for this round;
  - ElevenLabs: US$0, no new sounds;
  - spend is logged in the goal file.
- Reference renders stay local in `data/texture-refs/ir2/` (gitignored). Only generated or CC0 textures ship.
- Downloads: all of `public/tex/` stays at most 70 MiB (37 MiB today).

## Approaches

| Area | Considered | Picked |
|---|---|---|
| IR2 | **A.** Zone landmark at 0.5 m from load, replacing `ir2-site`. **B.** Backdrop hero through the tower kit: 1 m until the first hit, then activated. | **A, user.** B makes the 245 m Skyloop chunky at 1 m. Its first hit would also land on top of a budget MBFC T2 already fills (100 ms worst frame). A costs load time, so the tower is piloted and measured first. |
| Ground | **A.** Real road geometry from OSM, built offline: carriageway sized by lane count, raised kerb, pavements, junctions, markings, instanced signs. **B.** A sharper painted texture (8-10 px/m) around MBS only. **C.** Shader-only markings from a distance field on today's land mesh. | **A, user.** B blurs up close, keeps kerbs flat and adds 20-40 MB of download. C cannot raise a kerb, and junctions and curves are fragile. |

## 1. IR2

### What gets built

From the renders listed in the research doc (section 1). The renders are the bar, as photos were for ArtScience.

- **Placement.** A new zone landmark `ir2` (`src/landmarks/ir2.ts`) replaces `ir2-site` in `ZONE_LANDMARKS`, at the same plot. `placement.replacesOsm` keeps `way/1229470019`. The old module and its tests go.
- **Tower.**
  - 55 storeys, with the top of the Skyloop at 245 m (research: 244-245 m).
  - Two wings, each convex in plan and curving outward, with horizontal balcony bands and planters. Between them is a flat white spine with a planted slot, as in render 013.
  - The wings are turned 45° (Safdie's text). The builder takes the reference line from the aerial renders and records the angle and the evidence.
  - Plan sizes are scaled from the renders with MBS as the ruler. The builder records each number and how it was derived.
- **Skyloop.**
  - Two stacked hulls in a long lens or loop shape cantilever past both ends of the wings. They end in rounded lobes (renders 013, 014, 017).
  - A round pod hull below the upper hull on struts.
  - Glazed restaurant levels between the hulls.
  - On top: the long curved pool edge, cabanas and palms as voxel detail.
  - The fish-scale cladding is a texture. The lower and upper hulls use the scale pattern in opposite directions.
- **Arena.** A 15,000-seat arena next to the tower, as in renders 001 and 010:
  - a silver ribbed pillow-shaped roof;
  - a glazed multi-storey lobby facing the road.
  - Size from the renders.
- **Podium.** Between the arena and the tower: stepped planted terraces with pools, from render 012. Walkways stay inside the plot.
- **Height limit.** Raise `ZONE.max[1]` from 230 to 260 m. `GRID` is unchanged. The zone-fit test keeps checking that nothing is clipped.

### Structure and breaking

- Same rules as MBS: footing on Anchor, floor slabs, cores, columns and facade skin. A cut leg or base drops what it held, through the existing collapse and support code. No scripted breaks.
- The Skyloop stands at rest on the tower's cores and struts. It passes the support and balance checks at load. Cutting the floors under it drops it.
- IR2 voxels keep at least 1 m from every MBS voxel, so the two support graphs stay separate. The plot already lies at least 42 m from MBS, and no OSM road or building lies inside it (builder check).
- Materials:
  - new IR2 surface materials (wing facade, spine, Skyloop hull, arena roof, arena glass, and others as needed);
  - each copies the gameplay numbers (strength, rocket resistance, shatters, density, price) of the existing material it stands in for;
  - allowance of 10 new material ids (164 of 256 used today).
- Textures: tileable swatches from the renders through `scripts/gen-textures.mjs`, with surface entries in a new `scripts/texture-sources.d/` fragment. Same rules as the v4 facades: frontal, no baked light, a known span per swatch.

### Frozen test

- `tests/world/zone-landmarks-frozen.test.ts` drops the `ir2-site` entry. It gains an `ir2` entry. The entry is provisional while the build tasks change IR2. It is recorded once, after the user signs off the IR2 sheets, and is frozen from then on.
- The other four entries do not change.

## 2. Street ground

### Data

- **Node fetch.** A new Overpass query writes `data/osm/nodes.json`:
  - nodes tagged `highway=traffic_signals|stop|give_way|crossing` inside `WORLD_BOX`;
  - nodes tagged `crossing=*` inside `WORLD_BOX`.
  - `raw.json` is not re-fetched.
- **Build step.** An offline script (`npm run build-streets`, or part of `build-osm`, builder's choice) reads `raw.json` and `nodes.json` and writes a committed `public/data/streets.*`. It needs no network.
- **Polygon tools.** Buffering and boolean operations use a mature clipping library (a Clipper2 port), as a devDependency for the offline script only. Do not hand-roll it. The existing `unionPolygons` is fine for water but not for thousands of buffered roads.

### Surfaces

- **Carriageway.** Car roads: motorway, trunk, primary, secondary, tertiary, unclassified, residential, living_street, service and their links. Tunnels, `indoor` and `area=yes` are excluded as today.
  - Each way is buffered to its width:
    - the `width` tag if present;
    - otherwise lanes × 3.5 m, using `lanes`, or `lanes:forward` + `lanes:backward`;
    - otherwise a default per class, for which the builder sets the table.
  - Ways are then unioned and clipped to land.
- **Pavement.** Land minus carriageway minus parks minus construction. Footways, pedestrian ways, steps, paths and cycleways are pavement, not asphalt.
- **Paths in parks** (my call, builder check). Footways, paths and cycleways inside parks are cut out of the grass as paved strips at pavement height, with no kerb. Today's Gardens path network stays visible: 36 % of path length on land lies in parks.
- **Parks and construction** keep the rest of their areas, now with grass and soil textures.
- **Heights.**
  - Carriageway at `LEVELS.land` (2.0 m), where physics is.
  - Pavement, parks and construction at 2.15 m.
  - A kerb face along every carriageway edge from 2.15 down to 2.0, topped by a concrete kerb-stone band about 0.3 m wide.
  - Quay walls start at the height of the surface above them. No cracks anywhere.
  - Player and debris stand at 2.0. Feet sit 15 cm into pavements; that is accepted.
- **Textures.** World-metre tiled UVs, from CC0 sets:
  - asphalt: a new ambientCG set, added to `scripts/texture-sources.json`;
  - paving: `PavingStones128`;
  - kerb: `Concrete042A`;
  - grass: `Grass004`;
  - soil: `Ground103`.
  - All surfaces receive CSM shadows (`Ground.shadowMaterials`).
  - The 1 px/m canvas goes. Water, bay floor and the outer sea stay as they are.

### Markings

Style, colours and dimensions follow LTA SDRE chapter 8 (research doc). The builder records the numbers used.

- **Lanes.** Lane count from `lanes` or `lanes:forward`/`lanes:backward`, else the class default.
  - Lane lines: white dashed between lanes, solid on the last stretch before a signalised stop line.
  - Centre line on two-way roads that are not split into two one-way ways.
  - Kerb-side edge lines (yellow).
  - Service roads get no markings.
- **Junctions.**
  - A junction is an OSM node on land where three or more car-road legs meet. A way endpoint is one leg, an interior node two.
  - Service roads are not legs (my call, builder check). They stay asphalt carriageway with kerbs but get no junctions, markings or signs. Without that rule, every driveway and car-park aisle would get a Give Way sign: 972 junction nodes instead of about 330 before the land filter. Car parks come out as asphalt aisles with kerbed paved islands.
  - Markings stop at the junction's edge, which is where the leg enters another road's carriageway.
  - A stop line spans the approach lanes of each leg that has a signal, stop or give-way control.
- **Crossings.**
  - At OSM crossing nodes on car roads: zebra stripes for `crossing=zebra|uncontrolled|marked`, and the signalised-crossing style for `crossing=traffic_signals`.
  - Each spans the carriageway, square to the way.
- **Rendering.** Thin decals just above the asphalt, with no z-fighting. They stay anti-aliased and fade before they shimmer at a distance. Geometry or shader is the builder's choice.

### Signs and signals

- **Every junction gets at least one sign or signal.** Per approach, on the left-hand kerb (traffic drives on the left), near the stop line:
  - signal heads on a pole where an OSM `traffic_signals` node lies at or within 30 m of the junction;
  - otherwise Stop where OSM tags `stop`, else Give Way, on each approach from a lower-ranked road. The ranking is by highway class. At equal rank, the leg that ends at the junction gets it.
  - No Entry facing traffic at the junction end of a one-way road where entering would go against the flow.
- **Look.** Instanced meshes (pole, plate, signal housing). The sign faces are drawn as vectors (SVG to an atlas with `sharp`) in Singapore's Vienna-convention shapes. No image generation.
- They do not break, have no collision, and raycasts ignore them.
- Signs stand on pavement, never in a carriageway or inside a building footprint.

### Performance

- Streets data at most 8 MB uncompressed. It is parsed and meshed off the main thread, or inside the ready budget.
- Draw calls for the street layer: about 20 at most.

## Testing

### Unit (Vitest)

- **IR2:**
  - top of the Skyloop 240-250 m;
  - 50-60 floor slabs;
  - every voxel inside the OSM plot;
  - the Skyloop overhangs the wing ends on both sides;
  - the arena roof height within 5 m of the builder's recorded figure;
  - no voxel within 1 m of an MBS voxel;
  - the zone at load reports no failures (the existing check, with IR2 in it);
  - cutting a ring through the tower's base brings the top down more than 50 m within 10 s of simulation time;
  - carving the floors under the Skyloop separates it.
- **Frozen:** the other four zone landmarks match their baselines unchanged.
- **Streets build:**
  - every car-road centreline sample on land lies in the carriageway, and no footway centreline sample does;
  - carriageway width at mid-segment samples is within 0.5 m of the way's computed width;
  - pavement (park paths included), carriageway, parks and construction tile the land: their summed area equals land area within 0.1 %, with no overlap;
  - kerb faces cover every carriageway edge on land;
  - lane lines at a mid-segment sample number lanes − 1;
  - no lane-line decal inside a junction area;
  - every junction has a sign or signal within 20 m, and none stands in a carriageway or building footprint;
  - signals sit at OSM signal nodes;
  - the output is deterministic.

### Acceptance gate (e2e)

- MB-01 to MB-16 keep their thresholds and run with IR2 and the street layer loaded.
- **New MB-17** (`@timing`): a ring of charges through the IR2 tower's base brings the tower down. The frame budget during the collapse is the one MB-08 applies to T1. Contract in `e2e/features/demolition.feature`, implementation in `e2e/demolition.spec.ts`, procedure in `e2e/QA.md`.
- The gate has 18 IDs. It needs its own pinned build, reviewed feature hash and raw results.

### Driver budgets

Same machine, median of 3 runs, `.handoff/perf-probe.mjs`:

- ready ≤ 7.0 s (5.15-5.49 s today; the budget was 6.0 s). The IR2 tower is built first and measured before the arena, podium and street layer.
  - If it goes past 6.0 s, the cheap savings come first: build order, which matters to V8's JIT, and no wasted interior voxels.
  - Up to 7.0 s is then accepted (user, 2026-12-03). IR2 is not thinned below MBS-style structure to save load time.
  - MB-01's 15 s limit is unchanged.
- Idle GPU time at the probe's spawn view and at a street-level view: at most 1 ms more than the baseline (`.handoff/t7/idle-breakdown.mjs`).
- First-hit budgets on `landmark:mbfc-t2` unchanged.
- `public/tex/` ≤ 70 MiB, and streets data ≤ 8 MB.

### Visual sign-off

- IR2: side-by-side sheets against renders 001 (aerial from the south), 013 (looking up), 017 (Skyloop) and 010 (arena from the road), from matching viewpoints. These use day lighting.
- Streets: the four views in `.handoff/ir2-ground/look.mjs`, before and after.
- The user judges both. The OK is recorded in the goal file.

## Left to the builder

- IR2 plan sizes, the reference line for the 45° turn, arena size, voxel detail of the crown and podium. Each is derived from the renders and recorded.
- The IR2 module layout and its pure geometry helpers.
- Default lanes and widths per road class, junction-area shape, LTA marking numbers, sign meshes.
- Streets file format, worker or main-thread meshing within the budgets, decal technique.
- Swatch prompts and spans. Which ambientCG asphalt set.
