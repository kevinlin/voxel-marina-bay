// The edit plan: which frames of which clips fill the 78 s, from what a capture run recorded. Pure; trailer/edit.ts reads
// the run into `WindowInfo`s and writes the plan out as edit.json.
import { formatBill } from './bill';
import {
  S7F_IDS, WIPE_FRAMES, cardTimings, checkS7fRange, defaultS7fRange, placeCuts, segmentsFor, wipeRanges,
  type Beats, type CardTiming, type PlacedCut, type PlacedSegment, type S7fId, type SourceRange,
} from './cuts';

/** What the edit needs to know about one captured window. */
export interface WindowInfo {
  id: string;
  session: string;
  /** Cut length in frames (handles excluded), from stats.json. */
  cutFrames: number;
  /** Window length in frames, handles included. */
  windowFrames: number;
  /** Session frame of the window's first saved frame. */
  start: number;
  /** Clip path, relative to the repository root. */
  clip: string;
  clipSha256: string;
  /** Frames in the clip file (`windowFrames / stride`). */
  clipFrames: number;
  /** Window frame of the first blast hit listed in stats.json's checks. */
  firstBlastRel?: number;
  /** `stats().bill` on the window's last frame. */
  bill?: number;
}

/** T3 sets these at the lock; `null` takes the default (60 frames centred on the first blast hit). */
export type S7fOverrides = Record<S7fId, SourceRange | null>;

/** The end card's backdrop is a real frame of S8, this far (of the way) through the part of S8's cut the film plays. */
export const END_BACKDROP_AT = 0.6;

/** The window frame of `source` that is `END_BACKDROP_AT` of the way through it, on the clip's stride. */
export function backdropFrame(source: SourceRange, stride: number): number {
  const steps = (source.end - source.first) / stride;
  return source.first + Math.min(Math.round(END_BACKDROP_AT * steps), steps - 1) * stride;
}

export interface PlannedSegment extends PlacedSegment {
  window?: WindowInfo;
  /** S11 only: the frame of the run's footage the end card dims and puts its words over. */
  background?: { window: WindowInfo; frame: number; clipFrame: number };
  /** The source range in clip frames (window frames / stride). */
  clipFrames?: SourceRange;
  wipe?: {
    before: { window: WindowInfo; source: SourceRange; clipFrames: SourceRange };
    after: SourceRange;
  };
  freeze?: { window: WindowInfo; frame: number; clipFrame: number };
}

export interface EditPlan {
  stride: number;
  /** Frames in the output at the output fps: 4680 at 60, 2340 at 30. */
  totalOutFrames: number;
  segments: PlannedSegment[];
  cuts: PlacedCut[];
  /** Cuts that could not move to a beat. */
  log: string[];
  cards: CardTiming[];
  s7f: Record<S7fId, { range: SourceRange; basis: string }>;
  bill: { value: number; text: string };
}

export interface PlanInput {
  windows: ReadonlyMap<string, WindowInfo>;
  stride: number;
  beats?: Beats;
  s7fOverrides?: S7fOverrides;
}

export function planEdit(input: PlanInput): EditPlan {
  const { windows, stride } = input;
  const win = (id: string): WindowInfo => {
    const w = windows.get(id);
    if (!w) throw new Error(`the capture run has no window ${id}`);
    return w;
  };

  const cuts: Record<string, number> = {};
  for (const [id, w] of windows) cuts[id] = w.cutFrames;

  const s7f = {} as EditPlan['s7f'];
  for (const id of S7F_IDS) {
    const w = win(id);
    const override = input.s7fOverrides?.[id] ?? null;
    if (override) {
      checkS7fRange(id, override, w.windowFrames, stride);
      s7f[id] = { range: { ...override }, basis: 'S7F_RANGES override' };
    } else {
      const range = defaultS7fRange({ cut: w.cutFrames, hit: w.firstBlastRel, stride });
      s7f[id] = { range, basis: w.firstBlastRel === undefined ? 'centre of the cut (no blast hit listed)' : `first blast hit at window frame ${w.firstBlastRel}` };
    }
  }

  const ranges = Object.fromEntries(S7F_IDS.map((id) => [id, s7f[id].range])) as Record<S7fId, SourceRange>;
  const placement = placeCuts(segmentsFor(cuts, ranges), { beats: input.beats, stride });

  const segments = placement.segments.map((seg): PlannedSegment => {
    if (seg.kind === 'editorial' || !seg.source) return { ...seg };
    const w = win(seg.id);
    if (seg.source.first < 0 || seg.source.end > w.windowFrames) throw new Error(`${seg.id}'s source ${seg.source.first}..${seg.source.end} is outside its window (0..${w.windowFrames})`);
    if (seg.source.first % stride || seg.source.end % stride) throw new Error(`${seg.id}'s source ${seg.source.first}..${seg.source.end} is not on the stride (${stride})`);
    const clipFrames = { first: seg.source.first / stride, end: seg.source.end / stride };
    if (clipFrames.end > w.clipFrames) throw new Error(`${seg.id}'s clip has ${w.clipFrames} frames; the cut needs up to ${clipFrames.end}`);
    return { ...seg, window: w, clipFrames };
  });

  const s9 = segments.find((s) => s.id === 'S9')!;
  const s4 = win('S4');
  const wipe = wipeRanges(s4.cutFrames, s9.source!);
  s9.wipe = {
    before: { window: s4, source: wipe.before, clipFrames: { first: wipe.before.first / stride, end: wipe.before.end / stride } },
    after: wipe.after,
  };
  if (wipe.before.end > s4.windowFrames) throw new Error(`S4's window has no ${WIPE_FRAMES} tail-handle frames for the wipe`);

  const s10 = segments.find((s) => s.id === 'S10')!;
  const last = s9.source!.end - 1;
  s10.freeze = { window: s9.window!, frame: last, clipFrame: s9.source!.end / stride - 1 };

  const s8 = segments.find((s) => s.id === 'S8')!;
  const s11 = segments.find((s) => s.id === 'S11')!;
  const frame = backdropFrame(s8.source!, stride);
  s11.background = { window: s8.window!, frame, clipFrame: frame / stride };

  const bill = win('S9').bill;
  if (typeof bill !== 'number' || !Number.isFinite(bill)) throw new Error("S9's stats.json has no usable bill (statsLastFrame.bill)");

  return {
    stride,
    totalOutFrames: placement.segments[placement.segments.length - 1].outEnd / stride,
    segments,
    cuts: placement.cuts,
    log: placement.log,
    cards: cardTimings(placement.segments),
    s7f,
    bill: { value: bill, text: formatBill(bill) },
  };
}
