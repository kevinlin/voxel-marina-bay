import { describe, expect, it } from 'vitest';
import {
  CAPTION_FRAMES, CAPTION_OFFSET_FRAMES, SHOT_ORDER, TOTAL_FRAMES, V1_CUT, V2_CUT, V2_ORDER, V2_SNAP, V2_TOTAL_FRAMES,
  centredRange, placeCuts, segmentsFor, type Beats, type CutSegment,
} from '../../trailer/cuts';
import { HANDLE, PREVIEW_STRIDE, cutFrames, windowFrames } from '../../trailer/timeline';

const sec = (s: number) => cutFrames(s);

/** Cut length in seconds of each window as the shot files make them: v1's table, plus the six new windows. */
const CAPTURED_SECONDS: Record<string, number> = {
  S1: 4, S2: 12, S3a: 2.5, S3b: 2.5, S3c: 2.5, S3d: 2.5, S4: 3, S5: 5, S6a: 5, S6b: 5,
  S7a: 2.2, S7b: 2.2, S7c: 2.2, S7d: 2.2, S7e: 2.2, 'S7f-1': 1.5, 'S7f-2': 1.5, 'S7f-3': 1.5, S8: 8, S9: 4,
  N1: 6, N2: 10, C1: 10, C2: 6, C3: 8, C4: 4,
};
const CUTS = Object.fromEntries(Object.entries(CAPTURED_SECONDS).map(([id, s]) => [id, cutFrames(s)]));

describe('the v2 cut list', () => {
  it('runs the design\'s order and adds up to 95 s', () => {
    expect(V2_ORDER).toEqual(['S1', 'S2', 'N1', 'C1', 'S4', 'S5', 'S6a', 'S6b', 'S8', 'N2', 'C2', 'S7a', 'S7d', 'C3', 'C4', 'S9', 'S10', 'S11']);
    expect(V2_TOTAL_FRAMES).toBe(95 * 60);
    const segs = segmentsFor(CUTS, undefined, V2_CUT);
    expect(segs.map((s) => s.id)).toEqual([...V2_ORDER]);
    expect(segs.reduce((n, s) => n + s.frames, 0)).toBe(V2_TOTAL_FRAMES);
  });

  it("has the design's length for every segment", () => {
    const seconds: Record<string, number> = {
      S1: 4, S2: 12, N1: 6, C1: 10, S4: 3, S5: 4.5, S6a: 4, S6b: 3, S8: 6, N2: 10, C2: 6, S7a: 1.2, S7d: 1.3, C3: 8, C4: 4, S9: 4, S10: 3, S11: 5,
    };
    for (const s of segmentsFor(CUTS, undefined, V2_CUT)) expect(s.frames, s.id).toBe(sec(seconds[s.id]));
  });

  it('puts the cuts at the design\'s times without beats', () => {
    const { segments } = placeCuts(segmentsFor(CUTS, undefined, V2_CUT), { stride: 2 });
    const start = (id: string) => segments.find((s) => s.id === id)!.outFirst / 60;
    expect([start('N1'), start('C1'), start('S4'), start('S5'), start('S8'), start('N2'), start('C2'), start('S7a'), start('S7d'), start('C3'), start('C4'), start('S9'), start('S10'), start('S11')])
      .toEqual([16, 22, 32, 35, 46.5, 52.5, 62.5, 68.5, 69.7, 71, 79, 83, 87, 90]);
  });

  it("keeps v1's 78 s cut as a cut-list choice, unchanged", () => {
    expect(V1_CUT.order).toEqual([...SHOT_ORDER]);
    expect(V1_CUT.total).toBe(TOTAL_FRAMES);
    const segs = segmentsFor(CUTS, { 'S7f-1': { first: 34, end: 94 }, 'S7f-2': { first: 40, end: 100 }, 'S7f-3': { first: 45, end: 105 } }, V1_CUT);
    expect(segs.reduce((n, s) => n + s.frames, 0)).toBe(78 * 60);
  });

  it('refuses a new window whose cut is not the length the list says (only reused windows may be played shorter)', () => {
    expect(() => segmentsFor({ ...CUTS, N1: cutFrames(5) }, undefined, V2_CUT)).toThrow(/N1.*300.*360/);
    expect(() => segmentsFor({ ...CUTS, S5: cutFrames(2) }, undefined, V2_CUT)).toThrow(/S5/); // a reused window cannot be played longer than its window
  });
});

describe('the range a reused window plays: middle-justified inside its cut', () => {
  it('plays the whole cut when the list wants all of it', () => {
    expect(centredRange(240, 240)).toEqual({ first: HANDLE, end: HANDLE + 240 });
  });

  it('centres a shorter range on the middle of the cut, leaving (cut - length) / 2 on each side (rounded down to an even frame)', () => {
    expect(centredRange(300, 240)).toEqual({ first: 60, end: 300 }); // S6a: 4 s of 5 s, 30 frames each side
    expect(centredRange(300, 270)).toEqual({ first: 44, end: 314 }); // S5: 15 each side, rounded down to 14 so a 30 fps preview lands on whole frames
    expect(centredRange(132, 78)).toEqual({ first: 56, end: 134 }); // S7d: 27 each side -> 26
  });

  it('spills equally into the handles when the list wants more than the cut, and never leaves the window', () => {
    expect(centredRange(132, 150)).toEqual({ first: 20, end: 170 });
    expect(centredRange(100, 160)).toEqual({ first: 0, end: 160 }); // the whole window
    expect(() => centredRange(100, 162)).toThrow(/window/);
  });

  it('always lands on even frames inside the window, whatever the lengths', () => {
    for (let cut = 40; cut <= 800; cut += 22) {
      for (let frames = 2; frames <= windowFrames(cut); frames += 18) {
        const r = centredRange(cut, frames);
        expect(r.end - r.first, `${cut}/${frames}`).toBe(frames);
        expect(r.first % PREVIEW_STRIDE, `${cut}/${frames}`).toBe(0);
        expect(r.first).toBeGreaterThanOrEqual(0);
        expect(r.end).toBeLessThanOrEqual(windowFrames(cut));
      }
    }
  });
});

describe('placing a shortened window against beats', () => {
  const win = (id: string, cut: number, source: { first: number; end: number }): CutSegment => ({
    id, kind: 'window', frames: source.end - source.first, source, windowFrames: windowFrames(cut),
  });

  it('can still move a cut to a beat using the frames the shortened range leaves in its window', () => {
    // A plays 270 of a 300-frame cut (44..314 of 360): its tail has 46 frames; B starts at the middle of its cut
    const segs = [win('A', 300, { first: 44, end: 314 }), win('B', 300, { first: 60, end: 300 })];
    const beats = { beats: [(270 + 20) / 60], hits: [] };
    const { segments, cuts } = placeCuts(segs, { beats, stride: 2, range: 20 });
    expect(cuts[0].shift).toBe(20);
    expect(segments[0].source).toEqual({ first: 44, end: 334 }); // plays 20 frames further into its tail
    expect(segments[1].source).toEqual({ first: 80, end: 300 });
    for (const s of segments) expect(s.source!.end).toBeLessThanOrEqual(360);
  });
});

describe('segments for a window the run does not have', () => {
  it('refuses it unless slates are allowed, and then makes a slate at the list\'s length', () => {
    const { N1: _n1, ...rest } = CUTS;
    void _n1;
    expect(() => segmentsFor(rest, undefined, V2_CUT)).toThrow(/N1/);
    const segs = segmentsFor(rest, undefined, V2_CUT, { slates: true });
    const n1 = segs.find((s) => s.id === 'N1')!;
    expect(n1).toMatchObject({ kind: 'slate', frames: sec(6) });
    expect(n1.source).toBeUndefined();
    expect(segs.reduce((n, s) => n + s.frames, 0)).toBe(V2_TOTAL_FRAMES);
  });
});

describe('caption constants', () => {
  it('start 1 s into the shot and last 2.5 s', () => {
    expect(CAPTION_OFFSET_FRAMES).toBe(60);
    expect(CAPTION_FRAMES).toBe(150);
  });
});

describe("v2's cut placement: a property of the cut list", () => {
  it('is ±15 frames to a plain beat, ±24 to a hit that wins, and falls back when the best target is out', () => {
    expect(V2_CUT.snap).toEqual({ range: 15, hitRange: 24, fallback: true });
    expect(V2_SNAP).toBe(V2_CUT.snap);
    expect(V2_CUT.snap.range * 2).toBe(30); // half a beat at 120 BPM (30 frames) either way: every cut can reach a beat
  });

  const win = (id: string, cut: number, source = { first: HANDLE, end: HANDLE + cut }): CutSegment => ({
    id, kind: 'window', frames: source.end - source.first, source, windowFrames: windowFrames(cut),
  });
  const trio = (): CutSegment[] => [win('A', 120), win('B', 120), win('C', 120)];
  const at = (frames: number) => frames / 60;
  const v2 = (beats: Beats, segs = trio(), stride = 1) => placeCuts(segs, { beats, stride, snap: V2_CUT.snap });

  it('moves a cut up to 15 frames to a plain beat, and not 16', () => {
    for (const d of [-15, -9, 9, 15]) expect(v2({ beats: [at(120 + d)], hits: [] }).cuts[0].shift, `${d}`).toBe(d);
    const out = v2({ beats: [at(120 + 16), at(120 - 16)], hits: [] });
    expect(out.cuts.map((c) => c.shift)).toEqual([0, 0]);
    expect(out.log.filter((l) => l.includes('cut A|B'))[0]).toMatch(/stays: no beat within 15 frames and no hit within 24 frames/);
    expect(v2({ beats: [at(120 + 15)], hits: [] }).cuts[0].on).toBe('beat');
  });

  it('takes the nearer of two beats, a hit on a tie, then the earlier', () => {
    expect(v2({ beats: [at(120 - 12), at(120 + 9)], hits: [] }).cuts[0].shift).toBe(9);
    expect(v2({ beats: [at(120 - 9), at(120 + 9)], hits: [] }).cuts[0].shift).toBe(-9);
    expect(v2({ beats: [at(120 - 9), at(120 + 9)], hits: [at(120 + 9)] }).cuts[0].shift).toBe(9);
  });

  it('prefers a hit within ±24 frames to a nearer plain beat, even when the hit is not on the beat grid', () => {
    const r = v2({ beats: [at(120 + 4)], hits: [at(120 - 22)] });
    expect(r.cuts[0]).toMatchObject({ shift: -22, on: 'hit' });
    expect(r.log.filter((l) => l.includes('cut A|B'))).toEqual([]);
    expect(v2({ beats: [at(120 + 4)], hits: [at(120 + 24)] }).cuts[0]).toMatchObject({ shift: 24, on: 'hit' }); // exactly 24
    expect(v2({ beats: [at(120 + 4)], hits: [at(120 + 25)] }).cuts[0]).toMatchObject({ shift: 4, on: 'beat' }); // 25 is out: the beat
    expect(v2({ beats: [], hits: [at(120 + 20)] }).cuts[0]).toMatchObject({ shift: 20, on: 'hit' }); // a hit alone is a target
    expect(v2({ beats: [at(120 + 20)], hits: [at(120 + 20)] }).cuts[0]).toMatchObject({ shift: 20, on: 'hit' }); // one that is also a beat
  });

  it('takes the nearest of two hits in range', () => {
    expect(v2({ beats: [], hits: [at(120 - 20), at(120 + 10)] }).cuts[0].shift).toBe(10);
    expect(v2({ beats: [], hits: [at(120 - 10), at(120 + 10)] }).cuts[0].shift).toBe(-10);
  });

  it("keeps v1's rule when v1's settings are asked for: a hit only breaks a tie, and is no target on its own", () => {
    const r = placeCuts(trio(), { beats: { beats: [at(124)], hits: [at(98)] }, snap: V1_CUT.snap });
    expect(r.cuts[0].shift).toBe(4);
    expect(placeCuts(trio(), { beats: { beats: [], hits: [at(124)] }, snap: V1_CUT.snap }).cuts[0].shift).toBe(0);
  });

  it('refuses a move that would leave its window, and takes the best legal target instead, saying why', () => {
    // A has 10 frames of tail handle after its cut: the hit 22 frames later is out, the plain beat 8 frames later fits
    const segs = [{ ...win('A', 120), windowFrames: 120 + HANDLE + 10 }, win('B', 120), win('C', 120)];
    const r = v2({ beats: [at(120 + 8)], hits: [at(120 + 22)] }, segs);
    expect(r.cuts[0]).toMatchObject({ shift: 8, on: 'beat' });
    expect(r.log.filter((l) => l.includes('cut A|B'))).toHaveLength(1);
    expect(r.log[0]).toMatch(/cut A\|B at 0:02\.000 \(frame 120\) takes the beat at 0:02\.133 \(\+8 frames\) instead: the hit at 0:02\.367 \(\+22 frames\) is out: A's tail handle has 10 frames, the hit 22 frames later needs 22$/);
    const a = r.segments[0];
    expect(a.source!.end).toBeLessThanOrEqual(segs[0].windowFrames!);
  });

  it('refuses an earlier move the incoming window has no head handle for, and falls back the same way', () => {
    const segs = [win('A', 120), win('B', 120, { first: 12, end: 132 }), win('C', 120)];
    const r = v2({ beats: [at(120 - 9)], hits: [at(120 - 20)] }, segs);
    expect(r.cuts[0].shift).toBe(-9);
    expect(r.log[0]).toMatch(/takes the beat at .* \(-9 frames\) instead: the hit at .* \(-20 frames\) is out: B's head handle has 12 frames, the hit 20 frames earlier needs 20/);
    expect(r.segments[1].source!.first).toBe(12 - 9);
  });

  it('leaves the cut where it is, with every refusal logged, when no target is legal', () => {
    const segs = [{ ...win('A', 120), windowFrames: 120 + HANDLE + 5 }, win('B', 120), win('C', 120)];
    const r = v2({ beats: [at(120 + 9)], hits: [at(120 + 22)] }, segs);
    expect(r.cuts[0]).toMatchObject({ shift: 0, on: null });
    expect(r.log.filter((l) => l.includes('cut A|B'))).toHaveLength(1);
    expect(r.log[0]).toMatch(/stays: the hit at .* \(\+22 frames\) is out: A's tail handle has 5 frames.*; the beat at .* \(\+9 frames\) is out: A's tail handle has 5 frames, the beat 9 frames later needs 9$/);
  });

  it('never leaves a segment empty, and falls back from a target that would', () => {
    // E is 4 frames long (120..124): the hit at 124 would empty it, the beat at 122 would not
    const r = v2({ beats: [at(122)], hits: [at(124)] }, [win('A', 120), { id: 'E', kind: 'editorial', frames: 4 }, win('C', 120)]);
    expect(r.cuts[0]).toMatchObject({ shift: 2, on: 'beat' });
    expect(r.log.filter((l) => l.includes('cut A|E'))[0]).toMatch(/takes the beat at .* \(\+2 frames\) instead: the hit at .* \(\+4 frames\) is out: moving it 4 frames would leave A or E empty/);
    expect(r.segments.every((s) => s.outEnd - s.outFirst >= 1)).toBe(true);
  });

  it('lands every cut on the stride, keeps the film 95 s, and every source range inside its window and as long as its place', () => {
    // score A: beats at 0.151 s + 0.5 k s, and its six section hits
    const beats: Beats = {
      beats: Array.from({ length: 195 }, (_, k) => 0.1509 + 0.49938 * k),
      hits: [31.8984, 35.0273, 52.152, 62.1482, 78.6518, 86.5814],
    };
    const segs = segmentsFor(CUTS, undefined, V2_CUT);
    const r = placeCuts(segs, { beats, stride: 2, snap: V2_CUT.snap });
    expect(r.segments[0].outFirst).toBe(0);
    expect(r.segments.at(-1)!.outEnd).toBe(V2_TOTAL_FRAMES);
    for (const s of r.segments) {
      expect(s.outFirst % 2, s.id).toBe(0);
      expect(s.outEnd % 2, s.id).toBe(0);
      expect(s.outEnd, s.id).toBeGreaterThan(s.outFirst);
      if (s.source) {
        expect(s.source.first, s.id).toBeGreaterThanOrEqual(0);
        expect(s.source.end - s.source.first, s.id).toBe(s.outEnd - s.outFirst);
        expect(s.source.end, s.id).toBeLessThanOrEqual(segs.find((x) => x.id === s.id)!.windowFrames!);
      }
    }
  });

  it("puts all 17 cuts on score A's beats, and five of the six section cuts on its hits (the sixth hit is 26 frames away at stride 2)", () => {
    const beats: Beats = {
      beats: Array.from({ length: 195 }, (_, k) => 0.1509 + 0.49938 * k),
      hits: [31.8984, 35.0273, 52.152, 62.1482, 78.6518, 86.5814],
    };
    const r = placeCuts(segmentsFor(CUTS, undefined, V2_CUT), { beats, stride: 2, snap: V2_CUT.snap });
    expect(r.cuts).toHaveLength(17);
    expect(r.cuts.every((c) => c.on !== null)).toBe(true);
    expect(r.log).toEqual([]);
    const cut = (after: string) => r.cuts.find((c) => c.after === after)!;
    expect([cut('S4'), cut('S5'), cut('N2'), cut('C2'), cut('C4')].map((c) => [c.on, c.shift])).toEqual([['hit', -6], ['hit', 2], ['hit', -20], ['hit', -22], ['hit', -20]]);
    // the hit at 86.58 s (frame 5194) is 26 frames before the 87 s cut (frame 5220): out of ±24, so that cut takes a plain beat
    expect(cut('S10')).toMatchObject({ on: 'beat', nominal: 5220 });
    expect(5220 - Math.round((86.5814 * 60) / 2) * 2).toBe(26);
    for (const c of r.cuts) if (c.on === 'beat') expect(Math.abs(c.shift), `${c.before}|${c.after}`).toBeLessThanOrEqual(15);
  });
});
