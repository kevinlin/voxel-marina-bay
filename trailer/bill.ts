// The S10 damage bill: the number's text and its count-up (docs/specs/design_marketing-trailer.md, "Sessions and shots").
//
// `formatBill` replicates `formatBill` in src/ui/hud.ts. That file imports './styles.css' (and the game's belt and
// material tables), which node cannot load, so the edit cannot import it; tests/trailer/score-bill.test.ts checks the two
// against the same cases, using the real one.

/** Frames (at 60 Hz) the number takes to count up, then holds: 1.2 s. */
export const BILL_COUNT_FRAMES = 72;

const group = (n: number): string => Math.round(n).toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** `S$1,234,000`. Whole dollars; negative, NaN and Infinity show as S$0. */
export function formatBill(n: number): string {
  return 'S$' + group(Number.isFinite(n) && n > 0 ? n : 0);
}

/** Cubic ease-out, clamped to 0..1. */
export function easeOut(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return 1 - (1 - x) ** 3;
}

/** The number on screen `frame` frames after S10 starts: 0 on the first, `bill` from `BILL_COUNT_FRAMES` on. */
export function billAt(frame: number, bill: number): number {
  const total = Number.isFinite(bill) && bill > 0 ? bill : 0;
  return Math.round(total * easeOut(frame / BILL_COUNT_FRAMES));
}

// ---- the bill's parts ----------------------------------------------------------------------------------------------

/**
 * One part of the S10 bill: `stats().bill` on the last frame of one window. v2 adds three (session M's S9, N's N2, C's C4).
 * A part that could not be read has `missing` instead of a `value`, and a preview may leave it out.
 */
export interface BillPart {
  session: string;
  window: string;
  run?: string;
  runManifestSha256?: string;
  statsSha256?: string;
  /** Session frame the value was read on: the window's last saved frame. */
  sessionFrame?: number;
  value?: number;
  missing?: string;
}

const usable = (v: number | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** The bill card's number: the sum of the parts. A final edit (`allowMissing` false) refuses a part with no usable value. */
export function sumBill(parts: readonly BillPart[], allowMissing: boolean): { value: number; parts: BillPart[] } {
  let value = 0;
  for (const p of parts) {
    if (usable(p.value)) { value += p.value; continue; }
    if (!allowMissing) throw new Error(`bill part ${p.window} (session ${p.session}) has no usable bill${p.missing ? `: ${p.missing}` : ` (${String(p.value)})`}; only a preview may leave a part out`);
  }
  return { value, parts: [...parts] };
}
