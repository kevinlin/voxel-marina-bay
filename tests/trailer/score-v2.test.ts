import { describe, expect, it } from 'vitest';
import { V1_CUT, V2_CUT } from '../../trailer/cuts';
import { parseEditArgs } from '../../trailer/edit-args';
import { planEdit } from '../../trailer/plan';
import { FILM_SECONDS, SCORE_FADE_SECONDS, SCORE_MAX, SCORE_MIN, checkScoreLength, scoreRules } from '../../trailer/score';
import { v1Windows } from './windows';

describe('score rules come from the cut list', () => {
  it("v1's film is 78 s and takes a score of 78 to 81 s; v2's is 95 s and takes 95 to 98 s", () => {
    expect(scoreRules(V1_CUT)).toEqual({ filmSeconds: 78, min: 78, max: 81 });
    expect(scoreRules(V2_CUT)).toEqual({ filmSeconds: 95, min: 95, max: 98 });
  });

  it('derives them from the length of any cut list, and defaults to v1', () => {
    expect(scoreRules({ total: 100 * 60 })).toEqual({ filmSeconds: 100, min: 100, max: 103 });
    expect(scoreRules()).toEqual(scoreRules(V1_CUT));
  });

  it("keeps v1's constants where other scripts read them", () => {
    expect([FILM_SECONDS, SCORE_MIN, SCORE_MAX, SCORE_FADE_SECONDS]).toEqual([78, 78, 81, 1.5]);
  });
});

describe('the 95 s film (v2)', () => {
  const check = (s: number) => checkScoreLength(s, V2_CUT);

  it('rejects a score shorter than 95 s', () => {
    for (const s of [94.9, 94.99, 78, 60]) {
      const r = check(s);
      expect(r.ok, String(s)).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(/at least 95 s/);
    }
  });

  it('takes a 95 s score as it is, to within the 1 ms an mp3 duration is good to', () => {
    expect(check(95)).toEqual({ ok: true, trim: false });
    expect(check(94.9995)).toEqual({ ok: true, trim: false });
    expect(check(95.0004)).toEqual({ ok: true, trim: false });
  });

  it('accepts anything from just over 95 s up to 98 s and trims it to 95 s with the fade', () => {
    for (const s of [95.01, 95.5, 96.5, 97, 98, 98.0005]) expect(check(s), String(s)).toEqual({ ok: true, trim: true });
  });

  it('rejects a score longer than 98 s', () => {
    for (const s of [98.01, 98.5, 100, 120]) {
      const r = check(s);
      expect(r.ok, String(s)).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(/at most 98 s/);
    }
  });

  it('rejects a length that is not a positive number', () => {
    for (const s of [Number.NaN, 0, -95, Infinity]) expect(check(s).ok, String(s)).toBe(false);
  });
});

describe("the 78 s film (v1) is unchanged by the cut list", () => {
  it('gives the same answer without a cut list, with V1_CUT, and on both sides of each boundary', () => {
    const cases: [number, boolean, boolean?][] = [
      [77.9, false], [77.99, false], [78, true, false], [78.0004, true, false], [78.5, true, true], [81, true, true], [81.0005, true, true], [81.2, false],
    ];
    for (const [s, ok, trim] of cases) {
      const implicit = checkScoreLength(s);
      expect(implicit, String(s)).toEqual(checkScoreLength(s, V1_CUT));
      expect(implicit.ok, String(s)).toBe(ok);
      if (implicit.ok) expect(implicit.trim, String(s)).toBe(trim);
    }
  });

  it("does not take v2's lengths, and v2 does not take v1's", () => {
    expect(checkScoreLength(95, V1_CUT).ok).toBe(false);
    expect(checkScoreLength(80, V2_CUT).ok).toBe(false);
    expect(checkScoreLength(80, V1_CUT)).toEqual({ ok: true, trim: true });
    expect(checkScoreLength(96, V2_CUT)).toEqual({ ok: true, trim: true });
  });
});

describe('--score and --beats with the v2 cut', () => {
  const base = ['--run', 'trailer/build/r', '--out', 'trailer/build/o'];

  it('are accepted for both cuts', () => {
    for (const cut of ['v1', 'v2'] as const) {
      const o = parseEditArgs([...base, '--cut', cut, '--score', 's.wav', '--beats', 'b.json']);
      expect(o.cut).toBe(cut);
      expect(o.score).toBe('s.wav');
      expect(o.beats).toBe('b.json');
    }
  });
});

describe('beat snapping in the v2 cut', () => {
  const nominal = (): number[] => {
    const cuts = planEdit({ windows: v1Windows(1), stride: 2, cutList: V2_CUT, allowMissing: true }).cuts;
    return cuts.map((c) => c.nominal);
  };

  it('moves cuts to beats within each window, keeping the film at 95 s with every segment as long as its source', () => {
    const at = nominal();
    for (const shift of [-6, -4, 4, 6]) {
      const beats = { beats: at.map((f) => (f + shift) / 60), hits: [] };
      const p = planEdit({ windows: v1Windows(1), stride: 2, cutList: V2_CUT, allowMissing: true, beats });
      expect(p.cuts.filter((c) => c.shift === shift).length, `shift ${shift}`).toBeGreaterThan(5);
      expect(p.segments[0].outFirst).toBe(0);
      p.segments.forEach((s, i) => {
        if (i > 0) expect(s.outFirst, `${s.id} starts where ${p.segments[i - 1].id} ends`).toBe(p.segments[i - 1].outEnd);
        if (s.source) {
          expect(s.source.end - s.source.first, `${s.id} plays as many frames as it fills`).toBe(s.outEnd - s.outFirst);
          expect(s.source.first, `${s.id} head`).toBeGreaterThanOrEqual(0);
          expect(s.source.end, `${s.id} tail`).toBeLessThanOrEqual(s.window!.windowFrames);
        }
      });
      expect(p.segments.at(-1)!.outEnd).toBe(95 * 60);
      expect(p.totalOutFrames).toBe(95 * 30);
    }
  });

  it('does not move the film\'s first frame or its end, and leaves a cut with no beat in range where it is', () => {
    const at = nominal();
    const beats = { beats: [0.5, (at[3] + 20) / 60, 94.5], hits: [] }; // the only beat near a cut is 20 frames away: out of the 6-frame range
    const p = planEdit({ windows: v1Windows(1), stride: 2, cutList: V2_CUT, allowMissing: true, beats });
    expect(p.cuts.every((c) => c.shift === 0)).toBe(true);
    expect(p.segments[0].outFirst).toBe(0);
    expect(p.segments.at(-1)!.outEnd).toBe(95 * 60);
  });
});
