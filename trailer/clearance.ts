// Camera clearance (docs/specs/design_trailer-v2.md, "New rules for cameras"): scouting put one drone camera inside a
// building and got a black frame. Every sample of a drone path keeps CLEARANCE_M of horizontal clearance from
//   - any OSM footprint taller than the eye minus 5 m, and
//   - the NS Square bowl: within NS_BOWL.radius of the stage and under NS_BOWL.top metres up.
// Pure: no browser; the footprints come from the committed `public/data/buildings.json`.
import { NS_STAGE } from '../src/landmarks/ns-square';
import { sampleCamera, type CameraPath, type Vec3 } from './camera';
import { buildingFootprints, lmPos, type BuildingFootprint } from './places';

export type Footprint = BuildingFootprint;

/** Horizontal clearance every drone camera sample keeps, metres. */
export const CLEARANCE_M = 8;
/** A footprint only matters while it is taller than the eye minus this many metres. */
export const BELOW_EYE_M = 5;
/** The NS Square bowl: a disc round the stage, and the height it reaches (design, "Shot list"). */
export const NS_BOWL = { radius: 105, top: 40 } as const;

/** The NS Square stage centre in world metres [x, z], from the registry placement and `NS_STAGE` (the placement has rotY 0). About (-233, -583). */
export function nsStageCentre(): [number, number] {
  const p = lmPos('ns-square');
  return [p[0] + NS_STAGE.center[0], p[2] + NS_STAGE.center[1]];
}

function segmentDistance(px: number, pz: number, a: readonly number[], b: readonly number[]): number {
  const ex = b[0] - a[0], ez = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((px - a[0]) * ex + (pz - a[1]) * ez) / (ex * ex + ez * ez || 1)));
  return Math.hypot(px - a[0] - t * ex, pz - a[1] - t * ez);
}

function insideRing(px: number, pz: number, ring: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

const boxes = new WeakMap<Footprint, [number, number, number, number]>();
function boxOf(f: Footprint): [number, number, number, number] {
  let b = boxes.get(f);
  if (!b) {
    b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [vx, vz] of f.outer) { b[0] = Math.min(b[0], vx); b[1] = Math.min(b[1], vz); b[2] = Math.max(b[2], vx); b[3] = Math.max(b[3], vz); }
    boxes.set(f, b);
  }
  return b;
}

/**
 * Horizontal distance in metres from the eye to the nearest thing it must keep clear of, with that thing's name. Negative
 * when the eye is inside it. `Infinity` and an empty name when nothing is near.
 */
export function clearanceAt(eye: Vec3, footprints: readonly Footprint[] = buildingFootprints()): { distance: number; blocker: string } {
  let distance = Infinity, blocker = '';
  const [x, y, z] = eye;
  for (const f of footprints) {
    if (f.height < y - BELOW_EYE_M) continue;
    const [x0, z0, x1, z1] = boxOf(f);
    const gap = Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(z0 - z, 0, z - z1)); // no nearer than its bounding box
    if (gap >= distance) continue;
    let d = gap === 0 && insideRing(x, z, f.outer) ? -1 : Infinity;
    if (d > 0) for (let i = 0; i < f.outer.length; i++) d = Math.min(d, segmentDistance(x, z, f.outer[i], f.outer[(i + 1) % f.outer.length]));
    if (d < distance) { distance = d; blocker = `${f.name ?? 'unnamed building'} (${f.height} m)`; }
  }
  if (y < NS_BOWL.top) {
    const [sx, sz] = nsStageCentre();
    const d = Math.hypot(x - sx, z - sz) - NS_BOWL.radius;
    if (d < distance) { distance = d; blocker = 'the NS Square bowl'; }
  }
  return { distance, blocker };
}

/**
 * Problems with a window's camera path, as readable sentences (empty when fine). Every frame of the path, handles
 * included, is sampled. Consecutive failing frames are one problem: its first and last frame, and the worst frame in it.
 */
export function clearanceProblems(
  id: string, path: CameraPath, opts: { footprints?: readonly Footprint[]; minClear?: number } = {},
): string[] {
  const min = opts.minClear ?? CLEARANCE_M;
  const out: string[] = [];
  let run: { first: number; last: number; worst: number; eye: Vec3; distance: number; blocker: string } | undefined;
  const flush = () => {
    if (!run) return;
    const where = `${run.distance < 0 ? 'inside' : `${run.distance.toFixed(1)} m from`} ${run.blocker}`;
    out.push(`${id}: frames ${run.first}-${run.last} are too close; worst at frame ${run.worst}, eye (${run.eye.map((v) => v.toFixed(0)).join(', ')}) is ${where}; needs ${min} m`);
    run = undefined;
  };
  for (let f = 0; f < path.frames; f++) {
    const { eye } = sampleCamera(path, f);
    const c = clearanceAt(eye, opts.footprints);
    if (c.distance >= min) { flush(); continue; }
    if (!run) run = { first: f, last: f, worst: f, eye, ...c };
    run.last = f;
    if (c.distance < run.distance) Object.assign(run, { worst: f, eye, ...c });
  }
  flush();
  return out;
}
