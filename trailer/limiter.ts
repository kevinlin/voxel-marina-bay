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

/**
 * loudnorm's LRA target for the linear pass. ffmpeg falls back to dynamic mode when the input's loudness range exceeds the
 * target, and a trailer (near silence next to tower collapses) runs 11-14 LU, so the target sits above what was measured.
 */
export const lraTarget = (measuredLra: number): number => Math.min(50, Math.max(11, Math.ceil(measuredLra) + 1));
