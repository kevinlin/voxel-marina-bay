// What the score may cost, and the ledger that proves it (handoff T5: US$12 for the row, at most 6 generations, US$4 for any
// one call, a pre line before every paid call and an outcome line after it). Pure functions; trailer/music.ts does the I/O.
//
// Pricing, recorded in .handoff/evidence/T5/terms.md from https://elevenlabs.io/pricing: "Eleven Music uses about 900 per
// minute, and the exact cost varies by plan". Credits are bought as a plan, so a credit costs the plan's monthly price over
// its monthly credits. The worst case doubles the nominal credits, because the exact rate is only shown in the app.
import { TOTAL_MS } from './music-plan';

export const SERVICE = 'elevenlabs-music';
export interface Caps { totalUsd: number; perCallUsd: number; maxGenerations: number }
export const CAPS: Caps = { totalUsd: 12, perCallUsd: 4, maxGenerations: 6 };
/** Trailer v2's score row (handoff V6): US$5 in all and at most 6 generations; v1's per-call worst-case rule stays. */
export const V2_CAPS: Caps = { totalUsd: 5, perCallUsd: CAPS.perCallUsd, maxGenerations: 6 };
export const CREDITS_PER_MINUTE = 900;
export const SAFETY_FACTOR = 2;

/** Monthly list price and credits, from the pricing page's FAQ. */
const PLANS: Record<string, { usd: number; credits: number }> = {
  starter: { usd: 6, credits: 30_000 },
  creator: { usd: 22, credits: 121_000 },
  pro: { usd: 99, credits: 600_000 },
  scale: { usd: 299, credits: 1_800_000 },
  business: { usd: 990, credits: 6_000_000 },
};

/** Exhibit A of the music terms: "API Access" is No on Free and Yes from Starter up. Enterprise is priced by contract. */
export const musicApiAllowed = (tier: string): boolean => tier in PLANS || tier === 'enterprise';

export function usdPerCredit(tier: string): number | undefined {
  const plan = PLANS[tier];
  return plan && plan.usd / plan.credits;
}

const nominalCredits = (durationMs: number) => (durationMs / 60_000) * CREDITS_PER_MINUTE;
export const worstCaseCredits = (durationMs: number): number => Math.ceil(nominalCredits(durationMs) * SAFETY_FACTOR);

export function worstCaseUsd(durationMs: number, tier: string): number {
  const rate = usdPerCredit(tier);
  if (rate === undefined) throw new Error(`no price recorded for the "${tier}" plan, so no worst case can be set`);
  return worstCaseCredits(durationMs) * rate;
}

// ---- ledger lines --------------------------------------------------------------------------------------------------

export interface PreLine { ts: string; service: typeof SERVICE; purpose: string; variant: string; worstCaseUsd: number }
export interface PostLine {
  ts: string; variant: string; requestId: string | null; outcome: string; durationS: number | null;
  creditsBefore: number | null; creditsAfter: number | null;
  /** What this call counts as against the allocation; null when a credit count is missing (the pre line's worst case then applies). */
  usedUsd: number | null;
}

export const preLine = (o: Omit<PreLine, 'service'>): PreLine => ({ ts: o.ts, service: SERVICE, purpose: o.purpose, variant: o.variant, worstCaseUsd: o.worstCaseUsd });

interface Usage { outcome: string; creditsBefore: number | null; creditsAfter: number | null; durationMs: number; usdPerCredit: number }

/**
 * Dollars a finished call counts for. The credits it really used, except that a successful call counts at least the plan's
 * nominal rate: the subscription endpoint lags a generation by minutes, and the ledger must not undercount.
 */
export function usedUsd(u: Usage): number | null {
  if (u.creditsBefore === null || u.creditsAfter === null) return null;
  const measured = Math.max(0, u.creditsAfter - u.creditsBefore) * u.usdPerCredit;
  return u.outcome === 'ok' ? Math.max(measured, nominalCredits(u.durationMs) * u.usdPerCredit) : measured;
}

export function postLine(o: Omit<PostLine, 'usedUsd'> & { usdPerCredit: number; requestedMs?: number }): PostLine {
  const { usdPerCredit: rate, requestedMs = TOTAL_MS, ...line } = o;
  return { ...line, usedUsd: usedUsd({ outcome: o.outcome, creditsBefore: o.creditsBefore, creditsAfter: o.creditsAfter, durationMs: requestedMs, usdPerCredit: rate }) };
}

// ---- reading the ledger and the guard ------------------------------------------------------------------------------

export interface Call { pre: PreLine; post?: PostLine }

export function parseLedger(text: string): Call[] {
  const calls: Call[] = [];
  text.split('\n').forEach((raw, i) => {
    if (!raw.trim()) return;
    let line: PreLine | PostLine;
    try { line = JSON.parse(raw); } catch { throw new Error(`spend ledger line ${i + 1} is not JSON`); }
    if ('worstCaseUsd' in line) {
      calls.push({ pre: line });
    } else if ('outcome' in line) {
      const last = calls[calls.length - 1];
      if (!last || last.post) throw new Error(`spend ledger line ${i + 1} is an outcome with no call before it`);
      last.post = line;
    } else {
      throw new Error(`spend ledger line ${i + 1} is neither a call nor an outcome`);
    }
  });
  return calls;
}

export type SpendVerdict = { ok: true; used: number; unresolved: number } | { ok: false; reason: string; used: number; unresolved: number };

/** May one more call with this worst case go out? Refuses on any call with no outcome: that is a stop-and-report case. */
export function checkSpend(calls: readonly Call[], newWorstUsd: number, caps: Caps = CAPS): SpendVerdict {
  const used = calls.reduce((sum, c) => (c.post ? sum + (c.post.usedUsd ?? c.pre.worstCaseUsd) : sum), 0);
  const open = calls.filter((c) => !c.post);
  const unresolved = open.reduce((sum, c) => sum + c.pre.worstCaseUsd, 0);
  const refuse = (reason: string): SpendVerdict => ({ ok: false, reason, used, unresolved });

  if (open.length) {
    return refuse(`${open.length} earlier call(s) have no recorded outcome (${open.map((c) => c.pre.variant).join(', ')}) and count at their worst case, US$${unresolved.toFixed(2)}: stop spending and report`);
  }
  if (newWorstUsd > caps.perCallUsd) return refuse(`this call's worst case, US$${newWorstUsd.toFixed(2)}, is over the US$${caps.perCallUsd} limit for one call`);
  if (calls.length >= caps.maxGenerations) return refuse(`${calls.length} generations are already recorded; the row allows at most ${caps.maxGenerations}`);
  if (used + unresolved + newWorstUsd > caps.totalUsd) {
    return refuse(`used US$${used.toFixed(2)} + this call's worst case US$${newWorstUsd.toFixed(2)} would pass the US$${caps.totalUsd} allocation`);
  }
  return { ok: true, used, unresolved };
}

// ---- the one secret ------------------------------------------------------------------------------------------------

/** The value of one variable in a dotenv file, and nothing else from it. */
export function parseEnvKey(text: string, name: string): string | undefined {
  const match = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*(.*?)\\s*$`, 'm').exec(text);
  if (!match) return undefined;
  let value = match[1];
  const quoted = /^(["'])(.*)\1/.exec(value);
  value = quoted ? quoted[2] : value.split(/\s+#/)[0].trim();
  return value || undefined;
}
