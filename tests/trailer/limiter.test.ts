import { describe, expect, it } from 'vitest';
import {
  ENCODE_MAX_TRIES, LIMITER, closeEncodeLoop, dbToLinear, limiterFilter, lraTarget, predictedPeak, solveCeiling,
  type EncodeTry, type EncodedGoal, type EncodedMeasure, type Measurement,
} from '../../trailer/limiter';

const target = { lufs: -14, truePeakDb: -1.5, headroomDb: 0.15 };

/** A premix whose peaks are limited to the ceiling (it cannot be louder than that) and whose loudness falls a little as peaks are cut. */
const premix = (naturalLufs: number, naturalPeak: number, lufsPerDbOfLimiting = 0.1) => async (ceiling: number): Promise<Measurement> => {
  const cut = Math.max(0, naturalPeak - ceiling);
  return { lufs: naturalLufs - lufsPerDbOfLimiting * cut, truePeakDb: Math.min(naturalPeak, ceiling) };
};

describe('the limiter filter', () => {
  it('oversamples to 192 kHz, limits with the auto level off, and comes back to 48 kHz', () => {
    expect(limiterFilter(-2)).toBe('aresample=192000,alimiter=limit=0.794328:attack=5:release=50:level=false,aresample=48000');
    expect(limiterFilter(-6.5)).toContain(`limit=${+dbToLinear(-6.5).toFixed(6)}`);
  });
});

describe('where the peak lands after the gain to -14 LUFS', () => {
  it('adds the gain to the peak', () => {
    expect(predictedPeak({ lufs: -18.3, truePeakDb: -2 }, target)).toBeCloseTo(2.3, 9);
    expect(predictedPeak({ lufs: -14, truePeakDb: -3 }, target)).toBe(-3);
  });
});

describe('solving the ceiling', () => {
  it('lowers a -2 dBTP ceiling until a plain gain leaves the peak under the target (the preview premix: -18.3 LUFS, +0.5 dBTP)', async () => {
    const { ceilingDb, steps } = await solveCeiling(premix(-18.3, 0.5), target);
    expect(steps[0]).toMatchObject({ ceilingDb: -2 });
    expect(steps[0].predictedPeakDb).toBeGreaterThan(0); // -2 is far too high for this bed
    const last = steps.at(-1)!;
    expect(last.ceilingDb).toBe(ceilingDb);
    expect(Number.isInteger(Math.round(ceilingDb * 100))).toBe(true);
    expect(ceilingDb).toBe(Number(ceilingDb.toFixed(2))); // one number at 0.01 dB, whether measured, applied or reported
    expect(ceilingDb).toBeLessThan(-2);
    // the settled peak sits at or under -1.65 dBTP, and not more than 0.3 dB under it
    expect(last.predictedPeakDb).toBeLessThanOrEqual(-1.5 - 0.15 + 1e-9);
    expect(last.predictedPeakDb).toBeGreaterThanOrEqual(-1.5 - 0.15 - LIMITER.toleranceDb - 1e-9);
    expect(steps.length).toBeLessThanOrEqual(LIMITER.maxIterations);
  });

  it('keeps -2 dBTP when the bed is loud enough that the gain is small', async () => {
    const { ceilingDb, steps } = await solveCeiling(premix(-14, 0.5), target);
    expect(ceilingDb).toBe(-2);
    expect(steps).toHaveLength(1);
    expect(steps[0].predictedPeakDb).toBeLessThanOrEqual(-1.65 + 1e-9);
  });

  it('never goes above -2 dBTP, even when a lower ceiling would leave a lot of room', async () => {
    const { ceilingDb } = await solveCeiling(async () => ({ lufs: -14, truePeakDb: -9 }), target);
    expect(ceilingDb).toBe(-2);
  });

  it('stops with a clear message when the premix is too dynamic to limit that far', async () => {
    await expect(solveCeiling(premix(-30, 3), target)).rejects.toThrow(/limit is -12 dBTP.*too dynamic/);
  });

  it('reports every step it measured, so mix.json can show how it settled', async () => {
    const { steps } = await solveCeiling(premix(-18.3, 0.5), target);
    expect(steps.length).toBeGreaterThan(1);
    for (const s of steps) expect(Object.keys(s).sort()).toEqual(['ceilingDb', 'gainDb', 'lufs', 'predictedPeakDb', 'truePeakDb']);
  });
});

describe('lraTarget', () => {
  it('sits above the measured loudness range so loudnorm stays linear', () => {
    expect(lraTarget(13.6)).toBe(15);
    expect(lraTarget(11.2)).toBe(13);
  });
  it('keeps the usual 11 LU for a narrow mix and never exceeds loudnorm’s 50 LU maximum', () => {
    expect(lraTarget(4)).toBe(11);
    expect(lraTarget(70)).toBe(50);
  });
});

describe('closing the loop on the encoded file', () => {
  const goal: EncodedGoal = { lufs: -14, lufsTolerance: 1, truePeakCeilingDb: -1, aimDb: -1.5, startHeadroomDb: 0.15, maxTries: ENCODE_MAX_TRIES };

  /**
   * One mix at a headroom: the limiter lands the PCM peak 0.11 dB under the goal (loudnorm's -1.5 minus the headroom: score A's
   * -1.76 dBTP at 0.15 dB), the AAC adds `overshoot(headroom)` on top, and loudnorm holds the loudness at -14 (+ `lufsOffset`).
   */
  const encoder = (overshoot: (headroomDb: number) => number, lufsOffset = 0) => {
    const calls: number[] = [];
    const attempt = async (headroomDb: number, n: number): Promise<EncodedMeasure & { pcmPeak: number }> => {
      calls.push(headroomDb);
      expect(n).toBe(calls.length);
      const pcmPeak = -1.5 - headroomDb - 0.11;
      return { lufs: -14 + lufsOffset, truePeakDb: Number((pcmPeak + overshoot(headroomDb)).toFixed(1)), pcmPeak };
    };
    return { attempt, calls };
  };

  it('keeps four tries as its bound', () => {
    expect(ENCODE_MAX_TRIES).toBe(4);
  });

  it('leaves a mix that already passes alone: one try, at the headroom it always had, nothing lowered', async () => {
    const { attempt, calls } = encoder(() => 0.2); // the preview: +0.2 dB
    const r = await closeEncodeLoop(attempt, goal);
    expect(calls).toEqual([0.15]);
    expect(r).toMatchObject({ pass: true, reason: null });
    expect(r.tries).toHaveLength(1);
    expect(r.final).toBe(r.tries[0]);
    expect(r.final).toMatchObject({ n: 1, headroomDb: 0.15, lufsOk: true, peakOk: true, nextHeadroomDb: null });
    expect(r.final.outcome.truePeakDb).toBe(-1.6);
  });

  it('accepts a peak exactly at the ceiling and a loudness exactly at the edge of the tolerance', async () => {
    const r = await closeEncodeLoop(async () => ({ lufs: -13, truePeakDb: -1 }), goal);
    expect(r).toMatchObject({ pass: true, reason: null });
    expect(r.tries).toHaveLength(1);
    expect((await closeEncodeLoop(async () => ({ lufs: -15, truePeakDb: -1 }), goal)).pass).toBe(true);
  });

  it("converges on score A's numbers: -0.8 dBTP on the AAC at 0.15 dB headroom, so the next try has 0.85 dB and lands on -1.5", async () => {
    const { attempt, calls } = encoder(() => 0.96);
    const r = await closeEncodeLoop(attempt, goal);
    expect(r.tries[0].outcome.truePeakDb).toBe(-0.8);
    expect(r.tries[0]).toMatchObject({ peakOk: false, lufsOk: true, overCeilingDb: 0.2, nextHeadroomDb: 0.85 });
    expect(calls).toEqual([0.15, 0.85]);
    expect(r).toMatchObject({ pass: true, reason: null });
    expect(r.final.outcome.truePeakDb).toBe(-1.5);
    expect(r.final.nextHeadroomDb).toBeNull();
  });

  it('keeps going while the overshoot grows with the extra limiting, and stops as soon as a try is in spec', async () => {
    const { attempt, calls } = encoder((h) => (h < 0.5 ? 0.96 : 1.6)); // more limiting, more overshoot: the second try (aimed at -1.5) lands on -0.9
    const r = await closeEncodeLoop(attempt, goal);
    expect(calls).toEqual([0.15, 0.85, 1.45]);
    expect(r.tries.map((t) => t.outcome.truePeakDb)).toEqual([-0.8, -0.9, -1.5]);
    expect(r.pass).toBe(true);
    expect(r.tries).toHaveLength(3);
  });

  it('stops at the bound with a clear failure that lists every try, when the overshoot will not settle', async () => {
    const { attempt, calls } = encoder((h) => 0.9 + h); // each dB of headroom costs a dB of overshoot: the AAC peak stays at -0.7
    const r = await closeEncodeLoop(attempt, goal);
    expect(calls).toHaveLength(ENCODE_MAX_TRIES);
    expect(r.pass).toBe(false);
    expect(r.tries).toHaveLength(ENCODE_MAX_TRIES);
    expect(r.final).toBe(r.tries.at(-1));
    expect(r.final.nextHeadroomDb).toBeNull(); // no fifth try
    expect(r.tries.slice(0, -1).every((t) => t.nextHeadroomDb !== null && !t.peakOk)).toBe(true);
    expect(r.reason).toMatch(/still .* dB over the -1 dBTP ceiling after 4 tries/);
    for (let n = 1; n <= ENCODE_MAX_TRIES; n++) expect(r.reason).toContain(`try ${n} (headroom ${r.tries[n - 1].headroomDb} dB)`);
  });

  it('honours a smaller bound', async () => {
    const { attempt, calls } = encoder((h) => 0.9 + h);
    const r = await closeEncodeLoop(attempt, { ...goal, maxTries: 2 });
    expect(calls).toHaveLength(2);
    expect(r.pass).toBe(false);
    expect(r.reason).toMatch(/after 2 tries/);
    await expect(closeEncodeLoop(attempt, { ...goal, maxTries: 0 })).rejects.toThrow(/at least one try/);
  });

  it('does not lower the ceiling for loudness the headroom cannot move: out of tolerance with the peak in spec stops at once', async () => {
    const { attempt, calls } = encoder(() => 0.2, -1.2); // -15.2 LUFS
    const r = await closeEncodeLoop(attempt, goal);
    expect(calls).toHaveLength(1);
    expect(r.pass).toBe(false);
    expect(r.final).toMatchObject({ lufsOk: false, peakOk: true, nextHeadroomDb: null });
    expect(r.reason).toMatch(/loudness is -15.2 LUFS, outside -14 ±1.*headroom cannot move it/);
  });

  it('still lowers the ceiling when the peak is over and the loudness is out too, and fails on the loudness if that persists', async () => {
    const { attempt, calls } = encoder(() => 0.96, 1.5);
    const r = await closeEncodeLoop(attempt, goal);
    expect(calls).toEqual([0.15, 0.85]);
    expect(r.pass).toBe(false);
    expect(r.final).toMatchObject({ n: 2, lufsOk: false, peakOk: true });
    expect(r.reason).toMatch(/loudness is -12.5 LUFS/);
  });

  it('gives up on a peak that is not a number, and on a silent one it has nothing to lower by', async () => {
    const r = await closeEncodeLoop(async () => ({ lufs: -14, truePeakDb: Number.NaN }), goal);
    expect(r.pass).toBe(false);
    expect(r.tries).toHaveLength(1);
    expect(r.reason).toMatch(/true peak is NaN/);
  });

  it("passes the first try's error through unchanged, and says which try could not be made when a later one fails", async () => {
    await expect(closeEncodeLoop(async () => { throw new Error('loudnorm fell back to dynamic mode'); }, goal)).rejects.toThrow(/^loudnorm fell back to dynamic mode$/);
    const attempt = async (headroomDb: number, n: number): Promise<EncodedMeasure> => {
      if (n === 2) throw new Error('the premix needs its peaks limited to -13 dBTP');
      return { lufs: -14, truePeakDb: -0.8 };
    };
    await expect(closeEncodeLoop(attempt, goal)).rejects.toThrow(/try 2 \(headroom 0\.85 dB\) could not be made: the premix needs its peaks limited to -13 dBTP\. Earlier: try 1 \(headroom 0\.15 dB\): -14 LUFS \/ -0\.8 dBTP/);
  });

  it('reports each try as it is made, with the headroom the next one gets', async () => {
    const { attempt } = encoder(() => 0.96);
    const seen: EncodeTry<EncodedMeasure>[] = [];
    await closeEncodeLoop(attempt, goal, (t) => seen.push({ ...t }));
    expect(seen.map((t) => [t.n, t.headroomDb, t.nextHeadroomDb])).toEqual([[1, 0.15, 0.85], [2, 0.85, null]]);
  });
});
