import { describe, expect, it } from 'vitest';
import { formatBill as hudFormatBill } from '../../src/ui/hud';
import { BILL_COUNT_FRAMES, billAt, easeOut, formatBill } from '../../trailer/bill';
import { SCORE_MAX, SCORE_MIN, checkScoreLength } from '../../trailer/score';

describe('score length rules', () => {
  it('rejects a score shorter than 78 s', () => {
    const r = checkScoreLength(77.9);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/at least 78/);
  });
  it('rejects a score longer than 81 s', () => {
    const r = checkScoreLength(81.2);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/at most 81/);
  });
  it('takes 78 s as it is and trims anything up to 81 s with a fade', () => {
    expect(SCORE_MIN).toBe(78);
    expect(SCORE_MAX).toBe(81);
    expect(checkScoreLength(78)).toEqual({ ok: true, trim: false });
    expect(checkScoreLength(78.0004)).toEqual({ ok: true, trim: false });
    expect(checkScoreLength(80)).toEqual({ ok: true, trim: true });
    expect(checkScoreLength(81)).toEqual({ ok: true, trim: true });
  });
  it('rejects a length that is not a number', () => {
    expect(checkScoreLength(Number.NaN).ok).toBe(false);
    expect(checkScoreLength(0).ok).toBe(false);
  });
});

describe('bill formatting', () => {
  // the game's own cases (tests/ui/hud.test.ts) and the real S9 bill from the preview run
  const cases = [0, 1, 999, 1000, 1234, 1234.6, 1234000, 8_000_000_000, 6_520_503_460, NaN, -5, Infinity, -Infinity, 0.4, 0.5];
  it.each(cases)('formats %s like the HUD', (n) => {
    expect(formatBill(n)).toBe(hudFormatBill(n));
  });
  it('spells out the known strings', () => {
    expect(formatBill(0)).toBe('S$0');
    expect(formatBill(999)).toBe('S$999');
    expect(formatBill(1234000)).toBe('S$1,234,000');
    expect(formatBill(6520503460)).toBe('S$6,520,503,460');
    expect(formatBill(NaN)).toBe('S$0');
  });
});

describe('bill count-up', () => {
  it('eases out over 1.2 s and holds', () => {
    expect(BILL_COUNT_FRAMES).toBe(72);
    const bill = 6_520_503_460;
    expect(billAt(0, bill)).toBe(0);
    expect(billAt(BILL_COUNT_FRAMES, bill)).toBe(bill);
    expect(billAt(BILL_COUNT_FRAMES + 500, bill)).toBe(bill);
    // ease-out: more than half the way in the first half, and never going down
    expect(billAt(36, bill)).toBeGreaterThan(bill / 2);
    let prev = -1;
    for (let f = 0; f <= 80; f++) {
      const v = billAt(f, bill);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
  it('is an ease-out curve from 0 to 1', () => {
    expect(easeOut(0)).toBe(0);
    expect(easeOut(1)).toBe(1);
    expect(easeOut(0.5)).toBeGreaterThan(0.5);
    expect(easeOut(2)).toBe(1);
    expect(easeOut(-1)).toBe(0);
  });
  it('shows S$0 for a bad bill', () => {
    expect(billAt(30, Number.NaN)).toBe(0);
    expect(billAt(30, -4)).toBe(0);
  });
});
