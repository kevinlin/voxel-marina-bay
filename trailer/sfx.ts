// The trailer's sound effects, as pure functions (docs/specs/design_marketing-trailer.md, "Audio"): which logged sounds the
// cut plays and when, their gain and pan the way the game gives them, the 24-voice cap, and the sum into WAV. No I/O and
// no ffmpeg here; trailer/mix.ts decodes the game's mp3s and calls these.
import { VOICE_CAP } from '../src/audio/audio';
import { FPS } from './timeline';

export { VOICE_CAP };
export type Vec3 = [number, number, number];

export const RATE = 48000;
/** Sounds that started shortly before a range's in-point still play from part-way through: these two are long enough to. */
export const CARRY_NAMES: readonly string[] = ['collapse_rumble', 'steel_groan'];
export const CARRY_SECONDS = 3;
/** The game's own inverse-distance model (src/audio/audio.ts): full volume inside 25 m, 1/distance beyond, no further change past 10 km. */
const REF_DISTANCE = 25;
const MAX_DISTANCE = 10000;
/** Sounds that make the music duck. */
export const BIG_IMPACTS: readonly string[] = ['charge_detonate', 'explosion_near', 'explosion_far', 'meteor_impact'];

// ---- gain and pan ------------------------------------------------------------------------------------------------

/** `25 / clamp(distance, 25, 10000)`: the game's gain for a source `distance` metres from the listener (no source position: 0 m). */
export function distanceGain(distance: number): number {
  return REF_DISTANCE / Math.min(Math.max(distance, REF_DISTANCE), MAX_DISTANCE);
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => {
  const l = length(a);
  return l < 1e-12 ? [0, 0, 0] : scale(a, 1 / l);
};

/**
 * Pan in -1 (left) .. 1 (right) of a source `p` heard from a camera. Right is forward x up. Like the Web Audio equal-power
 * panner the game uses: the azimuth of the source in the plane square to up, a source behind the listener folded to the
 * side it is on, scaled so 90 degrees is hard left or right. A source on the camera or straight overhead is centred.
 */
export function panOf(eye: Vec3, forward: Vec3, up: Vec3, p: Vec3): number {
  const u = unit(up);
  const flat = (v: Vec3): Vec3 => sub(v, scale(u, dot(v, u)));
  const d = flat(sub(p, eye));
  if (length(d) < 1e-9) return 0;
  const front = unit(flat(forward));
  const right = unit(cross(front, u));
  let theta = Math.atan2(dot(d, right), dot(d, front));
  if (Math.abs(theta) > Math.PI / 2) theta = Math.sign(theta) * Math.PI - theta;
  return theta / (Math.PI / 2);
}

/** Left and right gains for a pan in -1..1: equal power, so each is 1/sqrt(2) in the middle. */
export function equalPowerGains(pan: number): [number, number] {
  const x = (Math.min(1, Math.max(-1, pan)) + 1) / 2;
  return [Math.cos((x * Math.PI) / 2), Math.sin((x * Math.PI) / 2)];
}

// ---- mapping the capture's sound log onto the cut ------------------------------------------------------------------

/** An entry of a window's sounds.json: `rel` is the window frame, `session` the session frame (60 Hz). */
/** `gain` is absent when the game played the sound at its default (`play(name, p, gain = 1)`): the capture's JSON drops `undefined`. */
export interface SoundLog { name: string; p?: Vec3; gain?: number; rel: number; session: number }
/** An entry of a window's camera.json: the saved frames only (every `stride`-th window frame). */
export interface CameraSample { rel: number; eye: Vec3; forward: Vec3; up: Vec3 }

export interface WindowSidecar {
  id: string;
  session: string;
  /** Session frame of the window's first saved frame. */
  start: number;
  stride: number;
  sounds: SoundLog[];
  camera: CameraSample[];
}

/** A stretch of a window that the cut plays: window frames `first` .. `end - 1`, starting at output frame `outFirst`. */
export interface UsedRange { segment: string; windowId: string; first: number; end: number; outFirst: number }

/** `run` is set when the sound was mapped per capture run (`mapSoundsByRun`). */
export interface SoundSource { window: string; rel: number; session: number; run?: string }

export interface PlacedSound {
  name: string;
  /** Seconds into the film the file starts playing. */
  time: number;
  /** Seconds into the file it starts from (a carried sound). */
  offset: number;
  /** Linear gain applied: the logged gain times the distance gain. */
  gain: number;
  logGain: number;
  /** Metres from the camera to the source (0 when the log has no position). */
  distance: number;
  pan: number;
  /** Seconds it plays for from `offset`, unless the voice cap stops it. */
  duration: number;
  /** Set by the voice cap: the film time it was stopped at. */
  stopAt?: number;
  source: SoundSource & { segment: string; carried: boolean; cameraRel: number };
}

export interface DroppedSound { name: string; reason: string; source: SoundSource }

export interface MapOptions {
  /** Seconds of each decoded sound file. */
  durations: ReadonlyMap<string, number>;
  carryNames?: readonly string[];
  carrySeconds?: number;
}

function cameraAt(w: WindowSidecar, rel: number): CameraSample {
  let best: CameraSample | undefined;
  for (const c of w.camera) {
    if (c.rel <= rel && (!best || c.rel > best.rel)) best = c;
  }
  const found = best ?? w.camera[0];
  if (!found) throw new Error(`window ${w.id} has no camera.json frames`);
  return found;
}

/**
 * Places every logged sound the cut plays. A sound whose window frame lies inside a used range plays at the matching cut
 * time. `collapse_rumble` and `steel_groan` that started up to `carrySeconds` before a range's in-point (in that window or
 * an earlier window of the same session, by session frame) play from the in-point, starting part-way through the file, as
 * heard from the camera at the in-point. Every other logged sound is dropped, with the reason.
 */
export function mapSounds(ranges: readonly UsedRange[], windows: ReadonlyMap<string, WindowSidecar>, opts: MapOptions): { placed: PlacedSound[]; dropped: DroppedSound[] } {
  const carryNames = opts.carryNames ?? CARRY_NAMES;
  const carryFrames = (opts.carrySeconds ?? CARRY_SECONDS) * FPS;
  const placed: PlacedSound[] = [];
  const used = new Set<SoundLog>();
  const reasons = new Map<SoundLog, string>();

  /** Places `s` (logged in window `owner`) into range `r`, heard from window `w`'s camera at `cameraRel`, `rel` being the window frame it maps to. */
  const place = (owner: WindowSidecar, w: WindowSidecar, s: SoundLog, r: UsedRange, rel: number, cameraRel: number, offsetFrames: number): void => {
    const fileSeconds = opts.durations.get(s.name);
    if (fileSeconds === undefined) {
      reasons.set(s, `no file for ${s.name} (public/audio/${s.name}.mp3 was not decoded)`);
      return;
    }
    const offset = offsetFrames / FPS;
    if (offset >= fileSeconds) {
      reasons.set(s, `ended before the in-point: the file is ${fileSeconds.toFixed(2)} s and the in-point is ${offset.toFixed(2)} s after it started`);
      return;
    }
    const cam = cameraAt(w, cameraRel);
    const distance = s.p ? length(sub(s.p, cam.eye)) : 0;
    const logGain = s.gain ?? 1;
    placed.push({
      name: s.name,
      time: (r.outFirst + (rel - r.first)) / FPS,
      offset,
      gain: logGain * distanceGain(distance),
      logGain,
      distance,
      pan: s.p ? panOf(cam.eye, cam.forward, cam.up, s.p) : 0,
      duration: fileSeconds - offset,
      source: { window: owner.id, rel: s.rel, session: s.session, segment: r.segment, carried: offsetFrames > 0, cameraRel: cam.rel },
    });
    used.add(s);
  };

  for (const r of ranges) {
    const w = windows.get(r.windowId);
    if (!w) throw new Error(`range ${r.segment} names window ${r.windowId}, which has no sidecars`);
    for (const s of w.sounds) {
      if (s.rel >= r.first && s.rel < r.end) place(w, w, s, r, s.rel, s.rel, 0);
    }
    const inPoint = w.start + r.first;
    for (const v of windows.values()) {
      if (v.session !== w.session) continue;
      for (const s of v.sounds) {
        if (!carryNames.includes(s.name) || s.session >= inPoint || s.session < inPoint - carryFrames) continue;
        place(v, w, s, r, r.first, r.first, inPoint - s.session);
      }
    }
  }

  const dropped: DroppedSound[] = [];
  for (const v of windows.values()) {
    for (const s of v.sounds) {
      if (used.has(s)) continue;
      const reason = reasons.get(s)
        ?? (carryNames.includes(s.name)
          ? `outside the used source ranges (${s.name} carries in only from ${opts.carrySeconds ?? CARRY_SECONDS} s before an in-point)`
          : 'outside the used source ranges');
      dropped.push({ name: s.name, reason, source: { window: v.id, rel: s.rel, session: s.session } });
    }
  }
  placed.sort(byTime);
  return { placed, dropped };
}

const byTime = (a: PlacedSound, b: PlacedSound): number => a.time - b.time || a.name.localeCompare(b.name) || a.source.rel - b.source.rel;

/** A used range and the capture run the footage it plays is in. */
export type RunRange = UsedRange & { run: string };

/**
 * `mapSounds` for an edit that takes windows from several capture runs. Each range is mapped against the sidecars of its own
 * run only: a run's sounds.json and camera.json describe that run's session, and session frames of two runs have nothing to
 * do with each other, so a carried `collapse_rumble` or `steel_groan` never crosses from one run into another's window, even
 * when both have a session with the same letter. A range that names a run with no sidecars is an error. Every placed or
 * dropped sound names its run in `source.run`.
 */
export function mapSoundsByRun(ranges: readonly RunRange[], runs: ReadonlyMap<string, ReadonlyMap<string, WindowSidecar>>, opts: MapOptions): { placed: PlacedSound[]; dropped: DroppedSound[] } {
  for (const r of ranges) {
    if (!runs.has(r.run)) throw new Error(`range ${r.segment} names run ${r.run}, which has no sidecars`);
  }
  const placed: PlacedSound[] = [];
  const dropped: DroppedSound[] = [];
  for (const [run, windows] of runs) {
    const mapped = mapSounds(ranges.filter((r) => r.run === run), windows, opts);
    for (const p of mapped.placed) placed.push({ ...p, source: { ...p.source, run } });
    for (const d of mapped.dropped) dropped.push({ ...d, source: { ...d.source, run } });
  }
  placed.sort(byTime);
  return { placed, dropped };
}

// ---- voice cap ---------------------------------------------------------------------------------------------------

/**
 * At most `cap` sounds overlap, as in the game's `VoicePool`: when full, the quietest playing voice is stopped to admit a
 * louder newcomer, and a newcomer that is not louder than the quietest is refused. A voice stopped at the instant it
 * started is dropped.
 */
export function applyVoiceCap(voices: readonly PlacedSound[], cap: number = VOICE_CAP): { kept: PlacedSound[]; dropped: DroppedSound[] } {
  const order = voices.map((v, i) => ({ v: { ...v }, i })).sort((a, b) => a.v.time - b.v.time || a.i - b.i);
  const kept: PlacedSound[] = [];
  const dropped: DroppedSound[] = [];
  let active: PlacedSound[] = [];
  const drop = (v: PlacedSound, reason: string) => dropped.push({ name: v.name, reason, source: { window: v.source.window, rel: v.source.rel, session: v.source.session, ...(v.source.run !== undefined ? { run: v.source.run } : {}) } });
  for (const { v } of order) {
    active = active.filter((a) => (a.stopAt ?? a.time + a.duration) > v.time);
    if (active.length >= cap) {
      let q = active[0];
      for (const a of active) if (a.gain < q.gain) q = a;
      if (!(v.gain > q.gain)) {
        drop(v, `voice cap: ${cap} voices were playing and this was the quietest`);
        continue;
      }
      q.stopAt = v.time;
      active = active.filter((a) => a !== q);
      if (q.time >= v.time) {
        kept.splice(kept.indexOf(q), 1);
        drop(q, `voice cap: stopped at its first frame by a louder sound (${cap} voices)`);
      }
    }
    active.push(v);
    kept.push(v);
  }
  kept.sort((a, b) => a.time - b.time);
  return { kept, dropped };
}

// ---- summing ------------------------------------------------------------------------------------------------------

/** Length of the fade a voice gets when the voice cap stops it, so it does not click. */
const STOP_FADE_SECONDS = 0.005;

/** Sums the placed sounds into a stereo bus of `totalSeconds`. `buffers` hold each sound as mono samples at `rate`. */
export function mixSfx(placed: readonly PlacedSound[], buffers: ReadonlyMap<string, Float32Array>, totalSeconds: number, rate: number = RATE): { left: Float32Array; right: Float32Array } {
  const total = Math.round(totalSeconds * rate);
  const left = new Float32Array(total), right = new Float32Array(total);
  for (const v of placed) {
    const buf = buffers.get(v.name);
    if (!buf) throw new Error(`no decoded buffer for ${v.name}`);
    if (!Number.isFinite(v.gain) || !Number.isFinite(v.pan) || !Number.isFinite(v.time) || !Number.isFinite(v.offset)) {
      throw new Error(`${v.name} from ${v.source.window} frame ${v.source.rel} has a non-finite gain, pan or time (gain ${v.gain}, pan ${v.pan}, time ${v.time}, offset ${v.offset})`);
    }
    const start = Math.round(v.time * rate);
    const from = Math.round(v.offset * rate);
    let count = buf.length - from;
    if (v.stopAt !== undefined) count = Math.min(count, Math.round((v.stopAt - v.time) * rate));
    count = Math.min(count, total - start);
    if (count <= 0 || start < 0) continue;
    const [gl, gr] = equalPowerGains(v.pan);
    const fade = v.stopAt !== undefined ? Math.min(count, Math.max(1, Math.round(STOP_FADE_SECONDS * rate))) : 0;
    for (let i = 0; i < count; i++) {
      const w = fade && i >= count - fade ? (count - i) / fade : 1;
      const x = buf[from + i] * v.gain * w;
      left[start + i] += x * gl;
      right[start + i] += x * gr;
    }
  }
  return { left, right };
}

/** A 32-bit float, two-channel WAV. */
export function encodeWav(left: Float32Array, right: Float32Array, rate: number = RATE): Buffer {
  const frames = left.length;
  const out = Buffer.alloc(44 + frames * 8);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + frames * 8, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(3, 20); // IEEE float
  out.writeUInt16LE(2, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 8, 28);
  out.writeUInt16LE(8, 32);
  out.writeUInt16LE(32, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(frames * 8, 40);
  for (let i = 0; i < frames; i++) {
    out.writeFloatLE(left[i], 44 + i * 8);
    out.writeFloatLE(right[i], 48 + i * 8);
  }
  return out;
}

// ---- beds ---------------------------------------------------------------------------------------------------------

export interface Region { from: number; to: number }

/** The shots the wind plays under: v1's two flights and S7c; v2 has no S7c, so only the flights. */
export const WIND_UNDER: Readonly<Record<'v1' | 'v2', readonly string[]>> = { v1: ['S1', 'S2', 'S7c'], v2: ['S1', 'S2'] };

/**
 * Where the beds play, in seconds, from the placed segments: the bay ambience from the start to S4, the wind under the
 * shots `WIND_UNDER` lists for the film (S1 and S2 join into one stretch). A film without one of them is an error.
 */
export function bedRegions(segs: readonly { id: string; outFirst: number; outEnd: number }[], film: 'v1' | 'v2' = 'v1'): { ambience: Region[]; wind: Region[] } {
  const seg = (id: string) => {
    const s = segs.find((x) => x.id === id);
    if (!s) throw new Error(`no segment ${id}`);
    return s;
  };
  const wind: Region[] = [];
  for (const id of WIND_UNDER[film]) {
    const s = seg(id);
    const r = { from: s.outFirst / FPS, to: s.outEnd / FPS };
    const last = wind[wind.length - 1];
    if (last && last.to === r.from) last.to = r.to;
    else wind.push(r);
  }
  return { ambience: [{ from: 0, to: seg('S4').outFirst / FPS }], wind };
}

/** `n` samples made of `src` repeated, each repeat overlapping the last by `crossfade` samples with an equal-power fade. */
export function loopFill(src: Float32Array, n: number, crossfade: number): Float32Array {
  const out = new Float32Array(n);
  const xf = Math.min(crossfade, Math.floor(src.length / 2));
  const step = src.length - xf;
  for (let k = 0; k * step < n; k++) {
    const base = k * step;
    const next = (k + 1) * step < n;
    for (let j = 0; j < src.length && base + j < n; j++) {
      let w = 1;
      if (xf > 0 && k > 0 && j < xf) w = Math.sin(((j + 0.5) / xf) * (Math.PI / 2));
      else if (xf > 0 && next && j >= src.length - xf) w = Math.cos(((j - (src.length - xf) + 0.5) / xf) * (Math.PI / 2));
      out[base + j] += src[j] * w;
    }
  }
  return out;
}

export interface BedOptions {
  gain: number;
  /** Seconds of linear fade at each end of a region. */
  fade: number;
  totalSeconds: number;
  rate?: number;
  /** Seconds the repeats of the loop overlap. */
  crossfade: number;
}

/** A bed: the loop repeated under each region, faded at its edges, silent elsewhere. */
export function renderBed(loop: { left: Float32Array; right: Float32Array }, regions: readonly Region[], o: BedOptions): { left: Float32Array; right: Float32Array } {
  const rate = o.rate ?? RATE;
  const total = Math.round(o.totalSeconds * rate);
  const out = { left: new Float32Array(total), right: new Float32Array(total) };
  for (const r of regions) {
    const start = Math.round(r.from * rate);
    const n = Math.min(Math.round((r.to - r.from) * rate), total - start);
    if (n <= 0) continue;
    const fade = Math.min(Math.round(o.fade * rate), Math.floor(n / 2));
    const xf = Math.round(o.crossfade * rate);
    for (const ch of ['left', 'right'] as const) {
      const looped = loopFill(loop[ch], n, xf);
      for (let i = 0; i < n; i++) {
        let w = o.gain;
        if (fade > 0 && i < fade) w *= i / fade;
        if (fade > 0 && i >= n - fade) w *= (n - i) / fade;
        out[ch][start + i] += looped[i] * w;
      }
    }
  }
  return out;
}

// ---- reading ffmpeg's measurements -----------------------------------------------------------------------------------

export interface Ebur128 { integrated: number; lra: number; truePeak: number }

const num = (s: string): number => (/inf/i.test(s) ? (s.startsWith('-') ? -Infinity : Infinity) : Number(s));

/** The Summary block of `ffmpeg -af ebur128=peak=true`: integrated LUFS, loudness range, true peak (dBTP). */
export function parseEbur128(text: string): Ebur128 {
  const at = text.lastIndexOf('Summary:');
  if (at < 0) throw new Error('no ebur128 Summary in the ffmpeg output');
  const tail = text.slice(at);
  const i = /\bI:\s+(-?[\d.]+|-?inf)\s+LUFS/.exec(tail);
  const lra = /\bLRA:\s+(-?[\d.]+)\s+LU/.exec(tail);
  const peak = /\bPeak:\s+(-?[\d.]+|-?inf)\s+dBFS/.exec(tail);
  if (!i || !lra || !peak) throw new Error('the ebur128 Summary lacks I, LRA or the true peak (was peak=true set?)');
  return { integrated: num(i[1]), lra: num(lra[1]), truePeak: num(peak[1]) };
}

export type LoudnormMeasure = Record<'input_i' | 'input_tp' | 'input_lra' | 'input_thresh' | 'target_offset', string> & Record<string, string>;

/** The JSON block `loudnorm=print_format=json` prints. */
export function parseLoudnorm(text: string): LoudnormMeasure {
  const end = text.lastIndexOf('}');
  const start = text.lastIndexOf('{', end);
  if (start < 0 || end < start) throw new Error('no loudnorm JSON in the ffmpeg output');
  const json = JSON.parse(text.slice(start, end + 1)) as Record<string, string>;
  for (const k of ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset']) {
    if (typeof json[k] !== 'string') throw new Error(`the loudnorm JSON lacks ${k}`);
  }
  return json as LoudnormMeasure;
}

// ---- the duck check ------------------------------------------------------------------------------------------------

/** Length of the windows before and after an impact that the duck check compares. */
export const DUCK_WINDOW = 0.5;
/**
 * How long before an impact no other big impact may sound for it to qualify: the 0.5 s window plus time for the
 * compressor's 0.6 s release to fade, so the music is back at full level when the window starts.
 */
export const DUCK_QUIET_BEFORE = 1.25;
/** The duck check needs at least this many impacts that qualify. */
export const DUCK_MIN_IMPACTS = 2;

/**
 * Why an impact is left out of the duck check: too near the start or end of the film, inside a cluster (another big impact
 * just before it), or, found only once the music is measured, a baseline that is already ducked (`readDuck`).
 */
export type DuckSkipKind = 'start' | 'end' | 'before' | 'baseline';
export interface DuckSkip { sound: PlacedSound; kind: DuckSkipKind; reason: string }
export interface DuckCandidates { qualifying: PlacedSound[]; skipped: DuckSkip[] }

const bigImpacts = (placed: readonly PlacedSound[]): PlacedSound[] =>
  placed.filter((p) => BIG_IMPACTS.includes(p.name)).sort((a, b) => a.time - b.time || a.name.localeCompare(b.name));

/**
 * Sorts every big impact the cut plays into those the duck check can use and those it cannot, with the reason. One
 * qualifies when it opens a cluster, that is when no other big impact sounds in the 1.25 s before it, whatever follows it,
 * and has room for a 0.5 s window on each side inside the film. A barrage is one cluster for as long as its hits come less
 * than 1.25 s apart, so only its first hit qualifies. Of two impacts at the same instant the first by name opens the
 * cluster and the other counts as inside it, so one event is never counted twice. Both lists are in film order.
 */
export function duckCandidates(placed: readonly PlacedSound[], filmSeconds = 78): DuckCandidates {
  const big = bigImpacts(placed);
  const qualifying: PlacedSound[] = [];
  const skipped: DuckSkip[] = [];
  big.forEach((p, i) => {
    const skip = (kind: DuckSkipKind, reason: string) => skipped.push({ sound: p, kind, reason });
    if (p.time < DUCK_WINDOW) {
      skip('start', `${p.time.toFixed(2)} s into the film: no room for a ${DUCK_WINDOW} s window before it`);
      return;
    }
    if (p.time + DUCK_WINDOW > filmSeconds) {
      skip('end', `${(filmSeconds - p.time).toFixed(2)} s from the end of the film: no room for a ${DUCK_WINDOW} s window after it`);
      return;
    }
    // `big` is in film order, then by name, so the one before it in the list is the nearest earlier impact (or the same instant, earlier by name)
    const before = big[i - 1];
    if (!before || before.time < p.time - DUCK_QUIET_BEFORE) {
      qualifying.push(p);
      return;
    }
    const gap = p.time - before.time;
    skip('before', gap === 0 ? `${before.name} at the same instant` : `${before.name} ${gap.toFixed(2)} s before it, inside the cluster it opens (needs ${DUCK_QUIET_BEFORE} s clear before)`);
  });
  return { qualifying, skipped };
}

/** How many other big impacts sound in the `DUCK_WINDOW` that the duck check measures after `p` (they deepen the duck it sees). */
export function impactsInAfterWindow(placed: readonly PlacedSound[], p: PlacedSound): number {
  return bigImpacts(placed).filter((o) => o !== p && o.time >= p.time && o.time <= p.time + DUCK_WINDOW).length;
}

/** The least a duck must take off the music, beyond what the un-ducked bed does by itself. */
export const DUCK_MIN_LU = 0.5;
/**
 * An impact can only be judged against a clean baseline: the music must be at most this many LU below its un-ducked level
 * over the 0.5 s before the impact. The 1.25 s without another big impact is not enough, because other loud effects
 * (rubble, a cannon's tail) hold the compressor down too, and an impact that starts on an already ducked bed adds little.
 */
export const DUCK_BASELINE_MAX_LU = 1;

/** Integrated loudness (LUFS) of the 0.5 s windows around an impact, on the ducked music and on the un-ducked control. */
export interface DuckMeasure { before: number; after: number; controlBefore: number; controlAfter: number }
export interface DuckReading {
  /** How far below its un-ducked level the music already was in the window before the impact. */
  baselineReductionLu: number;
  baselineClean: boolean;
  dropLu: number;
  controlDropLu: number;
  dropBeyondControlLu: number;
  ducked: boolean;
}

/**
 * What the four measurements say about one impact. It ducked when the music is quieter after it than before it and the drop
 * beyond the control's own drop is at least `DUCK_MIN_LU`. The reading is only a fair test of the impact when the baseline
 * is clean; a window with no sound (-Infinity LUFS) is never clean.
 */
export function readDuck(m: DuckMeasure): DuckReading {
  const baselineReductionLu = m.controlBefore - m.before;
  const dropLu = m.before - m.after;
  const controlDropLu = m.controlBefore - m.controlAfter;
  return {
    baselineReductionLu,
    baselineClean: Number.isFinite(baselineReductionLu) && baselineReductionLu <= DUCK_BASELINE_MAX_LU + 1e-9,
    dropLu,
    controlDropLu,
    dropBeyondControlLu: dropLu - controlDropLu,
    ducked: m.after < m.before && dropLu - controlDropLu >= DUCK_MIN_LU,
  };
}

/**
 * The duck check passes when at least `min` impacts qualified and every one of them ducked the music. `ducked` has one
 * entry per qualifying impact.
 */
export function duckVerdict(ducked: readonly boolean[], min = DUCK_MIN_IMPACTS): { pass: boolean; reason: string } {
  const n = ducked.length;
  if (n < min) return { pass: false, reason: `only ${n} impact${n === 1 ? '' : 's'} qualified, and at least ${min} are needed` };
  const failed = ducked.filter((d) => !d).length;
  if (failed) return { pass: false, reason: `${failed} of the ${n} qualifying impacts did not duck the music` };
  return { pass: true, reason: `all ${n} qualifying impacts ducked the music` };
}
