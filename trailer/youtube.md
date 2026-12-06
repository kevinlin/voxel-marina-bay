# YouTube upload script: Voxel Marina Bay trailer

Two trailers. **v2** (95 s, three areas) is the one to upload now; its section comes first. **v1** (78 s) is live at https://youtu.be/LbH_JtbsNlU; its full script follows v2's and still holds for every field v2 doesn't change.

# v2: Marina Bay Sands, NS Square and the CBD

YouTube can't swap the file of a published video, so v2 is a new upload. Go through v1's screens below in the same order and use v2's values where this section gives one.

## Before you start (v2)

| File | Path | SHA-256 |
|---|---|---|
| Video | `trailer/build/v2-final/trailer.mp4` (2560×1440, 60 fps, 95 s, 684 MB) | `062fb0df5597432811c6139dc062e230f2eb3514bbe6e7073020802fb5d06931` |
| Thumbnail | `trailer/build/thumbs-v2/A14.jpg` (1280×720, 872 KB) | `e3dd6020f0ab7e7eefe4216990b07de0950fb8db18737d1113adda3ed49be289` |

```bash
shasum -a 256 trailer/build/v2-final/trailer.mp4 trailer/build/thumbs-v2/A14.jpg
```

## Title (v2)

```text
Voxel Marina Bay: fly Singapore's CBD, then bring it down
```

56 characters. Alternatives:

- `Topple a tower across Central Boulevard | Voxel Marina Bay` (58)
- `Marina Bay Sands, NS Square, the CBD: break all three | Voxel Marina Bay` (73)

## Description (v2)

Paste as it is. The timestamps make the chapters.

```text
Fly over Marina Bay, NS Square and the CBD, then take them apart. Voxel Marina Bay is a free browser game where Singapore's bay front is built from blocks, and a tower you cut in the right place comes down across the street.

Play free in your browser: https://voxel-marina-bay.vercel.app

What's in it
- Fly mode: press F and fly anywhere, even low down the street canyons of Shenton Way.
- Six tools: rockets, cutting charges, satchels, air strikes, a cannon you can hold down, and meteors.
- Marina Bay Sands, NS Square, the ArtScience Museum, the Helix Bridge, Gardens by the Bay, 41 hand-built towers along the bay front, and IR2, the second Marina Bay Sands resort as it is planned for 2031. The rest of the city comes from OpenStreetMap.
- A damage bill that adds up everything you break.

Controls: WASD to move, F to fly, 1 to 6 to pick a tool, click to use it, G to set off your charges, R to rebuild the bay.

Chapters
00:00 Fly anywhere
00:32 Everything breaks
00:52 NS Square
01:02 Max mayhem in the CBD

How this video was made: every shot is gameplay from the real game, recorded one frame at a time at full quality, with scripted camera paths. In the game itself, the frame rate depends on your computer. The music was generated with ElevenLabs Music.

Fan-made. Not affiliated with Marina Bay Sands.
Map data © OpenStreetMap contributors: https://www.openstreetmap.org/copyright
```

The chapters follow the final edit (`edit.json`): 32, 20, 10 and 33 s long, the first at 00:00. The NS Square and CBD chapters start 0.15 s before their cuts so each stays at least 10 s.

## Fields that differ from v1

| Field | v2 value |
|---|---|
| Thumbnail | `trailer/build/thumbs-v2/A14.jpg`. The frame is real capture (MBFC Tower 3 falling, run `2026-12-06T06-49-54-845Z`); only the "VOXEL MARINA BAY" lettering was AI-generated. |
| Altered content | **Yes**, for the same reason as v1: the score is AI-generated music. |
| Tags | The line below (164 characters). |
| Recording date | 2026-12-06 |
| End screen | Optional, as v1. The last 5 s (1:30–1:35) are the end card. |
| Copyright claim evidence | ElevenLabs terms in `.handoff/evidence/V6/terms.md`, request ids in `.handoff/evidence/V6/spend.jsonl` (score A: `MnyEk4SwJ3Xy5k7S3YI9`). |

Every other field takes v1's value.

```text
voxel, voxel game, browser game, destruction game, demolition, physics sandbox, Marina Bay, Marina Bay Sands, NS Square, Singapore CBD, Shenton Way, three.js, WebGL
```

## Visibility (v2), then v1

1. Save v2 as **Unlisted** and wait for the 1440p60 version, as v1's step 4 says.
2. Watch it once there, then switch v2 to **Public**.
3. Then unlist v1: Studio → Content → the v1 video → Visibility → **Unlisted** → Save. Its link keeps working for anyone who has it.
4. Pin the play-link comment on v2, as for v1.
5. Send me v2's URL: the README still links v1 and should link v2.

## Licence notes (v2)

- **Music.** Score A was made on 2026-12-06 on the ElevenLabs Starter plan, under the same terms as v1's (`.handoff/evidence/V6/terms.md`). The plan's cancellation is pending for 2026-12-24; music made before then keeps the terms it was made under.
- **Map data.** The OpenStreetMap credit and link are in the description and on the end card.

# v1: the first trailer (published 2026-12-06)

Follow this top to bottom in YouTube Studio. It goes screen by screen in the order Studio shows them (Details, Video elements, Checks, Visibility) and gives a value for every field. Field names follow YouTube's help page "Upload YouTube videos" (https://support.google.com/youtube/answer/57407, read 2026-12-06); Studio may word a few of them slightly differently.

## Before you start

The video and the thumbnail are not in git. These are the approved files:

| File | Path | SHA-256 |
|---|---|---|
| Video | `trailer/build/final/trailer.mp4` (2560×1440, 60 fps, 78 s) | `7a038c87819b3e28b2c95ed1a382ebc43f7f9e43cf20d1d7c028c4b92a88a6eb` |
| Thumbnail | `trailer/build/thumbs/A5.jpg` (1280×720, 877 KB) | `84adfc22e2e254c9067a948b2e59eb927e4007675efb6e01fb78e25c953041e4` |

Check you have the approved files:

```bash
shasum -a 256 trailer/build/final/trailer.mp4 trailer/build/thumbs/A5.jpg
```

Then in YouTube Studio: **Create → Upload videos**, and pick `trailer.mp4`. Upload the 1440p file as it is: YouTube serves 1440p uploads in VP9, which keeps block edges sharper than its 1080p encode.

## 1. Details

### Title

```text
Voxel Marina Bay: fly over Singapore, then blow it up
```

53 characters (the limit is 100; about 70 show before a title is cut off). Alternatives if you prefer:

- `Bring down Marina Bay Sands in your browser | Voxel Marina Bay` (62)
- `Every building breaks | Voxel Marina Bay, a free browser game` (61)

### Description

Paste this block as it is (1,269 of 5,000 characters). The timestamps make the chapters.

```text
Fly over Marina Bay, then take it apart. Voxel Marina Bay is a free browser game where the bay is built from blocks, and a tower you cut can tip over and crush the one next to it.

Play free in your browser: https://voxel-marina-bay.vercel.app

What's in it
- Fly mode: press F and fly over the whole bay.
- Six tools: rockets, cutting charges, satchels, air strikes, a cannon you can hold down, and meteors.
- Marina Bay Sands, ArtScience Museum, the Helix Bridge, Gardens by the Bay, 41 hand-built towers along the bay front, and IR2, the second Marina Bay Sands resort as it is planned for 2031. The rest of the city comes from OpenStreetMap.
- A damage bill that adds up everything you break.

Controls: WASD to move, F to fly, 1 to 6 to pick a tool, click to use it, G to set off your charges, R to rebuild the bay.

Chapters
00:00 Fly anywhere
00:26 Everything breaks
00:44 Max mayhem

How this video was made: every shot is gameplay from the real game, recorded one frame at a time at full quality, with scripted camera paths. In the game itself, the frame rate depends on your computer. The music was generated with ElevenLabs Music.

Fan-made. Not affiliated with Marina Bay Sands.
Map data © OpenStreetMap contributors: https://www.openstreetmap.org/copyright
```

The chapters meet YouTube's rules: at least three, each 10 s or longer, the first at 00:00. These three run 26, 18 and 34 s.

### Thumbnail

Upload `trailer/build/thumbs/A5.jpg`. The game frame is a real capture; only the voxel lettering was AI-generated. If the upload button is greyed out, the channel needs to be verified (phone verification) before it can use custom thumbnails.

### Playlists

Optional. If you plan more videos about the game, create a playlist called `Voxel Marina Bay` and add this one. Otherwise leave it empty.

### Audience

**No, it's not made for kids.** It's a demolition game trailer with explosions and collapsing buildings, aimed at a general and gaming audience. This answer is a legal setting (COPPA), so set it on purpose rather than leaving it.

### Age restriction (advanced)

**No, don't restrict my video to viewers over 18.** No people, injuries or gore appear.

### Related Video

Leave empty. There is no other video to link yet.

## 1b. Details → Show more

| Field | Set it to | Why |
|---|---|---|
| Branded content | Leave unticked | It's your own game, not a paid placement, sponsorship or endorsement. |
| Altered content | **Yes** | A judgement call, see the note below. |
| Automatic chapters | Leave ticked | The description's timestamps already set the chapters. |
| Featured places | **Untick** "Allow automatic Featured places" | A place card for Marina Bay Sands could read as affiliation; the video says it's fan-made. |
| Tags | Paste the line below (136 characters) | |
| Video language | English | |
| Title and description language | English | |
| Caption certification | Leave empty, or pick the option saying it has never aired on US television | It never aired on TV. |
| Recording date | 2026-12-05 | The day it was captured. |
| Video location | Leave empty | It's game footage, not filmed on location. |
| License | Standard YouTube License | Creative Commons would let others reuse the AI score, which its licence doesn't allow (see below). |
| Allow embedding | Ticked | So the game's own site and posts can embed it. |
| Publish to subscriptions feed and notify subscribers | Ticked | |
| Shorts remixing | Pick the option that does **not** allow others to use the audio | The score's licence is "For Individual Use Only". Video-only remixing is fine. |
| Category | **Gaming** | If Studio asks for a game title, leave it empty: the game won't be in YouTube's list. |
| Comments | On | Keep Studio's default comment moderation. |
| Show how many viewers like this video | Ticked | |

Tags:

```text
voxel, voxel game, browser game, destruction game, demolition, physics sandbox, Marina Bay, Marina Bay Sands, Singapore, three.js, WebGL
```

**Note on Altered content.** YouTube's disclosure page (https://support.google.com/youtube/answer/14328491, read 2026-12-05) lists "Gameplay footage from video games" as content that needs no disclosure, but its examples of content to disclose include "AI generated music". The score is background music, not the focus of the video, so "No" can be defended too. "Yes" is the safe side; the description already says the footage is real gameplay and names the music source.

## 2. Video elements

| Element | What to do |
|---|---|
| Subtitles | Skip. There is no speech, and the four on-screen lines are burned into the picture. |
| End screen | Optional. The video is long enough (78 s; end screens need at least 25 s). The last 5 s are the end card with the URL and the credit line, so if you add one, use a single **Subscribe** element and keep it in the top corners, clear of the text. |
| Cards | Skip until there's a second video to point to. |

## 3. Checks

Wait for the copyright check. Nothing in the video should match: the footage is your own capture, the sound effects are the game's own, and the score was generated for this video. If a claim on the music appears anyway, the evidence is the ElevenLabs terms quotes in `.handoff/evidence/T5/terms.md` and the generation request ids in `.handoff/evidence/T5/spend.jsonl` (score A: `c4KJQvJjYVhxPu52TuCG`).

## 4. Visibility

1. Save as **Unlisted** first.
2. Wait until processing has finished for every quality. The 1440p60 version arrives last, sometimes an hour after the lower ones. Check it in the player's settings menu.
3. Watch it once there. Check that the chapters show in the progress bar and that the description links work.
4. Switch to **Public**, or set **Schedule** for the time you want it to go live. Scheduling also offers a Premiere if you want a live countdown.

## After it's public

- Pin a comment with the play link: `Play it free in your browser: https://voxel-marina-bay.vercel.app`
- Share the video link where you announce the game.

## Licence notes for the uploader

- **Music.** The score was made on the ElevenLabs Starter plan. The music terms allow "All online and offline commercial use … except film, TV, radio, and Studio Games", with "No Attribution Required". The plan is "For Individual Use Only", and the score must not go to music streaming services on its own. Full quotes: `.handoff/evidence/T5/terms.md`. The plan's cancellation is pending for 2026-12-24; music made before then stays under the terms it was made with.
- **Map data.** OpenStreetMap needs the credit and the copyright link, both in the description and on the end card.
