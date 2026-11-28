# Reference: Matt Shumer's "Voxel Engine" on Spawn (studied 2026-11-29)

- Post: https://x.com/mattshumer_/status/2119870965106483384 (Nov 9, 2026). "Fable 5.2 built this voxel engine from a single prompt."
- Demo: https://www.spawn.co/@mattshumer/voxel-engine (game runs in an iframe on earth-play.spawnfile.io)

## What it is

- First-person demolition game. "A town made of 10 cm voxels. Everything in it breaks, falls and piles up."
- Modes: Contracts (paid demolition jobs, every shot billed, collateral damage costs money), Mayhem, Sandbox.
- Maps: Town, Firing range, Demolition yard, High-rise, Gorge bridges, The works, Castle keep, New York (a Brooklyn street with an elevated subway station).
- Look: realistic-leaning voxels (brick, stone, glass, asphalt textures), sunlit with soft shadows, sky with clouds. Sound is a big part of it ("sound on").

## How it is built (from module names and file headers)

- Rust engine core compiled to WebAssembly (`engine/src/lib.rs`), run in a Web Worker (`sim_worker.js`, `sim_server.js`). Page reads quads straight from wasm memory.
- Hand-written WebGL renderer, no three.js: cascaded shadows with PCF, volume AO + SSAO, bloom, water, particles, scorch marks, contact shadows, quality tiers with resolution auto-scaler.
- **Far field:** only a box around the action is live voxels. Everything beyond is one static mesh of coarse boxes plus terrain, lit and fogged but not shadowed. This is how it fakes a big world at 10 cm.
- Audio: material-aware sound bank, DSP in a worker, acoustics sim.
- Extras: replays, vehicles, gamepad, touch, WebXR entry.

## Takeaways for Marina Bay

- 10 cm voxels across the whole bay is impossible (a 280 m tower is 2,800 voxels tall). Either use coarse voxels for the whole area, or copy the live-box + far-field trick.
- The far-field idea maps well onto "detailed landmark area + coarse CBD skyline behind it".
