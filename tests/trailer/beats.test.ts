import { describe, expect, it } from 'vitest';
import {
  ANALYSIS, TEMPO_RANGE, analyzeBeats, bpmWithin, estimateTempo, fitGrid, hitsNear, onsetEnvelope, tempoCandidates, trackBeats,
} from '../../trailer/beats';

const SR = ANALYSIS.sampleRate;

/** Deterministic noise in [-1, 1). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

/** A drum-like hit: a decaying noise burst over a 180 Hz thump, starting exactly at `at` seconds. */
function addHit(buf: Float32Array, at: number, amp = 0.8, rand = rng(7)) {
  const start = Math.round(at * SR);
  for (let i = 0; i < 0.12 * SR && start + i < buf.length; i++) {
    const t = i / SR;
    buf[start + i] += amp * Math.exp(-t / 0.018) * (0.5 * rand() + 0.8 * Math.sin(2 * Math.PI * 180 * t));
  }
}

/** Audio with a quiet pad under hits at the given times (seconds). */
function track(seconds: number, hits: number[], amps: number[] = []): Float32Array {
  const buf = new Float32Array(Math.round(seconds * SR));
  for (let i = 0; i < buf.length; i++) {
    const t = i / SR;
    buf[i] = 0.03 * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 330 * t));
  }
  const rand = rng(3);
  hits.forEach((t, i) => addHit(buf, t, amps[i] ?? 0.8, rand));
  return buf;
}

const grid = (bpm: number, offset: number, seconds: number) => {
  const out: number[] = [];
  for (let t = offset; t < seconds - 0.1; t += 60 / bpm) out.push(t);
  return out;
};

const nearest = (list: number[], t: number) => list.reduce((best, x) => (Math.abs(x - t) < Math.abs(best - t) ? x : best), Infinity);

describe('the onset envelope', () => {
  it('peaks at the moment of a hit, to within 10 ms', () => {
    const { env, fps } = onsetEnvelope(track(3, [1.0]));
    let peak = 0;
    for (let i = 1; i < env.length; i++) if (env[i] > env[peak]) peak = i;
    expect(Math.abs(peak / fps - 1.0)).toBeLessThan(0.01);
  });

  it('is flat under a steady pad: its ripple is under 1% of a hit\'s peak', () => {
    const pad = onsetEnvelope(track(3, [])).env;
    const hit = onsetEnvelope(track(3, [1.0])).env;
    expect(Math.max(...pad)).toBeLessThan(0.01 * Math.max(...hit));
  });
});

describe('the tempo', () => {
  it('measures 120 BPM from hits every half second', () => {
    const { env, fps } = onsetEnvelope(track(20, grid(120, 0.23, 20)));
    expect(estimateTempo(env, fps)).toBeCloseTo(120, 0);
  });

  it('measures what is there, not 120: 100 BPM and 140 BPM', () => {
    for (const bpm of [100, 140]) {
      const { env, fps } = onsetEnvelope(track(20, grid(bpm, 0.1, 20)));
      expect(Math.abs(estimateTempo(env, fps) - bpm)).toBeLessThan(2);
    }
  });

  it('keeps the beat when a dotted-eighth pulse and a rising level are on top of it (the first real score read 160 BPM)', () => {
    // Kicks on every beat of 120 BPM, plus a quieter tick every dotted eighth (0.375 s = 160 "BPM"), the whole thing getting louder.
    const seconds = 40;
    const kicks = grid(120, 0.1, seconds);
    const ticks = grid(160, 0.1, seconds);
    const level = (t: number) => 0.3 + (0.7 * t) / seconds;
    const buf = track(seconds, [...kicks, ...ticks], [...kicks.map((t) => 0.8 * level(t)), ...ticks.map((t) => 0.55 * level(t))]);
    const { env, fps } = onsetEnvelope(buf);
    expect(Math.abs(estimateTempo(env, fps) - 120)).toBeLessThan(1.5);
    const [best, ...others] = tempoCandidates(env, fps);
    expect(Math.abs(best.bpm - 120)).toBeLessThan(1.5);
    expect(others.some((c) => Math.abs(c.bpm - 160) < 4)).toBe(true); // the dotted-eighth reading is listed as an alternative
  });

  it('looks inside one octave, 80 to 160 BPM, so a half-time count is not mistaken for the beat', () => {
    expect(TEMPO_RANGE).toEqual([80, 160]);
    // Hits on every beat at 120, plus an accent every bar (2 s) that makes 60 BPM look strong too.
    const hits = grid(120, 0.2, 24);
    const amps = hits.map((_, i) => (i % 4 === 0 ? 1 : 0.5));
    const { env, fps } = onsetEnvelope(track(24, hits, amps));
    expect(Math.abs(estimateTempo(env, fps) - 120)).toBeLessThan(1.5);
  });
});

describe('the beats', () => {
  it('finds every beat of a 120 BPM track to within 15 ms, and the offset of the first', () => {
    const seconds = 20;
    const truth = grid(120, 0.23, seconds);
    const out = analyzeBeats(track(seconds, truth), SR, { boundaries: [] });
    expect(out.bpm).toBeGreaterThan(119.7);
    expect(out.bpm).toBeLessThan(120.3);
    expect(Math.abs(out.tempoCandidates[0].bpm - 120)).toBeLessThan(1);
    expect(Math.abs(out.offset - 0.23)).toBeLessThan(0.015);
    expect(out.beats[0]).toBeCloseTo(out.offset, 9);
    expect(out.beats.length).toBe(truth.length);
    for (const t of truth) expect(Math.abs(nearest(out.beats, t) - t)).toBeLessThan(0.015);
  });

  it('lists the beats before the first hit and after the last one, back to the start and on to the end', () => {
    const seconds = 20;
    // The first hit is at 3.1 s and the last at 16.6 s: the pad alone fills the rest.
    const hits = grid(120, 0.1, seconds).filter((t) => t > 3 && t < 16.7);
    const out = analyzeBeats(track(seconds, hits), SR, { boundaries: [] });
    expect(out.beats[0]).toBeLessThan(0.5);
    expect(out.beats[out.beats.length - 1]).toBeGreaterThan(seconds - 0.5 - 0.02);
    expect(out.beats[out.beats.length - 1]).toBeLessThanOrEqual(seconds);
    for (let i = 1; i < out.beats.length; i++) expect(out.beats[i] - out.beats[i - 1]).toBeGreaterThan(0.45);
  });

  it('reports the tempo that is there: 118 BPM is within 2% of 120 and 112 BPM is not', () => {
    const near = analyzeBeats(track(20, grid(118, 0.2, 20)), SR, { boundaries: [] });
    expect(near.bpm).toBeGreaterThan(117.5);
    expect(near.bpm).toBeLessThan(118.5);
    expect(bpmWithin(near.bpm, 120, 0.02)).toBe(true);
    const far = analyzeBeats(track(20, grid(112, 0.2, 20)), SR, { boundaries: [] });
    expect(bpmWithin(far.bpm, 120, 0.02)).toBe(false);
  });

  it('keeps the grid through a silent stretch, like the Hold chunk', () => {
    const seconds = 20;
    const truth = grid(120, 0.2, seconds);
    const hits = truth.filter((t) => t < 8 || t > 11.1);
    const out = analyzeBeats(track(seconds, hits), SR, { boundaries: [] });
    for (const t of truth.filter((x) => x > 8.4 && x < 10.8)) expect(Math.abs(nearest(out.beats, t) - t)).toBeLessThan(0.03);
  });

  it('follows a tempo that drifts, as a generated track will: 120 speeding up to about 124 BPM', () => {
    const times: number[] = [];
    let t = 0.2;
    for (let k = 0; t < 29.7; k++) {
      times.push(t);
      t += 0.5 - 0.0005 * k;
    }
    const out = analyzeBeats(track(30, times), SR, { boundaries: [] });
    for (const x of times) expect(Math.abs(nearest(out.beats, x) - x)).toBeLessThan(0.025);
  });
});

describe('fitting the grid', () => {
  it('reads the tempo and first beat from a list of beats by least squares', () => {
    const beats = grid(121.5, 0.31, 60).map((t, i) => t + (i % 2 ? 0.004 : -0.004));
    const fit = fitGrid(beats);
    expect(fit.bpm).toBeCloseTo(121.5, 1);
    expect(fit.offset).toBeCloseTo(0.31, 2);
  });
});

describe('the hits near the section boundaries', () => {
  const fps = 100;
  const at = (s: number) => Math.round(s * fps);

  it('takes the strongest onset within 0.5 s of each boundary and ignores a stronger one outside', () => {
    const env = new Float32Array(100 * fps);
    env[at(29.2)] = 5;
    env[at(28.9)] = 3;
    env[at(30.0)] = 9; // 1 s after the boundary: out of range
    env[at(44.45)] = 2;
    const found = hitsNear(env, fps, [29, 44]);
    expect(found.map((h) => h.boundary)).toEqual([29, 44]);
    expect(found[0].time).toBeCloseTo(29.2, 2);
    expect(found[0].strength).toBe(5);
    expect(found[1].time).toBeCloseTo(44.45, 2);
  });

  it('includes both ends of the window', () => {
    const env = new Float32Array(100 * fps);
    env[at(57.5)] = 1;
    expect(hitsNear(env, fps, [58])[0].time).toBeCloseTo(57.5, 2);
  });

  it('can look wider, to show a hit that lands late', () => {
    const env = new Float32Array(100 * fps);
    env[at(28.6)] = 1; // the ripple the 0.5 s rule finds
    env[at(30.4)] = 6; // the real drop, 1.4 s late
    expect(hitsNear(env, fps, [29])[0].time).toBeCloseTo(28.6, 2);
    expect(hitsNear(env, fps, [29], 2)[0].time).toBeCloseTo(30.4, 2);
  });

  it('has no hit where the music is silent', () => {
    const found = hitsNear(new Float32Array(100 * fps), fps, [26]);
    expect(found[0].time).toBeNull();
  });

  it('puts the hits of a real signal on the loud ones, in the order of the boundaries', () => {
    const buf = track(30, grid(120, 0.0, 30), grid(120, 0, 30).map(() => 0.4));
    addHit(buf, 14.4, 1, rng(5)); // the big one, near the 14 s boundary
    addHit(buf, 26.0, 1, rng(9));
    const out = analyzeBeats(buf, SR, { boundaries: [14, 26] });
    expect(out.hits).toHaveLength(2);
    expect(out.hitDetails[0].wide?.time).toBeCloseTo(out.hits[0], 2); // nothing louder within 2 s
    expect(out.hitDetails[0].relativeStrength).toBeGreaterThan(0);
    expect(Math.abs(out.hits[0] - 14.4)).toBeLessThan(0.02);
    expect(Math.abs(out.hits[1] - 26.0)).toBeLessThan(0.02);
  });
});

describe('the 2% tempo check', () => {
  it('passes within 2% of the target, both ways, and fails beyond it', () => {
    expect(bpmWithin(120, 120, 0.02)).toBe(true);
    expect(bpmWithin(117.7, 120, 0.02)).toBe(true);
    expect(bpmWithin(122.3, 120, 0.02)).toBe(true);
    expect(bpmWithin(117.5, 120, 0.02)).toBe(false);
    expect(bpmWithin(122.5, 120, 0.02)).toBe(false);
  });
});

describe('trackBeats', () => {
  it('returns beats in rising order within the track', () => {
    const { env, fps } = onsetEnvelope(track(10, grid(120, 0.2, 10)));
    const beats = trackBeats(env, fps, 120, 10);
    expect(beats.length).toBeGreaterThan(15);
    for (let i = 1; i < beats.length; i++) expect(beats[i]).toBeGreaterThan(beats[i - 1]);
    expect(beats[0]).toBeGreaterThanOrEqual(0);
    expect(beats[beats.length - 1]).toBeLessThanOrEqual(10);
  });
});
