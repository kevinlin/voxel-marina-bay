# Design: trailer v2, three areas and more destruction

Status: done, 2026-12-06. The user approved the final MP4 (sha256 `062fb0df…06931`) and thumbnail A14; see Outcome. Plan: [plan_trailer-v2.md](plan_trailer-v2.md). Builds on [design_marketing-trailer.md](design_marketing-trailer.md) (v1, live at https://youtu.be/LbH_JtbsNlU). Where this doc is silent, v1 holds: rules for every frame, format, capture controls and clock, runner, edit and audio rules.

## Outcome (2026-12-06)

What the build found, where it differs from the plan below:

- **C3 topple.** Ground-level charges never felled an MBFC tower in the browser: the hollow MBFC podium (`landmark:mbfc-podium`, slabs up to its roof at y 17.5) holds the shaft. A ring of 24 charges at y 20.5, just above the podium roof, fells MBFC T3 across Central Boulevard. The crown crosses the street 57 frames after `G` in every probe run, and the tower falls at azimuth 88°, not the planned 123°.
- **C4.** No domino happened: neighbours lost at most 11% of their samples. C4 is the fallback wide hold, which the user chose to make brighter and shoot from the sunlit side.
- **N2.** At blocking the user found the smoke puffs samey. N2 now lands 11 meteors and 3 air-strike triples, 20 impacts in all, and 58% of the ring roof's samples turn to air (the threshold is 50%).
- **C1.** A clean view down Robinson Road from 90 m is impossible: its south-west stretch is walled in by 150–250 m towers. C1 ends in a slow pull-back over Robinson Road, with no single building over 15% of the frame.
- **Mix.** The duck check counts impacts that open a cluster, because v2's barrages left 1 of 48 big impacts standing alone. The mix loops on the encoded AAC's true peak, because AAC adds up to 1 dB.
- **Beat snap.** v2's cuts snap to beats within ±15 frames and prefer the score's hits within ±24. All 17 cuts land on a beat or a hit.
- **Spend.** US$1.10 of the US$10 cap: ElevenLabs US$0.97 for 4 generations (one lost to a killed process), OpenAI US$0.13 for 3 letterings.

## Goal

- A second trailer that shows three areas of the map, not only MBS:
  - **MBS:** keep v1's shots. The user likes them.
  - **NS Square:** circle it.
  - **CBD:** a street-level drone flight down Central Boulevard (between MBFC and Marina One), into Shenton Way, ending over Robinson Road.
- More kinds of destruction:
  - **Drone orbit during destruction:** a 360° flight round NS Square while it is bombarded.
  - **Max mayhem:** one first-person shot that cycles all six weapons, HUD belt visible.
  - **A CBD tower toppling** across Central Boulevard, filmed from the street.
  - **A domino collapse:** the falling tower brings a neighbour down. Only if a probe shows the game does it (see Risks).
- Done when the user has watched and listened to the final MP4 and approved that exact file and a thumbnail by SHA-256, and `trailer/youtube.md` has a v2 package ready to upload.

## Decisions (user, 2026-12-06)

- CBD route: one continuous take, Central Boulevard, then a left turn into Shenton Way, then a climb over the block to look down Robinson Road.
- Length about 95 s.
- Paid APIs capped at US$10 in total: ElevenLabs Music for a new score, OpenAI for new thumbnail lettering. No FAL.
- Extra scenes: CBD tower topple and domino collapse. Not chosen: a second street flight through the wreckage, a top-down air strike.
- Carried over from v1: film what exists, no narrator, cards never say "mode", generated media never goes into git.

## Reuse

- v1's full-quality run `trailer/build/2026-12-05T14-38-07-625Z` (build `496825b`, 20 windows, all checks passed) supplies every MBS shot. The game has not changed how it renders since. `git diff 496825b HEAD -- src public index.html` touches three files: `index.html` (the GA4 script tag), `src/ui/start-screen.ts` (GA4 click tracking) and `src/types.ts` (one line).
- Reused windows: S1, S2, S4 (with its tail handle for the wipe), S5, S6a, S6b, S7a, S7d, S8, S9.
- That run directory is git-ignored and exists only on this Mac. Nothing in this run may delete or rewrite it. A SHA-256 inventory of every file in it is saved before any job runs and checked again at sign-off.
- New footage comes from two new sessions, each a fresh load, captured on the current HEAD:
  - **Session N (NS Square):** N1, then N2.
  - **Session C (CBD):** C1, C2, C3, C4.
  - Fresh worlds keep each area's destruction independent of session M, so a probe on one area predicts the capture.
  - Both sessions are captured in one run (`--session N,C`) with one manifest. A smoke run writes to its own directory and is never an edit input.

## Shot list (95 s)

Coordinates are world metres (x east, z south, y up, MBS at the origin). NS Square's stage centre is (−233, −583); the bowl's back facade is about 102 m from it. Central Boulevard's centreline runs (−609, 631) → (−748, 541) → (−915, 431) → (−1072, 314) at Raffles Quay. Shenton Way starts at (−1127, 403) and runs south-west through (−1244, 594). Robinson Road runs parallel to it, about 120 m north-west (through (−1261, 430) and (−1344, 563)). The shot files compute positions from the registry and OSM data, not from this list.

| # | Cut | Source | Shot | Camera | Action and payoff | On screen |
|---|---|---|---|---|---|---|
| S1 | 0:00–0:04 | v1 | Opening wide | v1 | — | "Marina Bay, Singapore" |
| S2 | 0:04–0:16 | v1 | 360° orbit of the SkyPark | v1, whole 12 s | — | "Fly anywhere." |
| N1 | 0:16–0:22 | N | NS Square arc | Arc of 150–180° round the stage, radius 150–200 m, low over the bay side (50–60 m up) and at least 90 m up over the land side. Looks at the stage about 15 m up. Ends with the bowl in front of the bay and the CBD skyline. | — | caption "NS Square" |
| C1 | 0:22–0:32 | C | CBD street flight | Starts over Central Boulevard near Marina Way, 30–40 m up. Flies north-west with MBFC on the right and Marina One on the left, banks left at Raffles Quay into Shenton Way, flies the canyon south-west, then climbs over the block to the north-west and ends looking south-west down Robinson Road from about 90 m. | — | caption "Central Boulevard" |
| S4 | 0:32–0:35 | v1 | Postcard, before | v1 | — | "Everything breaks." |
| S5 | 0:35–0:39.5 | v1 | POV charges on Tower 1 | v1 | v1 | HUD |
| S6a | 0:39.5–0:43.5 | v1 | Tower 1 falls, wide | v1 | v1 | — |
| S6b | 0:43.5–0:46.5 | v1 | Tower 1 falls, low | v1 | v1 | — |
| S8 | 0:46.5–0:52.5 | v1 | IR2 falls | v1 | v1 | — |
| N2 | 0:52.5–1:02.5 | N | 360° orbit under fire | One full lap round the stage, radius 150–170 m, height by the clearance rule, constant speed inside the cut (easing only in the handles). | A primer shot before the window makes NS Square breakable. Meteors and air strikes land on the back facade and ring roof on the side nearest the camera, just ahead of it, so the lap keeps meeting fresh impacts. The bowl is open from south to west, so impacts fall on the other 270° and that stretch of the lap looks across the bowl. Payoff: at least 8 attributed impacts in the cut (see Payoff evidence), each in the central 80% of its frame and within 129 m of the eye. Ring roof samples only: the share that turns to air is set from the V2 probe, at least 25%. If the probe shows the roof never drops, the payoff is the impacts alone, and the driver tells the user at blocking. | — |
| C2 | 1:02.5–1:08.5 | C | Max mayhem, POV | Player hovering in fly mode over Central Boulevard, about 25 m up, facing the street side of MBFC. HUD on. | All six tools, each selected on the belt inside the cut: meteor and air strike first (they take 3 s and 2 s to land), then rocket, cannon burst, satchels, cutting charges, then `G`, which fires every live charge and satchel. The satchels must land before `G`. V3a probes the whole schedule. Payoff: an attributed impact from each tool inside the cut, in the central view, at the distances in Weapon framing. | "Max mayhem." |
| S7a | 1:08.5–1:09.7 | v1 | Rocket, Maybank logo | v1 | v1 | — |
| S7d | 1:09.7–1:11 | v1 | Cannon, The Sail | v1 | v1 | — |
| C3 | 1:11–1:19 | C | CBD tower topples | Street-level drone on the tower's street, 8–20 m up, at least 150 m from the tower, looking up the street, slow push in. The street is Central Boulevard for MBFC T2 or T3, Shenton Way for One Shenton Tower 1. | Charges on the street side of the tower's base (meteors too if the probe needs them), set off just before or early in the window. Which tower is the probe's pick, tried in this order: MBFC T3, MBFC T2, One Shenton Tower 1. Payoff: at least 60% of the tower's samples turn to air in the window, and the driver sees its top cross the street's centreline on the 10 fps strip. | — |
| C4 | 1:19–1:23 | C | Domino, or the end of the fall | Wide drone, chosen at blocking. The window follows C3's in the same session (6 unsaved frames between), so it shows what happens next; there is no replay. | If the probe shows a domino: the C3 tower's debris brings down a neighbour. Payoff: at least 50% of the neighbour's samples turn to air in the window, and the strip shows debris contact first, then the neighbour coming down. Otherwise: the rest of the same fall and its landing from a wide angle, as S6b followed S6a in v1. | — |
| S9 | 1:23–1:27 | v1 | Postcard, after | v1, 0.5 s wipe from S4 | v1 | — |
| S10 | 1:27–1:30 | edit | The bill | Card over S9's last frame | Counts up to the sum of three bills: session M's at the end of S9, N's at the end of N2, C's at the end of C4. Each part is `stats().bill` from that window's `stats.json` at its last frame. | "Damage bill S$…" |
| S11 | 1:30–1:35 | edit | End card | v1 | — | v1 |

- v1 shots not used: S3a–d (N1 and C1 take over the tour), S7b, S7c, S7e, S7f-1..3. Blocking may swap S7a or S7d for another v1 weapon shot.
- Chapters, planned (each at least 10 s, final times from `edit.json`): `00:00` Fly anywhere, `00:32` Everything breaks, `00:52` NS Square, `01:02` Max mayhem.

## New rules for cameras

- **Clearance.** Scouting got one black frame, first taken for a camera inside a building. A re-render of the same pose was clean, so it was a grab glitch. The rule stays as a guard against flying into towers. Every drone camera sample keeps 8 m of horizontal clearance from two things. The first is any footprint in `public/data/buildings.json` taller than the eye minus 5 m. The second is the NS Square bowl (within 105 m of the stage, under 40 m up). A unit test checks every window's path, handles included. The driver checks the contact sheets for black or flat frames.
- **Speed.** v1's 120 m/s limit holds. The full C1 route is about 1.1 km, too long for 10 s with easing. So C1 starts near the Marina Way junction and leaves Shenton Way at about (−1244, 594), which keeps the peak under 120 m/s.
- **Weapon framing.** A blast's share of the frame width is about r / (0.93 d) at the game's 55° vertical FOV. Limits per tool:
  - Meteor (r 12 m): within 110 m, about 12%.
  - Satchel (r 6 m): within 50 m, about 13%.
  - Air strike: the three bombs land 15 m apart; their spread spans at least 12% of the frame width.
  - Cutting charges: at least 4 in one group, spread at least 15% of the frame width, within 50 m.
  - Rocket (r 2.5 m) and cannon (r 1.2 m) can't reach 10% at a usable distance. They read through the fire effect and the holes, as in v1's S7a and S7d: a rocket within 40 m; a cannon burst of at least 5 bores within 30 m.
- **No roll.** The game's fly mode has no roll, so the drone doesn't bank visually on turns. "Banks left" in the table means the path curves.

## Payoff evidence

- **Impact attribution.** `sounds()` logs blast sounds with a name, position and frame, and the names are shared between tools. So each scheduled weapon action declares its expected impact point and frame window, as v1's `WeaponShot.impacts` does. A logged blast sound (v1's `BLAST_SOUNDS`, plus `glass_shatter` for the cannon) counts for an action when it lands within the tool's radius plus 5 m of that point and inside that window. Each counted impact goes into `stats.json` with tool, frame, world position, screen position through that frame's camera, eye distance, and whether it is in the central 80%. Distinct counted impacts are what N2's "8 impacts" means.
- **Samples.** A `gone` check uses fixed points spread over the target: a grid inside the footprint at set heights, or along the roof ring for NS Square. Before the first action that targets the item, `activated()` must list it and at least 80% of the points must be solid at a reference frame. Shares are counted against the points solid then.
- **Gone is not fallen.** Detached debris is a Rapier body, so `voxelAt` reads air while the piece still stands or falls the wrong way. So C3's street crossing and C4's domino are confirmed by the driver on a 10 fps strip with session frame numbers.
- **Domino neighbour.** No aim point or counted impact from C2 or C3 lies within 30 m of the neighbour's footprint, and its samples are solid on the frame before the first debris contact.

## Captions

- New small place captions, Inter semibold 40 px, ink `#f4f1ea` with v1's shadow, lower-left at the card position, 2.5 s with 12-frame fades: "NS Square" on N1, "Central Boulevard" on C1.
- Cards as v1: "Marina Bay, Singapore", "Fly anywhere.", "Everything breaks.", "Max mayhem.", bill, end card.

## Edit

- `edit.ts` takes several capture runs. Every segment in `edit.json` names its run, the run's manifest SHA-256, the clip's SHA-256 and the source frames used.
- Reused v1 windows can be cut shorter than v1 used them. The used range stays inside the window, and the cut still moves to the beat within the handles.
- The bill card adds the three sessions' bills. `edit.json` records each part.
- Preview mode accepts a full-quality run and scales it to 960×540 at 30 fps, so blocking can cut v1 footage next to new previews.
- Only a preview may fill a missing window with a slate or leave out a bill part. A final edit refuses both.
- Checks on the render: for each gameplay segment, the first, middle and last output frames match their declared source frames (SSIM ≥ 0.95 on the top half of the frame, where no card sits; wipe frames left out). Every frame's timestamp is 1/60 s after the last.

## Audio

- New ElevenLabs score, same rules as v1: `music_v2` composition plan, 3 variants, the user picks by ear, up to 3 re-rolls. Plan access checked first with the free subscription endpoint: the Starter plan cancels on 2026-12-24.
- Requested length 97 s; accepted 95–98 s, trimmed with a 1.5 s fade.
- If plan access, the terms or the US$5 allocation leave fewer than three usable variants, the user picks from what exists plus v1's seeded code score.

  | Chunk | Time | Brief |
  |---|---|---|
  | Flight | 0–16 s | Airy, wide synth pads, slow arpeggio, rising |
  | Tour | 16–32 s | Light percussion joins; the pulse quickens at 22 s for the street run |
  | Hold | 32–35 s | Near silence, riser into a hit |
  | Drop | 35–52.5 s | Heavy hybrid percussion, sub hits |
  | Orbit | 52.5–62.5 s | Driving ostinato that circles |
  | Mayhem | 62.5–79 s | Fastest and densest, aggressive synth bass |
  | Climax | 79–87 s | Biggest hits, then a held chord |
  | Outro | 87–95 s | Resolve, sparse, long tail |

- Sound effects, ambience and mix as v1.

## Thumbnail and YouTube package

- Candidates: typography versions on new real frames (C3 or N2), up to 6 OpenAI lettering generations composited over untouched real frames as in v1, and v1's approved A5. The unchanged-pixels check uses the lettering PNG's own alpha, grown by 2 px, as the mask, never a mask taken from the diff.
- `trailer/youtube.md` gets a v2 section: title, description (now names NS Square and the CBD), chapters from the final `edit.json`, tags, the same disclosure note.
- YouTube can't swap the video file of a published video, so v2 is a new upload. Whether v1 stays public is the user's call at sign-off. README link changes wait until the user has uploaded.

## Out of scope

- Game changes. If a shot needs a new hook method, the worker stops and the driver decides. Any `src/` change then needs the full e2e gate before capture (as v1's T1).
- Slow motion or frozen-time shots. The sim steps at a fixed 1/60 s, so either would need engine changes or fake frames.
- A 9:16 Shorts cut, voiceover, uploading.

## Risks

- **Hero towers may not fall to charges.** MBFC towers are about 50 m across. A cutting charge is 5 m wide and cuts up to 15 m deep, and only 24 can be live. v1 felled MBS Tower 1 with 8 charges on one leg and IR2 with a ring. The probe tries each candidate and charge layout. If none crosses its street within C3's 8 s window, the driver stops and asks the user what C3 becomes.
- **The domino may not happen.** Falling debris carves what it hits and re-runs the collapse check, but no run has shown one tower bringing another down. The probe measures it. Without it, C4 is the wide angle.
- **Body cap.** `BODY_LIMIT` is 150 bodies. A 240 m tower can reach it, and later pieces freeze in place. The driver judges the frames at blocking.
- **NS Square's roof may not drop.** The ring roof may hold when the facade is hit. The V2 probe measures it before the shot is built, and N2's payoff rule covers both outcomes.
- **Capture time.** The six new cuts are 44 s: 2,640 frames plus 360 handle frames, so 3,000 saved frames. At v1's 2.47 saved frames per second that is about 20 minutes, plus unsaved frames, activations, the smoke and retries. The Mac must stay awake: `caffeinate`, AC power, lid open.
