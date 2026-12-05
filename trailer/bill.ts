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
