// Timeline maths for the trailer capture (docs/specs/design_marketing-trailer.md, "Sessions and shots" and "Capture").
//
// Frame numbers, all counted at the 60 Hz sim:
//   session frame   0 is the first stepFrame() after the 60 warm-up frames; a window starts at a session frame.
//   capture frame   what the game's sound log calls `frame`: stepFrame() calls since capture(), warm-up included,
//                   so capture frame = session frame + WARMUP.
//   window frame    offset from the window's first saved frame (its `start`); negative means before the window.
// Pure functions: no game imports, no I/O.

export const FPS = 60;
/** 0.5 s of extra frames at both ends of a window, so a cut can move to the beat. */
export const HANDLE = 30;
/** Frames stepped (and not saved) after capture() before session frame 0. */
export const WARMUP = 60;
/** Preview saves every second frame: 30 fps clips of the same real time. */
export const PREVIEW_STRIDE = 2;

/** The part of a window the timeline needs. `cut` is the cut duration in frames, handles excluded. */
export interface WindowTiming {
  id: string;
  /** Session frame of the window's first saved frame. */
  start: number;
  cut: number;
}

export interface Timed<A> extends WindowTiming {
  /** Offsets from the window's first saved frame; negative = in the unsaved frames before it. */
  actions: { at: number; do: A }[];
}

export interface ScheduledAction<A> {
  /** Session frame the action fires on, before that frame's stepFrame(). */
  frame: number;
  window: string;
  action: A;
}

export const cutFrames = (seconds: number): number => Math.round(seconds * FPS);
export const windowFrames = (cut: number): number => cut + 2 * HANDLE;
export const strideOf = (preview: boolean): number => (preview ? PREVIEW_STRIDE : 1);
export const clipFps = (stride: number): number => FPS / stride;

/** Session frames the window's saved range covers: `first` .. `end - 1`. */
export const windowRange = (w: WindowTiming): { first: number; end: number } => ({ first: w.start, end: w.start + windowFrames(w.cut) });
/** Session frames of the cut itself (handles excluded). */
export const cutRange = (w: WindowTiming): { first: number; end: number } => ({ first: w.start + HANDLE, end: w.start + HANDLE + w.cut });

/** Window-relative offsets that are saved: 0, stride, 2 x stride, ... */
export function savedOffsets(w: WindowTiming, stride: number): number[] {
  const out: number[] = [];
  for (let rel = 0; rel < windowFrames(w.cut); rel += stride) out.push(rel);
  return out;
}
export const savedCount = (w: WindowTiming, stride: number): number => Math.ceil(windowFrames(w.cut) / stride);
export const isSaved = (w: WindowTiming, rel: number, stride: number): boolean => rel >= 0 && rel < windowFrames(w.cut) && rel % stride === 0;

export const toRelative = (w: WindowTiming, sessionFrame: number): number => sessionFrame - w.start;
export const toSession = (w: WindowTiming, rel: number): number => w.start + rel;
export const captureFrameOf = (sessionFrame: number): number => sessionFrame + WARMUP;
export const sessionFrameOf = (captureFrame: number): number => captureFrame - WARMUP;

export function windowAt<W extends WindowTiming>(windows: readonly W[], sessionFrame: number): W | undefined {
  return windows.find((w) => sessionFrame >= w.start && sessionFrame < windowRange(w).end);
}

/** First session frame after the last window. */
export const sessionLength = (windows: readonly WindowTiming[]): number => windows.reduce((end, w) => Math.max(end, windowRange(w).end), 0);

/**
 * Problems with a session's windows, as readable sentences (empty when fine). Windows must be in order and must not
 * overlap: a frame is rendered once, through one camera. Cut lengths are even so that the preview stride lands on the
 * cut's first frame.
 */
export function validateTimeline(windows: readonly Timed<unknown>[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  let prev: Timed<unknown> | undefined;
  for (const w of windows) {
    if (seen.has(w.id)) problems.push(`duplicate window id ${w.id}`);
    seen.add(w.id);
    if (w.start < 0) problems.push(`${w.id} has a negative start (${w.start})`);
    if (w.cut % PREVIEW_STRIDE !== 0) problems.push(`${w.id} has an odd cut length (${w.cut} frames); it must be even`);
    if (prev) {
      if (w.start < prev.start) problems.push(`${w.id} is out of order: it starts at ${w.start}, before ${prev.id} at ${prev.start}`);
      else if (w.start < windowRange(prev).end) problems.push(`${w.id} overlaps ${prev.id}: it starts at ${w.start}, ${prev.id} runs to ${windowRange(prev).end - 1}`);
    }
    for (const a of w.actions) {
      if (w.start + a.at < 0) problems.push(`${w.id} has an action before session frame 0 (at ${a.at}, start ${w.start})`);
    }
    prev = w;
  }
  // Setup (tool selection, hidden charges, launches) belongs in unsaved frames or the owner's own window: fired inside
  // another window it would show through that window's camera.
  for (const w of windows) {
    for (const a of w.actions) {
      const frame = w.start + a.at;
      const inside = windowAt(windows, frame);
      if (inside && inside.id !== w.id) problems.push(`${w.id} has an action at frame ${frame} inside ${inside.id}'s saved frames (${windowRange(inside).first}..${windowRange(inside).end - 1})`);
    }
  }
  return problems;
}

/** Every window's actions as session frames, in firing order (stable: same-frame actions keep their declaration order). */
export function scheduleActions<A>(windows: readonly Timed<A>[]): ScheduledAction<A>[] {
  const out: (ScheduledAction<A> & { order: number })[] = [];
  let order = 0;
  for (const w of windows) for (const a of w.actions) out.push({ frame: w.start + a.at, window: w.id, action: a.do, order: order++ });
  out.sort((x, y) => x.frame - y.frame || x.order - y.order);
  return out.map(({ frame, window, action }) => ({ frame, window, action }));
}
