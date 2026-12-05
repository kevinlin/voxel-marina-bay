// Cut maths for the trailer edit (docs/specs/design_marketing-trailer.md, "Sessions and shots" and "Edit").
//
// Everything here is counted in 60 Hz frames, the sim's rate: an output frame `f` is at f / 60 s whatever the output fps,
// and a window frame is the capture's `rel` (0 = the window's first saved frame, handles included). A 30 fps preview clip
// holds every second window frame (the `stride`), so a preview edit keeps every cut and source boundary on an even frame.
// Pure: no I/O.
import { FPS, HANDLE, windowFrames } from './timeline';

export const TOTAL_FRAMES = 78 * FPS;
/** A cut moves at most this many frames to reach a beat. */
export const SNAP_FRAMES = 6;
/** The S4 to S9 wipe: 0.5 s. */
export const WIPE_FRAMES = 30;
/** Each S7f cut: 1 s. */
export const S7F_FRAMES = 60;
/** Cards fade in and out over 12 frames (0.2 s at 60 fps). */
export const FADE_FRAMES = 12;
/** S10 (the bill) is 1:10 to 1:13, S11 (the end card) 1:13 to 1:18. */
export const S10_FRAMES = 3 * FPS;
export const S11_FRAMES = 5 * FPS;

/** A range of window frames, `end` exclusive. */
export interface SourceRange { first: number; end: number }

export const S7F_IDS = ['S7f-1', 'S7f-2', 'S7f-3'] as const;
export type S7fId = (typeof S7F_IDS)[number];

/** The film in order: the shot table's rows, with S7f as three cuts. */
export const SHOT_ORDER = [
  'S1', 'S2', 'S3a', 'S3b', 'S3c', 'S3d', 'S4', 'S5', 'S6a', 'S6b', 'S7a', 'S7b', 'S7c', 'S7d', 'S7e',
  'S7f-1', 'S7f-2', 'S7f-3', 'S8', 'S9', 'S10', 'S11',
] as const;
export type SegmentId = (typeof SHOT_ORDER)[number];

export interface CutSegment {
  id: string;
  kind: 'window' | 'editorial';
  /** Nominal length in frames, from the shot table. */
  frames: number;
  /** Windows only: the part of the window the cut nominally plays. */
  source?: SourceRange;
  /** Windows only: the window's length in frames, handles included. */
  windowFrames?: number;
}

/**
 * The film's segments in shot-table order. `cuts` has the cut length (frames, handles excluded) of every captured
 * window; `s7f` the 60-frame source range chosen inside each S7f window.
 */
export function segmentsFor(cuts: Readonly<Record<string, number>>, s7f: Readonly<Record<S7fId, SourceRange>>): CutSegment[] {
  const segs = SHOT_ORDER.map((id): CutSegment => {
    if (id === 'S10') return { id, kind: 'editorial', frames: S10_FRAMES };
    if (id === 'S11') return { id, kind: 'editorial', frames: S11_FRAMES };
    const cut = cuts[id];
    if (!Number.isFinite(cut)) throw new Error(`no cut length for window ${id}: the capture run does not have it`);
    if ((S7F_IDS as readonly string[]).includes(id)) {
      const range = s7f[id as S7fId];
      return { id, kind: 'window', frames: S7F_FRAMES, source: { ...range }, windowFrames: windowFrames(cut) };
    }
    return { id, kind: 'window', frames: cut, source: { first: HANDLE, end: HANDLE + cut }, windowFrames: windowFrames(cut) };
  });
  const total = segs.reduce((n, s) => n + s.frames, 0);
  if (total !== TOTAL_FRAMES) throw new Error(`the captured windows add up to ${total} frames, not ${TOTAL_FRAMES} (78 s): the run does not match the shot table`);
  return segs;
}

// ---- beats -------------------------------------------------------------------------------------------------------

/** `beats.json`: seconds into the film. `hits` are the big hits; a cut equally near two beats takes the hit. */
export interface Beats { beats: number[]; hits: number[] }

export function parseBeats(json: unknown): Beats {
  const o = json as { beats?: unknown; hits?: unknown } | null;
  if (!o || typeof o !== 'object') throw new Error('beats.json must be an object: { "beats": [seconds], "hits": [seconds] }');
  const list = (key: 'beats' | 'hits'): number[] => {
    const v = o[key];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'number' || !Number.isFinite(x) || x < 0)) {
      throw new Error(`beats.json: "${key}" must be an array of seconds, each 0 or more`);
    }
    return [...(v as number[])].sort((a, b) => a - b);
  };
  return { beats: list('beats'), hits: list('hits') };
}

// ---- cut placement -----------------------------------------------------------------------------------------------

export interface PlacedSegment {
  id: string;
  kind: 'window' | 'editorial';
  /** Output frames the segment fills: `outFirst` .. `outEnd - 1`. */
  outFirst: number;
  outEnd: number;
  /** Windows only: the window frames played, `outEnd - outFirst` of them. */
  source?: SourceRange;
  /** Frames the cut at the start and at the end moved by (0 for the film's first and last edge). */
  shiftIn: number;
  shiftOut: number;
}

export interface PlacedCut {
  /** The boundary between segment `index - 1` and `index`. */
  index: number;
  before: string;
  after: string;
  nominal: number;
  at: number;
  shift: number;
}

export interface Placement { segments: PlacedSegment[]; cuts: PlacedCut[]; log: string[] }

export interface PlaceOptions {
  beats?: Beats;
  /** Window frames per clip frame: 2 for a preview, 1 otherwise. Every cut and source boundary lands on a multiple. */
  stride?: number;
  /** Frames a cut may move. */
  range?: number;
}

const stamp = (frames: number): string => {
  const s = frames / FPS;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, '0')}`;
};

/**
 * Places the cuts. Without beats they sit at the shot table's times. With beats each one moves to the nearest beat within
 * `range` frames (a tie goes to a hit, then to the earlier one), taking the frames from a neighbour's handle: a later cut
 * plays the outgoing window's tail handle, an earlier one the incoming window's head handle, and the other window gives up
 * the same number of frames, so the content stays where the shot table has it. A cut the handle cannot cover, that has no
 * beat in range, or that would leave a segment empty stays where it is and is logged. The film's first frame and its end do
 * not move.
 */
export function placeCuts(segs: readonly CutSegment[], opts: PlaceOptions = {}): Placement {
  const stride = opts.stride ?? 1;
  const range = opts.range ?? SNAP_FRAMES;
  const n = segs.length;
  const nominal: number[] = [0];
  for (const s of segs) nominal.push(nominal[nominal.length - 1] + s.frames);
  nominal.forEach((b, i) => {
    if (b % stride !== 0) throw new Error(`the boundary before ${segs[i]?.id ?? 'the end'} is at frame ${b}, which is not on the stride (${stride})`);
  });

  const at = [...nominal];
  const log: string[] = [];
  const head = (s: CutSegment) => (s.source ? s.source.first : Infinity);
  const tail = (s: CutSegment) => (s.source ? (s.windowFrames ?? Infinity) - s.source.end : Infinity);

  if (opts.beats) {
    const toFrame = (sec: number) => Math.round((sec * FPS) / stride) * stride;
    const hitFrames = new Set(opts.beats.hits.map(toFrame));
    const beatFrames = [...new Set(opts.beats.beats.map(toFrame))].sort((a, b) => a - b);
    for (let i = 1; i < n; i++) {
      const b = nominal[i];
      const name = `cut ${segs[i - 1].id}|${segs[i].id} at ${stamp(b)} (frame ${b})`;
      let best: number | undefined;
      for (const c of beatFrames) {
        const d = Math.abs(c - b);
        if (d > range) continue;
        if (best === undefined) { best = c; continue; }
        const bd = Math.abs(best - b);
        if (d < bd || (d === bd && hitFrames.has(c) && !hitFrames.has(best))) best = c;
      }
      if (best === undefined) {
        log.push(`${name} stays: no beat within ${range} frames`);
        continue;
      }
      const s = best - b;
      if (s === 0) continue;
      if (s > 0 && tail(segs[i - 1]) < s) {
        log.push(`${name} stays: ${segs[i - 1].id}'s tail handle has ${tail(segs[i - 1])} frames, the beat ${s} frames later needs ${s}`);
        continue;
      }
      if (s < 0 && head(segs[i]) < -s) {
        log.push(`${name} stays: ${segs[i].id}'s head handle has ${head(segs[i])} frames, the beat ${-s} frames earlier needs ${-s}`);
        continue;
      }
      if (best - at[i - 1] < stride || nominal[i + 1] - best < stride) {
        log.push(`${name} stays: moving it ${s} frames would leave ${segs[i - 1].id} or ${segs[i].id} empty`);
        continue;
      }
      at[i] = best;
    }
  }

  const segments = segs.map((s, i): PlacedSegment => {
    const shiftIn = at[i] - nominal[i], shiftOut = at[i + 1] - nominal[i + 1];
    return {
      id: s.id, kind: s.kind, outFirst: at[i], outEnd: at[i + 1], shiftIn, shiftOut,
      source: s.source ? { first: s.source.first + shiftIn, end: s.source.end + shiftOut } : undefined,
    };
  });
  const cuts = segs.slice(1).map((s, k): PlacedCut => ({
    index: k + 1, before: segs[k].id, after: s.id, nominal: nominal[k + 1], at: at[k + 1], shift: at[k + 1] - nominal[k + 1],
  }));
  return { segments, cuts, log };
}

// ---- the wipe ----------------------------------------------------------------------------------------------------

/**
 * S9 opens with a left-to-right wipe: the before side plays S4's 30 tail-handle frames (which carry S4's camera path on),
 * the after side S9's first 30 played frames. `s4Cut` is S4's cut length in frames; `s9` is S9's placed source range.
 */
export function wipeRanges(s4Cut: number, s9: SourceRange): { before: SourceRange; after: SourceRange } {
  return {
    before: { first: HANDLE + s4Cut, end: HANDLE + s4Cut + WIPE_FRAMES },
    after: { first: s9.first, end: s9.first + WIPE_FRAMES },
  };
}

// ---- S7f ---------------------------------------------------------------------------------------------------------

/**
 * The default source range of an S7f window: 60 frames centred on its first blast hit (window frames), clamped inside the
 * window's cut, on the stride. Without a hit, centred on the cut.
 */
export function defaultS7fRange(o: { cut: number; hit?: number; stride: number }): SourceRange {
  const lo = Math.ceil(HANDLE / o.stride) * o.stride;
  const hi = Math.floor((HANDLE + o.cut - S7F_FRAMES) / o.stride) * o.stride;
  const centred = o.hit === undefined ? HANDLE + Math.floor((o.cut - S7F_FRAMES) / 2) : o.hit - S7F_FRAMES / 2;
  const first = Math.min(hi, Math.max(lo, Math.round(centred / o.stride) * o.stride));
  return { first, end: first + S7F_FRAMES };
}

/** Throws unless `range` is 60 frames, inside a window of `windowLength` frames and on the stride. */
export function checkS7fRange(id: string, range: SourceRange, windowLength: number, stride: number): void {
  if (range.end - range.first !== S7F_FRAMES) throw new Error(`${id}'s source range must be ${S7F_FRAMES} frames, not ${range.end - range.first}`);
  if (range.first < 0 || range.end > windowLength) throw new Error(`${id}'s source range ${range.first}..${range.end} must lie inside the window (0..${windowLength})`);
  if (range.first % stride !== 0) throw new Error(`${id}'s source range starts at ${range.first}, which is not on the stride (${stride})`);
}

// ---- cards -------------------------------------------------------------------------------------------------------

export interface CardTiming {
  id: string;
  text: string;
  /** Output frames the card is up for: `from` .. `to - 1`, fades included. */
  from: number;
  to: number;
}

const sec = (s: number): number => Math.round(s * FPS);

/**
 * The shot table's on-screen text. "Everything breaks." ends on the cut out of S4 and "Max mayhem." starts on the cut into
 * S7a (they sit on those cuts in the table); the other two are at their table times.
 */
export function cardTimings(placed: readonly PlacedSegment[]): CardTiming[] {
  const seg = (id: string): PlacedSegment => {
    const s = placed.find((x) => x.id === id);
    if (!s) throw new Error(`no segment ${id}`);
    return s;
  };
  return [
    { id: 'marina-bay', text: 'Marina Bay, Singapore', from: sec(1), to: sec(3.6) },
    { id: 'fly-anywhere', text: 'Fly anywhere.', from: sec(5), to: sec(9) },
    { id: 'everything-breaks', text: 'Everything breaks.', from: sec(27.5), to: seg('S4').outEnd },
    { id: 'max-mayhem', text: 'Max mayhem.', from: seg('S7a').outFirst, to: sec(46.5) },
  ];
}
