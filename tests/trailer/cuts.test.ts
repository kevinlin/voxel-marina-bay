import { describe, expect, it } from 'vitest';
import {
  FADE_FRAMES,
  S7F_FRAMES,
  SHOT_ORDER,
  SNAP_FRAMES,
  TOTAL_FRAMES,
  WIPE_FRAMES,
  cardTimings,
  checkS7fRange,
  defaultS7fRange,
  parseBeats,
  placeCuts,
  segmentsFor,
  wipeRanges,
  type CutSegment,
} from '../../trailer/cuts';
import { HANDLE, cutFrames, windowFrames } from '../../trailer/timeline';

/** Shot table, spec "Sessions and shots": cut length in seconds per window (S7f-n are the window's 1.5 s cut; the edit uses 1 s of each). */
const TABLE_SECONDS: Record<string, number> = {
  S1: 4, S2: 12, S3a: 2.5, S3b: 2.5, S3c: 2.5, S3d: 2.5, S4: 3, S5: 5, S6a: 5, S6b: 5,
  S7a: 2.2, S7b: 2.2, S7c: 2.2, S7d: 2.2, S7e: 2.2, 'S7f-1': 1.5, 'S7f-2': 1.5, 'S7f-3': 1.5, S8: 8, S9: 4,
};
const CUTS = Object.fromEntries(Object.entries(TABLE_SECONDS).map(([id, s]) => [id, cutFrames(s)]));
const S7F = { 'S7f-1': { first: 34, end: 94 }, 'S7f-2': { first: 40, end: 100 }, 'S7f-3': { first: 45, end: 105 } };
const segments = (): CutSegment[] => segmentsFor(CUTS, S7F);

/** Cut times of the shot table, in seconds: where each segment after the first starts. */
const TABLE_CUT_TIMES = [4, 16, 18.5, 21, 23.5, 26, 29, 34, 39, 44, 46.2, 48.4, 50.6, 52.8, 55, 56, 57, 58, 66, 70, 73];

const win = (id: string, cut: number, source = { first: HANDLE, end: HANDLE + cut }): CutSegment => ({
  id, kind: 'window', frames: source.end - source.first, source, windowFrames: windowFrames(cut),
});
const edit = (id: string, frames: number): CutSegment => ({ id, kind: 'editorial', frames });

describe('the segment list', () => {
  it('runs the shot table in order and adds up to 78 s', () => {
    const segs = segments();
    expect(segs.map((s) => s.id)).toEqual([...SHOT_ORDER]);
    expect(segs.reduce((n, s) => n + s.frames, 0)).toBe(TOTAL_FRAMES);
    expect(TOTAL_FRAMES).toBe(78 * 60);
  });

  it('puts the cuts at the shot table times without beats', () => {
    const { segments: placed, cuts, log } = placeCuts(segments(), {});
    expect(placed.slice(1).map((s) => s.outFirst / 60)).toEqual(TABLE_CUT_TIMES);
    expect(placed[0].outFirst).toBe(0);
    expect(placed[placed.length - 1].outEnd).toBe(TOTAL_FRAMES);
    expect(cuts.every((c) => c.shift === 0)).toBe(true);
    expect(log).toEqual([]);
  });

  it('uses 1 s of each S7f window and the whole cut of every other window', () => {
    const segs = segments();
    expect(segs.find((s) => s.id === 'S7f-1')!.frames).toBe(S7F_FRAMES);
    expect(segs.find((s) => s.id === 'S1')!.source).toEqual({ first: HANDLE, end: HANDLE + 240 });
    expect(segs.find((s) => s.id === 'S10')!.kind).toBe('editorial');
    expect(segs.find((s) => s.id === 'S11')!.frames).toBe(300);
  });

  it('refuses windows that do not add up to 78 s', () => {
    expect(() => segmentsFor({ ...CUTS, S5: CUTS.S5 + 2 }, S7F)).toThrow(/4682 frames, not 4680/);
  });

  it('rejects a window that the run did not capture', () => {
    const { S5: _gone, ...rest } = CUTS;
    expect(() => segmentsFor(rest, S7F)).toThrow(/S5/);
  });
});

describe('cut placement on the beat', () => {
  const trio = (): CutSegment[] => [win('A', 120), win('B', 120), win('C', 120)];
  const at = (frames: number) => frames / 60;

  it('moves a cut to the nearest beat within 6 frames, taking the frames from the handles', () => {
    // A runs 0..120, B 120..240, C 240..360; the first cut has a beat 4 frames late, the second 3 frames early
    const beats = { beats: [at(124), at(237)], hits: [] };
    const { segments: placed, cuts, log } = placeCuts(trio(), { beats });
    expect(cuts.map((c) => c.shift)).toEqual([4, -3]);
    expect(placed.map((s) => [s.outFirst, s.outEnd])).toEqual([[0, 124], [124, 237], [237, 360]]);
    // A plays 4 frames of its tail handle; B starts 4 frames into its cut and ends 3 frames earlier, so C opens 3 frames into its head handle
    expect(placed[0].source).toEqual({ first: 30, end: 154 });
    expect(placed[1].source).toEqual({ first: 34, end: 147 });
    expect(placed[2].source).toEqual({ first: 27, end: 150 });
    expect(placed.map((s) => s.outEnd - s.outFirst)).toEqual(placed.map((s) => s.source!.end - s.source!.first));
    expect(log).toEqual([]);
  });

  it('snaps at exactly 6 frames and leaves a cut 7 frames from the nearest beat where it is, and says so', () => {
    const exact = placeCuts(trio(), { beats: { beats: [at(126)], hits: [] } });
    expect(exact.cuts[0].shift).toBe(6);
    const far = placeCuts(trio(), { beats: { beats: [at(127), at(112)], hits: [] } });
    expect(far.cuts.map((c) => c.shift)).toEqual([0, 0]);
    expect(far.log).toHaveLength(2);
    expect(far.log[0]).toMatch(/A.*B/);
    expect(far.log[0]).toMatch(/no beat within 6 frames/);
  });

  it('picks the nearer of two beats, and a hit when they are equally near', () => {
    expect(placeCuts(trio(), { beats: { beats: [at(117), at(122)], hits: [] } }).cuts[0].shift).toBe(2);
    expect(placeCuts(trio(), { beats: { beats: [at(118), at(122)], hits: [] } }).cuts[0].shift).toBe(-2); // tie: the earlier
    expect(placeCuts(trio(), { beats: { beats: [at(118), at(122)], hits: [at(122)] } }).cuts[0].shift).toBe(2); // tie: the hit
  });

  it('leaves the first frame and the last frame of the film alone', () => {
    const { segments: placed } = placeCuts(trio(), { beats: { beats: [0.05, at(358)], hits: [] } });
    expect(placed[0].outFirst).toBe(0);
    expect(placed[2].outEnd).toBe(360);
  });

  it('keeps a cut that the handle cannot cover, and logs it', () => {
    const short = [win('A', 120), win('B', 120)];
    short[0] = { ...short[0], windowFrames: 120 + HANDLE + 2 }; // only 2 tail frames after A's cut
    const later = placeCuts(short, { beats: { beats: [at(124)], hits: [] } });
    expect(later.cuts[0].shift).toBe(0);
    expect(later.log[0]).toMatch(/A's tail handle has 2 frames/);

    const headShort = [win('A', 120), { ...win('B', 120, { first: 3, end: 123 }) }];
    const earlier = placeCuts(headShort, { beats: { beats: [at(116)], hits: [] } });
    expect(earlier.cuts[0].shift).toBe(0);
    expect(earlier.log[0]).toMatch(/B's head handle has 3 frames/);
  });

  it('never lets a cut run past the handle even for a bigger snap range', () => {
    const tight = [win('A', 120), win('B', 120)];
    const r = placeCuts(tight, { beats: { beats: [at(120 + HANDLE + 1)], hits: [] }, range: 100 });
    expect(r.cuts[0].shift).toBe(0);
  });

  it('lets an editorial segment give or take any number of frames', () => {
    const r = placeCuts([win('A', 120), edit('E', 120), edit('F', 120)], { beats: { beats: [at(124), at(236)], hits: [] } });
    expect(r.cuts.map((c) => c.shift)).toEqual([4, -4]);
    expect(r.segments[1].source).toBeUndefined();
  });

  it('keeps every cut on a multiple of the stride, so a 30 fps preview lands on whole clip frames', () => {
    const r = placeCuts(trio(), { stride: 2, beats: { beats: [at(123), at(237)], hits: [] } });
    for (const s of r.segments) {
      expect(s.outFirst % 2).toBe(0);
      expect(s.outEnd % 2).toBe(0);
      expect(s.source!.first % 2).toBe(0);
    }
    expect(Math.abs(r.cuts[0].shift)).toBeLessThanOrEqual(SNAP_FRAMES);
    expect(r.cuts[0].shift).not.toBe(0);
  });

  it('refuses a boundary that is not on the stride', () => {
    expect(() => placeCuts([win('A', 121), win('B', 120)], { stride: 2 })).toThrow(/stride/);
  });

  it('logs and keeps a cut that would leave a segment empty', () => {
    const r = placeCuts([edit('E', 4), edit('F', 4), edit('G', 20)], { beats: { beats: [at(1), at(2)], hits: [] }, range: 6 });
    expect(r.segments.every((s) => s.outEnd - s.outFirst >= 1)).toBe(true);
  });

  it('moves the real shot list and still adds up to 78 s', () => {
    const beats = { beats: TABLE_CUT_TIMES.map((t, i) => t + ((i % 5) - 2) / 60), hits: [] };
    const r = placeCuts(segments(), { beats });
    expect(r.segments[r.segments.length - 1].outEnd).toBe(TOTAL_FRAMES);
    expect(r.cuts.some((c) => c.shift !== 0)).toBe(true);
    for (const s of r.segments) if (s.source) expect(s.source.end - s.source.first).toBe(s.outEnd - s.outFirst);
  });
});

describe('beats.json', () => {
  it('reads the schema and sorts', () => {
    expect(parseBeats({ beats: [2, 1, 3.5], hits: [3.5] })).toEqual({ beats: [1, 2, 3.5], hits: [3.5] });
  });
  it('rejects anything else', () => {
    expect(() => parseBeats({ beats: 'x', hits: [] })).toThrow(/beats/);
    expect(() => parseBeats({ beats: [1, -1], hits: [] })).toThrow(/beats/);
    expect(() => parseBeats({ beats: [1], hits: [Number.NaN] })).toThrow(/hits/);
    expect(() => parseBeats({ beats: [1] })).toThrow(/hits/);
    expect(() => parseBeats(null)).toThrow();
  });
});

describe('the S4 to S9 wipe', () => {
  it('plays S4 tail handle on the before side and S9 first 30 played frames on the after side', () => {
    const { before, after } = wipeRanges(CUTS.S4, { first: HANDLE, end: HANDLE + CUTS.S9 });
    expect(WIPE_FRAMES).toBe(30);
    expect(before).toEqual({ first: HANDLE + 180, end: HANDLE + 180 + 30 }); // S4: window 240 frames, the last 30
    expect(before.end).toBe(windowFrames(180));
    expect(after).toEqual({ first: 30, end: 60 });
  });

  it('follows a beat shift of S9 and still takes S4 whole tail handle', () => {
    const shifted = wipeRanges(CUTS.S4, { first: HANDLE + 4, end: HANDLE + 4 + 240 });
    expect(shifted.after).toEqual({ first: 34, end: 64 });
    expect(shifted.before).toEqual({ first: 210, end: 240 });
    const early = wipeRanges(CUTS.S4, { first: HANDLE - 5, end: HANDLE - 5 + 240 });
    expect(early.after).toEqual({ first: 25, end: 55 });
  });
});

describe('S7f source ranges', () => {
  const cut = cutFrames(1.5);
  it('centres 60 frames on the first blast hit', () => {
    expect(defaultS7fRange({ cut, hit: 64, stride: 1 })).toEqual({ first: 34, end: 94 });
  });
  it('clamps inside the window cut', () => {
    expect(defaultS7fRange({ cut, hit: 40, stride: 1 })).toEqual({ first: HANDLE, end: HANDLE + 60 });
    expect(defaultS7fRange({ cut, hit: 119, stride: 1 })).toEqual({ first: HANDLE + cut - 60, end: HANDLE + cut });
  });
  it('centres on the cut when no hit is listed', () => {
    expect(defaultS7fRange({ cut, stride: 1 })).toEqual({ first: 45, end: 105 });
  });
  it('lands on a whole clip frame in a preview', () => {
    const r = defaultS7fRange({ cut, hit: 63, stride: 2 });
    expect(r.first % 2).toBe(0);
    expect(r.end - r.first).toBe(60);
    expect(r.first).toBeGreaterThanOrEqual(HANDLE);
    expect(r.end).toBeLessThanOrEqual(HANDLE + cut);
  });
  it('accepts an override that is 60 frames inside the window and rejects others', () => {
    expect(() => checkS7fRange('S7f-1', { first: 0, end: 60 }, windowFrames(cut), 1)).not.toThrow();
    expect(() => checkS7fRange('S7f-1', { first: 10, end: 80 }, windowFrames(cut), 1)).toThrow(/60 frames/);
    expect(() => checkS7fRange('S7f-1', { first: 100, end: 160 }, windowFrames(cut), 1)).toThrow(/inside/);
    expect(() => checkS7fRange('S7f-1', { first: 33, end: 93 }, windowFrames(cut), 2)).toThrow(/stride/);
  });
});

describe('cards', () => {
  const placedAt = (beats?: { beats: number[]; hits: number[] }) => placeCuts(segments(), beats ? { beats } : {}).segments;

  it('uses the shot table copy and times', () => {
    const cards = cardTimings(placedAt());
    expect(cards.map((c) => [c.text, c.from / 60, c.to / 60])).toEqual([
      ['Marina Bay, Singapore', 1, 3.6],
      ['Fly anywhere.', 5, 9],
      ['Everything breaks.', 27.5, 29],
      ['Max mayhem.', 44, 46.5],
    ]);
  });

  it('ends "Everything breaks." on the S4 cut and starts "Max mayhem." on the S7a cut, wherever the beats put them', () => {
    const base = TABLE_CUT_TIMES;
    const beats = { beats: base.map((t) => t + 0.05), hits: [] }; // every cut 3 frames late
    const placed = placedAt(beats);
    const cards = cardTimings(placed);
    const s4 = placed.find((s) => s.id === 'S4')!, s7a = placed.find((s) => s.id === 'S7a')!;
    expect(s4.outEnd).toBe(29 * 60 + 3);
    expect(cards[2].to).toBe(s4.outEnd);
    expect(cards[3].from).toBe(s7a.outFirst);
    expect(cards[0]).toMatchObject({ from: 60, to: 216 }); // fixed
    expect(FADE_FRAMES).toBe(12);
  });
});
