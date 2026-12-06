# Plan: trailer v2

Design: [design_trailer-v2.md](design_trailer-v2.md). Branch: `trailer-v2` from `main`. Run state: `.handoff/goal.md`. Revised after spec review round 1, 2026-12-06.

- Generated media stays in `trailer/build/` (git-ignored) or `.handoff/evidence/`. Nothing under either is committed.
- v1's run `trailer/build/2026-12-05T14-38-07-625Z` is an input. No row deletes, moves or rewrites it. Its SHA-256 inventory is in `.handoff/evidence/V0/v1-run.sha256`.
- No `src/` changes are planned. A row that finds it needs one stops and reports. Any `src/` change then gets the full `npm run e2e` gate (driver) before capture.
- Lessons carried from v1:
  - Give visual rows measurable targets.
  - Don't touch the tree while a clean-tree capture is pending.
  - Before any long capture: `caffeinate`, AC power, lid open.
  - Run `npm test` on a quiet machine.

## Tasks

1. **V1 Pipeline for several sessions and runs** (`fast_worker`)
   - Sessions `N` and `C`. `--session` takes a comma list (`--session N,C`), so one run can hold both, as v1's run holds D and M.
   - New windows go in `trailer/shots-n.ts` and `trailer/shots-c.ts`: stubs with the IDs, cut lengths and a placeholder camera, so V2 and V3 each own one file. The `ShotId` union and the session dispatch in `trailer/shots.ts` are set up here once.
   - Payoff checks as the design's Payoff evidence section says:
     - Impact attribution: actions declare expected impact points and frame windows; each counted impact is written to `stats.json`.
     - `gone` samples: `activated()` must list the item and a reference frame must show 80% or more solid before the first targeting action.
     - Spread checks for air strikes and charge groups (v1 has `spread` for the cannon).
   - `edit.ts`: `--run` repeatable. Every `edit.json` segment names its run, the run's manifest SHA-256, the clip SHA-256 and the source frames. A window ID must resolve to exactly one run.
   - v2 cut list in `trailer/cuts.ts`:
     - The design's order and lengths, 95 s total.
     - Reused v1 windows cut to shorter ranges inside their windows; two v1 inserts (S7a, S7d); the S4 → S9 wipe kept.
     - v1's 78 s cut stays buildable as a cut-list choice; its code is not deleted.
   - Bill card: the sum of the sessions' bills. `edit.json` records each part's run, window, session frame, value and `stats.json` SHA-256.
   - Place captions in the card template (design, Captions).
   - Preview mode accepts a full-quality run, scaled to 960×540 at 30 fps. Slates for missing windows and missing bill parts only in preview; a final edit refuses them.
   - Camera checks on every window path, handles included: clearance (design, New rules for cameras) and the 120 m/s limit.
   - Accept:
     - Unit tests:
       - multi-run provenance, and the same ID in two runs is refused;
       - shortened reused ranges stay inside their windows;
       - bill sum, and a final edit refuses a missing part;
       - caption timing;
       - impact attribution: in radius and window counts; outside either does not;
       - `gone` refuses a target that is not activated or not solid at the reference frame;
       - clearance measures the eye (−1080, 70, 300) from scouting (17 m clear; its black frame did not reproduce) and passes v1's S2 orbit;
       - the speed limit on every new window.
     - `npm test` and `npm run typecheck` pass.
     - A preview MP4 built from v1's full run alone, with a labelled slate for each missing window (N1, C1, N2, C2, C3, C4) at its cut length: 95 s ±1 frame, with `edit.json` and `ffprobe` JSON in `.handoff/evidence/V1/`.

2. **V2 Session N: NS Square** (`fast_worker`, depends V1)
   - Probe first: how the primer activates NS Square, and what meteors and air strikes do to the back facade and ring roof. Does the roof drop, and how much of the roof's samples turn to air within N2's window? Probe output in `.handoff/evidence/V2/`.
   - Then N1 and N2 in `trailer/shots-n.ts` as the design's table says, with timed actions, expected impacts and payoff checks. The roof threshold comes from the probe, at least 25%, or the impacts-only rule if the roof never drops. Preview run of session N.
   - Accept:
     - Tests (clearance, speed) and typecheck pass.
     - Preview run: clip, contact sheet, `stats.json` and `ffprobe` JSON per window.
     - N2's checks pass: 8 or more attributed impacts in the cut, in the central view, within 129 m; the roof check as set from the probe.
     - `git status --short` shows nothing under `trailer/build/`.

3. **V3a Session C probe: weapon cycle, topple and domino** (`fast_worker`, depends V1)
   - Every probe runs the session as capture will: C1's frames stepped, then C2's whole schedule, then the topple, with the planned C3 and C4 windows and handles in place.
   - C2: per-tool attributed impacts and distances; the satchels land before `G`.
   - Candidates: MBFC T3, MBFC T2, One Shenton Tower 1. Layouts: charges on the street side of the base (24 at most), meteors allowed.
   - Per candidate and layout, record:
     - share of the tower's samples gone, per frame, through both windows;
     - whether bodies hit the cap;
     - a top-down and a street-level 10 fps strip with session frame numbers.
   - Per fall, the domino: each neighbour within reach, its share gone per frame, and the frame of first debris contact. A neighbour within 30 m of any aim point or counted impact doesn't count.
   - Stop after the report: `.handoff/evidence/V3a/probe.json` and the strips.
   - The driver then picks the tower, the layout and C4's content. If no candidate reaches 60% gone within an 8 s window and crosses its street on the strip, the driver asks the user before V3b.
   - Accept: the report covers every candidate and layout; each run reports the numbers or the error it hit.

4. **V3b Session C shots** (`fast_worker`, resume of V3a, depends V3a + the driver's pick)
   - C1, C2, C3, C4 in `trailer/shots-c.ts` as the design and the pick say. C4's window follows C3's (6 unsaved frames between). Preview run of session C.
   - Accept:
     - Tests and typecheck pass.
     - Preview run with the per-window evidence as V2, plus a 10 fps strip with session frame numbers for C3 and C4.
     - C2: an attributed impact from each of the six tools in the cut, in the central view, within the design's Weapon framing limits.
     - C3: 60% or more of the tower's samples gone in the window.
     - C4: 50% or more of the neighbour's samples gone, if it is a domino.

5. **V4 Blocking review** (driver, depends V2, V3b)
   - Preview cut from v1's full run plus the V2 and V3b previews, with v1's fixture bed. Retune cameras and timings, pick the v1 inserts, re-render what changed.
   - Confirm C3's street crossing and C4's domino on the strips.
   - Accept: the user approves the blocking; every payoff check passes; the shot files match the design's table, or the design is updated in the same commit.

6. **V5 Final capture** (`operator`, depends V4)
   - Clean tree, committed SHA.
   - Smoke first: one window at 2560×1440, into its own run directory. It is never an edit input.
   - Then `--session N,C` at 2560×1440, 60 fps, with handles, into one new `trailer/build/<run-id>/` with one manifest. Budget: about 3,000 saved frames, roughly 20 minutes at v1's rate, plus unsaved frames and activations; runtime cap 90 minutes.
   - Accept: `ffprobe` per clip (2560×1440, 60 fps, frames as `shots-*.ts` say); every payoff check passes; contact sheet per window; `manifest.json` names the build SHA; exit status and elapsed time per session.

7. **V6 Score** (`operator`, depends V4, paid)
   - Plan access via `GET /v1/user/subscription` and the music terms first; stop and report if either rules it out.
   - `music_v2` composition plan from the design's chunk table and the locked timings. Three variants of 97 s; re-rolls only if the user rejects all three.
   - Accept:
     - Each variant 95–98 s, with its `beats.json`.
     - `spend.jsonl` with the pre-call worst case before every call, within the allocation.
     - The user picks one by ear. If access, terms or the allocation leave fewer than three usable variants, the user picks from what exists plus v1's seeded code score.

8. **V7 Final render** (`operator`, depends V5, V6)
   - Edit and mix on v1's run plus V5's run and the chosen score.
   - Accept:
     - `ffprobe`: 2560×1440, 60 fps, 95 s ±1 frame, H.264 High, yuv420p, BT.709, AAC 48 kHz. Every frame's timestamp 1/60 s after the last.
     - Loudness on the encoded AAC: −14 ±1 LUFS, true peak ≤ −1 dBTP.
     - First five decoded frames vs S1 clip frames 30–34: SSIM ≥ 0.98.
     - Each gameplay segment: first, middle and last output frames vs their declared source frames, SSIM ≥ 0.95 on the top half of the frame, wipe frames left out.
     - Every gameplay segment maps to a clip in its run's manifest by SHA-256.
     - The bill on the card equals the sum of the three parts in `edit.json`, and each part matches its `stats.json` by SHA-256 and value.
     - MP4 SHA-256 recorded; contact sheet and 10 fps strips across every cut. The `ffmpeg` commands go in the evidence.

9. **V8 Thumbnails** (`operator`, depends V5, paid)
   - Typography versions on new real frames. Up to 6 OpenAI lettering generations composited over untouched frames (v1 method). v1's A5 stays a candidate.
   - Accept: 1280×720 JPG under 2 MB each; 0 changed pixels before JPEG outside the lettering PNG's own alpha grown by 2 px; `spend.jsonl` within the allocation.

10. **V9 Package and sign-off** (driver, depends V7, V8)
    - v2 section in `trailer/youtube.md`, chapters from the final `edit.json`.
    - Accept:
      - The user approves the MP4 and a thumbnail by SHA-256.
      - `git log --name-only main..trailer-v2` lists no media file; `git ls-files trailer/build .handoff` prints nothing.
      - `shasum -a 256 -c .handoff/evidence/V0/v1-run.sha256` passes, and the v1 run holds no file the inventory doesn't list.

## Spend

- Total cap US$10 (user, 2026-12-06).
- V6: ElevenLabs Music, at most 6 generations, US$5.
- V8: OpenAI images, at most 6 calls, US$5.
- Before each paid call the worker writes the call's worst case to `.handoff/evidence/<task>/spend.jsonl`. It checks used + unresolved + worst case against the row's allocation. A call with no recorded outcome counts at its worst case until settled against the provider's records.

## Parallel work

- V2 and V3a run at the same time. They own different files (`shots-n.ts`, `shots-c.ts` and their tests) and must not touch the other's.
- Both use one production build: the driver builds once after V1, and both pass `--skip-build` to preview and probe runs, so two `vite build`s never write `dist/` at once.
- V6 can start as soon as V4 locks the timings, alongside V5.
