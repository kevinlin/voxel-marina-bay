import { describe, expect, it } from 'vitest';
import {
  CAPTION_FRAMES, CAPTION_OFFSET_FRAMES, SHOT_ORDER, TOTAL_FRAMES, V1_CUT, V2_CUT, V2_ORDER, V2_TOTAL_FRAMES,
  centredRange, placeCuts, segmentsFor, type CutSegment,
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
