# Design: YouTube trailer for Voxel Marina Bay

Status: revised after spec review round 1, 2026-12-05. Plan: [plan_marketing-trailer.md](plan_marketing-trailer.md).

## Goal

- A public YouTube trailer that gets people to open the game in their browser.
- Show the two things the user asked for, using features the game already has:
  - **Drone:** fly mode (`F`) as scripted camera flights, including a full 360° orbit of the MBS SkyPark.
  - **Max mayhem:** all six weapons on the bay, MBS and IR2 coming down.
- Done when the user has watched and listened to the final MP4 and approved that exact file (by its SHA-256), and the YouTube package (video, thumbnail, title, description, chapters) is ready to upload.

## Decisions already made (user, 2026-12-05)

- Film what exists. No new game modes. Cards say "Fly anywhere" and "Max mayhem", never "mode".
- No narrator. Music, the game's own sound effects, and short on-screen text.
- Paid APIs capped at US$20 in total: ElevenLabs Music for the score, OpenAI for thumbnail variants on real frames. No FAL: generated footage would misrepresent a game trailer.
- Capture rows run on the `operator` identity, now set to Cursor, because Codex couldn't launch headed Chrome in earlier runs.
- Generated media (frames, clips, audio, the final video, thumbnails) never goes into git and is never pushed.

## Rules for every frame

- **Real footage only.** Every gameplay frame comes from the game running in Chrome, through the capture runner. No AI-generated or AI-edited footage, no colour grade beyond the game's own look. The manifest (see Capture) proves where each frame came from.
- **Claims must be true in the live game.** Allowed: "Play free in your browser", "Fly anywhere", "Everything breaks" (the game's own tagline). No frame-rate or performance claims.
- **Honest capture.** Camera paths are scripted and footage is captured frame by frame at full quality, so it is smoother than the live game on a weak machine. The YouTube description says both.
- **Drone speed stays in the game's limits.** No drone shot moves faster than the game's fast flight, 120 m/s (`src/game/player.ts`).
- **Credits on screen.** The end card carries "Fan-made. Not affiliated with Marina Bay Sands. Map data © OpenStreetMap contributors", the same notice the start screen must keep (MB-02).
- **First frame is a finished picture**, because platforms take it as a thumbnail when none is uploaded. S1 opens on the full wide shot, no fade from black.

## Format

- 16:9, 2560×1440, 60 fps, 78 s. YouTube serves 1440p uploads in VP9, which holds voxel edges better than its 1080p H.264.
- Master: H.264 High, CRF 14, yuv420p, BT.709 tags, constant frame rate, `+faststart`. AAC 48 kHz 320 kb/s stereo.
- Loudness, measured on the encoded AAC in the final file: −14 LUFS integrated, true peak ≤ −1 dBTP.

## Direction

Three directions were weighed:

| | Direction | Verdict |
|---|---|---|
| A | **Postcard to rubble.** Open on the bay at its most beautiful, fly it, then break it. End on the same postcard framing, now in ruins. | **Chosen.** It shows drone then mayhem in their natural order, and the before/after is the whole pitch in one cut. |
| B | **The demolition invoice.** The game's damage bill narrates; cards read like invoice lines. | Kept only as the punchline card (S10). Running the HUD throughout would hide the drone footage. |
| C | **One take.** A single unbroken drone flight while things fall around it. | Rejected. Hard to block in 78 s, and it can't show the first-person weapon feel. |

Techniques, each from something the game really has:

- Buildings break where they're hit: the zone is 0.5 m voxels, and a backdrop building rebuilds at 0.5 m on its first hit. So the same postcard framing appears twice (S4 before, S9 after) with a wipe between them. Streets don't break, and the trailer doesn't show them breaking.
- `advance()` steps the sim in fixed 1/60 s steps, so capture can be frame-exact: one sim step, one render, one saved frame.
- The game bills damage in S$ (`formatBill`), so the last gameplay beat is the real bill for everything the film destroyed.
- Textures and logos stay on falling debris, so the CBD shot frames a logo wall as it breaks.
- Backdrop buildings break on the first hit, so mayhem reaches the CBD skyline, not only MBS.
- Sound effects are the game's own (`public/audio/*.mp3`), placed where the game played them, logged during capture.

Look:

- Footage as the game renders it: late-morning sun, AO on, render scale pinned at 1.
- Drone shots: game FOV 55°, smooth Catmull-Rom camera paths with ease in and out, no handheld shake. POV shots keep the HUD (belt, crosshair, charge count) and show the tool actually in use.
- Type: Inter (OFL), one family. Cards 96 px semibold, ink `#f4f1ea` with a soft shadow, lower-left: 120 px from the left, 260 px from the bottom so they clear the game's tool belt in POV shots. Small print 28 px. The bill number in the game's accent `#ffb347`.
- End card: a real frame from S8 under the game's navy `#0b1220` at about 75%, with a "Voxel Marina Bay" wordmark. Not the painted key art in `public/img/title.webp`: it looks nothing like the game, so it would set a false expectation.
- Cards fade in and out over 12 frames. Cuts are hard cuts on the music's beats. One wipe only (S4 to S9).

## Sessions and shots

A **session** is one continuous run of the game from a fresh load. A **window** is a stretch of session frames saved through one camera. Shots are windows, so everything that happens in a session carries into its later shots.

- **Session D (drone):** a fresh, undamaged world. S1, S2, S3a–d and S4.
- **Session M (mayhem):** one destruction history for S5 to S9. MBS falls, the weapons hit ArtScience, the CBD and the Helix, IR2 falls, then the debris settles and S9 films the result through S4's exact camera. Frames between windows are stepped and rendered but not saved. The S10 bill is `stats().bill` at the end of S9's window, so it covers everything the film showed breaking.
- **Editorial:** S10 and S11 are cards made in the edit, not captured.

Each window has 30 handle frames (0.5 s) at both ends, so cuts can move to the beat. Window start steps in session M are set by state, not guessed. For example, S6a opens a set number of steps before `trackedTop('T1')` first drops 5 m, and S8 opens before `ir2CrownTop()` starts to fall. T3 fixes the numbers. Each window records the state checks that prove its payoff is in frame (see Capture).

Coordinates are world metres (x east, z south, y up). MBS sits at the origin. Other landmarks: IR2 (−153, 300), ArtScience (−159, −274), the Helix (−45, −444), the Merlion (−698, −371), the Fullerton (−848, −291), MBFC T2 (−763, 443), The Sail (−869, 257), Supertree Grove (351, 181), the Flower Dome (439, −101), the Flyer (271, −644). `trailer/shots.ts` computes positions from the landmark registry, not from this list.

| # | Cut time | Session | Shot | Camera | Action and payoff | On screen |
|---|---|---|---|---|---|---|
| S1 | 0:00–0:04 | D | Opening wide | High drone over Gardens by the Bay, looking north-west at MBS with the CBD behind. Slow push in. | None | "Marina Bay, Singapore" 0:01–0:03.6 |
| S2 | 0:04–0:16 | D | 360° orbit | Full orbit of the SkyPark, radius about 200 m, peak speed ≤ 120 m/s, target the SkyPark deck. | None | "Fly anywhere." 0:05–0:09 |
| S3a | 0:16–0:18.5 | D | Bay skim | 8 m over the water, flying west toward the Merlion and the Fullerton. | None | — |
| S3b | 0:18.5–0:21 | D | ArtScience rise | Rise past the ArtScience petals with MBS behind. | None | — |
| S3c | 0:21–0:23.5 | D | CBD canyon | Fly between MBFC and The Sail, logos in frame. | None | — |
| S3d | 0:23.5–0:26 | D | Supertrees | Glide through the grove at canopy height, Flower Dome behind. | None | — |
| S4 | 0:26–0:29 | D | Postcard, before | Near-static, from the Merlion side looking across the bay at MBS. | None | "Everything breaks." 0:27.5 |
| S5 | 0:29–0:34 | M | POV charges | Player on foot 16 m from MBS Tower 1's west leg, HUD on, cutting charge selected. | Walk in, ring the leg with 8 charges about 0.4 s apart through the click path (placement sound plays), step back, detonate. Payoff: blast at the base in frame. | HUD only |
| S6a | 0:34–0:39 | M | Tower falls, wide | Drone west-south-west over the bay (north-east is blocked by Towers 2 and 3, south-south-west by IR2). | Payoff: Tower 1 tips with the SkyPark tearing, `trackedTop` falling through the window. | — |
| S6b | 0:39–0:44 | M | Tower falls, low | Ground level on the bay side, about 90 m from the base, looking up. | Later in the same fall. Payoff: chunks tumbling and landing in frame. | — |
| S7a | 0:44–0:46.2 | M | Rocket | POV in fly mode, 66 m from the Maybank Tower logo. | Three rockets break the logo hole by hole (one unseen rocket before the window makes the tower breakable). | "Max mayhem." 0:44–0:46.5 |
| S7b | 0:46.2–0:48.4 | M | Satchel | POV, 40 m from ArtScience, pulling back. | Eight satchels on the stem, thrown in unsaved frames, set off with `G`. Payoff: the lotus drops. | — |
| S7c | 0:48.4–0:50.6 | M | Air strike | Drone 21 m up, about 55 m from the bomb line. | Three bombs walk along the NS Square stadium wall. Payoff: each blast about 15% of the frame width. | — |
| S7d | 0:50.6–0:52.8 | M | Cannon | POV 18 m from The Sail's glass, backing off to 27 m. | Hold-fire cadence, one shot every 15 frames. Payoff: a row of nine bores across 45% of the frame. | — |
| S7e | 0:52.8–0:55 | M | Meteor | From the ground, 105 m from The Sail. | Three meteors, streaks in frame for a second, then three blasts on the tower face. | — |
| S7f | 0:55–0:58 | M | Quick hits | Three cuts of about 1 s. Source ranges picked from session M windows and frozen at the T3 lock. | — | — |
| S8 | 0:58–1:06 | M | IR2 falls | Wide hero shot from the bay. | Ring of charges through IR2's base (as MB-17). Payoff: `ir2CrownTop()` falling through the window. | — |
| S9 | 1:06–1:10 | M | Postcard, after | S4's camera path exactly. Opens with a 0.5 s wipe from the S4 footage. | After the debris settles (`awake` = 0). Payoff: MBS and IR2 down, CBD and ArtScience damage visible. | — |
| S10 | 1:10–1:13 | Editorial | The bill | Card over S9's last frame. | The S9 window's final `stats().bill`, counting up. | "Damage bill S$…" |
| S11 | 1:13–1:18 | Editorial | End card | Navy over a dimmed S8 frame, wordmark. | — | "Play free in your browser", the URL, the credit line |

The live URL is `https://voxel-marina-bay.vercel.app` (answered 200 on 2026-12-05).

## Capture

### Controls in the game

The test hook `window.__marina` gets capture controls, so tests and capture share one interface. A new method has to be added in three places: `MarinaTestHook` in `src/types.ts`, the `METHODS` list in `src/game/hook.ts`, and a provider in `src/game/hook-wiring.ts` or `src/main.ts`. Without the `hook.ts` entry the method is `undefined` in Chrome.

- `view(eye, target)`: put the flying player at an eye position looking at a target. The `?cam=` code in `src/main.ts` moves into one shared function that both use.
- `select(tool)`: select a belt slot the way a key press does, so the HUD shows it.
- `capture({ hud })`: switch to the capture clock (below), pin quality (AO on, render scale 1, auto scaler off), hide the start screen and controls panel, and show or hide the HUD.
- `stepFrame()`: one capture frame. Run one fixed step, wait for the sim worker's replies, render once with a frame delta of exactly 1/60 s, resolve after the render.
- `camera()`: the rendered camera's eye, forward and up vectors.
- `sounds()`: every sound the game asked for since `capture()`, with name, position, gain and the capture frame it was asked for in. Logged whether or not the AudioContext is unlocked.

### The capture clock

- One clock drives everything: 60 Hz. Every capture frame is one sim step and one render with `frameDt = 1/60`. Particles, water and every other visual timer read that delta, never wall-clock time.
- In capture mode rAF neither steps nor renders. Real-time play is unchanged while `capture()` has never been called.
- Previews still run at 60 Hz and save every second frame for 30 fps output. The sim never runs at half speed.
- Actions are scheduled by capture frame. They fire before that frame's step, through the same paths player input uses, and that frame's `stepFrame()` waits for any work they queued.
- Frames between windows are stepped and rendered but not saved, so visual timers stay continuous.

### Runner

`trailer/capture.ts`: Playwright, headed Chrome, viewport 2560×1440 at device scale 1.

- Serves a production build of a committed SHA with `vite preview` and records the SHA. It refuses a dirty tree.
- Per session: load, then wait for `ready`, voxel textures `bound` and ground textures loaded. Warm up for 60 frames, then run the session's frames in order.
- Per frame: set the window's camera (or the player view for POV windows), fire that frame's actions, `stepFrame()`. Inside a window, grab the frame.
  - Cinematic windows grab the canvas only. POV windows grab the page, so the HUD is in the frame.
  - Frames pipe straight into ffmpeg. A 1440p PNG is about 5 MB, so 4,700 frames on disk would be over 20 GB.
- Fails the run on a page or worker error, WebGL context loss, a texture state of `failed`, or a payoff check that does not pass.
- Writes to `trailer/build/<run-id>/`, one folder per window: the clip, a 2 fps contact sheet, `sounds.json`, `camera.json` (eye, forward and up per frame), `stats.json` (the window's state checks and the final `stats()`).
- Writes `manifest.json` for the run: build SHA, Chrome version, every clip's SHA-256, frame count and session frame range.
- `--preview` renders 960×540 at 30 fps for blocking.

### Shots as data

- `trailer/shots.ts`: sessions, windows, camera keyframes, timed actions, payoff checks, handles and the HUD flag.
- Camera maths and timeline maths are pure functions with unit tests in `tests/trailer/`.

## Edit

`trailer/edit.ts` assembles the cut from captured windows and editorial segments.

- It works without a score: cuts sit at the shot list's times. With a score, each cut moves to the nearest measured beat within ±6 frames, taken from the window's handles.
- The S4 to S9 wipe runs over S9's first 30 cut frames (0.5 s). The "before" side plays S4's 30 tail-handle frames, which continue S4's camera path, so both sides move together.
- The score must be at least 78 s and at most 81 s. A longer one is trimmed with a 1.5 s fade at the end. A shorter one is rejected.
- Writes `edit.json`: for each segment, the source clip, its SHA-256 and the source frame range used. Together with `manifest.json`, this proves every gameplay frame's origin.

## Audio

- **Score:** ElevenLabs Music (`POST /v1/music`, `music_v2` with a `composition_plan`). One chunk per section, durations taken from the locked cut. Every chunk stays at 3 s or longer; if a retime would make one shorter, it merges into its neighbour.

  | Chunk | Time | Brief |
  |---|---|---|
  | Flight | 0–16 s | Airy, wide, cinematic synth pads, slow arpeggio pulse, rising |
  | Tour | 16–26 s | Light percussion joins, momentum |
  | Hold | 26–29 s | Near silence, tension riser into a hit |
  | Drop | 29–44 s | Heavy hybrid percussion, sub hits, driving |
  | Mayhem | 44–58 s | Faster, denser, aggressive synth bass |
  | Climax | 58–70 s | Biggest hits, then a held chord |
  | Outro | 70–78 s | Resolve, sparse, long tail; request 80 s in total |

  - Before any paid call: check the plan's access with the free subscription endpoint, and read the ElevenLabs Music terms for YouTube use on the user's plan. Record both.
  - Three variants first. The user picks one by ear. Up to three re-rolls if none works.
  - Fallback if the API isn't available or the terms don't allow it: a score synthesised in code with a fixed seed. Its beat map is known by construction. The user approves it by ear the same way.
- **Sound effects:** the game's own files. Each logged sound maps through `edit.json`: a sound asked for inside a used source range plays at the matching cut time. Sounds outside used ranges are dropped, so an off-screen setup blast never appears. One exception: `collapse_rumble` and `steel_groan` started up to 3 s before a range's in-point carry in, starting part-way through the file.
  - Gain and pan follow the game: inverse distance from 25 m (`src/audio/audio.ts`), panned from the logged camera orientation of that frame.
  - `ambience_bay.mp3` under the drone section. `wind_high.mp3` under the high shots.
- **Mix:** music ducks about 4 dB under big impacts (sidechain), then loudness normalises to the Format targets. The duck is tested with an audible fixture bed, never silence.

## Thumbnail and YouTube package

- Thumbnail 1280×720 JPG under 2 MB. Base is a real frame (a falling tower). Three typography-only versions from the card template.
- Up to six OpenAI generations of title lettering only (voxel-style, transparent background), composited in code over untouched real frames. An AI edit of the frame itself would regenerate the game's geometry, so it isn't used. A pixel diff proves the frame outside the lettering is unchanged.
- The user picks one. Sign-off records its SHA-256.
- `trailer/youtube.md`:
  - Title and description. The description has the link, "Map data © OpenStreetMap contributors" with `https://www.openstreetmap.org/copyright`, the not-affiliated line, the capture note, a controls teaser, and the score's source.
  - Chapters taken from the final cut: at least three, the first at `00:00`, each 10 s or longer. Planned: `00:00` Fly anywhere, `00:26` Everything breaks, `00:44` Max mayhem.
  - Tags.
  - A note for the uploader on YouTube's altered or synthetic content setting: the footage is real game capture, the score is AI-generated if the ElevenLabs track is used.

## Where things live

- `trailer/`: capture runner, shots, edit and mix scripts, card template, Inter font with its OFL licence, `youtube.md`. Committed.
- `trailer/build/`: frames, clips, audio, renders, thumbnails, manifests. Git-ignored. Also in `.vercelignore`.
- npm scripts: `trailer:capture`, `trailer:music`, `trailer:edit`, `trailer:thumb`.
- No new npm dependencies. ffmpeg 9.1 from Homebrew.

## Out of scope

- New game modes or a "drone" camera for players.
- Voiceover and translations.
- A 9:16 Shorts cut. It can come later from the same clips.
- Uploading to YouTube. The user uploads.
- Generated footage (FAL or any other model).

## Risks

- The ElevenLabs Music API may not be on the user's plan. The free access check settles it before any spend, and the fallback score takes over.
- Shaders compiling or a building's first hit can stall a frame. Capture waits on `stepFrame()`, so the stall never reaches the video.
- Session M grows a lot of debris. Capture slows down but stays correct; the body cap may freeze some pieces early.
- Capture is long. At about 0.3 s a frame, the saved frames alone take about 25 minutes, plus session M's unsaved frames. The Mac must stay awake: `caffeinate`, AC power, lid open.
