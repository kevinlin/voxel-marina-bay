import { describe, expect, it } from 'vitest';
import {
  CAPS, CREDITS_PER_MINUTE, SAFETY_FACTOR, checkSpend, musicApiAllowed, parseEnvKey, parseLedger, postLine, preLine,
  usdPerCredit, usedUsd, worstCaseCredits, worstCaseUsd,
} from '../../trailer/music-spend';

describe('worst-case price of a generation', () => {
  it('converts the plan price to dollars per credit: Starter is US$6 for 30 000 credits', () => {
    expect(usdPerCredit('starter')).toBeCloseTo(0.0002, 10);
    expect(usdPerCredit('creator')).toBeCloseTo(22 / 121_000, 10);
    expect(usdPerCredit('unheard-of')).toBeUndefined();
  });

  it('takes the pricing page\'s ~900 credits a minute with a safety factor of 2', () => {
    expect(CREDITS_PER_MINUTE).toBe(900);
    expect(SAFETY_FACTOR).toBe(2);
    expect(worstCaseCredits(80_000)).toBe(2400); // 900 * 80/60 = 1200, doubled
    expect(worstCaseUsd(80_000, 'starter')).toBeCloseTo(0.48, 10);
  });

  it('refuses to price a plan it does not know', () => {
    expect(() => worstCaseUsd(80_000, 'unheard-of')).toThrow(/unheard-of/);
  });

  it('knows which plans have the Music API (Exhibit A: Free has none)', () => {
    expect(musicApiAllowed('free')).toBe(false);
    expect(musicApiAllowed('starter')).toBe(true);
    expect(musicApiAllowed('pro')).toBe(true);
    expect(musicApiAllowed('mystery')).toBe(false);
  });
});

const ts = '2026-12-05T14:00:00.000Z';
const pre = (variant: string, worst = 0.48) => preLine({ ts, purpose: `score ${variant}`, variant, worstCaseUsd: worst });
const post = (variant: string, o: Partial<Parameters<typeof postLine>[0]> = {}) => postLine({
  ts, variant, requestId: 'song-1', outcome: 'ok', durationS: 80.04, creditsBefore: 1000, creditsAfter: 2200, usdPerCredit: 0.0002, ...o,
});
const ledger = (...lines: object[]) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n';

describe('the ledger lines', () => {
  it('writes the keys the handoff asks for before a call', () => {
    expect(pre('A')).toEqual({ ts, service: 'elevenlabs-music', purpose: 'score A', variant: 'A', worstCaseUsd: 0.48 });
  });

  it('writes the keys the handoff asks for after a call, and the dollars they cost', () => {
    expect(post('A')).toMatchObject({
      ts, variant: 'A', requestId: 'song-1', outcome: 'ok', durationS: 80.04, creditsBefore: 1000, creditsAfter: 2200,
    });
    expect(post('A').usedUsd).toBeCloseTo(0.24, 10);
  });

  it('counts a successful call at least at the plan\'s nominal rate, even when the credit count has not caught up', () => {
    // 80 s at 900 a minute is 1200 credits = US$0.24; the subscription endpoint can lag by a few seconds.
    expect(usedUsd({ outcome: 'ok', creditsBefore: 1000, creditsAfter: 1000, durationMs: 80_000, usdPerCredit: 0.0002 })).toBeCloseTo(0.24, 10);
  });

  it('counts a failed call at the credits it really used, usually none', () => {
    expect(usedUsd({ outcome: 'http_422', creditsBefore: 1000, creditsAfter: 1000, durationMs: 80_000, usdPerCredit: 0.0002 })).toBe(0);
    expect(usedUsd({ outcome: 'network_error', creditsBefore: 1000, creditsAfter: 1300, durationMs: 80_000, usdPerCredit: 0.0002 })).toBeCloseTo(0.06, 10);
  });

  it('has no measured spend when a credit count is missing, so the caller must fall back to the worst case', () => {
    expect(usedUsd({ outcome: 'ok', creditsBefore: 1000, creditsAfter: null, durationMs: 80_000, usdPerCredit: 0.0002 })).toBeNull();
  });
});

describe('reading the ledger', () => {
  it('pairs each call line with its outcome', () => {
    const calls = parseLedger(ledger(pre('A'), post('A'), pre('B')));
    expect(calls).toHaveLength(2);
    expect(calls[0].post?.outcome).toBe('ok');
    expect(calls[1].post).toBeUndefined();
  });

  it('is empty for no file', () => {
    expect(parseLedger('')).toEqual([]);
  });

  it('refuses an outcome line with no call before it', () => {
    expect(() => parseLedger(ledger(post('A')))).toThrow(/outcome.*no call/i);
  });

  it('refuses a line it cannot read', () => {
    expect(() => parseLedger('not json\n')).toThrow(/line 1/);
  });
});

describe('the spend guard', () => {
  it('lets the first call through', () => {
    expect(checkSpend([], 0.48)).toEqual({ ok: true, used: 0, unresolved: 0 });
  });

  it('adds what is used to what is unresolved and the new worst case', () => {
    const calls = parseLedger(ledger(pre('A'), post('A')));
    const verdict = checkSpend(calls, 0.48);
    expect(verdict.ok).toBe(true);
    expect(verdict).toMatchObject({ used: expect.closeTo(0.24, 10) });
  });

  it('refuses when used + unresolved + worst case would pass the US$12 allocation', () => {
    const calls = parseLedger(ledger(pre('A', 3.5), post('A', { creditsBefore: 0, creditsAfter: 50_000 }), pre('B', 3.5), post('B', { creditsBefore: 0, creditsAfter: 50_000 })));
    // used = 2 * 50 000 * 0.0002 = US$20 > 12
    const verdict = checkSpend(calls, 0.48);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toMatch(/12/);
    expect(CAPS.totalUsd).toBe(12);
  });

  it('refuses a call whose own worst case is over US$4', () => {
    const verdict = checkSpend([], 4.01);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toMatch(/4/);
    expect(checkSpend([], 4).ok).toBe(true);
  });

  it('refuses any new call while an earlier one has no outcome, and says to stop and report', () => {
    const calls = parseLedger(ledger(pre('A')));
    const verdict = checkSpend(calls, 0.48);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toMatch(/no recorded outcome.*report/i);
  });

  it('reports an unresolved call at its worst case', () => {
    const calls = parseLedger(ledger(pre('A', 11.9)));
    const verdict = checkSpend(calls, 0.01);
    expect(verdict.ok).toBe(false);
    expect(verdict.unresolved).toBeCloseTo(11.9, 10);
  });

  it('allows at most 6 generations', () => {
    const six = parseLedger(ledger(...['A', 'B', 'C', 'A', 'B', 'C'].flatMap((v) => [pre(v), post(v)])));
    const verdict = checkSpend(six, 0.48);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toMatch(/6/);
    expect(CAPS.maxGenerations).toBe(6);
    expect(checkSpend(six.slice(0, 5), 0.48).ok).toBe(true);
  });
});

describe('reading the one key out of .env.local', () => {
  const file = [
    '# comment',
    'OPENAI_API_KEY=sk-other',
    'ELEVENLABS_API_KEY_OLD=nope',
    'ELEVENLABS_API_KEY="el-abc123"  ',
    'FAL_KEY=fal-other',
  ].join('\n');

  it('returns that variable and nothing else', () => {
    expect(parseEnvKey(file, 'ELEVENLABS_API_KEY')).toBe('el-abc123');
  });

  it('handles export, single quotes, spaces around = and a bare value', () => {
    expect(parseEnvKey("export ELEVENLABS_API_KEY='k1'", 'ELEVENLABS_API_KEY')).toBe('k1');
    expect(parseEnvKey('ELEVENLABS_API_KEY = k2', 'ELEVENLABS_API_KEY')).toBe('k2');
    expect(parseEnvKey('ELEVENLABS_API_KEY=k3\r\nOTHER=1\r\n', 'ELEVENLABS_API_KEY')).toBe('k3');
  });

  it('is undefined when the line is missing or empty, and never echoes another variable', () => {
    expect(parseEnvKey('OPENAI_API_KEY=sk-other', 'ELEVENLABS_API_KEY')).toBeUndefined();
    expect(parseEnvKey('ELEVENLABS_API_KEY=', 'ELEVENLABS_API_KEY')).toBeUndefined();
  });
});
