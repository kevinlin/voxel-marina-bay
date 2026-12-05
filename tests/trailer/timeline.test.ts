import { describe, expect, it } from 'vitest';
import {
  HANDLE,
  WARMUP,
  captureFrameOf,
  clipFps,
  cutFrames,
  cutRange,
  isSaved,
  savedCount,
  savedOffsets,
  scheduleActions,
  sessionFrameOf,
  sessionLength,
  strideOf,
  toRelative,
  toSession,
  validateTimeline,
  windowAt,
  windowFrames,
  windowRange,
  type Timed,
} from '../../trailer/timeline';

const w = (id: string, start: number, cut: number, actions: { at: number; do: string }[] = []) => ({ id, start, cut, actions });

describe('window frames and handles', () => {
  it('turns shot-table seconds into whole frames', () => {
    expect(cutFrames(5)).toBe(300);
    expect(cutFrames(2.2)).toBe(132);
    expect(cutFrames(1.5)).toBe(90);
    expect(cutFrames(2.5)).toBe(150);
    expect(cutFrames(12)).toBe(720);
  });

  it('adds 30 handle frames (0.5 s) at both ends', () => {
    expect(HANDLE).toBe(30);
    expect(windowFrames(300)).toBe(360);
    expect(windowFrames(132)).toBe(192);
  });

  it('puts the cut in the middle of the window', () => {
    const a = w('S5', 1000, 300);
    expect(windowRange(a)).toEqual({ first: 1000, end: 1360 });
    expect(cutRange(a)).toEqual({ first: 1030, end: 1330 });
    // 30 frames before the cut and 30 after it
    expect(cutRange(a).first - windowRange(a).first).toBe(30);
    expect(windowRange(a).end - cutRange(a).end).toBe(30);
  });
});

describe('preview stride', () => {
  it('saves every frame at full quality and every second frame in preview', () => {
    expect(strideOf(false)).toBe(1);
    expect(strideOf(true)).toBe(2);
    expect(clipFps(1)).toBe(60);
    expect(clipFps(2)).toBe(30);
  });

  it('lists the saved offsets of a window', () => {
    const a = w('S7a', 0, 132); // 192 frames
    expect(savedOffsets(a, 1)).toHaveLength(192);
    const half = savedOffsets(a, 2);
    expect(half).toHaveLength(96);
    expect(half.slice(0, 4)).toEqual([0, 2, 4, 6]);
    expect(half[half.length - 1]).toBe(190);
    expect(savedCount(a, 2)).toBe(96);
    expect(savedCount(a, 1)).toBe(192);
  });

  it('always saves the first frame of a window and of its cut, in preview too', () => {
    const a = w('S1', 77, 240);
    expect(isSaved(a, 0, 2)).toBe(true);
    expect(isSaved(a, HANDLE, 2)).toBe(true);
    expect(isSaved(a, 1, 2)).toBe(false);
    expect(isSaved(a, 3, 2)).toBe(false);
  });

  it('never saves a frame outside the window', () => {
    const a = w('S1', 0, 240);
    expect(isSaved(a, -2, 2)).toBe(false);
    expect(isSaved(a, windowFrames(240), 2)).toBe(false);
  });

  it('keeps the preview in real time: saved frames at 30 fps last as long as the window at 60 Hz', () => {
    for (const cut of [90, 132, 150, 180, 240, 300, 480, 720]) {
      const a = w('x', 0, cut);
      expect(savedCount(a, 2) / clipFps(2)).toBeCloseTo(windowFrames(cut) / 60, 9);
    }
  });
});

describe('session, capture and window frame numbers', () => {
  const a = w('S6a', 500, 300);

  it('converts between a session frame and a window-relative frame', () => {
    expect(toRelative(a, 500)).toBe(0);
    expect(toRelative(a, 530)).toBe(30);
    expect(toRelative(a, 490)).toBe(-10);
    expect(toSession(a, 30)).toBe(530);
    expect(toSession(a, toRelative(a, 777))).toBe(777);
  });

  it('counts the 60 warm-up frames in the hook frame number: capture frame = session frame + 60', () => {
    expect(WARMUP).toBe(60);
    expect(captureFrameOf(0)).toBe(60);
    expect(captureFrameOf(500)).toBe(560);
    expect(sessionFrameOf(560)).toBe(500);
    expect(sessionFrameOf(10)).toBe(-50); // a warm-up frame is before the session's frame 0
  });

  it('maps a logged sound to its window-relative frame', () => {
    // hook frame 590 is session frame 530 (60 warm-up frames came first): the window's frame at offset 30, the first of its cut
    expect(toRelative(a, sessionFrameOf(590))).toBe(30);
  });

  it('finds the window a frame is in', () => {
    const ws = [w('A', 0, 90), w('B', 200, 90)];
    expect(windowAt(ws, 0)?.id).toBe('A');
    expect(windowAt(ws, 149)?.id).toBe('A');
    expect(windowAt(ws, 150)).toBeUndefined();
    expect(windowAt(ws, 200)?.id).toBe('B');
    expect(windowAt(ws, 349)?.id).toBe('B');
    expect(windowAt(ws, 350)).toBeUndefined();
  });

  it('ends the session at the last window', () => {
    expect(sessionLength([w('A', 0, 90), w('B', 200, 90)])).toBe(350);
    expect(sessionLength([])).toBe(0);
  });
});

describe('validateTimeline', () => {
  it('accepts windows that follow each other with or without gaps', () => {
    expect(validateTimeline([w('A', 0, 90), w('B', 150, 90), w('C', 400, 90)])).toEqual([]);
  });

  it('flags overlapping windows (a frame cannot be saved through two cameras)', () => {
    const problems = validateTimeline([w('A', 0, 90), w('B', 149, 90)]);
    expect(problems.join()).toMatch(/B.*overlaps A/);
  });

  it('flags windows out of order, negative starts and duplicate ids', () => {
    expect(validateTimeline([w('A', 300, 90), w('B', 0, 90)]).join()).toMatch(/order/);
    expect(validateTimeline([w('A', -1, 90)]).join()).toMatch(/negative/);
    expect(validateTimeline([w('A', 0, 90), w('A', 500, 90)]).join()).toMatch(/duplicate/);
  });

  it('flags an odd cut length, which would put the preview stride off the handle boundary', () => {
    expect(validateTimeline([w('A', 0, 91)]).join()).toMatch(/even/);
  });

  it('flags an action that would fire inside another window\'s saved frames (its setup would show in that shot)', () => {
    // B's lead action at -40 lands at frame 120, inside A (0..149)
    const problems = validateTimeline([w('A', 0, 90), w('B', 160, 90, [{ at: -40, do: 'x' }])]);
    expect(problems.join()).toMatch(/B has an action at frame 120 inside A/);
    // inside its own window is fine, and so is the gap between windows
    expect(validateTimeline([w('A', 0, 90), w('B', 160, 90, [{ at: -5, do: 'x' }, { at: 20, do: 'y' }])])).toEqual([]);
  });

  it('flags an action before session frame 0', () => {
    expect(validateTimeline([w('A', 10, 90, [{ at: -11, do: 'x' }])]).join()).toMatch(/before session frame 0/);
    expect(validateTimeline([w('A', 10, 90, [{ at: -10, do: 'x' }])])).toEqual([]);
  });
});

describe('scheduleActions', () => {
  it('turns window-relative offsets into session frames, before-window offsets included, in firing order', () => {
    const ws: Timed<string>[] = [
      w('S7b', 1000, 132, [{ at: 6, do: 'throw' }, { at: 100, do: 'G' }]),
      w('S7a', 700, 132, [{ at: -40, do: 'select' }, { at: 20, do: 'fire' }]),
    ];
    const sched = scheduleActions(ws);
    expect(sched.map((s) => [s.frame, s.window, s.action])).toEqual([
      [660, 'S7a', 'select'],
      [720, 'S7a', 'fire'],
      [1006, 'S7b', 'throw'],
      [1100, 'S7b', 'G'],
    ]);
  });

  it('keeps declaration order for actions on the same frame', () => {
    const sched = scheduleActions([w('A', 100, 90, [{ at: 5, do: 'select' }, { at: 5, do: 'use' }, { at: 5, do: 'detonate' }])]);
    expect(sched.map((s) => s.action)).toEqual(['select', 'use', 'detonate']);
  });
});
