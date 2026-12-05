# Changelog

All notable changes to Voxel Marina Bay. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Versions 0.1.0 to 0.5.0 were numbered after the fact, one per development round. The game is still in initial development (0.x), so any release can change anything. Each release links the design spec it was built from.

## [0.5.1] - 2026-12-05

### Added

- Hold the left mouse button with the cannon in hand to keep firing, four shots a second. The cannon's hint on the belt says so.

### Changed

- The README controls table lists every control in the game: all six tools, the mouse wheel, Q, G, H and the fly keys. Before, it showed only the 0.1.0 controls.
- The README "How it works" section describes the game as it is now, including backdrop buildings that break on the first hit, debris that freezes at rest, textures and the street layer. Before, it described 0.1.0.

## [0.5.0] - 2026-12-04

IR2 and street ground. Design: [design_ir2-and-streets.md](docs/specs/design_ir2-and-streets.md).

### Added

- IR2, the second Marina Bay Sands resort, as it should look when it opens in 2031. It's built from Safdie's 2025 renders: a 55-storey tower with two curved wings, the Skyloop on top at 245 m, a 15,000-seat arena under a ribbed silver roof, and a terraced podium with pools.
- IR2 breaks at 0.5 m from the first shot, like MBS. Cut through its base and the tower comes down.
- Streets, built offline from OpenStreetMap (`npm run build-streets`): asphalt roads, raised kerbs, paved pavements, and footpaths through the parks.
- Road markings in the LTA style: lane lines that match each road's lane count, centre and edge lines, stop lines, and zebra and signalised crossings.
- A traffic signal or a Stop, Give Way or No Entry sign at every junction.
- Asphalt, paving, kerb, grass and soil textures on the ground.
- Acceptance scenario MB-17: a ring of charges through IR2's base brings the tower down within the frame budget.
- Every push to `main` deploys to Vercel production through GitHub Actions.

### Changed

- The breakable zone now reaches 260 m (was 230 m) to fit IR2.
- Collapses with large debris use cheaper physics steps, so the worst frames during a tower fall are shorter.

### Fixed

- Debris no longer falls through the land or sinks below the bay floor.
- Debris piles settle sooner after a collapse, including after a late cut.
- A debris piece that Rapier can't build a convex hull for now uses its exact voxels instead.

### Removed

- The IR2 construction site (hoarding, cranes, excavation), replaced by the finished resort.

### Known issues

- MB-15 (the game stays responsive after two towers fall) is flaky. In the release gate its debris didn't settle in time in 1 of 3 repeats.

## [0.4.0] - 2026-12-02

Bay frontage realism. Design: [design_bay-frontage-realism.md](docs/specs/design_bay-frontage-realism.md).

### Added

- 41 hand-built hero buildings along the bay frontage, each with its own massing, crown and facade. They replace the OSM extrusions and break on the first hit like every other building. The set: the MBFC towers, The Sail, Asia Square, One Raffles Quay, OUE Bayfront and OUE Tower, Ocean Financial Centre, Fullerton Bay Hotel, Clifford Pier and Customs House, 16 Collyer Quay, Maybank Tower, One Raffles Place, UOB Plaza, OCBC Centre, CapitaSpring, the Marina Centre hotels, Millenia Tower, Raffles City and South Beach.
- Logos where the real buildings carry them in 2025-26 photos: Standard Chartered, HSBC, DBS, Deutsche Bank, OUE, Keppel, Revolut, One Raffles Place, UOB, Maybank, OCBC, J.P. Morgan, Mandarin Oriental and Pan Pacific. A logo breaks with the wall it's on.
- "THE FULLERTON HOTEL" lettering on the Fullerton's portico.
- Facade textures for the hero buildings, generated from recent photos.
- Screen-space ambient occlusion. The automatic quality scaler turns it off before it lowers the resolution.

### Changed

- Buildings outside the hero set use eight facades (three curtain walls, residential, shophouse, masonry, stone cladding and precast), picked by height and building type. Before, every glass tower shared one texture.
- The sun moved to late morning, from the east-south-east, so it lights the CBD towers and their logos. Exposure, fog and sky were retuned to match.
- Supertree Grove has open lattice canopies, Flower Dome and Cloud Forest have glazing and ribs, and the Fullerton Hotel is granite.
- Hero buildings turn breakable faster on the first hit.

### Fixed

- The first hit on a building no longer stalls for about 10 ms while a shader compiles.

## [0.3.0] - 2026-11-30

Responsive destruction, a solid world, a breakable bay. Design: [design_perf-breakable-bay.md](docs/specs/design_perf-breakable-bay.md).

### Added

- Every building and landmark in the bay can be destroyed. A backdrop building turns into 0.5 m breakable voxels when something first hits it, so memory and work go only to what you hit. Falling debris and blasts also wake the buildings they reach.
- NS Square in its finished design by WOHA and Populous: a round stage on the water, a horseshoe grandstand under a ring roof, and a low building on the land side.
- Acceptance scenarios MB-15 (the game stays responsive after two towers fall) and MB-16 (a meteor on MBFC Tower 2 breaks that tower and nothing else). MB-06 was rewritten: a rocket at the Esplanade makes it breakable.

### Changed

- The game stays responsive after big collapses. Debris that has come to rest freezes in place and costs almost nothing, and the simulation catches up at most two steps per frame.
- The ArtScience Museum was rebuilt from photos: ten curved, overlapping petals around a central dish, the tallest 60 m high and facing the bay, on a narrow raised base.

### Fixed

- You no longer sink under the water. Over the bay you walk on the surface.
- You can no longer walk through buildings. If a rebuild or a newly breakable building traps you, you're lifted out.
- A leaning pier above a wide podium now topples instead of hanging in the air.

### Removed

- The NS Square construction platform and its cranes.

## [0.2.0] - 2026-11-29

Textures, weapons, controls help. Design: [design_textures-weapons-help.md](docs/specs/design_textures-weapons-help.md).

### Added

- Textured voxels. Every material has surface detail, a normal map and roughness, and MBS, ArtScience, the Esplanade, Helix Bridge and the Supertrees get their own surfaces. The texture stays on its piece when it falls as debris. Textures stream in after the game starts, and until they arrive the game looks as it did before.
- Glass and steel reflect the sky.
- A belt of six tools. Keys 1 to 6 pick a tool, the mouse wheel steps along the belt, and Q swaps back to the last one. A hint shows after each switch. The new tools:
  - Satchel: thrown in an arc, sticks where it lands, and goes off after 3.5 s or on G.
  - Air strike: click a spot, and about 2 s later three bombs land in a line.
  - Cannon: a shell that bores straight through walls.
  - Meteor: a rock falls from 400 m onto the spot you clicked.
- Sounds for the satchel throw, the air-strike whistle, the cannon shot, and the meteor's fall and impact.
- A controls panel. H opens and closes it, and it remembers whether it was open.
- Acceptance scenarios MB-10 to MB-14.

### Changed

- Steel and window frames look like painted metal.

## [0.1.0] - 2026-11-29

First playable version. Design: [design_voxel-marina-bay.md](docs/specs/design_voxel-marina-bay.md).

### Added

- Marina Bay as it stood in November 2026, with a breakable zone of 0.5 m voxels around Marina Bay Sands. The zone holds the three towers with the SkyPark and podium, the ArtScience Museum, Louis Vuitton Island Maison, Helix Bridge and the IR2 construction site.
- The rest of the bay is a static backdrop at 1 m: the Esplanade, Merlion, Fullerton Hotel, Singapore Flyer, Supertree Grove, Flower Dome and Cloud Forest, Marina Barrage, the bridges, Lau Pa Sat, and the NS Square and Skywaters construction sites. About 2,480 other buildings are extruded from OpenStreetMap footprints.
- Collapse simulation in a Web Worker. Anything cut off from the ground falls. A load and balance check makes towers topple instead of hanging, and a falling tower snaps the SkyPark.
- Debris physics with Rapier. Pieces break into smaller chunks, pile up and sink to the bay floor. Heavy debris smashes whatever it hits, so one falling tower can bring down the next.
- Rocket and cutting charge. Ring an MBS leg with about eight charges and set them off to drop the tower.
- First-person controls: walk, or press F to fly. The HUD shows voxels destroyed and a damage bill in S$.
- A start screen with the OpenStreetMap credit and a notice that the game isn't affiliated with Marina Bay Sands.
- Sky, shadows, water reflections, dust and smoke. The render resolution drops when needed to hold the frame rate.
- Generated sound effects, title art and a social card.
- Playwright acceptance gate (MB-01 to MB-09 and MB-04b).
- `npm run build` writes `public/version.json` with the commit it was built from.

[0.5.1]: https://github.com/kevinlin/voxel-marina-bay/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/kevinlin/voxel-marina-bay/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/kevinlin/voxel-marina-bay/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/kevinlin/voxel-marina-bay/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/kevinlin/voxel-marina-bay/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/kevinlin/voxel-marina-bay/releases/tag/v0.1.0
