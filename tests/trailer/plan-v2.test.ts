import { describe, expect, it } from 'vitest';
import { formatBill, sumBill, type BillPart } from '../../trailer/bill';
import { V1_CUT, V2_CUT, V2_ORDER, V2_TOTAL_FRAMES, TOTAL_FRAMES } from '../../trailer/cuts';
import { planEdit } from '../../trailer/plan';
import { NEW_RUN, V1_RUN, both, v1Windows } from './windows';

describe('planning the v2 cut', () => {
  it("builds a 95 s preview from v1's run alone, with a slate for each of the six new windows", () => {
    const p = planEdit({ windows: v1Windows(1), stride: 2, cutList: V2_CUT, allowMissing: true });
    expect(p.totalOutFrames).toBe(V2_TOTAL_FRAMES / 2);
    expect(p.segments.map((s) => s.id)).toEqual([...V2_ORDER]);
    const slates = p.segments.filter((s) => s.kind === 'slate');
    expect(slates.map((s) => [s.id, s.outEnd - s.outFirst])).toEqual([['N1', 360], ['C1', 600], ['N2', 600], ['C2', 360], ['C3', 480], ['C4', 240]]);
    for (const s of slates) expect(s.window).toBeUndefined();
    expect(p.s7f).toEqual({}); // v2 uses no S7f
  });

  it('refuses a missing window unless it is a preview that allows a slate', () => {
    expect(() => planEdit({ windows: v1Windows(1), stride: 2, cutList: V2_CUT })).toThrow(/N1/);
    expect(() => planEdit({ windows: v1Windows(1), stride: 2, cutList: V2_CUT, allowMissing: false })).toThrow(/N1/);
  });

  it('puts every reused window in its design range, inside the window, on the stride', () => {
    const p = planEdit({ windows: v1Windows(1), stride: 2, cutList: V2_CUT, allowMissing: true });
    const src = (id: string) => p.segments.find((s) => s.id === id)!.source;
    expect(src('S1')).toEqual({ first: 30, end: 270 });
    expect(src('S2')).toEqual({ first: 30, end: 750 });
    expect(src('S4')).toEqual({ first: 30, end: 210 });
    expect(src('S5')).toEqual({ first: 44, end: 314 });
    expect(src('S6a')).toEqual({ first: 60, end: 300 });
    expect(src('S6b')).toEqual({ first: 90, end: 270 });
    expect(src('S8')).toEqual({ first: 90, end: 450 });
    expect(src('S7a')).toEqual({ first: 60, end: 132 });
    expect(src('S7d')).toEqual({ first: 56, end: 134 });
    expect(src('S9')).toEqual({ first: 30, end: 270 });
    for (const s of p.segments.filter((x) => x.window)) {
      expect(s.source!.first, s.id).toBeGreaterThanOrEqual(0);
      expect(s.source!.end, s.id).toBeLessThanOrEqual(s.window!.windowFrames);
      expect(s.source!.first % 2, s.id).toBe(0);
    }
  });

  it('keeps every range inside its window when beats move all the cuts', () => {
    const nominal = [0];
    for (const s of planEdit({ windows: v1Windows(1), stride: 2, cutList: V2_CUT, allowMissing: true }).segments) nominal.push(s.outEnd);
    for (const shift of [-6, 6]) {
      const beats = { beats: nominal.slice(1, -1).map((f) => (f + shift) / 60), hits: [] };
      const p = planEdit({ windows: v1Windows(1), stride: 2, cutList: V2_CUT, allowMissing: true, beats });
      expect(p.cuts.some((c) => c.shift === shift)).toBe(true);
      for (const s of p.segments.filter((x) => x.window)) {
        expect(s.source!.first, `${s.id} ${shift}`).toBeGreaterThanOrEqual(0);
        expect(s.source!.end, `${s.id} ${shift}`).toBeLessThanOrEqual(s.window!.windowFrames);
      }
    }
  });

  it("still plans v1's 78 s cut, from the v1 run's windows alone", () => {
    for (const list of [undefined, V1_CUT]) {
      const p = planEdit({ windows: v1Windows(2), stride: 2, cutList: list });
      expect(p.totalOutFrames).toBe(TOTAL_FRAMES / 2);
      expect(p.segments).toHaveLength(22);
      expect(Object.keys(p.s7f)).toEqual(['S7f-1', 'S7f-2', 'S7f-3']);
    }
  });
});

describe('a clip is read at its own stride', () => {
  it('turns window frames into clip frames per window: a full-quality clip next to a preview clip', () => {
    const p = planEdit({ windows: both(1, 2), stride: 2, cutList: V2_CUT });
    const s5 = p.segments.find((s) => s.id === 'S5')!; // full quality: clip frame = window frame
    expect(s5.clipFrames).toEqual({ first: 44, end: 314 });
    const n1 = p.segments.find((s) => s.id === 'N1')!; // preview: half
    expect(n1.source).toEqual({ first: 30, end: 390 });
    expect(n1.clipFrames).toEqual({ first: 15, end: 195 });
    expect(p.segments.find((s) => s.id === 'S9')!.wipe!.before.clipFrames).toEqual({ first: 210, end: 240 }); // S4's tail, from its full-quality clip
    expect(p.segments.find((s) => s.id === 'S10')!.freeze).toMatchObject({ frame: 269, clipFrame: 269 });
  });

  it('refuses a clip coarser than the output', () => {
    expect(() => planEdit({ windows: v1Windows(2), stride: 1 })).toThrow(/stride/);
  });
});

describe('the bill', () => {
  it('adds the three sessions and records each part with its run, stats file and last frame', () => {
    const p = planEdit({ windows: both(1, 2), stride: 2, cutList: V2_CUT });
    expect(p.bill.value).toBe(6_520_503_460 + 1_000_000 + 250_000);
    expect(p.bill.text).toBe(formatBill(6_521_753_460));
    expect(p.bill.text).toBe('S$6,521,753,460');
    expect(p.billParts).toEqual([
      { session: 'M', window: 'S9', run: V1_RUN.run, runManifestSha256: 'manifest-v1', statsSha256: `stats-${V1_RUN.run}-S9`, sessionFrame: 1000 + 300 - 1, value: 6_520_503_460 },
      { session: 'N', window: 'N2', run: NEW_RUN.run, runManifestSha256: 'manifest-nc', statsSha256: `stats-${NEW_RUN.run}-N2`, sessionFrame: 1000 + 660 - 1, value: 1_000_000 },
      { session: 'C', window: 'C4', run: NEW_RUN.run, runManifestSha256: 'manifest-nc', statsSha256: `stats-${NEW_RUN.run}-C4`, sessionFrame: 1000 + 300 - 1, value: 250_000 },
    ]);
  });

  it('refuses a missing or unusable part in a final, and leaves it out of a preview with the gap recorded', () => {
    const noBill = both(1, 2);
    noBill.get('N2')!.bill = undefined;
    expect(() => planEdit({ windows: noBill, stride: 2, cutList: V2_CUT })).toThrow(/N2.*bill/);
    const p = planEdit({ windows: noBill, stride: 2, cutList: V2_CUT, allowMissing: true });
    expect(p.bill.value).toBe(6_520_503_460 + 250_000);
    expect(p.billParts.map((x) => [x.window, x.value ?? null, x.missing !== undefined])).toEqual([['S9', 6_520_503_460, false], ['N2', null, true], ['C4', 250_000, false]]);
    // slates for N2 and C4 leave two parts out
    const alone = planEdit({ windows: v1Windows(1), stride: 2, cutList: V2_CUT, allowMissing: true });
    expect(alone.bill.value).toBe(6_520_503_460);
    expect(alone.billParts.filter((x) => x.missing).map((x) => x.window)).toEqual(['N2', 'C4']);
  });

  it('refuses a v1 bill that is not a number, as before', () => {
    const w = v1Windows(2);
    w.get('S9')!.bill = Number.NaN;
    expect(() => planEdit({ windows: w, stride: 2 })).toThrow(/bill/);
  });
});

describe('sumBill', () => {
  const part = (window: string, value?: number): BillPart => ({ session: 'M', window, ...(value === undefined ? { missing: 'no stats' } : { value }) });
  it('adds the parts that have a value', () => {
    expect(sumBill([part('S9', 5), part('N2', 7), part('C4', 11)], false).value).toBe(23);
  });
  it('refuses a missing part unless told it may', () => {
    expect(() => sumBill([part('S9', 5), part('N2')], false)).toThrow(/N2/);
    expect(sumBill([part('S9', 5), part('N2')], true).value).toBe(5);
  });
  it('counts a negative or non-finite value as missing, as the HUD would show it as S$0', () => {
    expect(() => sumBill([part('S9', 5), part('N2', Number.NaN)], false)).toThrow(/N2/);
    expect(() => sumBill([part('S9', -1)], false)).toThrow(/S9/);
  });
});

describe('captions in the plan', () => {
  it('place "NS Square" and "Central Boulevard" 1 s into their shots for 2.5 s, whatever the beats do', () => {
    const beats = { beats: [16 + 4 / 60, 22 + 4 / 60], hits: [] };
    const p = planEdit({ windows: both(1, 2), stride: 2, cutList: V2_CUT, beats });
    const n1 = p.segments.find((s) => s.id === 'N1')!, c1 = p.segments.find((s) => s.id === 'C1')!;
    const ns = p.cards.find((c) => c.id === 'ns-square')!, cb = p.cards.find((c) => c.id === 'central-boulevard')!;
    expect(n1.outFirst).toBe(16 * 60 + 4);
    expect(ns).toMatchObject({ text: 'NS Square', style: 'caption', from: n1.outFirst + 60, to: n1.outFirst + 210 });
    expect(cb).toMatchObject({ text: 'Central Boulevard', style: 'caption', from: c1.outFirst + 60, to: c1.outFirst + 210 });
    expect(ns.to).toBeLessThanOrEqual(n1.outEnd);
    expect(cb.to).toBeLessThanOrEqual(c1.outEnd);
  });

  it("has v1's other cards at their v1 places, and none of v1's S7a card", () => {
    const p = planEdit({ windows: both(1, 2), stride: 2, cutList: V2_CUT });
    const byId = Object.fromEntries(p.cards.map((c) => [c.id, c]));
    expect(byId['marina-bay']).toMatchObject({ from: 60, to: 216 });
    expect(byId['fly-anywhere']).toMatchObject({ from: 300, to: 540 });
    const s4 = p.segments.find((s) => s.id === 'S4')!, c2 = p.segments.find((s) => s.id === 'C2')!;
    expect(byId['everything-breaks']).toMatchObject({ from: s4.outEnd - 150, to: s4.outEnd });
    expect(byId['max-mayhem']).toMatchObject({ from: c2.outFirst, to: c2.outFirst + 240 });
    expect(p.cards.map((c) => c.id)).toEqual(['marina-bay', 'fly-anywhere', 'ns-square', 'central-boulevard', 'everything-breaks', 'max-mayhem']);
  });
});

describe("a cut list's snap settings reach the plan", () => {
  // beats 9 frames after every whole and half second, as score A has them, and a hit 21 frames before 52.5 s
  const beats = { beats: Array.from({ length: 190 }, (_, k) => 0.15 + 0.5 * k), hits: [52.15] };

  it("moves v2's cuts up to 15 frames to a beat and 24 to a hit, with every range still inside its window", () => {
    const p = planEdit({ windows: both(1, 2), stride: 2, cutList: V2_CUT, beats });
    expect(p.totalOutFrames).toBe(V2_TOTAL_FRAMES / 2);
    expect(p.cuts).toHaveLength(17);
    expect(p.cuts.every((c) => c.on !== null)).toBe(true);
    expect(p.cuts.some((c) => Math.abs(c.shift) > 6)).toBe(true); // beyond v1's window
    expect(p.cuts.find((c) => c.after === 'N2')).toMatchObject({ on: 'hit', shift: -20 });
    for (const c of p.cuts) expect(Math.abs(c.shift), `${c.before}|${c.after}`).toBeLessThanOrEqual(c.on === 'hit' ? 24 : 15);
    for (const s of p.segments.filter((x) => x.window)) {
      expect(s.source!.first, s.id).toBeGreaterThanOrEqual(0);
      expect(s.source!.end, s.id).toBeLessThanOrEqual(s.window!.windowFrames);
      expect(s.source!.end - s.source!.first, s.id).toBe(s.outEnd - s.outFirst);
    }
    expect(p.log).toEqual([]);
  });

  it("keeps v1's cuts at ±6 frames with the same beats", () => {
    const p = planEdit({ windows: v1Windows(2), stride: 2, beats });
    for (const c of p.cuts) expect(Math.abs(c.shift), `${c.before}|${c.after}`).toBeLessThanOrEqual(6);
    expect(p.log.length).toBeGreaterThan(0); // the cuts 9 frames off a beat stay, as before
  });
});
