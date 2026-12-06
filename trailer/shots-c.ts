// Session C, the CBD: C1 (street flight), C2 (max mayhem, POV), C3 (tower topples) and C4 (domino, or the end of the fall)
// (docs/specs/design_trailer-v2.md, "Shot list"). Rows V3a and V3b replace the contents of this file: the real cameras, the
// timed actions with their expected impacts, the payoff checks, and the starts the probe settles (C4 follows C3 after
// 6 unsaved frames and must keep doing so). Nothing else in the pipeline needs to change for it.
//
// Today this is a stub: the cut lengths of the v2 table, no actions, no checks, and a placeholder camera that holds
// 340 m over Marina Bay Financial Centre and drifts a few metres, so it clears every footprint (the tallest in the data is
// 305 m) and flies far under 120 m/s. C2 is a POV window (HUD on), as the design has it.
//
// Imports only leaf modules (no run-time import of ./shots, which imports this file).
import type { CameraPath, Vec3 } from './camera';
import { lmPos } from './places';
import type { ShotId, ShotWindow } from './shots';
import { cutFrames, windowFrames, windowRange } from './timeline';

/** Unsaved frames between consecutive windows of the session (C3 to C4 must be 6: the design's "6 unsaved frames between"). */
const GAP = 6;
/** Placeholder eye height: above every footprint in the data. */
const PLACEHOLDER_HEIGHT = 340;

/** Session C windows in order, with starts. */
export function windowsC(): ShotWindow[] {
  const mbfc = lmPos('mbfc-t2');
  const centre: Vec3 = [mbfc[0], 20, mbfc[2]];
  /** A slow drift over the area: 150 m north-east of MBFC T2, 340 m up, moving `dx` metres east over the window. */
  const drift = (seconds: number, dx: number): CameraPath => ({
    frames: windowFrames(cutFrames(seconds)),
    keys: [
      { eye: [mbfc[0] + 100, PLACEHOLDER_HEIGHT, mbfc[2] - 100], target: centre },
      { eye: [mbfc[0] + 100 + dx, PLACEHOLDER_HEIGHT, mbfc[2] - 100], target: centre },
    ],
  });
  const shot = (id: ShotId, kind: ShotWindow['kind'], seconds: number, label: string, dx: number): Omit<ShotWindow, 'start'> => ({
    id, session: 'C', kind, label, camera: drift(seconds, dx), cut: cutFrames(seconds), actions: [], checks: [],
  });
  const defs = [
    shot('C1', 'drone', 10, 'Central Boulevard street flight (stub)', 20),
    shot('C2', 'pov', 6, 'Max mayhem, POV (stub)', 10),
    shot('C3', 'drone', 8, 'CBD tower topples (stub)', 16),
    shot('C4', 'drone', 4, 'Domino, or the end of the fall (stub)', 8),
  ];
  let start = 0;
  return defs.map((d) => {
    const w: ShotWindow = { ...d, start };
    start = windowRange(w).end + GAP;
    return w;
  });
}
