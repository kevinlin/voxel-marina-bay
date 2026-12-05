import { describe, expect, it } from 'vitest';
import { LIMITER, dbToLinear, limiterFilter, lraTarget, predictedPeak, solveCeiling, type Measurement } from '../../trailer/limiter';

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
