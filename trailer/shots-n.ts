// Session N, NS Square: N1 (arc round the stage) and N2 (360 degree orbit under fire)
// (docs/specs/design_trailer-v2.md, "Shot list"). Row V2 replaces the contents of this file: the real cameras, the primer,
// the timed actions with their expected impacts, and the payoff checks. Nothing else in the pipeline needs to change for it.
//
// Today this is a stub: the cut lengths of the v2 table, no actions, no checks, and a placeholder camera that holds
// 200 m over the stage and drifts a few metres, so it clears every footprint and the bowl and flies far under 120 m/s.
//
// Imports only leaf modules (no run-time import of ./shots, which imports this file).
import type { CameraPath, Vec3 } from './camera';
import { nsStageCentre } from './clearance';
import type { ShotId, ShotWindow } from './shots';
import { cutFrames, windowFrames, windowRange } from './timeline';

/** Unsaved frames between consecutive windows of the session, so a camera cut never lands on a saved frame. */
const GAP = 6;
/** Placeholder eye height: above every footprint near the square. */
const PLACEHOLDER_HEIGHT = 200;

/** Session N windows in order, with starts. */
export function windowsN(): ShotWindow[] {
  const [sx, sz] = nsStageCentre();
  const stage: Vec3 = [sx, 15, sz];
  /** A slow drift over the stage: 150 m south of it, 200 m up, moving `dx` metres east over the window. */
  const drift = (seconds: number, dx: number): CameraPath => ({
    frames: windowFrames(cutFrames(seconds)),
    keys: [
      { eye: [sx, PLACEHOLDER_HEIGHT, sz + 150], target: stage },
      { eye: [sx + dx, PLACEHOLDER_HEIGHT, sz + 150], target: stage },
    ],
  });
  const shot = (id: ShotId, seconds: number, label: string, camera: CameraPath): Omit<ShotWindow, 'start'> => ({
    id, session: 'N', kind: 'drone', label, camera, cut: cutFrames(seconds), actions: [], checks: [],
  });
  const defs = [
    shot('N1', 6, 'NS Square arc (stub)', drift(6, 12)),
    shot('N2', 10, 'NS Square orbit under fire (stub)', drift(10, 20)),
  ];
  let start = 0;
  return defs.map((d) => {
    const w: ShotWindow = { ...d, start };
    start = windowRange(w).end + GAP;
    return w;
  });
}
