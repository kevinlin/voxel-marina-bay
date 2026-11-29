import type { Page } from '@playwright/test';
import type { Tower } from '../../src/types';
import type { ChargePoint } from './game';

// A real-time window recorded in the page itself, for windows the hook's frameTimes() cannot hold: its ring keeps the newest
// 1,200 requestAnimationFrame deltas, which is 10 s at 120 Hz and well under 20 s at the idle rate of this game (MB-15).
// Everything inside the window (charges, detonations, the end) is timed and run in the page, so no driver round trip lands
// in it. Nothing here asserts; the scenario asserts on what comes back.

/** Something the page does `atMs` after the window starts. Steps with the same `atMs` run in the order given, in one task. */
export type WindowStep =
  /** hook.placeCharge for each charge, in order; the answers are returned. One rejected charge aborts the window. */
  | { atMs: number; kind: 'place'; label: string; charges: ChargePoint[] }
  | { atMs: number; kind: 'detonate' };

export interface WindowSpec {
  durationMs: number;
  steps: WindowStep[];
  /** Towers whose roofTop() is read in the page the moment the window ends, before the driver gets a turn (so before any advance()). */
  roofTops: Tower[];
}

export interface RecordedStep {
  kind: WindowStep['kind'];
  /** When the step was due, ms after the window started. */
  atMs: number;
  /** When it actually ran, ms after the window started (a timer can only fire late). */
  ranAtMs: number;
}

export interface Placement {
  label: string;
  /** What hook.placeCharge answered for each charge, in order. */
  accepted: boolean[];
}

export interface RecordedWindow {
  /** Every requestAnimationFrame delta from the window's first frame to its last, ms, in order. */
  frames: number[];
  /** performance.now() from the window's start to its end, ms. Shorter than requested when `aborted`. */
  elapsedMs: number;
  steps: RecordedStep[];
  placements: Placement[];
  /** A placement step was rejected: the window ended there and measures nothing. */
  aborted: boolean;
  /** roofTop() of each requested tower at the end of the window. */
  roofTops: Partial<Record<Tower, number>>;
  /** stats().awake at the end of the window, for the record. */
  awake: number;
}

/** How long the page waits for the first animation frame before it calls the tab hidden, ms. */
const FIRST_FRAME_TIMEOUT_MS = 5_000;

/**
 * Record every rAF delta of a real-time window of `durationMs`, running `steps` inside it, in one page round trip.
 *
 * The window starts at a real frame: the page waits for one, and seeds the first delta with that frame's timestamp, so every
 * delta is the gap between two real frame timestamps and the first one includes whatever the first step stalls. The end timer
 * is armed before any step runs, like sampleFrames, so a stall inside a step counts toward the window instead of pushing its
 * end out; the later steps' timers are armed before the first step runs, so a stall in it does not push them out either.
 * Rejects when no frame arrives in 5 s (a hidden tab renders none).
 */
export function recordWindow(page: Page, spec: WindowSpec): Promise<RecordedWindow> {
  return page.evaluate(
    async ({ durationMs, steps, roofTops, firstFrameTimeoutMs }) => {
      const hook = window.__marina!;
      const frames: number[] = [];
      let prev = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no animation frame within ${firstFrameTimeoutMs} ms (tab hidden?)`)), firstFrameTimeoutMs);
        requestAnimationFrame((ts) => {
          clearTimeout(timer);
          resolve(ts);
        });
      });
      // Still inside that frame's task (the continuation is a microtask), so this callback is for the next frame.
      let live = true;
      const tick = (ts: number) => {
        if (!live) return;
        frames.push(ts - prev);
        prev = ts;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);

      const t0 = performance.now();
      let aborted = false;
      let finish!: () => void;
      const done = new Promise<void>((resolve) => {
        finish = resolve;
        setTimeout(resolve, durationMs);
      });
      const ran: RecordedStep[] = [];
      const placements: Placement[] = [];
      const runGroup = (group: WindowStep[]) => {
        for (const step of group) {
          if (aborted) return;
          const ranAtMs = performance.now() - t0;
          if (step.kind === 'detonate') {
            hook.detonate();
          } else {
            const accepted = step.charges.map((c) => hook.placeCharge(c.p, c.n));
            placements.push({ label: step.label, accepted });
            if (accepted.some((a) => !a)) {
              aborted = true;
              finish();
            }
          }
          ran.push({ kind: step.kind, atMs: step.atMs, ranAtMs });
        }
      };
      const groups = new Map<number, WindowStep[]>();
      for (const step of steps) groups.set(step.atMs, [...(groups.get(step.atMs) ?? []), step]);
      const order = [...groups.keys()].sort((a, b) => a - b);
      for (const at of order) if (at > 0) setTimeout(() => runGroup(groups.get(at)!), at);
      for (const at of order) if (at <= 0) runGroup(groups.get(at)!);

      await done;
      live = false;
      const elapsedMs = performance.now() - t0;
      const roofs: Partial<Record<Tower, number>> = {};
      for (const tower of roofTops) roofs[tower] = hook.roofTop(tower);
      return { frames, elapsedMs, steps: ran, placements, aborted, roofTops: roofs, awake: hook.stats().awake };
    },
    { durationMs: spec.durationMs, steps: spec.steps, roofTops: spec.roofTops, firstFrameTimeoutMs: FIRST_FRAME_TIMEOUT_MS },
  );
}
