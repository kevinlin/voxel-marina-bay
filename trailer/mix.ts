// The trailer mix (docs/specs/design_marketing-trailer.md, "Audio").
//
//   npx tsx trailer/mix.ts --edit <edit.json> (--score <audio> | --fixture) --out <new dir>
//
// Plays the game's own sounds where the capture logged them (the logic is in trailer/sfx.ts), lays the beds under them,
// puts the music under that and ducks it under big impacts, normalises to -14 LUFS / -1.5 dBTP in two passes, encodes AAC
// and muxes it onto the edit's video. Writes mix.json (every sound placed or dropped), loudness.json (measured on the
// encoded file's AAC) and duck-check.json.
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './encode';
import { LIMITER, limiterFilter, lraTarget, solveCeiling } from './limiter';
import { durationOf, ffmpeg, hms } from './media';
import { checkScoreLength, FILM_SECONDS, SCORE_FADE_SECONDS } from './score';
import {
  RATE, VOICE_CAP, applyVoiceCap, bedRegions, encodeWav, mapSounds, mixSfx, parseEbur128, parseLoudnorm, renderBed,
  DUCK_MIN_IMPACTS, DUCK_QUIET_AFTER, DUCK_QUIET_BEFORE, DUCK_WINDOW, duckCandidates, duckVerdict, type DuckSkipKind,
  type CameraSample, type DroppedSound, type PlacedSound, type SoundLog, type UsedRange, type WindowSidecar, type Ebur128, type LoudnormMeasure,
} from './sfx';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AUDIO_DIR = path.join(ROOT, 'public', 'audio');

/** Delivery target (spec, "Audio"): integrated loudness and true peak of the encoded file. */
export const TARGET = { lufs: -14, truePeak: -1.5, lufsTolerance: 1, truePeakCeiling: -1 } as const;
/** Peak room kept under loudnorm's -1.5 dBTP for the AAC encoder's overshoot (the preview measured +0.2 dB). */
const LIMITER_HEADROOM_DB = 0.15;
/** Bed levels under the effects, and how they loop and fade. */
export const BEDS = { ambienceGain: 0.5, windGain: 0.25, fadeSeconds: 1.5, crossfadeSeconds: 1 } as const;
/** The fixture bed's loudness, a stand-in for the score so the duck can be heard and measured. */
export const FIXTURE_LUFS = -20;
/**
 * `sidechaincompress` settings; the SFX bus is the key, so a louder impact ducks deeper. Swept on the preview cut: the two
 * loud impacts (charge_detonate at 58 m, explosion_near at 44 m) take 4.3 and 5.0 LU off the music, the quiet one (130 m) 1.0.
 */
export const DUCK = { threshold: 0.05, ratio: 1.5, attack: 15, release: 600, knee: 4 } as const;
/** The duck check passes when the music is this much quieter after an impact than before it, beyond what the un-ducked bed does by itself. */
export const DUCK_MIN_LU = 0.5;

// ---- command line ------------------------------------------------------------------------------------------------

interface Options { edit: string; out: string; score?: string; fixture: boolean }

export function parseArgs(argv: string[]): Options {
  const o: Partial<Options> = { fixture: false };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split('=');
    const value = () => inline ?? argv[++i];
    switch (flag) {
      case '--edit': o.edit = value(); break;
      case '--out': o.out = value(); break;
      case '--score': o.score = value(); break;
      case '--fixture': o.fixture = true; break;
      default: throw new Error(`unknown argument "${argv[i]}"\nusage: npx tsx trailer/mix.ts --edit <edit.json> (--score <audio> | --fixture) --out <new dir>`);
    }
  }
  if (!o.edit || !o.out) throw new Error('--edit <edit.json> and --out <new dir> are required');
  if (!!o.score === o.fixture) throw new Error('give exactly one of --score <audio> and --fixture');
  return o as Options;
}

const t0 = Date.now();
const log = (msg: string) => console.log(`[mix +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);
const readJson = async <T>(file: string): Promise<T> => JSON.parse(await readFile(file, 'utf8')) as T;

// ---- inputs ------------------------------------------------------------------------------------------------------

interface Range { first: number; end: number }
interface EditSegment {
  id: string; kind: string; window: string | null; freeze?: boolean;
  sourceFrames: Range | null; cutFrames: Range;
  wipe?: { beforeWindow: string; beforeSourceFrames: Range };
}
interface EditJson {
  mode: string;
  run: { id: string; dir: string; manifestSha256: string };
  output: { video: string; fps: number; stride: number; seconds: number };
  score: { sha256: string } | null;
  segments: EditSegment[];
}
interface ManifestFile { clips: { id: string; file: string }[] }
interface StatsFile { session: string; start: number; stride: number }

/** The ranges of the capture the cut plays, in film order: each window's source range, and S4's tail under S9's wipe. S10's freeze has no sound. */
export function usedRanges(segments: readonly EditSegment[]): UsedRange[] {
  const ranges: UsedRange[] = [];
  for (const s of segments) {
    if (s.kind === 'window' && s.window && s.sourceFrames && !s.freeze) {
      ranges.push({ segment: s.id, windowId: s.window, first: s.sourceFrames.first, end: s.sourceFrames.end, outFirst: s.cutFrames.first });
    }
    if (s.wipe) {
      ranges.push({ segment: `${s.id} wipe (${s.wipe.beforeWindow} tail)`, windowId: s.wipe.beforeWindow, first: s.wipe.beforeSourceFrames.first, end: s.wipe.beforeSourceFrames.end, outFirst: s.cutFrames.first });
    }
  }
  return ranges;
}

async function loadSidecars(runDir: string): Promise<Map<string, WindowSidecar>> {
  const manifest = await readJson<ManifestFile>(path.join(runDir, 'manifest.json'));
  const windows = new Map<string, WindowSidecar>();
  await Promise.all(manifest.clips.map(async (c) => {
    const dir = path.join(runDir, path.dirname(c.file));
    const [stats, sounds, camera] = await Promise.all([
      readJson<StatsFile>(path.join(dir, 'stats.json')),
      readJson<{ sounds: SoundLog[] }>(path.join(dir, 'sounds.json')),
      readJson<{ frames: CameraSample[] }>(path.join(dir, 'camera.json')),
    ]);
    windows.set(c.id, { id: c.id, session: stats.session, start: stats.start, stride: stats.stride, sounds: sounds.sounds, camera: camera.frames });
  }));
  return windows;
}

/** A sound file decoded by ffmpeg to 48 kHz float. */
function decode(file: string, channels: 1 | 2): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-f', 'f32le', '-ac', String(channels), '-ar', String(RATE), '-'], { encoding: 'buffer', maxBuffer: 1 << 28 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`decoding ${file}: ${stderr.toString().trim() || err.message}`));
      const copy = stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength);
      resolve(new Float32Array(copy));
    });
  });
}

const deinterleave = (x: Float32Array): { left: Float32Array; right: Float32Array } => {
  const n = x.length / 2;
  const left = new Float32Array(n), right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = x[2 * i];
    right[i] = x[2 * i + 1];
  }
  return { left, right };
};

// ---- music -------------------------------------------------------------------------------------------------------

/**
 * An audible synthetic bed: pink noise (a different take per ear) under an A-minor pad. It is steady on purpose: a bed that
 * swells would look like a duck, or hide one, in the duck check. Unmeasured gain; the caller sets the level.
 */
export function fixtureArgs(out: string, seconds: number = FILM_SECONDS): string[] {
  const d = String(seconds);
  const sine = (f: number) => ['-f', 'lavfi', '-i', `sine=frequency=${f}:sample_rate=${RATE}:duration=${d}`];
  return [
    '-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=0.5:sample_rate=${RATE}:duration=${d}:seed=11`,
    '-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=0.5:sample_rate=${RATE}:duration=${d}:seed=12`,
    ...sine(110), ...sine(164.81), ...sine(220), ...sine(329.63),
    '-filter_complex',
    `[0:a][1:a]amerge=inputs=2,lowpass=f=3000,volume=0.5[noise];` +
    `[2:a][3:a][4:a][5:a]amix=inputs=4:normalize=0,pan=stereo|c0=c0|c1=c0,volume=0.8[pad];` +
    `[noise][pad]amix=inputs=2:normalize=0,aresample=${RATE}[m]`,
    '-map', '[m]', '-c:a', 'pcm_f32le', out,
  ];
}

// ---- measurements ------------------------------------------------------------------------------------------------

async function measure(file: string, from?: number, length?: number): Promise<Ebur128> {
  const window = from === undefined ? [] : ['-ss', String(from), '-t', String(length)];
  const { stderr } = await ffmpeg([...window, '-i', file, '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-']);
  return parseEbur128(stderr);
}

const fixed = (x: number, n = 2): number => (Number.isFinite(x) ? Number(x.toFixed(n)) : x);

// ---- main --------------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const editFile = path.resolve(opts.edit);
  const outDir = path.resolve(opts.out);
  const existing = await readdir(outDir).catch(() => [] as string[]);
  if (existing.length) throw new Error(`--out ${opts.out} is not empty; give a new directory`);
  const stems = path.join(outDir, 'stems');
  await mkdir(stems, { recursive: true });

  const edit = await readJson<EditJson>(editFile);
  const video = path.resolve(path.dirname(editFile), edit.output.video);
  const runDir = path.resolve(ROOT, edit.run.dir);
  const manifestSha = await sha256(path.join(runDir, 'manifest.json'));
  if (manifestSha !== edit.run.manifestSha256) throw new Error(`the capture run's manifest changed since the edit was made (${manifestSha} vs ${edit.run.manifestSha256})`);
  const total = edit.output.seconds;
  if (total !== FILM_SECONDS) throw new Error(`the edit is ${total} s, not ${FILM_SECONDS}`);

  // music input first, so a score of the wrong length stops everything before any work is done
  let scoreInfo: { file: string; sha256: string; seconds: number; trimmed: boolean } | null = null;
  if (opts.score) {
    const seconds = await durationOf(opts.score);
    const verdict = checkScoreLength(seconds);
    if (!verdict.ok) throw new Error(verdict.reason);
    const hash = await sha256(opts.score);
    if (edit.score && edit.score.sha256 !== hash) throw new Error('--score is not the file the edit was made with');
    scoreInfo = { file: path.relative(ROOT, path.resolve(opts.score)), sha256: hash, seconds, trimmed: verdict.trim };
    log(`score ${seconds.toFixed(2)} s${verdict.trim ? `: trimmed to ${FILM_SECONDS} s with a ${SCORE_FADE_SECONDS} s fade-out` : ''}`);
  }

  // sounds
  const windows = await loadSidecars(runDir);
  const ranges = usedRanges(edit.segments);
  const names = new Set<string>();
  for (const w of windows.values()) for (const s of w.sounds) names.add(s.name);
  const decoded = new Map<string, Float32Array>();
  const missing: string[] = [];
  await Promise.all([...names].map(async (n) => {
    try { decoded.set(n, await decode(path.join(AUDIO_DIR, `${n}.mp3`), 1)); } catch { missing.push(n); }
  }));
  const durations = new Map([...decoded].map(([n, b]) => [n, b.length / RATE]));
  log(`${decoded.size} sound files decoded once${missing.length ? `; no file for ${missing.join(', ')}` : ''}`);

  const mapped = mapSounds(ranges, windows, { durations });
  const capped = applyVoiceCap(mapped.placed, VOICE_CAP);
  const dropped: DroppedSound[] = [...mapped.dropped, ...capped.dropped];
  const placed: PlacedSound[] = capped.kept;
  log(`${placed.length} sounds placed, ${dropped.length} dropped (${capped.dropped.length} by the ${VOICE_CAP}-voice cap)`);

  const sfx = mixSfx(placed, decoded, total);
  await writeFile(path.join(stems, 'sfx.wav'), encodeWav(sfx.left, sfx.right));

  // beds
  const regions = bedRegions(edit.segments.map((s) => ({ id: s.id, outFirst: s.cutFrames.first, outEnd: s.cutFrames.end })));
  const [ambience, wind] = await Promise.all([decode(path.join(AUDIO_DIR, 'ambience_bay.mp3'), 2), decode(path.join(AUDIO_DIR, 'wind_high.mp3'), 2)]);
  const bedOpts = { fade: BEDS.fadeSeconds, totalSeconds: total, crossfade: BEDS.crossfadeSeconds };
  const a = renderBed(deinterleave(ambience), regions.ambience, { ...bedOpts, gain: BEDS.ambienceGain });
  const w = renderBed(deinterleave(wind), regions.wind, { ...bedOpts, gain: BEDS.windGain });
  const beds = { left: a.left.map((x, i) => x + w.left[i]), right: a.right.map((x, i) => x + w.right[i]) };
  await writeFile(path.join(stems, 'beds.wav'), encodeWav(beds.left, beds.right));

  // music
  const musicFile = path.join(stems, 'music.wav');
  let fixtureGainDb: number | null = null;
  if (opts.fixture) {
    const raw = path.join(stems, 'fixture-raw.wav');
    await ffmpeg(fixtureArgs(raw));
    const m = await measure(raw);
    fixtureGainDb = FIXTURE_LUFS - m.integrated;
    await ffmpeg(['-i', raw, '-af', `volume=${fixtureGainDb}dB,afade=t=out:st=${total - SCORE_FADE_SECONDS}:d=${SCORE_FADE_SECONDS}`, '-c:a', 'pcm_f32le', musicFile]);
    log(`fixture bed: ${m.integrated.toFixed(1)} LUFS raw, ${fixtureGainDb.toFixed(1)} dB to reach ${FIXTURE_LUFS} LUFS`);
  } else {
    const fade = scoreInfo!.trimmed ? `,afade=t=out:st=${total - SCORE_FADE_SECONDS}:d=${SCORE_FADE_SECONDS}` : '';
    await ffmpeg(['-i', opts.score!, '-vn', '-t', String(total), '-af', `aresample=${RATE}${fade}`, '-ac', '2', '-c:a', 'pcm_f32le', musicFile]);
  }

  // duck and sum: the music is compressed by the SFX bus, then music, effects and beds are added
  const duckedFile = path.join(stems, 'music-ducked.wav');
  const premix = path.join(stems, 'premix.wav');
  const sc = `threshold=${DUCK.threshold}:ratio=${DUCK.ratio}:attack=${DUCK.attack}:release=${DUCK.release}:knee=${DUCK.knee}:makeup=1:link=average`;
  await ffmpeg([
    '-i', musicFile, '-i', path.join(stems, 'sfx.wav'), '-i', path.join(stems, 'beds.wav'),
    '-filter_complex',
    `[1:a]asplit=2[key][fx];[0:a][key]sidechaincompress=${sc}[duck];[duck]asplit=2[dm][dp];` +
    `[dp][fx][2:a]amix=inputs=3:normalize=0:duration=longest,atrim=duration=${total},aresample=${RATE}[mix]`,
    '-map', '[dm]', '-c:a', 'pcm_f32le', duckedFile,
    '-map', '[mix]', '-c:a', 'pcm_f32le', premix,
  ]);

  // true-peak limiter on the premix, with its ceiling solved so that loudnorm can stay linear (trailer/limiter.ts), then two-pass loudnorm
  const ln = `I=${TARGET.lufs}:TP=${TARGET.truePeak}:LRA=11`; // pass 1 only measures; pass 2 sets the LRA target from the measurement
  const measureLoudnorm = async (file: string): Promise<LoudnormMeasure> =>
    parseLoudnorm((await ffmpeg(['-i', file, '-af', `loudnorm=${ln}:print_format=json`, '-f', 'null', '-'])).stderr);
  const unlimited = await measureLoudnorm(premix);
  const limitedFile = path.join(stems, 'premix-limited.wav');
  let p1: LoudnormMeasure = unlimited;
  const solved = await solveCeiling(async (ceilingDb) => {
    await ffmpeg(['-i', premix, '-af', limiterFilter(ceilingDb, RATE), '-c:a', 'pcm_f32le', limitedFile]);
    p1 = await measureLoudnorm(limitedFile); // the file left on disk is the one measured last, which is the one the solver accepts
    return { lufs: Number(p1.input_i), truePeakDb: Number(p1.input_tp) };
  }, { lufs: TARGET.lufs, truePeakDb: TARGET.truePeak, headroomDb: LIMITER_HEADROOM_DB });
  log(`limiter: premix ${unlimited.input_i} LUFS / ${unlimited.input_tp} dBTP, limited at ${solved.ceilingDb.toFixed(2)} dBTP (${solved.steps.length} tries) to ${p1.input_i} LUFS / ${p1.input_tp} dBTP`);

  const mixFile = path.join(stems, 'mix.wav');
  const p2 = parseLoudnorm((await ffmpeg([
    '-i', limitedFile, '-af',
    `loudnorm=I=${TARGET.lufs}:TP=${TARGET.truePeak}:LRA=${lraTarget(Number(p1.input_lra))}:measured_I=${p1.input_i}:measured_TP=${p1.input_tp}:measured_LRA=${p1.input_lra}:measured_thresh=${p1.input_thresh}:offset=${p1.target_offset}:linear=true:print_format=json,aresample=${RATE}`,
    '-c:a', 'pcm_f32le', mixFile,
  ])).stderr);
  const normalizationType = p2.normalization_type;
  log(`loudnorm: ${normalizationType} pass gives ${p2.output_i} LUFS / ${p2.output_tp} dBTP`);
  if (normalizationType !== 'linear') {
    throw new Error(`loudnorm fell back to ${normalizationType} mode, which pumps: the limited premix (${p1.input_i} LUFS, true peak ${p1.input_tp} dBTP) cannot take a plain gain to ${TARGET.lufs} LUFS under ${TARGET.truePeak} dBTP. Nothing was written; look at stems/premix-limited.wav`);
  }

  // encode and mux
  const finalFile = path.join(outDir, 'trailer.mp4');
  await ffmpeg([
    '-i', video, '-i', mixFile, '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '320k', '-ar', String(RATE), '-t', String(total), '-movflags', '+faststart', finalFile,
  ]);

  // loudness of the AAC in the file we deliver
  const loud = await measure(finalFile);
  const lufsOk = Math.abs(loud.integrated - TARGET.lufs) <= TARGET.lufsTolerance;
  const peakOk = loud.truePeak <= TARGET.truePeakCeiling;
  await writeFile(path.join(outDir, 'loudness.json'), JSON.stringify({
    file: path.relative(ROOT, finalFile),
    measuredOn: 'the AAC in the encoded file, ffmpeg ebur128=peak=true',
    integratedLufs: loud.integrated, truePeakDbtp: loud.truePeak, loudnessRangeLu: loud.lra,
    target: { lufs: TARGET.lufs, tolerance: TARGET.lufsTolerance, truePeakDbtp: TARGET.truePeak, truePeakCeilingDbtp: TARGET.truePeakCeiling },
    pass: lufsOk && peakOk, lufsOk, peakOk,
    normalization_type: normalizationType,
    limiter: { ceilingDbtp: solved.ceilingDb, ...LIMITER, headroomDb: LIMITER_HEADROOM_DB, premixBeforeLimiter: { lufs: unlimited.input_i, truePeakDbtp: unlimited.input_tp }, steps: solved.steps },
    loudnorm: { pass1: p1, pass2: p2 },
  }, null, 1));
  log(`encoded file: ${loud.integrated} LUFS, true peak ${loud.truePeak} dBTP (${lufsOk && peakOk ? 'in spec' : 'OUT OF SPEC'})`);

  // duck check: on the ducked music stem, 0.5 s before and after every big impact that stands alone, with the un-ducked stem as a control.
  // It passes when at least two qualify and every one of them ducks.
  const { qualifying, skipped } = duckCandidates(placed, total);
  const rows = await Promise.all(qualifying.map(async (p) => {
    const [before, after, cBefore, cAfter] = await Promise.all([
      measure(duckedFile, p.time - DUCK_WINDOW, DUCK_WINDOW), measure(duckedFile, p.time, DUCK_WINDOW), measure(musicFile, p.time - DUCK_WINDOW, DUCK_WINDOW), measure(musicFile, p.time, DUCK_WINDOW),
    ]);
    return {
      impact: p.name, filmSeconds: fixed(p.time, 3), source: p.source,
      beforeLufs: before.integrated, afterLufs: after.integrated, dropLu: fixed(before.integrated - after.integrated),
      controlBeforeLufs: cBefore.integrated, controlAfterLufs: cAfter.integrated, controlDropLu: fixed(cBefore.integrated - cAfter.integrated),
      ducked: after.integrated < before.integrated && before.integrated - after.integrated - (cBefore.integrated - cAfter.integrated) >= DUCK_MIN_LU,
    };
  }));
  const verdict = duckVerdict(rows.map((r) => r.ducked));
  const skippedBy = (kind: DuckSkipKind) => skipped.filter((k) => k.kind === kind).length;
  const bigImpacts = qualifying.length + skipped.length;
  await writeFile(path.join(outDir, 'duck-check.json'), JSON.stringify({
    measuredOn: opts.fixture ? 'the fixture bed after sidechaincompress, before it is summed with the effects (loudness of 0.5 s windows)' : 'the score after sidechaincompress, before it is summed with the effects',
    window: DUCK_WINDOW, minDropBeyondControlLu: DUCK_MIN_LU, minQualifyingImpacts: DUCK_MIN_IMPACTS, quietBeforeSeconds: DUCK_QUIET_BEFORE, quietAfterSeconds: DUCK_QUIET_AFTER, params: DUCK,
    rule: 'pass when at least minQualifyingImpacts big impacts stand alone and every one of them ducks the music beyond the control',
    bigImpacts, qualified: qualifying.length,
    skipped: skipped.map((k) => ({ impact: k.sound.name, filmSeconds: fixed(k.sound.time, 3), kind: k.kind, reason: k.reason, source: k.sound.source })),
    impacts: rows, pass: verdict.pass, reason: verdict.reason,
  }, null, 1));
  log(`duck: ${qualifying.length} of ${bigImpacts} big impacts qualified; skipped ${skipped.length} (${skippedBy('before')} with another big impact under ${DUCK_QUIET_BEFORE} s before, ${skippedBy('after')} with one under ${DUCK_QUIET_AFTER} s after or at the same instant, ${skippedBy('start')} too near the start, ${skippedBy('end')} too near the end)`);
  for (const r of rows) log(`duck: ${r.impact} at ${r.filmSeconds}s: ${r.beforeLufs} -> ${r.afterLufs} LUFS (${r.dropLu} LU; control ${r.controlDropLu} LU)${r.ducked ? '' : ' DID NOT DUCK'}`);
  log(`duck check ${verdict.pass ? 'passes' : 'FAILS'}: ${verdict.reason}`);

  await writeFile(path.join(outDir, 'mix.json'), JSON.stringify({
    version: 1, createdAt: new Date().toISOString(),
    edit: { file: path.relative(ROOT, editFile), sha256: await sha256(editFile), run: edit.run.id },
    music: opts.fixture ? { kind: 'fixture', lufs: FIXTURE_LUFS, gainDb: fixtureGainDb } : { kind: 'score', ...scoreInfo },
    beds: { ...BEDS, ambience: regions.ambience, wind: regions.wind },
    duck: DUCK,
    voiceCap: VOICE_CAP,
    counts: { placed: placed.length, dropped: dropped.length, droppedByVoiceCap: capped.dropped.length },
    placed: placed.map((v) => ({
      name: v.name, cutSeconds: fixed(v.time, 4), cutFrame: Math.round(v.time * 60), gain: fixed(v.gain, 5), logGain: v.logGain, distanceMetres: fixed(v.distance), pan: fixed(v.pan, 4),
      offsetSeconds: fixed(v.offset, 4), durationSeconds: fixed(v.duration, 4), ...(v.stopAt !== undefined ? { stoppedAtSeconds: fixed(v.stopAt, 4) } : {}),
      sourceWindow: v.source.window, sourceFrame: v.source.rel, sourceSessionFrame: v.source.session, segment: v.source.segment, carriedIn: v.source.carried, cameraFrame: v.source.cameraRel,
    })),
    dropped: dropped.map((d) => ({ name: d.name, reason: d.reason, sourceWindow: d.source.window, sourceFrame: d.source.rel, sourceSessionFrame: d.source.session })),
    limiter: { ceilingDbtp: solved.ceilingDb, ...LIMITER, headroomDb: LIMITER_HEADROOM_DB, premixBeforeLimiter: { lufs: unlimited.input_i, truePeakDbtp: unlimited.input_tp }, steps: solved.steps },
    loudnorm: { normalization_type: normalizationType, pass1: p1, pass2: p2 },
    output: { file: path.relative(ROOT, finalFile), integratedLufs: loud.integrated, truePeakDbtp: loud.truePeak },
    seconds: fixed((Date.now() - t0) / 1000, 1),
  }, null, 1));
  log(`done in ${hms((Date.now() - t0) / 1000)}`);
  if (!lufsOk || !peakOk) throw new Error(`loudness out of spec: ${loud.integrated} LUFS, ${loud.truePeak} dBTP`);
  if (!verdict.pass) throw new Error(`the duck check failed: ${verdict.reason}`);
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then(
    () => process.exit(0),
    (e: unknown) => {
      log(`MIX FAILED: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
}
