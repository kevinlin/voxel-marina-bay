# Research: MBS IR2 and street ground (2026-12-03)

## 1. IR2 (Marina Bay Sands expansion)

### Facts

| Item | Value | Source |
|---|---|---|
| Architect | Safdie Architects (Moshe Safdie, also the original MBS) | MBS, Safdie |
| Cost | US$8 billion | MBS |
| Tower | 55 storeys, 570 all-suite hotel | Safdie, MBS |
| Tower height | about 244-245 m to the Skyloop (single sources each) | Executive Traveller (Skyloop "245 m above the ground"), Wikipedia via [marina-bay-landmarks.md](marina-bay-landmarks.md) (244 m) |
| Tower form | "rotated at a 45-degree angle with its twin wings curving outward"; press: "overlapping elliptical volumes that spiral in opposing directions" | Safdie, search summaries |
| Skyloop | multi-level, 76,000 sq ft (about 7,060 m²); upper level private (cabanas, infinity pools, palms, a cantilevered wellness terrace), lower level public (observatory, restaurants, gardens); hulls clad in "metal panels akin to fish scales", running in opposite directions on the lower and upper hulls; lit from within at night | Safdie |
| Skyloop vs SkyPark | separate; Safdie declined to link the roofs | Executive Traveller (via search) |
| Podium | 15,000-seat arena in the middle, about 200,000 sq ft MICE, multi-use public lobby, public gardens, retail, dining; elevated walkway system; links to Bayfront MRT and to Gardens by the Bay | Safdie, MBS |
| Timeline | construction June/July 2025, completion June 2030, opening about January 2031 | MBS |
| Site | OSM way/1229470019 (building=construction, "Site of planned expansion of Marina Bay Sands"), about 260 x 130 m with a notch, south-west of the three towers. Drawn today by `src/landmarks/ir2-site.ts` | OSM |

### Renders (saved locally, gitignored, in `data/texture-refs/ir2/`)

| File | Viewpoint | Shows |
|---|---|---|
| `mbs-official-aerial.png` (from the .avif) | aerial from the south over Gardens by the Bay, looking north | tower west of MBS, arena with silver pillow roof at its foot, ribbed white vault between arena and MBS T1 |
| `safdie-IR2_RENDERING-001.jpg` | same aerial, wider, sun behind the CBD | whole complex in the bay, scale against MBS |
| `safdie-IR2_RENDERING-013.jpg` | street level, looking up | two convex wings with horizontal balcony bands, flat white spine with a planted slot, Skyloop hulls with rounded end lobes overhanging both sides |
| `safdie-IR2_RENDERING-014.jpg` | aerial at crown height, looking south-east over Gardens to the Strait | Skyloop top: long curved infinity pool, cabanas, a round restaurant drum, cantilevered round terrace |
| `safdie-IR2_RENDERING-017.jpg` | dusk, crown height, from the bay side | upper hull as a long lens shape cantilevered past the spine on struts, round pod hull under it, glazed restaurant levels between |
| `safdie-IR2_RENDERING-012.jpg` | aerial close-up | podium roof: stepped planted terraces, pools, palms between the arena roof and the tower |
| `safdie-IR2_RENDERING-010_NIGHT.jpg` | street level at night | arena front: glazed lobby under a ribbed silver roof, tower behind, road with lane marks and a planted median |
| `safdie-IR2_RENDERING-018_NIGHT.jpg` | night | not reviewed in detail |

### Gaps

- No plan drawings. Plan sizes must be scaled from the renders, using MBS (known sizes) as the ruler.
- The 45° in Safdie's text has no stated reference line (street grid, plot, or MBS).
- The ribbed white vault between the arena and MBS T1 in the aerials sits over the existing MBS podium. Unclear if it is part of IR2.

## 2. Street ground

### How it works today

- `src/render/ground.ts` paints one canvas over the land: base `#b3b0a6`, parks green, construction tan, every OSM highway stroked in `#74777b` at its width. Resolution is `min(1, 8192 / extent)` px per metre, so 1 px per metre over the 3.4 x 2.4 km map. NearestFilter.
- Footways, cycleways, steps and pedestrian ways are stroked in the same asphalt grey as roads.
- Road width comes from `ROAD_WIDTH` per highway class (`src/world/osm.ts`; primary 10 m) unless `width` is tagged (39 ways).
- Physics and the player use flat land at `LEVELS.land` = 2 m (`landTriangles`).
- Captures of the current look: `.handoff/ir2-ground/before-*.png` (street level beside IR2, CBD street, junction from 40 m, aerial).

### OSM data on hand (`data/osm/raw.json`, fetched 2026-11-29)

- Highway ways: service 1,373, footway 1,482, primary 342, residential 363, secondary 258, pedestrian 225, tertiary 176, cycleway 257, steps 173, trunk 100, links and others.
- Tags: `lanes` on 1,899 ways (primary mostly 4-5, secondary 2-4, service 1-2), `oneway` 2,280, `turn:lanes` 887, `sidewalk` 393, `lanes:forward` 324, `width` 39, `bridge` 162, `layer` 704.
- Ways carry node ids. 1,854 nodes are shared by two or more car-road ways (junction candidates, before removing plain way splits).
- No tagged nodes: the fetch was `way["highway"]` with `out geom`, so traffic signals, stop / give-way signs and crossings are missing. They need a node query.

### Singapore road markings

- Reference: LTA Standard Details of Road Elements, chapter 8 "Road Markings & Signs" ([SDRE14-8 RMS](https://lta.gov.sg/content/dam/ltagov/upcoming_projects/SDRE/Revised/SDRE14-8_RMS_1-14-MAY_2019.pdf)). Lane widths are measured centre to centre of lane lines. Approaches to light-controlled junctions have solid white lane lines for the last stretch before the stop line.
- Traffic drives on the left. Yellow lines along the kerb mark parking control (single or double). A white zigzag marks a zebra crossing ahead ([LTA driving rules](https://onemotoring.lta.gov.sg/content/onemotoring/home/driving/road_safety_and_vehicle_rules/driving-rules.html)).
- Exact line widths, dash lengths and crossing layouts: read from the SDRE PDF diagrams (not extracted yet).

## Sources

- [MBS US$8 billion announcement (Dec 2024)](https://www.marinabaysands.com/expo-and-convention/gallery/event-highlights/2024/12/us-dollar-8-billion-announcement.html)
- [Safdie Architects: New Development at Marina Bay Sands](https://www.safdiearchitects.com/projects/marina-bay-sands-2030)
- [Executive Traveller: Marina Bay Sands IR2](https://www.executivetraveller.com/news/marina-bay-sands-ir2-fourth-tower) (blocked to scripts; quoted via search)
- [Dezeen 2019: first IR2 scheme](https://www.dezeen.com/2019/04/10/safdie-architects-marina-bay-sands-expansion-singapore/) (superseded design)
- [LTA SDRE chapter 8](https://lta.gov.sg/content/dam/ltagov/upcoming_projects/SDRE/Revised/SDRE14-8_RMS_1-14-MAY_2019.pdf)
