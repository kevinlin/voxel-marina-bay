// edit.json's per-segment and per-run records (what came from where). Pure.
import type { SourceRange } from './cuts';
import type { EditPlan, WindowInfo } from './plan';

const rangeOf = (r: SourceRange | undefined, divide = 1) => (r ? { first: r.first / divide, end: r.end / divide } : null);

/** A capture run as `edit.json` lists it. */
export interface RunRecord { id: string; dir: string; buildSha: string; manifestSha256: string; preview: boolean; stride: number }

/** Every segment names its run, the run's manifest SHA-256, the clip's SHA-256 and the source frames used; a slate names none. */
export function segmentJson(plan: EditPlan, stride: number) {
  return plan.segments.map((s) => {
    const src: WindowInfo | undefined = s.freeze ? s.freeze.window : s.window;
    return {
      id: s.id,
      kind: s.kind,
      window: src?.id ?? null,
      run: src?.run ?? null,
      runManifestSha256: src?.runManifestSha256 ?? null,
      clip: src?.clip ?? null,
      clipSha256: src?.clipSha256 ?? null,
      statsSha256: src?.statsSha256 ?? null,
      /** Window frames (60 Hz, handles included), `end` exclusive. A freeze is the one frame it holds. */
      sourceFrames: s.freeze ? { first: s.freeze.frame, end: s.freeze.frame + 1 } : rangeOf(s.source),
      /** The same range as clip frame numbers (window frame / the clip's stride). */
      sourceClipFrames: s.freeze ? { first: s.freeze.clipFrame, end: s.freeze.clipFrame + 1 } : rangeOf(s.clipFrames),
      /** Frames per clip frame of the clip the segment reads. */
      clipStride: src?.clipStride ?? null,
      /** Where the segment sits in the film, in 60 Hz frames, `end` exclusive. */
      cutFrames: { first: s.outFirst, end: s.outEnd },
      cutSeconds: { from: s.outFirst / 60, to: s.outEnd / 60 },
      outputFrames: { first: s.outFirst / stride, end: s.outEnd / stride },
      /** Frames the cut into and out of this segment moved to reach a beat (60 Hz). */
      beatShiftFrames: { in: s.shiftIn, out: s.shiftOut },
      ...(s.freeze ? { freeze: true } : {}),
      ...(s.kind === 'slate' ? { slate: true } : {}),
      ...(s.background ? {
        /** The end card's backdrop: this real frame, scaled to fill, under navy #0b1220 at 75%. */
        background: {
          window: s.background.window.id,
          run: s.background.window.run,
          runManifestSha256: s.background.window.runManifestSha256,
          clip: s.background.window.clip,
          clipSha256: s.background.window.clipSha256,
          sourceFrame: s.background.frame,
          sourceClipFrame: s.background.clipFrame,
          image: 'cards/end-frame.png',
        },
      } : {}),
      ...(s.wipe ? {
        wipe: {
          frames: s.wipe.after.end - s.wipe.after.first,
          beforeWindow: s.wipe.before.window.id,
          beforeRun: s.wipe.before.window.run,
          beforeRunManifestSha256: s.wipe.before.window.runManifestSha256,
          beforeClip: s.wipe.before.window.clip,
          beforeClipSha256: s.wipe.before.window.clipSha256,
          beforeSourceFrames: s.wipe.before.source,
          beforeSourceClipFrames: s.wipe.before.clipFrames,
          afterSourceFrames: s.wipe.after,
        },
      } : {}),
    };
  });
}

/** The runs, in the order given, each with the windows the plan plays from it. */
export function runsJson(runs: readonly RunRecord[], plan: EditPlan) {
  const used = new Map<string, string[]>();
  const add = (w: WindowInfo | undefined) => {
    if (!w) return;
    const list = used.get(w.run) ?? [];
    if (!list.includes(w.id)) list.push(w.id);
    used.set(w.run, list);
  };
  for (const s of plan.segments) {
    add(s.window);
    add(s.freeze?.window);
    add(s.background?.window);
    add(s.wipe?.before.window);
  }
  return runs.map((r) => ({ ...r, windows: used.get(r.id) ?? [] }));
}
