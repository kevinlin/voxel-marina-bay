// Payoff checks for a capture window (docs/specs/design_marketing-trailer.md, "Sessions and shots": "Each window
// records the state checks that prove its payoff is in frame"). Pure functions over what the runner logged.
import { inCentralView, type CameraPose, type Vec3 } from './camera';
import { HANDLE } from './timeline';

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
