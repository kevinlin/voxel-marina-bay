// What `--probe` reports: the timings of session M that decide where its windows start (design_marketing-trailer.md,
// "Sessions and shots": "--probe runs session M without saving frames and records ... Window start frames in shots.ts
// come from the measured times"). Pure functions over the samples the runner took every 10 frames.

/** One probe sample, on a session frame (0 = the first frame after the warm-up). */
export interface ProbeSample {
  frame: number;
  /** `trackedTop('T1')`, metres. */
  top: number;
  /** `ir2CrownTop()`, metres. */
  crown: number;
  /** `stats().awake`. */
  awake: number;
}

export interface ProbeEvents {
  /** Session frame G fires for the MBS Tower 1 charges. */
  t1Detonate: number;
  /** Session frame G fires for the IR2 ring. */
  ir2Detonate: number;
  /** First frame at or after S8's window with `awake === 0`; undefined when it never settled. */
  settleFrame?: number;
}

export interface Fall {
  /** First sample that differs from the standing value by 1 m or more, in either direction (a tipping tower's top rises first). */
  moveFrame?: number;
  moveAfter?: number;
  /** Frame of the first sample where the value is `tipDrop` below where it stood at the detonation. */
  tipFrame?: number;
  /** Frames from the detonation to `tipFrame`. */
  tipAfter?: number;
  /** First sample 20 m below the start, and the frames after the detonation. */
  drop20Frame?: number;
  drop20After?: number;
  /** First sample 50 m below the start, and the frames after the detonation. */
  drop50Frame?: number;
  drop50After?: number;
  /** The standing value just before the detonation, and the lowest value afterwards. */
  before: number;
  lowest: number;
  lowestFrame: number;
}

export interface ProbeSummary {
  tipDrop: number;
  t1: Fall;
  ir2Crown: Fall;
  settleFrame?: number;
  /** Frames from S8's detonation to the settle frame. */
  settleAfterIr2?: number;
  sampleEvery: number;
}

/** Metres below its standing height at which a tower counts as having started to go. */
export const TIP_DROP = 2;

/** The value fell: what happened to a series after `detonate`. Samples must be in frame order. */
export function fallOf(samples: readonly ProbeSample[], pick: (s: ProbeSample) => number, detonate: number, tipDrop = TIP_DROP): Fall {
  const prior = samples.filter((s) => s.frame <= detonate);
  const after = samples.filter((s) => s.frame > detonate);
  const before = prior.length ? pick(prior[prior.length - 1]) : after.length ? pick(after[0]) : NaN;
  const first = (drop: number) => after.find((s) => before - pick(s) >= drop);
  const tip = first(tipDrop), d20 = first(20), d50 = first(50);
  const move = after.find((s) => Math.abs(pick(s) - before) >= 1);
  let lowest = before, lowestFrame = detonate;
  for (const s of after) if (pick(s) < lowest) { lowest = pick(s); lowestFrame = s.frame; }
  return {
    moveFrame: move?.frame, moveAfter: move && move.frame - detonate,
    tipFrame: tip?.frame, tipAfter: tip && tip.frame - detonate,
    drop20Frame: d20?.frame, drop20After: d20 && d20.frame - detonate,
    drop50Frame: d50?.frame, drop50After: d50 && d50.frame - detonate,
    before, lowest, lowestFrame,
  };
}

export function summariseProbe(samples: readonly ProbeSample[], events: ProbeEvents, sampleEvery = 10): ProbeSummary {
  return {
    tipDrop: TIP_DROP,
    t1: fallOf(samples, (s) => s.top, events.t1Detonate),
    ir2Crown: fallOf(samples, (s) => s.crown, events.ir2Detonate),
    settleFrame: events.settleFrame,
    settleAfterIr2: events.settleFrame === undefined ? undefined : events.settleFrame - events.ir2Detonate,
    sampleEvery,
  };
}

/** The lines the runner prints for a summary. */
export function describeProbe(s: ProbeSummary, events: ProbeEvents): string[] {
  const after = (f: number | undefined, base: number) => (f === undefined ? 'never' : `frame ${f} (${f - base} frames, ${((f - base) / 60).toFixed(1)} s after the detonation)`);
  return [
    `MBS Tower 1: G at frame ${events.t1Detonate}; top ${s.t1.before.toFixed(1)} m before`,
    `  starts to move (1 m, either way): ${after(s.t1.moveFrame, events.t1Detonate)}`,
    `  tips (${s.tipDrop} m down): ${after(s.t1.tipFrame, events.t1Detonate)}`,
    `  20 m down: ${after(s.t1.drop20Frame, events.t1Detonate)}`,
    `  lowest ${s.t1.lowest.toFixed(1)} m at frame ${s.t1.lowestFrame}`,
    `IR2: G at frame ${events.ir2Detonate}; crown ${s.ir2Crown.before.toFixed(1)} m before`,
    `  starts to move (1 m, either way): ${after(s.ir2Crown.moveFrame, events.ir2Detonate)}`,
    `  starts to fall (${s.tipDrop} m down): ${after(s.ir2Crown.tipFrame, events.ir2Detonate)}`,
    `  50 m down: ${after(s.ir2Crown.drop50Frame, events.ir2Detonate)}`,
    `  lowest ${s.ir2Crown.lowest.toFixed(1)} m at frame ${s.ir2Crown.lowestFrame}`,
    `settled (awake = 0): ${after(s.settleFrame, events.ir2Detonate)}`,
  ];
}
