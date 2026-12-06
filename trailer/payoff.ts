// Payoff checks for a capture window (docs/specs/design_marketing-trailer.md, "Sessions and shots": "Each window
// records the state checks that prove its payoff is in frame"). Pure functions over what the runner logged.
import { AIRSTRIKE, CANNON, CHARGE, METEOR, ROCKET, SATCHEL } from '../src/game/tools';
import type { ToolId } from '../src/types';
import { dist, inCentralView, screenOf, type CameraPose, type Vec3 } from './camera';
import type { ShotWindow } from './shots';
import { HANDLE, windowFrames } from './timeline';

/** Sounds that mean something blew up. `glass_shatter` joins them only where a window allows it (S7d, the cannon). */
export const BLAST_SOUNDS: readonly string[] = ['charge_detonate', 'explosion_near', 'explosion_far', 'meteor_impact'];

export interface CheckResult {
  pass: boolean;
  detail: string;
}

/** A logged sound with its window-relative frame (0 = the window's first saved frame). */
export interface WindowSound {
  name: string;
  p?: Vec3;
  rel: number;
}

export interface BlastHit {
  name: string;
  rel: number;
  inCut: boolean;
  p: Vec3;
}

export interface BlastOptions {
  names: readonly string[];
  /** Frames in the window, handles included. */
  frames: number;
  /** Frames in the cut. */
  cut: number;
  /** The camera the runner logged for a window frame (every frame, saved or not). */
  poseAt(rel: number): CameraPose | undefined;
}

/**
 * At least one allowed sound inside the window whose position projects inside the central 80% of the view of the frame
 * it was logged on (FOV 55 degrees, 16:9). `hits` lists every sound that qualified, with whether it fell inside the cut.
 */
export function blastInFrame(sounds: readonly WindowSound[], opts: BlastOptions): CheckResult & { hits: BlastHit[] } {
  const hits: BlastHit[] = [];
  for (const s of sounds) {
    if (!opts.names.includes(s.name) || !s.p) continue;
    if (s.rel < 0 || s.rel >= opts.frames) continue;
    const pose = opts.poseAt(s.rel);
    if (pose && inCentralView(pose, s.p)) hits.push({ name: s.name, rel: s.rel, inCut: s.rel >= HANDLE && s.rel < HANDLE + opts.cut, p: s.p });
  }
  const pass = hits.length > 0;
  return {
    pass,
    hits,
    detail: pass
      ? `${hits.length} blast sound(s) in the central view, first ${hits[0].name} at window frame ${hits[0].rel}${hits[0].inCut ? '' : ' (in a handle, not the cut)'}`
      : `no ${opts.names.join('/')} sound in the window projects inside the central 80% of its frame`,
  };
}

export interface Sample {
  /** Window-relative frame the value was read on. */
  rel: number;
  value: number;
}

/** The value fell by at least `minDrop` between the first and the last sample of the window. */
export function dropInWindow(samples: readonly Sample[], minDrop: number): CheckResult & { start?: number; end?: number; drop?: number } {
  if (samples.length < 2) return { pass: false, detail: `needs at least two samples, got ${samples.length}` };
  const start = samples[0].value, end = samples[samples.length - 1].value;
  const drop = start - end;
  return {
    pass: drop >= minDrop,
    start,
    end,
    drop,
    detail: `fell ${drop.toFixed(1)} m (${start.toFixed(1)} to ${end.toFixed(1)}) across ${samples.length} samples; needs ${minDrop} m`,
  };
}

/** No dynamic debris body is awake. */
export function settled(awake: number): CheckResult {
  return { pass: awake === 0, detail: `stats().awake = ${awake}` };
}

// ---- impact attribution (docs/specs/design_trailer-v2.md, "Payoff evidence") ----------------------------------------------

/** What a scheduled weapon action is expected to hit: the tool, the world point, and the window frames (first..last, inclusive) the blast should be logged in. */
export interface ExpectedImpact {
  tool: ToolId;
  p: Vec3;
  from: number;
  to: number;
}

/** An expected impact that a logged blast was matched to. */
export interface AttributedImpact {
  tool: ToolId;
  /** Index into the window's expected impacts. */
  index: number;
  /** Window frame the blast was logged on. */
  rel: number;
  name: string;
  /** Where the blast was logged. */
  p: Vec3;
  /** Metres from the expected point. */
  offset: number;
  /** Through that frame's camera: x and y from -1 to 1 across the frame. Undefined when the camera is unknown or the point is behind it. */
  screen: { x: number; y: number } | undefined;
  eyeDistance: number | undefined;
  /** In the central 80% of that frame's view. */
  central: boolean;
  /** The frame is inside the cut, not in a handle. */
  inCut: boolean;
}

/** A logged blast counts for an action when it lands within the tool's radius plus this many metres of the expected point. */
export const ATTRIBUTION_SLACK = 5;

/** Blast radius of each tool, from the game's own numbers (src/game/tools.ts). A cutting charge is a slot `width` wide, so its radius is half of that. */
export const TOOL_RADIUS: Record<ToolId, number> = {
  meteor: METEOR.radius,
  satchel: SATCHEL.radius,
  airstrike: AIRSTRIKE.radius,
  rocket: ROCKET.radius,
  cannon: CANNON.radius,
  charge: CHARGE.width / 2,
};

/** The sounds that mean a tool's blast: v1's BLAST_SOUNDS, plus `glass_shatter` for the cannon (as S7d allows it). */
export const namesFor = (tool: ToolId): readonly string[] => (tool === 'cannon' ? [...BLAST_SOUNDS, 'glass_shatter'] : BLAST_SOUNDS);
const ANY_BLAST: readonly string[] = [...BLAST_SOUNDS, 'glass_shatter'];

/** Sounds on one frame within this many metres of each other are one blast (a meteor logs meteor_impact and explosion_near at the same point). */
const SAME_BLAST_M = 1;

interface BlastEvent { rel: number; p: Vec3; names: string[] }

/**
 * Matches the window's expected impacts to the blasts it logged. Several sounds of one blast (same frame, within a metre)
 * are one event. An event counts for an action when its sound is one of the tool's, it falls in the action's frame window
 * and within the tool's radius plus ATTRIBUTION_SLACK of the expected point. An event counts for one action only and an
 * action counts once; the nearest pairs are matched first. `missed` lists the actions no blast was matched to.
 */
export function attributeImpacts(
  expected: readonly ExpectedImpact[], sounds: readonly WindowSound[], o: { cut: number; poseAt(rel: number): CameraPose | undefined },
): { counted: AttributedImpact[]; missed: number[] } {
  const events: BlastEvent[] = [];
  for (const s of [...sounds].sort((a, b) => a.rel - b.rel)) {
    if (!s.p || !ANY_BLAST.includes(s.name)) continue;
    const same = events.find((e) => e.rel === s.rel && dist(e.p, s.p!) <= SAME_BLAST_M);
    if (same) same.names.push(s.name);
    else events.push({ rel: s.rel, p: s.p, names: [s.name] });
  }
  const pairs: { i: number; e: number; d: number }[] = [];
  expected.forEach((x, i) => {
    const names = namesFor(x.tool), reach = TOOL_RADIUS[x.tool] + ATTRIBUTION_SLACK;
    events.forEach((ev, e) => {
      if (ev.rel < x.from || ev.rel > x.to || !ev.names.some((n) => names.includes(n))) return;
      const d = dist(ev.p, x.p);
      if (d <= reach) pairs.push({ i, e, d });
    });
  });
  pairs.sort((a, b) => a.d - b.d || events[a.e].rel - events[b.e].rel || a.i - b.i);
  const usedAction = new Set<number>(), usedEvent = new Set<number>();
  const counted: AttributedImpact[] = [];
  for (const { i, e, d } of pairs) {
    if (usedAction.has(i) || usedEvent.has(e)) continue;
    usedAction.add(i);
    usedEvent.add(e);
    const ev = events[e], x = expected[i];
    const pose = o.poseAt(ev.rel);
    counted.push({
      tool: x.tool, index: i, rel: ev.rel, name: ev.names.find((n) => namesFor(x.tool).includes(n))!, p: ev.p, offset: d,
      screen: pose ? screenOf(pose, ev.p) : undefined,
      eyeDistance: pose ? dist(ev.p, pose.eye) : undefined,
      central: pose ? inCentralView(pose, ev.p) : false,
      inCut: ev.rel >= HANDLE && ev.rel < HANDLE + o.cut,
    });
  }
  counted.sort((a, b) => a.rel - b.rel || a.index - b.index);
  return { counted, missed: expected.map((_, i) => i).filter((i) => !usedAction.has(i)) };
}

export interface ImpactRule {
  /** Distinct qualifying impacts needed (default 1). */
  min?: number;
  /** Farthest the eye may be from a qualifying impact: one number for every tool, or one per tool (a tool not listed has no limit). */
  within?: number | Partial<Record<ToolId, number>>;
  /** Tools that must each have at least one qualifying impact. */
  eachOf?: readonly ToolId[];
}

/** Counted impacts that qualify: in the cut, in the central 80% of their frame, and within the distance stated for their tool. */
export function qualifyingImpacts(rule: Pick<ImpactRule, 'within'>, counted: readonly AttributedImpact[]): AttributedImpact[] {
  const limit = (tool: ToolId): number => (typeof rule.within === 'number' ? rule.within : rule.within?.[tool] ?? Infinity);
  return counted.filter((c) => c.inCut && c.central && c.eyeDistance !== undefined && c.eyeDistance <= limit(c.tool));
}

export function evaluateImpacts(rule: ImpactRule, counted: readonly AttributedImpact[]): CheckResult & { qualifying: AttributedImpact[] } {
  const qualifying = qualifyingImpacts(rule, counted);
  const need = rule.min ?? 1;
  const absent = (rule.eachOf ?? []).filter((t) => !qualifying.some((q) => q.tool === t));
  const limits = rule.within === undefined ? '' : typeof rule.within === 'number' ? `, within ${rule.within} m` : `, within ${Object.entries(rule.within).map(([t, m]) => `${m} m (${t})`).join(', ')}`;
  return {
    pass: qualifying.length >= need && absent.length === 0,
    qualifying,
    detail: `${qualifying.length} of ${counted.length} attributed impacts qualify (in the cut, in the central view${limits}); needs ${need}${absent.length ? `; no qualifying impact from ${absent.join(', ')}` : ''}`,
  };
}

// ---- gone samples ---------------------------------------------------------------------------------------------------

export interface GoneRule {
  points: readonly Vec3[];
  /** At least this many points solid at the reference frame. */
  min: number;
  /** Share of the points solid at the reference that must be air at the end (default 0.8, v1's rule). */
  share?: number;
  /** A backdrop item id that `activated()` must list at the reference frame. Naming one also asks for 80% of the points to be solid then. */
  item?: string;
}

export interface GoneReading {
  /** `activated()` on the reference frame. */
  activated: readonly string[];
  /** `voxelAt` of the points on the reference frame, and on the window's last frame (0 = air). */
  atReference: readonly number[] | undefined;
  atEnd: readonly number[] | undefined;
}

const ceilShare = (share: number, n: number): number => Math.ceil(share * n - 1e-9);

/** The `gone` check: shares are counted against the points that were solid at the reference frame. */
export function evaluateGone(rule: GoneRule, r: GoneReading): CheckResult & { solid: number; gone: number } {
  const none = { solid: 0, gone: 0 };
  if (!r.atReference || !r.atEnd) return { pass: false, detail: 'the points were not read on the reference frame and the last frame', ...none };
  if (rule.item !== undefined && !r.activated.includes(rule.item)) {
    return { pass: false, detail: `${rule.item} is not in activated() on the reference frame (it lists ${r.activated.length} items)`, ...none };
  }
  const solid = r.atReference.flatMap((m, i) => (m !== 0 ? [i] : []));
  const need = rule.item !== undefined ? Math.max(rule.min, ceilShare(0.8, rule.points.length)) : rule.min;
  if (solid.length < need) return { pass: false, detail: `${solid.length} of ${rule.points.length} points are solid on the reference frame; needs ${need}`, solid: solid.length, gone: 0 };
  const gone = solid.filter((i) => r.atEnd![i] === 0).length;
  const share = rule.share ?? 0.8;
  return {
    pass: gone >= ceilShare(share, solid.length),
    solid: solid.length,
    gone,
    detail: `${solid.length} of ${rule.points.length} points solid on the reference frame (needs ${need}); ${gone} of them are air on the last (${((gone / solid.length) * 100).toFixed(0)}%, needs ${(share * 100).toFixed(0)}%)`,
  };
}

// ---- spread ---------------------------------------------------------------------------------------------------------

/** Share of the frame's width between the outermost of `points` as seen through `pose`, and whether every point is in frame. */
export function frameShare(pose: CameraPose, points: readonly Vec3[]): { share: number; inFrame: boolean } {
  const screens = points.map((q) => screenOf(pose, q));
  const xs = screens.flatMap((s) => (s ? [s.x] : []));
  const inFrame = points.length > 0 && screens.every((s) => s !== undefined && Math.abs(s.x) <= 1 && Math.abs(s.y) <= 1);
  return { share: xs.length ? (Math.max(...xs) - Math.min(...xs)) / 2 : 0, inFrame };
}

export interface SpreadRule {
  /** At least this many points. */
  min: number;
  /** Share of the frame width the outermost two span. */
  share: number;
  /** Every point within this many metres of the eye. */
  within?: number;
}

/** A group of points (a strike's bombs, a ring of charges) laid out across the frame of `pose`. */
export function evaluateSpread(rule: SpreadRule, points: readonly Vec3[], pose: CameraPose | undefined): CheckResult {
  if (!pose) return { pass: false, detail: 'the camera of that frame is unknown' };
  const { share, inFrame } = frameShare(pose, points);
  const far = rule.within === undefined ? 0 : points.filter((q) => dist(q, pose.eye) > rule.within!).length;
  const problems = [
    ...(points.length < rule.min ? [`${points.length} points, needs ${rule.min}`] : []),
    ...(!inFrame ? ['a point is out of frame'] : []),
    ...(far ? [`${far} beyond ${rule.within} m`] : []),
    ...(share < rule.share ? [`spans ${(share * 100).toFixed(0)}% of the frame width, needs ${(rule.share * 100).toFixed(0)}%`] : []),
  ];
  return { pass: problems.length === 0, detail: problems.length ? problems.join('; ') : `${points.length} points span ${(share * 100).toFixed(0)}% of the frame width (needs ${(rule.share * 100).toFixed(0)}%)` };
}

// ---- what a window declares -----------------------------------------------------------------------------------------

/** Horizontal margin round a gone check's points inside which an aimed action counts as targeting the item. */
const TARGET_MARGIN = 30;

/**
 * Problems in what windows declare for payoff evidence, as readable sentences (empty when fine). Impacts have a
 * non-empty frame window inside their window and a finite point. A `gone` check that names an item has a reference
 * frame, at or after session frame 0 and strictly before the first action in these windows aimed at the item (a point
 * aim or a placement within TARGET_MARGIN of its points; an action aimed along the view cannot be judged).
 */
export function validateExpectations(windows: readonly ShotWindow[]): string[] {
  const problems: string[] = [];
  const targets: { frame: number; p: Vec3 }[] = [];
  for (const w of windows) {
    for (const a of w.actions) {
      const p = a.do.kind === 'use' && Array.isArray(a.do.aim) ? a.do.aim : a.do.kind === 'place' ? a.do.p : undefined;
      if (p) targets.push({ frame: w.start + a.at, p });
    }
  }
  for (const w of windows) {
    const frames = windowFrames(w.cut);
    (w.impacts ?? []).forEach((x, i) => {
      const name = `${w.id}: impact ${i} (${x.tool})`;
      if (!x.p.every(Number.isFinite)) problems.push(`${name} has a point that is not finite`);
      if (x.from > x.to) problems.push(`${name} has an empty frame window (${x.from}..${x.to})`);
      else if (x.from < 0 || x.to >= frames) problems.push(`${name} has a frame window (${x.from}..${x.to}) outside the window (0..${frames - 1})`);
    });
    for (const c of w.checks) {
      if (c.kind !== 'gone' || c.item === undefined) continue;
      if (c.reference === undefined) { problems.push(`${w.id}: the gone check for ${c.item} has no reference frame to read activated() and its points on`); continue; }
      const ref = w.start + c.reference;
      if (ref < 0) problems.push(`${w.id}: the reference frame of the gone check for ${c.item} is before session frame 0`);
      const xs = c.points.map((q) => q[0]), zs = c.points.map((q) => q[2]);
      const [x0, x1, z0, z1] = [Math.min(...xs) - TARGET_MARGIN, Math.max(...xs) + TARGET_MARGIN, Math.min(...zs) - TARGET_MARGIN, Math.max(...zs) + TARGET_MARGIN];
      const first = Math.min(Infinity, ...targets.filter((t) => t.p[0] >= x0 && t.p[0] <= x1 && t.p[2] >= z0 && t.p[2] <= z1).map((t) => t.frame));
      if (ref >= first) problems.push(`${w.id}: the reference frame of the gone check for ${c.item} (session frame ${ref}) is not before the first action aimed at it (session frame ${first})`);
    }
  }
  return problems;
}
