// Beat and hit measurement for the score (handoff T5; docs/specs/design_marketing-trailer.md, "Edit": cuts snap to the
// score's measured beats). Pure maths over decoded mono PCM; trailer/music.ts decodes with ffmpeg and writes the result.
//
//   1. onsetEnvelope: log-compressed spectral flux of a short STFT, one value per 128 samples (5.8 ms at 22.05 kHz).
//   2. estimateTempo: autocorrelation of that envelope, scored at a lag and its first four multiples so a half-time count
//      loses to the real beat, searched inside one octave (80-160 BPM) so there is no octave to choose between.
//   3. trackBeats: dynamic programming after Ellis, "Beat Tracking by Dynamic Programming" (2007). Beats land on real onsets,
//      and a penalty on straying from the tempo carries the grid through quiet passages. Beats before the first and after
//      the last onset continue at the median interval, so the list covers the whole track.
//   4. hitsNear: the strongest envelope peak within 0.5 s of each section boundary.
//
// Nothing here knows the target tempo. The caller compares the measured one with 120 BPM (bpmWithin).

export const ANALYSIS = { sampleRate: 22050, frame: 512, hop: 128 } as const;
/** One octave, so a track has one tempo in it: a count of half or double the beat falls outside. */
export const TEMPO_RANGE = [80, 160] as const;
/**
 * Where a frame's window is centred, in samples after the frame's time. Spectral flux peaks while a hit is still entering the
 * window, so the sign and size of this are set by measurement: synthetic hits of every level from 0.1 to 1.0 came 11 ms early
 * at +205 and 21 ms early at +448, so a window centred on the frame time puts the peak on the hit, to within one 5.8 ms step.
 */
const LOOKAHEAD = 0;
/**
 * DP tightness: the cost of straying from the tempo, against onset heights normalised by their standard deviation. 680 is the
 * value in Ellis (2007). At 100 the first real electronic score made a 115 ms phase jump where its intro had no onsets and read
 * 120.18 BPM; from 300 up all three real scores read 120.00-120.03 BPM with the beats within 22 ms of one straight grid.
 */
const TIGHTNESS = 680;

// ---- onset envelope --------------------------------------------------------------------------------------------------

/** In-place iterative radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array, cos: Float64Array, sin: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const c = cos[k * step], s = -sin[k * step];
        const a = i + k, b = a + len / 2;
        const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

export interface Envelope { env: Float32Array; fps: number }

/** Spectral flux of log magnitudes: how much each frame's spectrum rose over the one before. `env[i]` is at time `i / fps`. */
export function onsetEnvelope(samples: Float32Array, sampleRate: number = ANALYSIS.sampleRate): Envelope {
  const { frame: N, hop } = ANALYSIS;
  const frames = Math.floor(samples.length / hop) + 1;
  const env = new Float32Array(frames);
  const window = new Float64Array(N), cos = new Float64Array(N / 2), sin = new Float64Array(N / 2);
  for (let i = 0; i < N; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  for (let k = 0; k < N / 2; k++) { cos[k] = Math.cos((2 * Math.PI * k) / N); sin[k] = Math.sin((2 * Math.PI * k) / N); }

  const re = new Float64Array(N), im = new Float64Array(N);
  let prev = new Float64Array(N / 2), cur = new Float64Array(N / 2);
  let havePrev = false;
  for (let f = 0; f < frames; f++) {
    // A window hanging over either end of the track has a hard edge, which looks like a broadband onset: leave those at 0.
    const start = f * hop + LOOKAHEAD - N / 2;
    if (start < 0 || start + N > samples.length) { havePrev = false; continue; }
    for (let i = 0; i < N; i++) { re[i] = samples[start + i] * window[i]; im[i] = 0; }
    fft(re, im, cos, sin);
    let flux = 0;
    for (let k = 0; k < N / 2; k++) {
      cur[k] = Math.log1p((100 * Math.hypot(re[k], im[k])) / N);
      if (havePrev && cur[k] > prev[k]) flux += cur[k] - prev[k];
    }
    env[f] = flux;
    havePrev = true;
    [prev, cur] = [cur, prev];
  }
  return { env, fps: sampleRate / hop };
}

// ---- tempo -----------------------------------------------------------------------------------------------------------

/** Smooths by a three-tap kernel, so a narrow peak still correlates when the beats drift by a frame. */
function smooth(env: Float32Array): Float64Array {
  const out = new Float64Array(env.length);
  for (let i = 0; i < env.length; i++) out[i] = 0.25 * (env[i - 1] ?? env[i]) + 0.5 * env[i] + 0.25 * (env[i + 1] ?? env[i]);
  return out;
}

/**
 * What the autocorrelation sees: the smoothed envelope minus its mean over the second around it (negative parts dropped), so the
 * track's slow swells (a section getting louder) do not correlate with themselves and favour short lags. On the first real
 * score this took the off-beat lag of 0.6 s from 1.83 to 0.04 while the beat lag of 0.5 s stayed high.
 */
function rhythmic(env: Float32Array, fps: number): Float64Array {
  const x = smooth(env), n = x.length;
  const half = Math.round(fps / 2);
  const sums = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sums[i + 1] = sums[i] + x[i];
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half), hi = Math.min(n, i + half + 1);
    out[i] = Math.max(0, x[i] - (sums[hi] - sums[lo]) / (hi - lo));
  }
  const mean = out.reduce((a, b) => a + b, 0) / n;
  for (let i = 0; i < n; i++) out[i] -= mean;
  return out;
}

/**
 * A weak preference for tempos people tap: a Gaussian in log2(tempo) with a 1-octave sigma around 120 BPM (Ellis 2007 and
 * librosa do the same). It only settles ties between metrical levels of one rhythm, such as a beat and its dotted-eighth: at
 * 160 BPM it weighs 0.92, at 100 BPM 0.98. A tempo with clearly more rhythm in it than 120 still wins.
 */
const PRIOR_CENTRE = 120;
const prior = (bpm: number) => Math.exp(-0.5 * Math.log2(bpm / PRIOR_CENTRE) ** 2);

export interface TempoCandidate { bpm: number; /** After the prior; the list is sorted by this. */ score: number; /** Before the prior. */ rawScore: number }

/** The tempo peaks inside TEMPO_RANGE, best first, no two within 4% of each other. */
export function tempoCandidates(env: Float32Array, fps: number, count = 4): TempoCandidate[] {
  const x = rhythmic(env, fps);
  const n = x.length;
  const [lo, hi] = TEMPO_RANGE;
  // Look 3% past both ends so a peak on the edge is still a peak; only candidates inside the range are returned.
  const lagMin = (60 * fps) / (hi * 1.03), lagMax = (60 * fps * 1.03) / lo;
  const maxLag = Math.min(n - 2, Math.ceil(lagMax * 4) + 2);
  const r = new Float64Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < n; i++) sum += x[i] * x[i + lag];
    r[lag] = sum / (n - lag);
  }
  const r0 = r[0] || 1;
  const at = (lag: number) => {
    if (lag >= maxLag) return 0;
    const i = Math.floor(lag), f = lag - i;
    return Math.max(0, (r[i] * (1 - f) + r[i + 1] * f) / r0);
  };

  const curve: TempoCandidate[] = [];
  for (let lag = lagMin; lag <= lagMax; lag += 0.25) {
    const bpm = (60 * fps) / lag;
    const rawScore = at(lag) + at(2 * lag) + at(3 * lag) + at(4 * lag);
    curve.push({ bpm, rawScore, score: rawScore * prior(bpm) });
  }
  const inRange = (c: TempoCandidate) => c.bpm >= lo && c.bpm <= hi * 1.01;
  const peaks = curve.filter((c, i) => i > 0 && i < curve.length - 1 && c.score >= curve[i - 1].score && c.score > curve[i + 1].score && inRange(c));
  if (!peaks.length) peaks.push(curve.filter(inRange).reduce((a, b) => (b.score > a.score ? b : a)));
  const chosen: TempoCandidate[] = [];
  for (const c of peaks.sort((a, b) => b.score - a.score)) {
    if (chosen.every((k) => Math.abs(k.bpm - c.bpm) / k.bpm > 0.04)) chosen.push(c);
    if (chosen.length === count) break;
  }
  return chosen;
}

/** The tempo of an envelope in BPM, within TEMPO_RANGE. */
export const estimateTempo = (env: Float32Array, fps: number): number => tempoCandidates(env, fps, 1)[0].bpm;

// ---- beats -----------------------------------------------------------------------------------------------------------

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** Beat times in seconds: DP over the envelope at `bpm`, then extended to both ends of the `durationS`-long track. */
export function trackBeats(env: Float32Array, fps: number, bpm: number, durationS: number): number[] {
  const n = env.length;
  const period = (60 * fps) / bpm;
  const mean = env.reduce((a, b) => a + b, 0) / n;
  const std = Math.sqrt(env.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
  const interval = 60 / bpm;
  const grid = (from: number) => { const g: number[] = []; for (let t = from; t <= durationS; t += interval) g.push(t); return g; };
  if (!(std > 0)) return grid(0);

  const o = Float64Array.from(env, (v) => v / std);
  const cum = new Float64Array(n), back = new Int32Array(n).fill(-1);
  const near = Math.max(1, Math.floor(period / 2)), far = Math.ceil(period * 2);
  for (let t = 0; t < n; t++) {
    let best = 0, arg = -1;
    for (let tau = Math.max(0, t - far); tau <= t - near; tau++) {
      const score = cum[tau] - TIGHTNESS * Math.log((t - tau) / period) ** 2;
      if (score > best) { best = score; arg = tau; }
    }
    cum[t] = o[t] + best;
    back[t] = arg;
  }

  let end = n - 1;
  for (let t = Math.max(0, n - Math.round(period)); t < n; t++) if (cum[t] > cum[end]) end = t;
  const frames: number[] = [];
  for (let t = end; t >= 0; t = back[t]) frames.push(t);
  frames.reverse();
  const beats = frames.map((f) => f / fps);

  const step = beats.length > 1 ? median(beats.slice(1).map((b, i) => b - beats[i])) : interval;
  while (beats[0] - step >= 0) beats.unshift(beats[0] - step);
  while (beats[beats.length - 1] + step <= durationS) beats.push(beats[beats.length - 1] + step);
  return beats;
}

/** Tempo and first-beat time by least squares over beat number: `t = offset + k * 60 / bpm`. */
export function fitGrid(beats: readonly number[]): { bpm: number; offset: number } {
  const n = beats.length;
  const meanK = (n - 1) / 2, meanT = beats.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  beats.forEach((t, k) => { num += (k - meanK) * (t - meanT); den += (k - meanK) ** 2; });
  const slope = num / den;
  return { bpm: 60 / slope, offset: meanT - slope * meanK };
}

export const bpmWithin = (bpm: number, target: number, tolerance: number): boolean => Math.abs(bpm - target) / target <= tolerance;

// ---- hits ------------------------------------------------------------------------------------------------------------

export interface Hit { boundary: number; /** Null where the envelope is zero in the whole window. */ time: number | null; strength: number }

/** The strongest onset within `radius` seconds either side of each boundary (both ends included). */
export function hitsNear(env: Float32Array, fps: number, boundaries: readonly number[], radius = 0.5): Hit[] {
  return boundaries.map((boundary) => {
    const lo = Math.max(0, Math.round((boundary - radius) * fps)), hi = Math.min(env.length - 1, Math.round((boundary + radius) * fps));
    let at = -1, strength = 0;
    for (let i = lo; i <= hi; i++) if (env[i] > strength) { strength = env[i]; at = i; }
    return { boundary, time: at < 0 ? null : at / fps, strength };
  });
}

// ---- the whole measurement -------------------------------------------------------------------------------------------

export interface BeatMap { beats: number[]; hits: number[]; bpm: number; offset: number }
export interface Analysis extends BeatMap {
  /** The autocorrelation's coarse tempo, before the beats refined it. */
  tempoEstimate: number;
  /** The rhythm's tempo peaks, best first: the reading a dotted-eighth or half-time pulse would give is here too. */
  tempoCandidates: TempoCandidate[];
  durationS: number;
  /**
   * `relativeStrength` is the hit's envelope over the track's 99th percentile. `wide` is the strongest onset within 2 s of the
   * boundary, to show a section whose hit lands late: when it is far stronger than the hit and not near the boundary, the
   * model's section is out of step with the plan.
   */
  hitDetails: Array<Hit & { relativeStrength: number; fromBoundary: number | null; wide: { time: number; relativeStrength: number } | null }>;
}

const round = (x: number, places: number) => Math.round(x * 10 ** places) / 10 ** places;

/** Measures the beats and hits of mono PCM. `beats.json` is the BeatMap part. */
export function analyzeBeats(samples: Float32Array, sampleRate: number, o: { boundaries: readonly number[] }): Analysis {
  const { env, fps } = onsetEnvelope(samples, sampleRate);
  const durationS = samples.length / sampleRate;
  const candidates = tempoCandidates(env, fps);
  const tempoEstimate = candidates[0].bpm;
  const beats = trackBeats(env, fps, tempoEstimate, durationS);
  const { bpm } = fitGrid(beats);
  const found = hitsNear(env, fps, o.boundaries);
  const wide = hitsNear(env, fps, o.boundaries, 2);
  const sorted = [...env].sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.99)] || 1;
  return {
    beats: beats.map((b) => round(b, 4)),
    hits: found.flatMap((h) => (h.time === null ? [] : [round(h.time, 4)])),
    bpm: round(bpm, 3),
    offset: round(beats[0], 4),
    tempoEstimate: round(tempoEstimate, 3),
    tempoCandidates: candidates.map((c) => ({ bpm: round(c.bpm, 2), score: round(c.score, 3), rawScore: round(c.rawScore, 3) })),
    durationS: round(durationS, 4),
    hitDetails: found.map((h, i) => ({
      ...h,
      relativeStrength: round(h.strength / loud, 3),
      fromBoundary: h.time === null ? null : round(h.time - h.boundary, 4),
      wide: wide[i].time === null ? null : { time: round(wide[i].time!, 4), relativeStrength: round(wide[i].strength / loud, 3) },
    })),
  };
}
