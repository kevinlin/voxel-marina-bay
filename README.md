# Voxel Marina Bay

A browser game where you blow up a voxel model of Marina Bay, Singapore. Put cutting charges on the legs of Marina Bay Sands and watch the towers lean, fall and take the SkyPark down with them. Falling debris can knock over whatever it lands on.

Watch the trailer: https://youtu.be/UZ_OXL4huKk (YouTube) or https://www.bilibili.com/video/BV1bvCMzYE3Z/ (Bilibili)

Fan-made. Not affiliated with Marina Bay Sands. Map data © OpenStreetMap contributors.

## Running it

Needs Node 24.

```bash
npm ci
npm run dev        # http://localhost:5173
```

Production build:

```bash
npm run build && npm run preview
```

## Controls

| Key | Action |
| --- | --- |
| WASD or arrow keys | Move |
| Space | Jump (in fly mode: go up) |
| `C` or left Ctrl | Go down in fly mode |
| Shift | Move faster |
| `F` | Toggle fly mode |
| `1` | Rocket |
| `2` | Cutting charge |
| `3` | Satchel |
| `4` | Air strike |
| `5` | Cannon (hold the left button to keep firing) |
| `6` | Meteor |
| Mouse wheel | Next or previous tool |
| `Q` | Swap back to the last tool |
| Left click | Use the tool |
| `G` | Set off every placed charge and satchel |
| `R` | Rebuild the world |
| `H` | Show or hide the controls panel |
| Esc | Menu |

To drop a tower, ring one of its legs with about 8 charges near the base and detonate. Cut one leg and the tower tips over. Cut both and it drops straight down.

## How it works

- Landmarks and the bay-front towers are modelled by hand in `src/landmarks/`. Every other building is extruded from its OpenStreetMap footprint.
- The area around Marina Bay Sands and IR2 starts as one grid of 0.5 m voxels you can break. The rest of the bay is a static backdrop of 1 m voxels.
- The first hit on a backdrop building rebuilds it at 0.5 m in the breakable grid, along with whatever holds it up, and then the hit goes through. Blasts and falling debris do the same to the buildings they reach. `R` puts the backdrop back.
- A Web Worker owns the breakable grid. It carves out voxels and meshes the chunks that changed. It also checks what's still supported: connectivity, plus a load and balance check so towers topple instead of hanging.
- Pieces that break off become Rapier rigid bodies. Heavy, fast debris carves into whatever it hits and sets off a new collapse check there. Debris that comes to rest freezes, so big piles cost almost nothing.
- Rendering uses three.js. The shader picks each voxel's texture by its material, so facades and logos break with their walls, and a texture stays on its piece when it falls. To hold the frame rate, the game turns off ambient occlusion first, then lowers the render resolution.
- Streets, kerbs, road markings and signs are built offline from OpenStreetMap into `public/data/streets.*` and drawn as a ground layer. They don't break.

Design specs are in [docs/specs/](docs/specs/), starting with [design_voxel-marina-bay.md](docs/specs/design_voxel-marina-bay.md). What changed in each release: [CHANGELOG.md](CHANGELOG.md).

## Tests

```bash
npm test             # unit tests (Vitest)
npm run typecheck
npm run e2e          # acceptance gate: Playwright, headed Chrome
```

The e2e gate builds the app and serves it on port 4173, so that port has to be free. Its frame-time scenarios measure real frames, which means the numbers only mean something on the target machine with nothing else running. See [e2e/QA.md](e2e/QA.md) for the full procedure and the manual version.

## Data

The OSM-derived files in `public/data/` are committed. To rebuild them:

```bash
npm run fetch-osm    # download raw OSM for the world box (network)
npm run build-osm    # build buildings.json and ground.json from it
```

Sound effects come from `npm run gen-audio`. It calls the ElevenLabs API, which costs money, and needs `ELEVENLABS_API_KEY` in `.env.local`.
