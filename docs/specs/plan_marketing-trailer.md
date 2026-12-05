# Plan: YouTube trailer for Voxel Marina Bay

Design: [design_marketing-trailer.md](design_marketing-trailer.md). Branch: `trailer`. Run state: `.handoff/goal.md`.

Generated media stays in `trailer/build/` (git-ignored) or `.handoff/evidence/`. Nothing under either is committed or pushed. Downstream rows get their inputs as explicit paths under `trailer/build/<run-id>/`.

## Tasks

1. **T1 Capture controls in the game** (`fast_worker`)
   - Add `view`, `select`, `capture`, `stepFrame`, `camera`, `sounds` to `MarinaTestHook` (`src/types.ts`), the `METHODS` list in `src/game/hook.ts`, and providers in `src/game/hook-wiring.ts` and `src/main.ts`.
   - Move the `?cam=` maths into one function in `src/game/player.ts` that `?cam=` and `view()` both call.
   - The capture clock as the design defines it: in capture mode rAF neither steps nor renders, and `stepFrame()` runs one step and one render with `frameDt = STEP` for every visual timer.
   - `capture()` pins quality through `src/render/quality.ts` and hides the start screen and controls panel. The HUD is hidden unless `{ hud: true }`.
   - Accept:
     - Unit tests for the capture clock, the shared look-at maths, `select` and the sound log. `npm test` and `npm run typecheck` pass.
     - A browser smoke script (`trailer/smoke.ts`) on a production build: enters capture through `window.__marina`, takes one frame, checks every new method is a function. A second fresh load shows the normal start screen.
     - The driver runs the full `npm run e2e` gate on the T1 commit. Pass means the same outcome the user accepted at 0.5.0 (G2 on `1a1b907`): every scenario passes except the known MB-15 settle flake.

2. **T2 Capture runner, shot data, previews** (`fast_worker`, depends T1)
   - `trailer/shots.ts` (sessions D and M, windows, camera keyframes, frame-scheduled actions, payoff checks, handles, HUD flag), `trailer/camera.ts`, `trailer/timeline.ts`, `trailer/capture.ts`, all as the design's Capture section describes.
   - `.gitignore` gets `trailer/build/`, `.vercelignore` gets `trailer`. npm script `trailer:capture`. `tsconfig.json` includes `trailer`.
   - The worker runs the preview captures itself (headed Chrome on Cursor worked in the v5 gate).
   - Accept:
     - Unit tests in `tests/trailer/`, including the drone speed limit (no camera path above 120 m/s). Typecheck passes.
     - A preview run of both sessions: a clip and contact sheet per window, `manifest.json`, every payoff check recorded in `stats.json`, `ffprobe` JSON per clip in `.handoff/evidence/T2/`.
     - `git status --short` shows nothing under `trailer/build/`.

3. **T6 Edit and mix scripts** (`fast_worker`, depends T2)
   - `trailer/edit.ts` and `trailer/mix.ts` as the design's Edit and Audio sections describe, plus the HTML card template with Inter and its OFL licence.
   - Accept:
     - Unit tests for cut placement with and without beats, handle use, the wipe, score length rules, and sound placement through `edit.json` (in-range, dropped, carried).
     - A preview MP4 from T2's preview clips with an audible fixture bed in place of the score: `ffprobe` JSON, `edit.json`, a loudness report measured on the encoded AAC, and a check that the bed ducks under the logged impacts.

4. **T3 Blocking review** (driver, depends T2, T6)
   - Watch the preview cut T6's script assembles, retune cameras, windows and timing in `trailer/shots.ts`, re-render what changed.
   - Freeze the S7f source ranges. Show the user the rough cut (fixture bed, no score) and lock the timings.
   - Accept: the user approves the blocking; every payoff check passes; `shots.ts` timings match the design's shot list, or the design is updated in the same commit.

5. **T4 Final capture** (`operator`, depends T3)
   - First a smoke: one window at full size, to prove this identity can save a 2560×1440 frame. Then both sessions at 2560×1440, 60 fps, with handles, into a new `trailer/build/<run-id>/`.
   - Accept: `ffprobe` per clip shows 2560×1440, 60 fps and the frame count from `shots.ts`; every payoff check passes; a contact sheet per window; `manifest.json` names the build SHA; exit status and elapsed time per session.

6. **T5 Score** (`operator`, depends T3, paid)
   - Free checks first: plan access through the subscription endpoint, and the ElevenLabs Music terms for YouTube use. Stop and report if either rules it out; the fallback score is then the row's output.
   - Build the `music_v2` `composition_plan` from the design's chunk table and the locked timings. Three variants, re-rolls only if the user rejects all three.
   - Measure each variant's beats and section hits into `beats.json`.
   - Accept: each variant 78–81 s; `beats.json` each; `spend.jsonl` within the allocation, with the pre-call ceiling recorded before every call; the user picks one by ear. Fallback path: a seeded code score with its beat map, approved by ear.

7. **T7 Final render** (`operator`, depends T4, T5, T6)
   - Run the edit and the mix on T4's clips and the chosen score.
   - Accept:
     - `ffprobe` shows 2560×1440, 60 fps constant, 78 s ±1 frame, H.264 High, yuv420p, BT.709, AAC 48 kHz.
     - Loudness on the encoded AAC: −14 ±1 LUFS, true peak ≤ −1 dBTP.
     - The first five decoded frames match S1's in-point frame (SSIM ≥ 0.98).
     - Every gameplay segment in `edit.json` maps to a clip in T4's `manifest.json` with a matching SHA-256.
     - The final MP4's SHA-256 recorded. A 2 fps contact sheet and 10 fps strips across every cut.

8. **T8 Thumbnails** (`operator`, depends T4, paid)
   - Three typography versions from real frames. Up to six OpenAI image edits on real frames.
   - Accept: 1280×720 JPG under 2 MB each; a side-by-side with its source frame for every edit; any edit that changes geometry is dropped and logged; `spend.jsonl` within the allocation, with the pre-call ceiling recorded before every call.

9. **T9 Package and sign-off** (driver, depends T7, T8)
   - Write `trailer/youtube.md` as the design's package section describes. Chapters come from the final `edit.json`.
   - Review the contact sheet and the cut strips. Hand the user the MP4 and thumbnails to watch and listen to.
   - Accept: the user approves the MP4 and the thumbnail by their SHA-256; `git log --name-only main..trailer` lists no media file (`mp4 mov mkv webm wav mp3 m4a aac png jpg webp`) outside paths that existed on `main`; `git ls-files trailer/build .handoff` prints nothing.

## Spend

- Total cap US$20 (user, 2026-12-05).
- T5: ElevenLabs Music, at most 6 generations, US$12.
- T8: OpenAI image edits, at most 6, US$8.
- Before each paid call the worker writes the call's worst-case cost to `.handoff/evidence/<task>/spend.jsonl` and checks that used + unresolved + worst case stays within the row's allocation. It refuses the call otherwise.
- A call with no recorded outcome counts at its worst case until it is settled against the provider's own usage record.
