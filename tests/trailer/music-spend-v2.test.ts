import { describe, expect, it } from 'vitest';
import { V2_TOTAL_MS } from '../../trailer/music-plan';
import {
  CAPS, V2_CAPS, checkSpend, parseLedger, postLine, preLine, worstCaseCredits, worstCaseUsd,
} from '../../trailer/music-spend';

const ts = '2026-12-06T06:00:00.000Z';
const pre = (variant: string, worst = 0.582) => preLine({ ts, purpose: `score ${variant}`, variant, worstCaseUsd: worst });
const post = (variant: string, o: Partial<Parameters<typeof postLine>[0]> = {}) => postLine({
  ts, variant, requestId: 'song-v2', outcome: 'ok', durationS: 97.02, creditsBefore: 5000, creditsAfter: 6300, usdPerCredit: 0.0002, requestedMs: V2_TOTAL_MS, ...o,
});
const ledger = (...lines: object[]) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n';

describe("the v2 row's caps: US$5 in total, at most 6 generations, v1's US$4 per call", () => {
  it('are US$5, 6 and US$4, and leave the v1 caps as they were', () => {
    expect(V2_CAPS).toEqual({ totalUsd: 5, perCallUsd: 4, maxGenerations: 6 });
    expect(CAPS).toEqual({ totalUsd: 12, perCallUsd: 4, maxGenerations: 6 });
  });

  it("price a 97 s generation on Starter at US$0.58 worst case, so all six would fit the US$5", () => {
    expect(worstCaseCredits(97_000)).toBe(2910); // 900 * 97/60 = 1455, doubled
    expect(worstCaseUsd(97_000, 'starter')).toBeCloseTo(0.582, 10);
    expect(6 * worstCaseUsd(97_000, 'starter')).toBeLessThan(V2_CAPS.totalUsd);
  });

  it('let the first call through', () => {
    expect(checkSpend([], 0.582, V2_CAPS)).toEqual({ ok: true, used: 0, unresolved: 0 });
  });

  it('refuse when used + unresolved + worst case would pass US$5, where the v1 US$12 would have allowed it', () => {
    // used = 23 000 credits * 0.0002 = US$4.60; 4.60 + 0.582 > 5
    const calls = parseLedger(ledger(pre('A'), post('A', { creditsBefore: 0, creditsAfter: 23_000 })));
    const verdict = checkSpend(calls, 0.582, V2_CAPS);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toMatch(/US\$5 allocation/);
    expect(checkSpend(calls, 0.582, CAPS).ok).toBe(true);
  });

  it('count an unresolved call at its worst case towards the US$5', () => {
    const calls = parseLedger(ledger(pre('A', 4.6)));
    const verdict = checkSpend(calls, 0.5, V2_CAPS);
    expect(verdict.ok).toBe(false);
    expect(verdict.unresolved).toBeCloseTo(4.6, 10);
    if (!verdict.ok) expect(verdict.reason).toMatch(/no recorded outcome.*report/i);
  });

  it('refuse a call whose own worst case is over US$4', () => {
    expect(checkSpend([], 4.01, V2_CAPS).ok).toBe(false);
    expect(checkSpend([], 4, V2_CAPS).ok).toBe(true);
  });

  it('allow at most 6 generations', () => {
    const six = parseLedger(ledger(...['A', 'B', 'C', 'A', 'B', 'C'].flatMap((v) => [pre(v), post(v)])));
    const verdict = checkSpend(six, 0.582, V2_CAPS);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toMatch(/6/);
    expect(checkSpend(six.slice(0, 5), 0.582, V2_CAPS).ok).toBe(true);
  });
});

describe('what a finished 97 s call counts for', () => {
  it('floors a successful call at the nominal 97 s rate (1455 credits = US$0.291) when the counter has not caught up', () => {
    const line = post('A', { creditsBefore: 5000, creditsAfter: 5000 });
    expect(line.usedUsd).toBeCloseTo(0.291, 10);
  });

  it("counts at the 80 s rate when no length is given, which is why the v2 call passes its own", () => {
    const line = postLine({ ts, variant: 'A', requestId: 'x', outcome: 'ok', durationS: 97, creditsBefore: 5000, creditsAfter: 5000, usdPerCredit: 0.0002 });
    expect(line.usedUsd).toBeCloseTo(0.24, 10);
  });
});
