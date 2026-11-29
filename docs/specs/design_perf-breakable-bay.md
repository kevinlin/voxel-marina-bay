# Responsive destruction, solid world, breakable bay, ArtScience and NS Square: design

Status: approved approach (user, 2026-11-29: "Proceed with Option B. Destructible on first hit"). Revised after spec review rounds 1 and 2 (2026-11-29). Parent spec: [design_voxel-marina-bay.md](design_voxel-marina-bay.md). Plan: [plan_perf-breakable-bay.md](plan_perf-breakable-bay.md).

## Intent

The user played the textured build and found five problems:

1. The game becomes sluggish after major destruction.
2. The player can sink under the water and pass through buildings.
3. Only the MBS block breaks. The MBFC towers and the hotels facing the bay should break too.
4. The ArtScience Museum looks nothing like the real lotus.
5. NS Square shows a construction site. It should show the finished design.

## Goals

- The game stays responsive after big collapses. Settled debris costs close to nothing.
- The player stays above the ground and the water surface, and enters zone buildings only through openings.
- Every backdrop building and landmark breaks, paying memory and work only for what the player actually hits.
- An ArtScience Museum that reads as the real building from the bay.
- NS Square as WOHA and Populous designed it.

## Non-goals

- Moving physics into a worker. Keep it in reserve if the fixes below fall short of the budgets.
- Debris colliding with the player. It does not today, and this round does not add it.
- New tools, a new map, or changes to sounds and textures.
- Finer voxels anywhere: the zone stays at 0.5 m.

## Anti-goals

These count as failure even if everything else works:

- Load time or idle frame rate gets worse beyond the budgets under Testing.
- A collapse that played out convincingly before now hangs in mid-air or stops short. MB-04, MB-04b and MB-05 keep passing.
- After R, the bay is not exactly as loaded (MB-07).
- A building that has been made breakable drops, or changes shape, before anything removes its support.

## Measured baseline (2026-11-29, HEAD 00029b3, M5 Pro, headed Chrome, `.handoff/perf-probe.mjs`)

- **Idle:** 113 fps (p50 8.3 ms), 480 draw calls, 14.4 M triangles per frame (3 shadow cascades + main view). Ready in 4.0 s. 5.19 M zone voxels in 2,156 chunks (71 MB per grid copy; the worker grid and the main-thread mirror are two copies). JS heap 0.8 GB.
- **Probe workload (it did not verify that every charge was accepted, and the hook caps live charges at 24):**
  - 12 fps at 10 s, then 3-6 fps from 15 s on, with no recovery 45 s later.
  - Bodies sit at the 300 cap and never sleep.
  - Impact and crush carves keep coming: 917 by 45 s, still 25-40 per second.
  - Chunk re-uploads run at about 30 MB/s.
- **Where the time goes, settled state (6 s CPU profile):**
  - 92% of the main thread is `Debris.step`, and 70% is Rapier's `world.step` alone.
  - `belowWater` takes 6%. It scans every vertex of a piece whose box dips under the surface, every step.
  - Rendering takes about 1%.
- **Causes:**
  - `awakeOnGrid` wakes every heavy piece that rests on structure, every step, so it never sleeps. Each such piece keeps crush-carving what it rests on, until it reaches the anchor and beyond.
  - The real-time loop runs up to 6 fixed steps per frame (`MAX_FRAME` 0.1 s), so one slow frame makes the next one slower.
- **Bay ring as an up-front zone (spike, `.handoff/zone-spike.ts`):** 100 M voxels and 9,382 chunks, 307 MB per grid copy. Rejected (option A).

## Approaches

| Area | Considered | Picked |
|---|---|---|
| Responsiveness | (a) Settle debris for real, cap catch-up steps, fix the hot spots. (b) Move Rapier and debris to a worker. | (a). It removes the measured cause. (b) is a large rewrite and stays in reserve. |
| Breakable bay | (A) Grow the zone up front to the bay ring. (A') Same, with hollow buildings. (B) Each backdrop item becomes breakable on its first hit. | **B, picked by the user.** A costs 4.3x the memory and roughly doubles load or worse. A' saves voxels but not memory, because chunks are stored dense. |
| Player | (a) Water surface as floor, lift out when stuck, sub-stepped moves. (b) Rapier character controller. | (a). The existing collision is right apart from three holes; (b) adds physics cost on the main thread. |
| ArtScience | (a) Better geometry at 0.5 m. (b) Finer voxels for this landmark. | (a). The tallest petal is 120 voxels; the shape is wrong, not the resolution. |

## 1. Responsiveness

**Resting.** A piece is resting when, over the last 2 s of simulation time:

- its speed stayed under 0.3 m/s and its turning under 0.3 rad/s; and
- its lowest point dropped less than 0.25 m.

A piece that is resting gets no forced wake-up and makes no crush carves. A piece still sinking through what it crushes is not resting, so the existing crush-through behaviour is unchanged: the falling-tower and SkyPark tests stay as they are.

**Freezing.** A resting piece becomes a fixed body: no CCD, no contact force events, and no per-step bookkeeping beyond what eviction needs.

**Waking.** A frozen piece becomes dynamic again, in the same step and before physics runs, when:

1. a carve reply's removed bounds meet its bounds. These are `CarveResult.removedBounds`, in world metres: the union of the direct cuts, the crushed supports and the islands released, padded by 1 m. Remesh neighbours alone do not wake anything; only removed voxels do;
2. an explosion's radius, doubled, reaches it;
3. a moving piece hits it with impact energy;
4. a piece whose bounds touch it (within 0.5 m) thaws, fractures or is removed. This covers piles and eviction, and it cascades.

**Eviction.** The rule is unchanged: frozen pieces still count toward the 300-body cap, and past the cap the smallest pieces by volume turn to dust, frozen or not.

**Catch-up cap.** At most 2 fixed steps run per rendered frame, and extra accumulated time is dropped. A heavy moment runs in slow motion instead of freezing. `advance()` is unchanged.

**Water test.** It becomes O(1) per piece per step; how is the builder's call, for example the 8 transformed bounding-box corners.

**Tests can see it.** `stats().awake` counts dynamic bodies that are not sleeping.

If the budgets under Testing still fail, the next steps are fewer collider boxes per piece and no CCD on large slow pieces. The driver decides with a fresh profile.

## 2. Player collision

**Scope.** The player collides with the mirror grid, the backdrop index (footprint prisms for OSM items, 4 m column boxes for un-activated landmarks, which can fill real openings until the landmark activates) and the floor. Debris is out of scope, as today.

**Floor.** Over water, the floor is the water surface (`LEVELS.water`), in walk and fly mode. My call: the player walks on the surface. The bay floor at -6 m stays the floor for debris only.

**Lift.** A player who starts a step overlapping solid is lifted straight up. That happens when R restores voxels, when an item activates around them, or when they are below the floor. The new position is the lowest candidate height, at or above the current feet, that collides with nothing. Candidates are:

- the floor (`groundY`);
- the top face of every grid voxel in the player's x-z box;
- the `y1` of every backdrop item there.

The highest of these tops always qualifies, because nothing is above it in that column. The lift step applies no other movement; input resumes on the next step. The rule that let an overlapping player move freely is removed.

**No tunnelling.** Each axis move is split into sub-steps of at most 0.25 m, under the 0.35 m radius, so a 0.5 m wall cannot be skipped at 120 m/s.

## 3. Breakable on first hit (option B)

### Terms

- **Backdrop item:** one OSM element (`osm:<Footprint.osm>`, grouping every footprint polygon with that id; `relation/16780066` alone has 51) or one hand-built backdrop landmark (`landmark:<Landmark.id>`).
- **Activation:** the item is rebuilt at 0.5 m in the zone grid, its backdrop copy is hidden, and from then on it breaks like the MBS block.

### The grid

- The zone grid's extent becomes `GRID`: the world box projected, padded 120 m on every side, with y from -8 to 300 m.
- Riverside Point already reaches x = -1899.6 against the box's -1858.
- A unit test checks that the bounds of every backdrop item, OSM and landmark, lie inside `GRID`.
- Chunks are sparse, so the extent costs nothing until written. At 10 bits per axis, chunk keys still fit: about 220 × 20 × 160 chunks.
- `ZONE` stays the box built at load. It owns OSM buildings by centroid, exactly as today.

### Backdrop items

- In each tile, the worker emits the triangles of one item contiguously and reports one range per item per tile. An item whose polygons fall in several tiles has a range in each.
- Each range carries its own bounds; an item's bounds are the union of its ranges.
- The ranges of a tile partition its index buffer exactly.
- Hiding an item zeroes all of its ranges (degenerate triangles) and uploads them. Showing it again restores the saved slices. There are no per-item meshes and no tile re-meshing.
- Hidden items leave the backdrop index, so rays and the player ignore them.
- A backdrop ray hit reports the item it hit.

### Activation in the sim worker

- A new `activate` request goes through the same `SimClient` queue as carves. The worker builds each item, then replies `activated` with the changed chunks.
- **Support closure.** An item with an elevated footprint (`minHeight > 0`) also activates every backdrop item whose solid lies under that footprint within 1 m below its `minHeight`, repeated until nothing is added. Everything is built in the order the zone uses: grounded parts first, then elevated parts by `minHeight`. After building, each elevated part is checked for voxel contact with solid directly beneath, using the zone's `touchesBelow`:
  - in contact: done;
  - not in contact, and no support it relies on was activated by an earlier request: it is grounded (extended down to the land), as `buildZone` does today. This covers data gaps of up to 1 m;
  - not in contact, because a support activated earlier has since been destroyed: it is built as drawn and falls. Its support is gone, so the anti-goal does not apply.
- **OSM buildings** are built as structural shells, the same function the zone uses for its own OSM buildings (my call: one function; solid prisms could only be nibbled, and they make huge debris). A shell has:
  - a 0.5 m facade (wall material as today; the top layer uses the roof material);
  - 0.5 m Concrete slabs every 4 m;
  - a Concrete core of the cells within `0.18 × sqrt(area)` of the centroid, clipped to the footprint;
  - an Anchor layer under grounded buildings, as today.
- **Landmarks** are built by their own `build` at 0.5 m. Then, in every column whose lowest solid voxel is at or below `LEVELS.land + 1` (3 m), that lowest voxel becomes Anchor. This needs no terrain data. It covers land (2 m), the Esplanade's foyer walls starting at 0 m, and bay-floor piers at -6 m. Nothing is written below that voxel, so it stays inside the grid. Columns that start higher, like bridge decks, hang from their piers through voxel connectivity.
- **No refill.** The worker keeps, per generation, a mask of cells removed by carves, collapse and crushing. Activation never writes a non-air cell, and never a masked one. A later activation cannot fill an earlier crater. Reset clears the mask.
- **Required properties, tested on every backdrop landmark and on sampled OSM items** (an elevated part, a multi-polygon relation, a bay-floor pier):
  - activation releases no falling island;
  - the requested item's occupied voxel bounds, in world metres, match its own backdrop bounds within 1.5 m. Closure items are checked separately, against their own bounds;
  - the activated voxel count is above 0.

### First-hit lifecycle, on the main thread

Every tool hit on a backdrop item is one tracked operation:

1. The hit, carrying its item id, sends `activate` for the item and its closure, unless they are already active or pending.
2. The operation waits for that request's reply. A stale reply, because R happened, cancels the operation silently: no carve, no charge.
3. When the reply is current, the client applies its chunks (mirror, meshes, static colliders). Then, synchronously and before the client sends anything else, it runs the continuations registered on that activation, in registration order:
   - hide the items;
   - re-cast the operation's original ray against the mirror, clipped to the bounds of the hit item. The ray runs from where it enters that box to where it leaves, so a neighbour's voxels outside the box are not picked, and the coarseness of a proxy column does not matter.
4. On a re-cast hit, the tool does what a zone hit does at that surface:
   - a rocket blast is carved;
   - a charge is placed, with its slot depth from the now-filled mirror;
   - a satchel sticks and its fuse starts;
   - the cannon computes its bore path;
   - an air strike or meteor carves.
   The explosion's particles and sound for rockets, strikes and meteors play at the proxy hit at once, as today. Only the voxel damage waits.

   On a re-cast miss, the ray passed through an opening of the real model:
   - a rocket, cannon, air strike or meteor continues: the world is ray-cast again from the box's exit point over the rest of its range, and it acts on whatever it hits there, or nothing;
   - a charge is not placed;
   - a satchel resumes its flight from where it was.
5. Carves whose shapes meet un-activated items (a strike landing between buildings, a meteor's radius) send `activate` for those items before the carve itself; the queue order makes the carve see them.

**Ordering and tracking.**

- **The `SimClient` owns the whole hit.** A carve a continuation submits goes ahead of every request queued after the activation, in continuation order. So a later ordinary carve, even one against an already-active item, runs after the first hit's damage, not before it.
- `Game.busy()` and `settled()` include pending first-hit operations, so `advance()` waits for them.
- **Tests:**
  - A backdrop cannon hit, then a rocket at the same item, then a carve on an active item, all during one activation. The worker must receive: activate, cannon carve, rocket carve, the later carve.
  - R during a pending cannon hit.

**Debris.** A moving piece whose bounds overlap an un-activated item activates it. A falling tower meets its neighbours as voxels; it may sink into them for the activation latency.

**Reset.**

- The worker rebuilds the initial zone and clears the removal mask.
- Every hidden item is shown again and returns to the backdrop index.
- Pending operations cancel.
- `activated()` is empty, and `gridHash()` equals the initial hash (MB-07 unchanged).

**Main-thread cost.** Applying an activation's chunks runs on the main thread, in one piece, like a carve reply today. Budget: the worst frame within 2 s of a first hit on MBFC Tower 2 is at most 100 ms. If T7 measures more, the remedy is designed then as its own reviewed change. Applying in slices would expose a half-applied world to rays, the player and physics, so it is not pre-approved.

### Hook and acceptance changes

**Hook.**

- `placeCharge` returns whether the charge was accepted.
- `lastHit()` gains `item?: BackdropItemId`. For a backdrop hit, its `p` is the re-cast entry point on the real voxels once the item is active; before that, it is the proxy point.
- The new `activated()` returns the ids that are active now.

**MB-06, rewritten.** "A rocket at the Esplanade makes it breakable":

- `lastHit().backdrop` is true and `lastHit().item` is `landmark:esplanade`;
- `activated()` contains it, and `gridHash()` changed;
- the voxel the re-cast hit, at `lastHit().p + 0.25 × dir`, is now 0. The re-cast only reports a hit on a solid voxel, so that cell was solid when it was found;
- a control cell of the Esplanade far from the hit, the centre of the other theatre's shell wall, picked from the landmark's geometry, is non-zero;
- no console errors;
- after `reset()`, `activated()` is empty and `gridHash()` equals the initial hash.

**MB-15, new.** "After two towers fall, the game stays responsive":

- Every charge placement for both legs of T1 and T2 (8 per leg, 32 in two batches of 16) must return true, or the setup fails.
- Real frames for 20 s from the first detonation; T2's rings go off 2 s after T1's. The test records every rAF delta of the window in the page itself, since the hook's 1,200-frame ring cannot hold 20 s at idle rates.
- At the end of the real-time window, before any `advance()`, both `roofTop()`s are below 100 m, which shows the collapse progressed in real time. Over the whole window, p50 ≤ 33.3 ms and max ≤ 250 ms.
- Then `advanceUntil(stats().awake === 0)`, at most 60 s of simulation, and `stats().impactCarves` unchanged over a further `advance(5)`.
- Then 10 s of real idle frames: p50 ≤ 16.9 ms and p95 ≤ 20 ms.

**MB-16, new.** "A meteor on MBFC Tower 2 breaks that tower and nothing else":

- The meteor comes straight down onto Tower 2's centroid (`way/116905042`) from 400 m.
- `lastHit().item` is `osm:way/116905042`, and `activated()` contains it.
- The voxel the meteor's re-cast hit, at `lastHit().p + 0.25 × (0, -1, 0)`, is now 0.
- A control cell, the facade 30 m above land at Tower 2's first outline vertex, stepped 0.25 m inside, is non-zero: the tower stands.
- The neighbour Marina Bay Residences (`osm:way/116905045`, about 150 m away) and `landmark:esplanade` are not activated.

**Superseded in the parent spec:**

- The non-goal "Breaking anything outside the demolition zone".
- "Backdrop: … Static, never breaks". The backdrop is now static until hit.

**Watch item (not fixed now):** memory grows with each activated item, about 4-5 MB per grid copy for a 245 m tower. No cap yet.

## 4. ArtScience Museum

- **Rebuild from photos** at 0.5 m in the zone:
  - ten wide, curved, overlapping petals around a central dish;
  - a narrow raised base;
  - flat-cut petal tips.
- **Petals:**
  - The tallest is 60 m and faces the bay, to the north. Keep today's ten azimuths and their height order.
  - Each is spoon-shaped: a shallow curved cross-section, narrow where it springs from the bowl, about 15-20 m wide near the top.
  - They splay outward, so the flower is wider at the top than at the base.
  - The tips are cut by sloping planes.
- **Dish:** a central bowl with an oculus, as seen from above in the WOHA aerial.
- **Base:** the petal cluster sits on a smaller footprint than today's lobed slab, with grey supports and a glass entrance under the overhang.
- **Material:** `M.ArtSkin` for the petals. Concrete and glass for the base.
- **Tests:** each of the ten petals has ArtSkin within 2 m of its listed tip position; the top is 60 ± 2 m; the cluster is wider at 35 m than at 12 m by 1.3×; the base is inside the OSM outline; no island.
- **Driver:** a render compared side by side with `data/texture-refs/artscience-skin/00.jpg`, and the user's OK.

## 5. NS Square (finished design)

Sources: the WOHA and Populous renders, 2024-2025 ([WOHA](https://woha.net/project/ns-square/), [Populous](https://populous.com/projects/ns-square), [MINDEF fact sheet](https://www.mindef.gov.sg/news-and-events/latest-releases/09aug20_fs/)). Reference images are in `.handoff/refs/ns-square/` and are not committed.

- **Stage:** a round deck on the water, aligned on the bay's axis.
- **Grandstand:** a horseshoe bowl of about 30,000 seats, wrapping about 270° around the stage.
  - It opens towards the bay and the city skyline (south-west).
  - Its seats step up in tiers, under a light ring roof, with cantilevers up to 25 m.
  - The outer facade is white.
- **Land side:** a low building with glass atrium roofs and roof gardens.
- **Near the Helix side:** an elevated pool on a pier, a water-sports centre, and a lower promenade around the stage.
- It stays a backdrop landmark at 1 m and breaks on its first hit like everything else; the activation property tests cover it once it is merged.
- Skywaters stays a construction site; this request does not cover it.
- **Tests:** the stage is round (the cells inside 0.9 r are solid, and the bounding square's corners are empty); the bowl opens south-west; the top tier is 28-38 m; no crane. The existing two-cranes test and the old crane geometry go away; the placement checks stay.
- **Driver:** a render compared with the renders, and the user's OK.

## Testing

**Unit (Vitest):**

- freeze, wake (including piles and eviction), crush-only-while-sinking, step cap, water cost;
- player floor, lift, no tunnelling, the backdrop-to-grid swap;
- item ranges and `GRID` fit; existing zone tests updated for the `GRID` origin;
- activation (closure, footing, no refill, the properties above, ordering, reset);
- the first-hit lifecycle with a fake worker: ordering, re-cast clipped to the item, a miss through an opening, reset;
- landmark key sizes.

**Acceptance (Playwright, headed Chrome, run by the Cursor `e2e_tester`, which ran the headed gate in the first run):**

- MB-06 is rewritten; MB-15 and MB-16 are new.
- The other scenarios keep their thresholds.
- The textures run's pending final gate is folded in.

**Driver budgets (T7), against the baseline above, same machine, median of 3 runs:**

- ready ≤ 4.5 s;
- idle p50 ≤ 8.8 ms at the probe's spawn view;
- the worst frame within 2 s of a first hit on MBFC Tower 2 ≤ 100 ms, and hit-to-hidden ≤ 600 ms;
- the MB-15 workload, measured with the probe, meets MB-15's thresholds.

**Visual sign-off:** before/after images of ArtScience and NS Square from the pinned build, and the user's OK recorded in the goal file.

## Left to the builder

- How `belowWater` becomes O(1).
- The shell core shape, within the rule above.
- Petal surface maths.
- NS Square tier counts and dimensions, within the renders.
