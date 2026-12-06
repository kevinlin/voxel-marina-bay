// Cut maths for the trailer edit (docs/specs/design_marketing-trailer.md, "Sessions and shots" and "Edit").
//
// Everything here is counted in 60 Hz frames, the sim's rate: an output frame `f` is at f / 60 s whatever the output fps,
// and a window frame is the capture's `rel` (0 = the window's first saved frame, handles included). A 30 fps preview clip
// holds every second window frame (the `stride`), so a preview edit keeps every cut and source boundary on an even frame.
// Pure: no I/O.
import { FPS, HANDLE, PREVIEW_STRIDE, windowFrames } from './timeline';

export const TOTAL_FRAMES = 78 * FPS;
/** The v2 trailer: 95 s. */
export const V2_TOTAL_FRAMES = 95 * FPS;
/** A cut moves at most this many frames to reach a beat (v1's snap window; see `SnapSettings`). */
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

/** v2's film in order (docs/specs/design_trailer-v2.md, "Shot list"). */
export const V2_ORDER = [
  'S1', 'S2', 'N1', 'C1', 'S4', 'S5', 'S6a', 'S6b', 'S8', 'N2', 'C2', 'S7a', 'S7d', 'C3', 'C4', 'S9', 'S10', 'S11',
] as const;

export interface CutSegment {
  id: string;
  /** 'slate': a preview's stand-in for a window the runs do not have yet. It has no source. */
  kind: 'window' | 'editorial' | 'slate';
  /** Nominal length in frames, from the shot table. */
  frames: number;
  /** Windows only: the part of the window the cut nominally plays. */
  source?: SourceRange;
  /** Windows only: the window's length in frames, handles included. */
  windowFrames?: number;
}

/**
 * How a cut list places its cuts against the score's beats (`placeCuts`). Placement belongs to the cut list because it follows
 * from where the list puts its cuts: v2's sit on whole and half seconds, which a score at 120 BPM can leave up to 15 frames
 * (half a beat) from the nearest beat, so its window is that wide; v1's window stays at 6.
 */
export interface SnapSettings {
  /** Frames a cut may move to reach a plain beat. */
  range: number;
  /**
   * Frames a cut may move to reach a hit, which it prefers to any plain beat. 0: a hit only wins a tie between two equally
   * near beats (v1). More: every hit within this distance is a target in its own right, whether or not it is also a beat.
   */
  hitRange: number;
  /**
   * When the preferred target cannot be reached without a source range leaving its window (or a segment going empty): true
   * tries the next best target (v2), false leaves the cut where it is (v1).
   */
  fallback: boolean;
}

/** v1: ±6 frames, hits break ties, a cut that cannot reach its nearest beat stays. */
export const V1_SNAP: SnapSettings = { range: SNAP_FRAMES, hitRange: 0, fallback: false };
/** v2: ±15 frames (half a beat at 120 BPM, so every cut can reach a beat), a hit within ±24 frames beats a nearer plain beat. */
export const V2_SNAP: SnapSettings = { range: 15, hitRange: 24, fallback: true };

/**
 * Which segments make a film and how long each plays. A window with no `frames` plays its whole cut, as v1 does. One with
 * `frames` that differs from its cut is either a window of this film (`reused: false`: its length must be what the list
 * says, the shot file makes it so) or a reused v1 window (`reused: true`) played for part of its cut, see `centredRange`.
 */
export interface CutList {
  name: 'v1' | 'v2';
  order: readonly string[];
  total: number;
  frames: Readonly<Record<string, number>>;
  reused: ReadonlySet<string>;
  /** The windows whose `stats().bill` add up to the bill card, as `[session, window]`. */
  billParts: readonly BillPartSpec[];
  /** How its cuts move to the beat. */
  snap: SnapSettings;
  cards(placed: readonly PlacedSegment[]): CardTiming[];
}

export interface BillPartSpec { session: 'D' | 'M' | 'N' | 'C'; window: string }

const sec = (s: number): number => Math.round(s * FPS);

export const V1_CUT: CutList = {
  name: 'v1',
  order: SHOT_ORDER,
  total: TOTAL_FRAMES,
  frames: {},
  reused: new Set(),
  billParts: [{ session: 'M', window: 'S9' }],
  snap: V1_SNAP,
  cards: (placed) => cardTimings(placed),
};

export const V2_CUT: CutList = {
  name: 'v2',
  order: V2_ORDER,
  total: V2_TOTAL_FRAMES,
  frames: {
    S1: sec(4), S2: sec(12), N1: sec(6), C1: sec(10), S4: sec(3), S5: sec(4.5), S6a: sec(4), S6b: sec(3), S8: sec(6), N2: sec(10),
    C2: sec(6), S7a: sec(1.2), S7d: sec(1.3), C3: sec(8), C4: sec(4), S9: sec(4), S10: S10_FRAMES, S11: S11_FRAMES,
  },
  // v1's windows: S4, S5, S6a, S6b, S7a, S7d and S8 play the middle of their v1 cut. S1, S2 and S9 play it whole.
  reused: new Set(['S1', 'S2', 'S4', 'S5', 'S6a', 'S6b', 'S7a', 'S7d', 'S8', 'S9']),
  billParts: [{ session: 'M', window: 'S9' }, { session: 'N', window: 'N2' }, { session: 'C', window: 'C4' }],
  snap: V2_SNAP,
  cards: (placed) => v2CardTimings(placed),
};

/**
 * The range of a window a film plays when it plays `frames` of a window whose cut is `cut` frames: the middle of the cut.
 * The unplayed (cut - frames) / 2 is left at each end, rounded down to an even frame so a 30 fps preview clip lands on
 * whole frames; a range longer than the cut spills into the handles by the same rule. It never leaves the window: if
 * rounding or a long range would push it out, it is clamped to the window; one longer than the window is an error.
 */
export function centredRange(cut: number, frames: number): SourceRange {
  const length = windowFrames(cut);
  if (frames > length) throw new Error(`a range of ${frames} frames does not fit in a window of ${length} frames (cut ${cut})`);
  const even = (n: number): number => Math.floor(n / PREVIEW_STRIDE) * PREVIEW_STRIDE;
  const first = Math.min(length - frames, Math.max(0, even(HANDLE + (cut - frames) / 2)));
  return { first, end: first + frames };
}

export interface SegmentsOptions {
  /** A window missing from `cuts` becomes a slate of its list length instead of an error (previews only). */
  slates?: boolean;
}

/**
 * The film's segments in the cut list's order. `cuts` has the cut length (frames, handles excluded) of every captured
 * window; `s7f` the 60-frame source range chosen inside each S7f window (only a list that has S7f needs it).
 */
export function segmentsFor(
  cuts: Readonly<Record<string, number>>,
  s7f?: Readonly<Record<S7fId, SourceRange>>,
  list: CutList = V1_CUT,
  opts: SegmentsOptions = {},
): CutSegment[] {
  const segs = list.order.map((id): CutSegment => {
    const wanted = list.frames[id];
    if (id === 'S10') return { id, kind: 'editorial', frames: S10_FRAMES };
    if (id === 'S11') return { id, kind: 'editorial', frames: S11_FRAMES };
    const cut = cuts[id];
    const isS7f = (S7F_IDS as readonly string[]).includes(id);
    if (!Number.isFinite(cut)) {
      if (!opts.slates) throw new Error(`no cut length for window ${id}: the capture run does not have it`);
      return { id, kind: 'slate', frames: isS7f ? S7F_FRAMES : wanted };
    }
    if (isS7f) {
      const range = s7f?.[id as S7fId];
      if (!range) throw new Error(`no source range for ${id}`);
      return { id, kind: 'window', frames: S7F_FRAMES, source: { ...range }, windowFrames: windowFrames(cut) };
    }
    const frames = wanted ?? cut;
    if (frames !== cut && !list.reused.has(id)) {
      throw new Error(`window ${id} has a cut of ${cut} frames but the ${list.name} cut list wants ${frames}: only a reused window may play part of its cut`);
    }
    if (frames > windowFrames(cut)) throw new Error(`window ${id}'s window is ${windowFrames(cut)} frames, the ${list.name} cut list wants ${frames}`);
    return { id, kind: 'window', frames, source: centredRange(cut, frames), windowFrames: windowFrames(cut) };
  });
  const total = segs.reduce((n, s) => n + s.frames, 0);
  if (total !== list.total) throw new Error(`the captured windows add up to ${total} frames, not ${list.total} (${list.total / FPS} s): the run does not match the shot table`);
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
  kind: 'window' | 'editorial' | 'slate';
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
  /** What the cut sits on after placement: a hit, a plain beat, or neither (also without beats). */
  on: 'hit' | 'beat' | null;
}

export interface Placement { segments: PlacedSegment[]; cuts: PlacedCut[]; log: string[] }

export interface PlaceOptions {
  beats?: Beats;
  /** Window frames per clip frame: 2 for a preview, 1 otherwise. Every cut and source boundary lands on a multiple. */
  stride?: number;
  /** How the cuts move to the beat: the cut list's `snap` (default `V1_SNAP`). */
  snap?: SnapSettings;
  /** Frames a cut may move to a plain beat, if not `snap.range`. */
  range?: number;
}

const stamp = (frames: number): string => {
  const s = frames / FPS;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, '0')}`;
};

const signed = (n: number): string => (n > 0 ? `+${n}` : String(n));

/**
 * Places the cuts. Without beats they sit at the shot table's times. With beats each one moves to a target within the snap
 * settings (`SnapSettings`): the nearest plain beat within `range` frames (a tie goes to a hit, then to the earlier one), or,
 * when `hitRange` is set, the nearest hit within that many frames, which comes first. The move takes the frames from a
 * neighbour's handle: a later cut plays the outgoing window's tail handle, an earlier one the incoming window's head handle, and
 * the other window gives up the same number of frames, so the content stays where the shot table has it. A target the source
 * range cannot cover (it would leave its window), or that would leave a segment empty, is refused and logged: with
 * `fallback` the cut takes the next best target that is legal, without it (v1) the cut stays where it is. A cut with no target
 * in range stays and is logged. The film's first frame and its end do not move.
 */
export function placeCuts(segs: readonly CutSegment[], opts: PlaceOptions = {}): Placement {
  const stride = opts.stride ?? 1;
  const snap = opts.snap ?? V1_SNAP;
  const range = opts.range ?? snap.range;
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
  const toFrame = (sec: number) => Math.round((sec * FPS) / stride) * stride;
  const hitFrames = new Set((opts.beats?.hits ?? []).map(toFrame));
  const beatFrames = [...new Set((opts.beats?.beats ?? []).map(toFrame))].sort((a, b) => a - b);

  type Target = { frame: number; kind: 'hit' | 'beat' };
  /** Where the cut at `b` may go, best first: the hits in `hitRange` (nearest, then earlier), then the beats in `range` (nearest, a hit on a tie, then earlier). */
  const targetsFor = (b: number): Target[] => {
    const hits: Target[] = snap.hitRange > 0
      ? [...hitFrames].filter((c) => Math.abs(c - b) <= snap.hitRange).sort((x, y) => Math.abs(x - b) - Math.abs(y - b) || x - y).map((frame) => ({ frame, kind: 'hit' }))
      : [];
    const taken = new Set(hits.map((t) => t.frame));
    const beats: Target[] = beatFrames
      .filter((c) => Math.abs(c - b) <= range && !taken.has(c))
      .sort((x, y) => Math.abs(x - b) - Math.abs(y - b) || Number(hitFrames.has(y)) - Number(hitFrames.has(x)) || x - y)
      .map((frame) => ({ frame, kind: 'beat' }));
    return [...hits, ...beats];
  };

  /** Why the cut at boundary `i` cannot move to `frame`, or null if it can. `kind` is only how the target is named. */
  const refusal = (i: number, frame: number, kind: Target['kind']): string | null => {
    const s = frame - nominal[i];
    if (s > 0 && tail(segs[i - 1]) < s) return `${segs[i - 1].id}'s tail handle has ${tail(segs[i - 1])} frames, the ${kind} ${s} frames later needs ${s}`;
    if (s < 0 && head(segs[i]) < -s) return `${segs[i].id}'s head handle has ${head(segs[i])} frames, the ${kind} ${-s} frames earlier needs ${-s}`;
    if (frame - at[i - 1] < stride || nominal[i + 1] - frame < stride) return `moving it ${s} frames would leave ${segs[i - 1].id} or ${segs[i].id} empty`;
    return null;
  };

  if (opts.beats) {
    for (let i = 1; i < n; i++) {
      const b = nominal[i];
      const name = `cut ${segs[i - 1].id}|${segs[i].id} at ${stamp(b)} (frame ${b})`;
      const targets = targetsFor(b);
      if (!targets.length) {
        log.push(`${name} stays: no beat within ${range} frames${snap.hitRange > 0 ? ` and no hit within ${snap.hitRange} frames` : ''}`);
        continue;
      }
      const refused: { t: Target; why: string }[] = [];
      let chosen: Target | undefined;
      for (const t of targets) {
        const why = t.frame === b ? null : refusal(i, t.frame, t.kind);
        if (why === null) { chosen = t; break; }
        refused.push({ t, why });
        if (!snap.fallback) break;
      }
      const refusedText = () => refused.map(({ t, why }) => `the ${t.kind} at ${stamp(t.frame)} (${signed(t.frame - b)} frames) is out: ${why}`).join('; ');
      if (!chosen) {
        log.push(`${name} stays: ${snap.fallback ? refusedText() : refused[0].why}`);
        continue;
      }
      if (refused.length) log.push(`${name} takes the ${chosen.kind} at ${stamp(chosen.frame)} (${signed(chosen.frame - b)} frames) instead: ${refusedText()}`);
      at[i] = chosen.frame;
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
    on: hitFrames.has(at[k + 1]) ? 'hit' : beatFrames.includes(at[k + 1]) ? 'beat' : null,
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
  /** 'caption': a small place name (Inter 40 px) rather than a title. */
  style?: 'title' | 'caption';
}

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

/** A place caption starts this far into its shot and lasts 2.5 s (design_trailer-v2.md, "Captions"). */
export const CAPTION_OFFSET_FRAMES = sec(1);
export const CAPTION_FRAMES = sec(2.5);
/** v2's "Max mayhem." is up for as long as v1's was: 4 s from the cut into the weapon sequence. */
export const MAYHEM_FRAMES = sec(4);

/**
 * v2's on-screen text. The two title cards at the start are where v1 has them. "Everything breaks." ends on the cut out of
 * S4 after 2.5 s (v1: 27.5 s to the S4 cut, 30 s). "Max mayhem." starts on the cut into C2. The place captions start 1 s
 * into N1 and C1.
 */
export function v2CardTimings(placed: readonly PlacedSegment[]): CardTiming[] {
  const seg = (id: string): PlacedSegment => {
    const s = placed.find((x) => x.id === id);
    if (!s) throw new Error(`no segment ${id}`);
    return s;
  };
  const caption = (id: string, text: string, shot: string): CardTiming => {
    const from = seg(shot).outFirst + CAPTION_OFFSET_FRAMES;
    return { id, text, from, to: from + CAPTION_FRAMES, style: 'caption' };
  };
  return [
    { id: 'marina-bay', text: 'Marina Bay, Singapore', from: sec(1), to: sec(3.6) },
    { id: 'fly-anywhere', text: 'Fly anywhere.', from: sec(5), to: sec(9) },
    caption('ns-square', 'NS Square', 'N1'),
    caption('central-boulevard', 'Central Boulevard', 'C1'),
    { id: 'everything-breaks', text: 'Everything breaks.', from: seg('S4').outEnd - sec(2.5), to: seg('S4').outEnd },
    { id: 'max-mayhem', text: 'Max mayhem.', from: seg('C2').outFirst, to: seg('C2').outFirst + MAYHEM_FRAMES },
  ];
}
