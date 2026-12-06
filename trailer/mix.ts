// The trailer mix (docs/specs/design_marketing-trailer.md, "Audio").
//
//   npx tsx trailer/mix.ts --edit <edit.json> (--score <audio> | --fixture) [--allow-sparse-duck] --out <new dir>
//
// Plays the game's own sounds where the capture logged them (the logic is in trailer/sfx.ts), lays the beds under them,
// puts the music under that and ducks it under big impacts, normalises to -14 LUFS / -1.5 dBTP in two passes, encodes AAC
// and muxes it onto the edit's video. Writes mix.json (every sound placed or dropped), loudness.json (measured on the
// encoded file's AAC) and duck-check.json.
//
// The edit is v1's 78 s or v2's 95 s (edit.json's `cut`; the score is held to that film's length, see trailer/score.ts), made
// from one capture run or several: each segment's sounds come from the sounds.json of the run its footage is in, and every
// run's manifest hash is checked against the one the edit recorded.
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V1_CUT, V2_CUT, type CutList } from './cuts';
import { sha256 } from './encode';
import { ENCODE_MAX_TRIES, LIMITER, closeEncodeLoop, limiterFilter, lraTarget, solveCeiling } from './limiter';
import { durationOf, ffmpeg, hms } from './media';
import { checkScoreLength, scoreRules, SCORE_FADE_SECONDS } from './score';
import {
  RATE, VOICE_CAP, applyVoiceCap, bedRegions, encodeWav, mapSoundsByRun, mixSfx, parseEbur128, parseLoudnorm, renderBed,
  DUCK_BASELINE_MAX_LU, DUCK_MIN_IMPACTS, DUCK_MIN_LU, DUCK_QUIET_BEFORE, DUCK_WINDOW, duckCandidates, duckVerdict, impactsInAfterWindow, readDuck, type DuckSkipKind,
  type CameraSample, type DroppedSound, type PlacedSound, type RunRange, type SoundLog, type WindowSidecar, type Ebur128, type LoudnormMeasure,
} from './sfx';
import { FPS } from './timeline';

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

// ---- command line ------------------------------------------------------------------------------------------------

export interface Options { edit: string; out: string; score?: string; fixture: boolean; allowSparseDuck: boolean }

export function parseArgs(argv: string[]): Options {
  const o: Partial<Options> = { fixture: false, allowSparseDuck: false };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split('=');
    const value = () => inline ?? argv[++i];
    switch (flag) {
      case '--edit': o.edit = value(); break;
      case '--out': o.out = value(); break;
      case '--score': o.score = value(); break;
      case '--fixture': o.fixture = true; break;
      case '--allow-sparse-duck': o.allowSparseDuck = true; break;
      default: throw new Error(`unknown argument "${argv[i]}"\nusage: npx tsx trailer/mix.ts --edit <edit.json> (--score <audio> | --fixture) [--allow-sparse-duck] --out <new dir>`);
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
/** A capture run as edit.json names it. */
export interface EditRun { id: string; dir: string; manifestSha256: string }
export interface EditSegment {
  id: string; kind: string; window: string | null; freeze?: boolean;
  /** The run the window's footage is in and that run's manifest hash. An edit made before runs were listed has neither. */
  run?: string | null; runManifestSha256?: string | null;
  sourceFrames: Range | null; cutFrames: Range;
  wipe?: { beforeWindow: string; beforeSourceFrames: Range; beforeRun?: string | null; beforeRunManifestSha256?: string | null };
}
/**
 * edit.json in the three shapes there are: v1's (`run` only, no per-segment run), a single-run v2 edit (`run` and `runs`),
 * and a multi-run one (`run: null`, `runs` lists every run). `cut` is absent in v1's.
 */
export interface EditJson {
  mode: string;
  cut?: string;
  run?: EditRun | null;
  runs?: EditRun[];
  output: { video: string; fps: number; stride: number; seconds: number };
  score: { sha256: string } | null;
  segments: EditSegment[];
}
interface ManifestFile { clips: { id: string; file: string }[] }
interface StatsFile { session: string; start: number; stride: number }

/**
 * How many big impacts that open a cluster the duck check needs. A final edit needs `DUCK_MIN_IMPACTS`. A preview, which may
 * have slates where windows are not shot yet and so few impacts, may ask for one with `--allow-sparse-duck`; every
 * qualifying impact must still duck. A final edit that asks is refused.
 */
export function duckMinimum(mode: string, allowSparse: boolean): number {
  if (!allowSparse) return DUCK_MIN_IMPACTS;
  if (mode !== 'preview') throw new Error(`--allow-sparse-duck is for a preview edit; this edit's mode is "${mode}", and a final needs ${DUCK_MIN_IMPACTS} qualifying impacts`);
  return 1;
}

/** The cut list the edit was made with (edit.json's `cut`; v1's edits have none), which sets the film's length. */
export function cutListOf(edit: Pick<EditJson, 'cut'>): CutList {
  const name = edit.cut ?? 'v1';
  if (name === 'v1') return V1_CUT;
  if (name === 'v2') return V2_CUT;
  throw new Error(`the edit's cut is "${name}", which this mix does not know (v1 or v2)`);
}

/** The runs an edit was made from, in the order it lists them. A run listed twice, or an edit that names none, is refused. */
export function editRuns(edit: Pick<EditJson, 'run' | 'runs'>): EditRun[] {
  const runs = edit.runs?.length ? edit.runs : edit.run ? [edit.run] : [];
  if (!runs.length) throw new Error('the edit names no capture run (edit.json has neither "runs" nor "run")');
  const seen = new Set<string>();
  for (const r of runs) {
    if (seen.has(r.id)) throw new Error(`the edit lists run ${r.id} twice`);
    seen.add(r.id);
  }
  const only = edit.run;
  if (only && !runs.some((r) => r.id === only.id && r.manifestSha256 === only.manifestSha256)) {
    throw new Error(`the edit's "run" (${only.id}) is not among its "runs"`);
  }
  return runs.map((r) => ({ id: r.id, dir: r.dir, manifestSha256: r.manifestSha256 }));
}

/**
 * The run some footage is in. A segment (or a wipe's before side) names its run and the run's manifest hash; the name must
 * be one of the edit's runs and the hash that run's. An edit from before runs were listed names none and has one run.
 */
export function runOfSegment(what: string, run: string | null | undefined, manifestSha256: string | null | undefined, runs: readonly EditRun[]): string {
  if (run == null) {
    if (runs.length === 1) return runs[0].id;
    throw new Error(`${what} names no run, and the edit has ${runs.length}`);
  }
  const found = runs.find((r) => r.id === run);
  if (!found) throw new Error(`${what} is from run ${run}, which is not one of the edit's runs (${runs.map((r) => r.id).join(', ')})`);
  if (manifestSha256 != null && manifestSha256 !== found.manifestSha256) {
    throw new Error(`${what} says run ${run}'s manifest is ${manifestSha256}, the edit's run list says ${found.manifestSha256}`);
  }
  return found.id;
}

/**
 * The ranges of the capture the cut plays, in film order, each with the run its footage is in: each window's source range,
 * and S4's tail under S9's wipe. S10's freeze, slates and cards have no sound.
 */
export function usedRanges(segments: readonly EditSegment[], runs: readonly EditRun[]): RunRange[] {
  const ranges: RunRange[] = [];
  for (const s of segments) {
    if (s.kind === 'window' && s.window && s.sourceFrames && !s.freeze) {
      ranges.push({ segment: s.id, windowId: s.window, run: runOfSegment(`segment ${s.id}`, s.run, s.runManifestSha256, runs), first: s.sourceFrames.first, end: s.sourceFrames.end, outFirst: s.cutFrames.first });
    }
    if (s.wipe) {
      const what = `segment ${s.id}'s wipe (${s.wipe.beforeWindow} tail)`;
      ranges.push({ segment: `${s.id} wipe (${s.wipe.beforeWindow} tail)`, windowId: s.wipe.beforeWindow, run: runOfSegment(what, s.wipe.beforeRun, s.wipe.beforeRunManifestSha256, runs), first: s.wipe.beforeSourceFrames.first, end: s.wipe.beforeSourceFrames.end, outFirst: s.cutFrames.first });
    }
  }
  return ranges;
}

/**
 * Checks every run's manifest against the hash the edit recorded (a run changed since the edit was made is refused, whichever
 * run it is) and reads each run's own windows' sidecars, keyed by run. `root` is what the runs' `dir`s are relative to.
 */
export async function loadEditSidecars(runs: readonly EditRun[], root: string = ROOT): Promise<Map<string, Map<string, WindowSidecar>>> {
  const dirs = runs.map((r) => path.resolve(root, r.dir));
  const actual = await Promise.all(dirs.map((d) => sha256(path.join(d, 'manifest.json'))));
  runs.forEach((run, i) => {
    if (actual[i] !== run.manifestSha256) throw new Error(`the capture run ${run.id}'s manifest changed since the edit was made (${actual[i]} vs ${run.manifestSha256})`);
  });
  const loaded = new Map<string, Map<string, WindowSidecar>>();
  for (const [i, run] of runs.entries()) loaded.set(run.id, await loadSidecars(dirs[i]));
  return loaded;
}

export async function loadSidecars(runDir: string): Promise<Map<string, WindowSidecar>> {
  const manifest = await readJson<ManifestFile>(path.join(runDir, 'manifest.json'));
  // read in parallel, kept in the manifest's order (the order mix.json lists dropped sounds in must not depend on which read finished first)
  const read = await Promise.all(manifest.clips.map(async (c): Promise<[string, WindowSidecar]> => {
    const dir = path.join(runDir, path.dirname(c.file));
    const [stats, sounds, camera] = await Promise.all([
      readJson<StatsFile>(path.join(dir, 'stats.json')),
      readJson<{ sounds: SoundLog[] }>(path.join(dir, 'sounds.json')),
      readJson<{ frames: CameraSample[] }>(path.join(dir, 'camera.json')),
    ]);
    return [c.id, { id: c.id, session: stats.session, start: stats.start, stride: stats.stride, sounds: sounds.sounds, camera: camera.frames }];
  }));
  return new Map(read);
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
export function fixtureArgs(out: string, seconds: number = scoreRules().filmSeconds): string[] {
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
  const list = cutListOf(edit);
  const duckMin = duckMinimum(edit.mode, opts.allowSparseDuck);
  const { filmSeconds } = scoreRules(list);
  const total = edit.output.seconds;
  if (total !== filmSeconds) throw new Error(`the edit is ${total} s, not ${filmSeconds} s (the ${list.name} cut)`);
  const runs = editRuns(edit);
  const ranges = usedRanges(edit.segments, runs); // every segment's run is resolved and checked before anything is read or written

  // music input first, so a score of the wrong length stops everything before any work is done
  let scoreInfo: { file: string; sha256: string; seconds: number; trimmed: boolean } | null = null;
  if (opts.score) {
    const seconds = await durationOf(opts.score);
    const verdict = checkScoreLength(seconds, list);
    if (!verdict.ok) throw new Error(verdict.reason);
    const hash = await sha256(opts.score);
    if (edit.score && edit.score.sha256 !== hash) throw new Error('--score is not the file the edit was made with');
    scoreInfo = { file: path.relative(ROOT, path.resolve(opts.score)), sha256: hash, seconds, trimmed: verdict.trim };
    log(`score ${seconds.toFixed(2)} s${verdict.trim ? `: trimmed to ${filmSeconds} s with a ${SCORE_FADE_SECONDS} s fade-out` : ''}`);
  }

  // sounds: each run's manifest is checked, and each segment's sounds come from the sidecars of its own run
  const byRun = await loadEditSidecars(runs);
  log(`${runs.length} capture run${runs.length === 1 ? '' : 's'}: ${runs.map((r) => `${r.id} (${byRun.get(r.id)!.size} windows)`).join(', ')}`);
  const names = new Set<string>();
  for (const windows of byRun.values()) for (const w of windows.values()) for (const s of w.sounds) names.add(s.name);
  const decoded = new Map<string, Float32Array>();
  const missing: string[] = [];
  await Promise.all([...names].map(async (n) => {
    try { decoded.set(n, await decode(path.join(AUDIO_DIR, `${n}.mp3`), 1)); } catch { missing.push(n); }
  }));
  const durations = new Map([...decoded].map(([n, b]) => [n, b.length / RATE]));
  log(`${decoded.size} sound files decoded once${missing.length ? `; no file for ${missing.join(', ')}` : ''}`);

  const mapped = mapSoundsByRun(ranges, byRun, { durations });
  const capped = applyVoiceCap(mapped.placed, VOICE_CAP);
  const dropped: DroppedSound[] = [...mapped.dropped, ...capped.dropped];
  const placed: PlacedSound[] = capped.kept;
  log(`${placed.length} sounds placed, ${dropped.length} dropped (${capped.dropped.length} by the ${VOICE_CAP}-voice cap)`);

  const sfx = mixSfx(placed, decoded, total);
  await writeFile(path.join(stems, 'sfx.wav'), encodeWav(sfx.left, sfx.right));

  // beds
  const regions = bedRegions(edit.segments.map((s) => ({ id: s.id, outFirst: s.cutFrames.first, outEnd: s.cutFrames.end })), list.name);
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
    await ffmpeg(fixtureArgs(raw, total));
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

  // true-peak limiter on the premix, with its ceiling solved so that loudnorm can stay linear (trailer/limiter.ts), then two-pass loudnorm,
  // then the AAC encode, measured. The AAC adds overshoot of its own, so while the encoded file's peak is over the ceiling the limiter
  // gets more headroom and all of it is done again (trailer/limiter.ts, closeEncodeLoop); a mix that passes the first time is made once.
  const ln = `I=${TARGET.lufs}:TP=${TARGET.truePeak}:LRA=11`; // pass 1 only measures; pass 2 sets the LRA target from the measurement
  const measureLoudnorm = async (file: string): Promise<LoudnormMeasure> =>
    parseLoudnorm((await ffmpeg(['-i', file, '-af', `loudnorm=${ln}:print_format=json`, '-f', 'null', '-'])).stderr);
  const unlimited = await measureLoudnorm(premix);
  const limitedFile = path.join(stems, 'premix-limited.wav');
  const mixFile = path.join(stems, 'mix.wav');
  const finalFile = path.join(outDir, 'trailer.mp4');

  const attempt = async (headroomDb: number, n: number) => {
    let p1: LoudnormMeasure = unlimited;
    const solved = await solveCeiling(async (ceilingDb) => {
      await ffmpeg(['-i', premix, '-af', limiterFilter(ceilingDb, RATE), '-c:a', 'pcm_f32le', limitedFile]);
      p1 = await measureLoudnorm(limitedFile); // the file left on disk is the one measured last, which is the one the solver accepts
      return { lufs: Number(p1.input_i), truePeakDb: Number(p1.input_tp) };
    }, { lufs: TARGET.lufs, truePeakDb: TARGET.truePeak, headroomDb });
    log(`limiter${n > 1 ? ` (try ${n})` : ''}: premix ${unlimited.input_i} LUFS / ${unlimited.input_tp} dBTP, limited at ${solved.ceilingDb.toFixed(2)} dBTP (${solved.steps.length} tries) to ${p1.input_i} LUFS / ${p1.input_tp} dBTP`);

    const p2 = parseLoudnorm((await ffmpeg([
      '-i', limitedFile, '-af',
      `loudnorm=I=${TARGET.lufs}:TP=${TARGET.truePeak}:LRA=${lraTarget(Number(p1.input_lra))}:measured_I=${p1.input_i}:measured_TP=${p1.input_tp}:measured_LRA=${p1.input_lra}:measured_thresh=${p1.input_thresh}:offset=${p1.target_offset}:linear=true:print_format=json,aresample=${RATE}`,
      '-c:a', 'pcm_f32le', mixFile,
    ])).stderr);
    const normalizationType = p2.normalization_type;
    log(`loudnorm${n > 1 ? ` (try ${n})` : ''}: ${normalizationType} pass gives ${p2.output_i} LUFS / ${p2.output_tp} dBTP`);
    if (normalizationType !== 'linear') {
      throw new Error(`loudnorm fell back to ${normalizationType} mode, which pumps: the limited premix (${p1.input_i} LUFS, true peak ${p1.input_tp} dBTP) cannot take a plain gain to ${TARGET.lufs} LUFS under ${TARGET.truePeak} dBTP. Nothing was written; look at stems/premix-limited.wav`);
    }

    // encode and mux (a later try replaces this run's own files from the earlier one)
    await ffmpeg([
      '-i', video, '-i', mixFile, '-map', '0:v:0', '-map', '1:a:0',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '320k', '-ar', String(RATE), '-t', String(total), '-movflags', '+faststart', finalFile,
    ]);
    // loudness of the AAC in the file we deliver
    const loud = await measure(finalFile);
    return { lufs: loud.integrated, truePeakDb: loud.truePeak, solved, p1, p2, normalizationType, loud, pcm: { lufs: Number(p2.output_i), truePeakDb: Number(p2.output_tp) } };
  };
  const loop = await closeEncodeLoop(attempt, {
    lufs: TARGET.lufs, lufsTolerance: TARGET.lufsTolerance, truePeakCeilingDb: TARGET.truePeakCeiling, aimDb: TARGET.truePeak,
    startHeadroomDb: LIMITER_HEADROOM_DB, maxTries: ENCODE_MAX_TRIES,
  }, (t) => {
    const o = t.outcome;
    log(`encode try ${t.n}: headroom ${t.headroomDb} dB, limiter ceiling ${o.solved.ceilingDb} dBTP, PCM ${o.pcm.lufs} LUFS / ${o.pcm.truePeakDb} dBTP, AAC ${o.lufs} LUFS / ${o.truePeakDb} dBTP (${t.peakOk && t.lufsOk ? 'in spec' : `${t.peakOk ? '' : `${t.overCeilingDb} dB over the ${TARGET.truePeakCeiling} dBTP ceiling`}${t.lufsOk ? '' : ' loudness out of tolerance'}`})${t.nextHeadroomDb === null ? '' : `; the next try has ${t.nextHeadroomDb} dB of headroom`}`);
  });
  const { solved, p1, p2, normalizationType, loud } = loop.final.outcome;
  const { lufsOk, peakOk } = loop.final;
  const encodeTries = loop.tries.map((t) => ({
    try: t.n, headroomDb: t.headroomDb, limiterCeilingDbtp: t.outcome.solved.ceilingDb, pcm: t.outcome.pcm, aac: { lufs: t.outcome.lufs, truePeakDbtp: t.outcome.truePeakDb },
    overCeilingDb: t.overCeilingDb, lufsOk: t.lufsOk, peakOk: t.peakOk, nextHeadroomDb: t.nextHeadroomDb,
  }));
  await writeFile(path.join(outDir, 'loudness.json'), JSON.stringify({
    file: path.relative(ROOT, finalFile),
    measuredOn: 'the AAC in the encoded file, ffmpeg ebur128=peak=true',
    integratedLufs: loud.integrated, truePeakDbtp: loud.truePeak, loudnessRangeLu: loud.lra,
    target: { lufs: TARGET.lufs, tolerance: TARGET.lufsTolerance, truePeakDbtp: TARGET.truePeak, truePeakCeilingDbtp: TARGET.truePeakCeiling },
    pass: lufsOk && peakOk, lufsOk, peakOk,
    normalization_type: normalizationType,
    encodeTries,
    limiter: { ceilingDbtp: solved.ceilingDb, ...LIMITER, headroomDb: loop.final.headroomDb, premixBeforeLimiter: { lufs: unlimited.input_i, truePeakDbtp: unlimited.input_tp }, steps: solved.steps },
    loudnorm: { pass1: p1, pass2: p2 },
  }, null, 1));
  log(`encoded file: ${loud.integrated} LUFS, true peak ${loud.truePeak} dBTP (${lufsOk && peakOk ? 'in spec' : 'OUT OF SPEC'}) after ${loop.tries.length} encode ${loop.tries.length === 1 ? 'try' : 'tries'}`);

  // duck check: on the ducked music stem, 0.5 s before and after every big impact that opens a cluster (no other big impact in the
  // 1.25 s before it; what follows does not matter), with the un-ducked stem as a control. An opener whose music is already more than
  // 1 LU down in the window before it is not a fair test (other loud effects hold the compressor), and is left out, with the
  // numbers. It passes when at least two impacts qualify and every one of them ducks.
  const { qualifying: openers, skipped: clustered } = duckCandidates(placed, total);
  const measured = await Promise.all(openers.map(async (p) => {
    const [before, after, cBefore, cAfter] = await Promise.all([
      measure(duckedFile, p.time - DUCK_WINDOW, DUCK_WINDOW), measure(duckedFile, p.time, DUCK_WINDOW), measure(musicFile, p.time - DUCK_WINDOW, DUCK_WINDOW), measure(musicFile, p.time, DUCK_WINDOW),
    ]);
    const read = readDuck({ before: before.integrated, after: after.integrated, controlBefore: cBefore.integrated, controlAfter: cAfter.integrated });
    return {
      sound: p, read,
      row: {
        impact: p.name, filmSeconds: fixed(p.time, 3), source: p.source, otherBigImpactsInAfterWindow: impactsInAfterWindow(placed, p),
        beforeLufs: before.integrated, afterLufs: after.integrated, dropLu: fixed(read.dropLu),
        controlBeforeLufs: cBefore.integrated, controlAfterLufs: cAfter.integrated, controlDropLu: fixed(read.controlDropLu),
        baselineReductionLu: fixed(read.baselineReductionLu),
        ducked: read.ducked,
      },
    };
  }));
  const rows = measured.filter((m) => m.read.baselineClean).map((m) => m.row);
  const dirty = measured.filter((m) => !m.read.baselineClean);
  interface Skipped {
    impact: string; filmSeconds: number; kind: DuckSkipKind; reason: string; source: PlacedSound['source'];
    beforeLufs?: number; controlBeforeLufs?: number; baselineReductionLu?: number; wouldHaveDucked?: boolean;
  }
  const skipped: Skipped[] = [
    ...clustered.map((k) => ({ impact: k.sound.name, filmSeconds: fixed(k.sound.time, 3), kind: k.kind, reason: k.reason, source: k.sound.source })),
    ...dirty.map((m): Skipped => ({
      impact: m.sound.name, filmSeconds: m.row.filmSeconds, kind: 'baseline',
      reason: `the music is already ${m.row.baselineReductionLu} LU below its un-ducked level in the ${DUCK_WINDOW} s before it (the limit is ${DUCK_BASELINE_MAX_LU} LU): other effects are holding the compressor down`,
      source: m.sound.source, beforeLufs: m.row.beforeLufs, controlBeforeLufs: m.row.controlBeforeLufs, baselineReductionLu: m.row.baselineReductionLu,
      wouldHaveDucked: m.row.ducked,
    })),
  ].sort((x, y) => x.filmSeconds - y.filmSeconds);
  const ducked = rows.map((r) => r.ducked);
  const verdict = duckVerdict(ducked, duckMin);
  const strict = duckVerdict(ducked); // what a final edit is held to
  const skippedBy = (kind: DuckSkipKind) => skipped.filter((k) => k.kind === kind).length;
  const bigImpacts = rows.length + skipped.length;
  await writeFile(path.join(outDir, 'duck-check.json'), JSON.stringify({
    measuredOn: opts.fixture ? 'the fixture bed after sidechaincompress, before it is summed with the effects (loudness of 0.5 s windows)' : 'the score after sidechaincompress, before it is summed with the effects',
    window: DUCK_WINDOW, minDropBeyondControlLu: DUCK_MIN_LU, minQualifyingImpacts: duckMin, ...(opts.allowSparseDuck ? { relaxedForPreview: true, strictVerdict: strict } : {}),
    quietBeforeSeconds: DUCK_QUIET_BEFORE, baselineMaxLu: DUCK_BASELINE_MAX_LU, params: DUCK,
    rule: 'an impact qualifies when no other big impact sounds in the quietBeforeSeconds before it (it opens a cluster; what follows does not matter) and the music is at most baselineMaxLu below its un-ducked level in the window before it; pass when at least minQualifyingImpacts qualify and every one of them ducks the music beyond the control',
    bigImpacts, clusterOpeners: openers.length, qualified: rows.length,
    skipped,
    impacts: rows, pass: verdict.pass, reason: verdict.reason,
  }, null, 1));
  log(`duck: ${rows.length} of ${bigImpacts} big impacts qualified (${openers.length} open a cluster); skipped ${skipped.length} (${skippedBy('before')} inside a cluster, with another big impact under ${DUCK_QUIET_BEFORE} s before or at the same instant, ${skippedBy('baseline')} on a baseline already more than ${DUCK_BASELINE_MAX_LU} LU down, ${skippedBy('start')} too near the start, ${skippedBy('end')} too near the end)`);
  for (const r of rows) log(`duck: ${r.impact} at ${r.filmSeconds}s: ${r.beforeLufs} -> ${r.afterLufs} LUFS (${r.dropLu} LU; control ${r.controlDropLu} LU; baseline ${r.baselineReductionLu} LU down; ${r.otherBigImpactsInAfterWindow} other big in the window)${r.ducked ? '' : ' DID NOT DUCK'}`);
  for (const k of skipped.filter((x) => x.kind === 'baseline')) log(`duck: ${k.impact} at ${k.filmSeconds}s left out: baseline ${k.baselineReductionLu} LU down`);
  log(`duck check ${verdict.pass ? 'passes' : 'FAILS'}: ${verdict.reason}${opts.allowSparseDuck ? ` (preview, --allow-sparse-duck: ${duckMin} impact is enough; the check a final gets: ${strict.pass ? 'passes' : `fails, ${strict.reason}`})` : ''}`);

  await writeFile(path.join(outDir, 'mix.json'), JSON.stringify({
    version: 1, createdAt: new Date().toISOString(),
    edit: {
      file: path.relative(ROOT, editFile), sha256: await sha256(editFile), cut: list.name,
      run: runs.length === 1 ? runs[0].id : null, runs: runs.map((r) => ({ id: r.id, manifestSha256: r.manifestSha256 })),
    },
    music: opts.fixture ? { kind: 'fixture', lufs: FIXTURE_LUFS, gainDb: fixtureGainDb } : { kind: 'score', ...scoreInfo },
    beds: { ...BEDS, ambience: regions.ambience, wind: regions.wind },
    duck: DUCK,
    voiceCap: VOICE_CAP,
    counts: { placed: placed.length, dropped: dropped.length, droppedByVoiceCap: capped.dropped.length },
    placed: placed.map((v) => ({
      name: v.name, cutSeconds: fixed(v.time, 4), cutFrame: Math.round(v.time * 60), gain: fixed(v.gain, 5), logGain: v.logGain, distanceMetres: fixed(v.distance), pan: fixed(v.pan, 4),
      offsetSeconds: fixed(v.offset, 4), durationSeconds: fixed(v.duration, 4), ...(v.stopAt !== undefined ? { stoppedAtSeconds: fixed(v.stopAt, 4) } : {}),
      sourceRun: v.source.run, sourceWindow: v.source.window, sourceFrame: v.source.rel, sourceSessionFrame: v.source.session, segment: v.source.segment, carriedIn: v.source.carried, cameraFrame: v.source.cameraRel,
    })),
    dropped: dropped.map((d) => ({ name: d.name, reason: d.reason, sourceRun: d.source.run, sourceWindow: d.source.window, sourceFrame: d.source.rel, sourceSessionFrame: d.source.session })),
    encodeTries,
    limiter: { ceilingDbtp: solved.ceilingDb, ...LIMITER, headroomDb: loop.final.headroomDb, premixBeforeLimiter: { lufs: unlimited.input_i, truePeakDbtp: unlimited.input_tp }, steps: solved.steps },
    loudnorm: { normalization_type: normalizationType, pass1: p1, pass2: p2 },
    output: { file: path.relative(ROOT, finalFile), integratedLufs: loud.integrated, truePeakDbtp: loud.truePeak },
    seconds: fixed((Date.now() - t0) / 1000, 1),
  }, null, 1));
  log(`done in ${hms((Date.now() - t0) / 1000)}`);
  if (loop.reason !== null) throw new Error(`loudness out of spec: ${loud.integrated} LUFS, ${loud.truePeak} dBTP. ${loop.reason}`);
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
