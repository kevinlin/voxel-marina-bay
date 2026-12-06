// The true-peak limiter that goes on the premix before loudnorm (docs/specs/design_marketing-trailer.md, "Audio").
//
// loudnorm only stays linear (a plain gain, no pumping) when the peaks fit under its true-peak target after that gain.
// A quiet bed under hot effects does not: the preview's premix is -18 LUFS with a +0.5 dBTP peak, and -14 LUFS needs +4 dB,
// which would put the peak 4 dB over. So the limiter's ceiling is not a fixed number: it starts at -2 dBTP and is lowered
// just far enough that the gain loudnorm will apply leaves the peak under the target. The solver below is pure; trailer/mix.ts
// supplies the measurement.

export const LIMITER = {
  attackMs: 5,
  releaseMs: 50,
  /** The limiter runs at this rate so it sees the true peaks between samples. */
  oversampleHz: 192_000,
  /** The highest ceiling it will use, dBTP. A louder bed than the fixture would need no lower. */
  startCeilingDb: -2,
  /** Past this much limiting the premix is too dynamic to be squeezed without damage, and the mix stops. */
  floorCeilingDb: -12,
  /** Accept a predicted peak this far under the goal at most, so the ceiling is not lower than it needs to be. */
  toleranceDb: 0.3,
  maxIterations: 8,
} as const;

export interface LimiterTarget {
  lufs: number;
  /** loudnorm's true-peak target, dBTP. */
  truePeakDb: number;
  /** Peak room left under the target for the AAC encoder's overshoot, dB. */
  headroomDb: number;
}

export interface Measurement { lufs: number; truePeakDb: number }

export interface LimiterStep { ceilingDb: number; lufs: number; truePeakDb: number; gainDb: number; predictedPeakDb: number }

export interface LimiterSolution { ceilingDb: number; steps: LimiterStep[] }

export const dbToLinear = (db: number): number => 10 ** (db / 20);

/** The ffmpeg filter: up to 192 kHz, `alimiter` with its auto level off, back to 48 kHz. */
export function limiterFilter(ceilingDb: number, rate = 48_000): string {
  return `aresample=${LIMITER.oversampleHz},alimiter=limit=${+dbToLinear(ceilingDb).toFixed(6)}:attack=${LIMITER.attackMs}:release=${LIMITER.releaseMs}:level=false,aresample=${rate}`;
}

/** Where the true peak will be once loudnorm has applied the gain that takes `m` to the target loudness. */
export const predictedPeak = (m: Measurement, target: LimiterTarget): number => m.truePeakDb + (target.lufs - m.lufs);

/**
 * Finds the highest ceiling (up to `LIMITER.startCeilingDb`) at which a plain gain to the target loudness leaves the true
 * peak at or under `target.truePeakDb - target.headroomDb`, and not more than `toleranceDb` under it (unless the ceiling is
 * already at its highest). `measureAt(ceilingDb)` limits the premix there and measures the result.
 */
export async function solveCeiling(measureAt: (ceilingDb: number) => Promise<Measurement>, target: LimiterTarget): Promise<LimiterSolution> {
  const goal = target.truePeakDb - target.headroomDb;
  const steps: LimiterStep[] = [];
  let ceiling: number = LIMITER.startCeilingDb;
  for (let i = 0; i < LIMITER.maxIterations; i++) {
    const m = await measureAt(ceiling);
    const predicted = predictedPeak(m, target);
    steps.push({ ceilingDb: round(ceiling), lufs: m.lufs, truePeakDb: m.truePeakDb, gainDb: round(target.lufs - m.lufs), predictedPeakDb: round(predicted) });
    const excess = predicted - goal; // positive: the peak would be too high
    const atTop = ceiling >= LIMITER.startCeilingDb - 1e-9;
    if (excess <= 0 && (atTop || excess >= -LIMITER.toleranceDb)) return { ceilingDb: ceiling, steps };
    // aim for the middle of the accepted band, so the iteration lands inside it instead of creeping up on its edge
    // (to 0.01 dB, so the ceiling that was measured, applied and reported is one number)
    ceiling = round(Math.min(LIMITER.startCeilingDb, ceiling - (excess + LIMITER.toleranceDb / 2)));
    if (ceiling < LIMITER.floorCeilingDb) {
      throw new Error(`the premix needs its peaks limited to ${round(ceiling)} dBTP before loudnorm can reach ${target.lufs} LUFS with a plain gain; the limit is ${LIMITER.floorCeilingDb} dBTP. It is too dynamic (effects far louder than the music): raise the music or lower the effects`);
    }
  }
  throw new Error(`the limiter ceiling did not settle in ${LIMITER.maxIterations} tries (last: ${steps.map((s) => `${s.ceilingDb} dBTP -> peak ${s.predictedPeakDb}`).join(', ')})`);
}

const round = (x: number): number => Number(x.toFixed(2));

// ---- the encoded file closes the loop ------------------------------------------------------------------------------
//
// The limiter and loudnorm work on PCM, and the AAC encode then adds a little overshoot of its own: a signal that is
// pinned at the limiter's ceiling comes back from AAC up to 1 dB higher, in a few frames (score A under the v2 blocking cut:
// PCM -1.8 dBTP, AAC -0.8 dBTP; the preview measured +0.2 dB). How much depends on the audio, so no fixed headroom is right.
// The file we deliver is the AAC, so the mix measures that, and while its true peak is over the ceiling it lowers the
// limiter's ceiling by the excess (the headroom, above) and does it all again, a few times at most.

/** What the encoded file must meet, and how the loop gets there. */
export interface EncodedGoal {
  lufs: number;
  lufsTolerance: number;
  /** The encoded file's true peak must be at or under this, dBTP. */
  truePeakCeilingDb: number;
  /** When a try is over the ceiling, the next one lowers the peak to here: the nominal target, a margin under the ceiling. */
  aimDb: number;
  /** The headroom the first try uses (what the mix used before it measured the AAC). */
  startHeadroomDb: number;
  /** At most this many tries. */
  maxTries: number;
}

export const ENCODE_MAX_TRIES = 4;

/** What one try measured on the encoded file. */
export interface EncodedMeasure { lufs: number; truePeakDb: number }

export interface EncodeTry<T extends EncodedMeasure> {
  n: number;
  /** Peak room left under loudnorm's true-peak target for this try, dB. */
  headroomDb: number;
  outcome: T;
  lufsOk: boolean;
  peakOk: boolean;
  /** How far the encoded peak is over the ceiling (negative: under it), dB. */
  overCeilingDb: number;
  /** The headroom the next try uses, or null when this was the last. */
  nextHeadroomDb: number | null;
}

export interface EncodeLoopResult<T extends EncodedMeasure> {
  pass: boolean;
  tries: EncodeTry<T>[];
  /** The last try, whose files are the ones left on disk. */
  final: EncodeTry<T>;
  /** Why it stopped without meeting the targets; null when it passed. */
  reason: string | null;
}

const describeTry = (t: EncodeTry<EncodedMeasure>): string => `try ${t.n} (headroom ${round(t.headroomDb)} dB): ${t.outcome.lufs} LUFS / ${t.outcome.truePeakDb} dBTP`;

/**
 * Runs `attempt(headroomDb, n)` (limit, normalise, encode, measure the encoded file) until the encoded file is within
 * `lufsTolerance` of the target loudness and at or under the true-peak ceiling. A try that already meets both ends the loop,
 * so a mix that passed before is made exactly as before. A try over the ceiling lowers the next try's limiter ceiling by the
 * excess over `aimDb`, by raising the headroom by that much. Loudness that is out of tolerance with the peak in spec is not
 * something the headroom can move, and stops the loop. It never makes more than `maxTries` tries; a failure keeps every
 * try, and says so.
 */
export async function closeEncodeLoop<T extends EncodedMeasure>(
  attempt: (headroomDb: number, n: number) => Promise<T>,
  goal: EncodedGoal,
  onTry?: (t: EncodeTry<T>) => void,
): Promise<EncodeLoopResult<T>> {
  if (!(goal.maxTries >= 1)) throw new Error(`the encode loop needs at least one try (maxTries is ${goal.maxTries})`);
  const tries: EncodeTry<T>[] = [];
  const summary = () => tries.map(describeTry).join('; ');
  let headroom = goal.startHeadroomDb;
  for (let n = 1; n <= goal.maxTries; n++) {
    let outcome: T;
    try {
      outcome = await attempt(headroom, n);
    } catch (e) {
      if (n === 1) throw e;
      throw new Error(`try ${n} (headroom ${round(headroom)} dB) could not be made: ${e instanceof Error ? e.message : String(e)}. Earlier: ${summary()}`);
    }
    const lufsOk = Math.abs(outcome.lufs - goal.lufs) <= goal.lufsTolerance;
    const peakOk = outcome.truePeakDb <= goal.truePeakCeilingDb;
    const overCeilingDb = outcome.truePeakDb - goal.truePeakCeilingDb;
    const t: EncodeTry<T> = { n, headroomDb: round(headroom), outcome, lufsOk, peakOk, overCeilingDb: round(overCeilingDb), nextHeadroomDb: null };
    tries.push(t);
    const done = (reason: string | null): EncodeLoopResult<T> => { onTry?.(t); return { pass: reason === null, tries, final: t, reason }; };
    if (lufsOk && peakOk) return done(null);
    if (peakOk) {
      return done(`the encoded file's loudness is ${outcome.lufs} LUFS, outside ${goal.lufs} ±${goal.lufsTolerance}, with its peak in spec (${outcome.truePeakDb} dBTP); the limiter headroom cannot move it. ${summary()}`);
    }
    const lower = outcome.truePeakDb - goal.aimDb;
    if (!Number.isFinite(lower)) return done(`the encoded file's true peak is ${outcome.truePeakDb} dBTP, which the loop cannot lower by. ${summary()}`);
    if (n === goal.maxTries) {
      return done(`the encoded file is still ${round(overCeilingDb)} dB over the ${goal.truePeakCeilingDb} dBTP ceiling after ${goal.maxTries} tries (${summary()}); the AAC overshoot is not settling, so the limiter ceiling was not lowered further`);
    }
    headroom = round(headroom + lower);
    t.nextHeadroomDb = headroom;
    onTry?.(t);
  }
  throw new Error('unreachable: the loop returns on its last try');
}

/**
 * loudnorm's LRA target for the linear pass. ffmpeg falls back to dynamic mode when the input's loudness range exceeds the
 * target, and a trailer (near silence next to tower collapses) runs 11-14 LU, so the target sits above what was measured.
 */
export const lraTarget = (measuredLra: number): number => Math.min(50, Math.max(11, Math.ceil(measuredLra) + 1));
