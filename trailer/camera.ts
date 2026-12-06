// Camera maths for the trailer (docs/specs/design_marketing-trailer.md, "Look" and "Shots as data").
//
// A camera path is a list of keyframes (eye and target, world metres) joined by a uniform Catmull-Rom spline and
// walked with an ease in and out. Everything here is pure and runs in Node (vitest, tsx) with no game imports.
import type { CameraPose, Vec3 } from '../src/types';

export type { CameraPose, Vec3 };

/** The game camera: three.js PerspectiveCamera(55, ...) in src/render/scene.ts. 55 is the vertical field of view. */
export const FOV_DEG = 55;
export const ASPECT = 16 / 9;
/** src/game/player.ts PLAYER.flyFast. No drone shot may move faster than the game's fast flight. */
export const MAX_DRONE_SPEED = 120;
/** The sim and the capture clock. */
export const FPS = 60;
/** src/render/scene.ts camera near plane. */
const NEAR = 0.5;

// ---- small vector helpers --------------------------------------------------------------------------------------------
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const dist = (a: Vec3, b: Vec3): number => length(sub(a, b));
export const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export function normalize(a: Vec3): Vec3 {
  const l = length(a);
  if (!(l > 0)) throw new RangeError('cannot normalise a zero vector');
  return [a[0] / l, a[1] / l, a[2] / l];
}

// ---- paths -----------------------------------------------------------------------------------------------------------
export interface Key {
  eye: Vec3;
  target: Vec3;
  /**
   * Set on every key or on none. With frames the key is passed through exactly at that path frame (the path is a
   * Catmull-Rom through the keys over time, and there is no automatic ease: repeat a key to dwell). Without frames
   * the keys are evenly spaced along the path and the whole path eases in and out.
   */
  frame?: number;
}

export interface CameraPath {
  /** At least two. Without `frame` they are evenly spaced along the path parameter, so space them roughly evenly in distance too. */
  keys: Key[];
  /** Frames the path lasts: frame 0 is the first key, frame `frames - 1` the last. Outside that range the pose holds. */
  frames: number;
  /** Fraction of the path over which the speed ramps up from rest (default 0.2). Ignored for keyed paths. */
  easeIn?: number;
  /** Fraction of the path over which the speed ramps down to rest (default 0.2). Ignored for keyed paths. */
  easeOut?: number;
}

const DEFAULT_EASE = 0.2;

/**
 * Eased progress 0..1 for path time `u` 0..1. The speed ramps up over the first `easeIn` of the path with a half-cosine,
 * runs flat, and ramps down over the last `easeOut`; progress is the area under that speed curve, normalised to 1.
 * With no ease it is the identity.
 */
export function progress(u: number, easeIn: number, easeOut: number): number {
  if (!(easeIn >= 0) || !(easeOut >= 0) || easeIn + easeOut > 1) throw new RangeError(`ease ${easeIn} + ${easeOut} must be within 0..1`);
  const x = Math.min(1, Math.max(0, u));
  const total = 1 - easeIn / 2 - easeOut / 2;
  const ramp = (w: number, width: number) => 0.5 * (w - (width / Math.PI) * Math.sin((Math.PI * w) / width)); // area of a ramp up to w
  let area: number;
  if (easeIn > 0 && x <= easeIn) area = ramp(x, easeIn);
  else if (easeOut === 0 || x <= 1 - easeOut) area = easeIn / 2 + (x - easeIn);
  else area = total - ramp(1 - x, easeOut);
  return Math.min(1, Math.max(0, area / total));
}

/** Uniform Catmull-Rom between p1 and p2 (t 0..1), p0 and p3 being the neighbours. */
export function catmullRom(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: number): Vec3 {
  const t2 = t * t, t3 = t2 * t;
  const out: Vec3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    out[i] = 0.5 * (2 * p1[i] + (-p0[i] + p2[i]) * t + (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t2 + (-p0[i] + 3 * p1[i] - 3 * p2[i] + p3[i]) * t3);
  }
  return out;
}

function spline(points: Vec3[], s: number): Vec3 {
  const n = points.length;
  const x = Math.min(1, Math.max(0, s)) * (n - 1);
  const seg = Math.min(n - 2, Math.floor(x));
  const t = x - seg;
  const p1 = points[seg], p2 = points[seg + 1];
  const p0 = seg > 0 ? points[seg - 1] : sub(scale(p1, 2), p2); // the ends reflect their neighbour
  const p3 = seg + 2 < n ? points[seg + 2] : sub(scale(p2, 2), p1);
  return catmullRom(p0, p1, p2, p3, t);
}

/** Catmull-Rom through points at uneven times (Barry-Goldman), evaluated at time `t` between times[1] and times[2]. */
function timedSpline(p: [Vec3, Vec3, Vec3, Vec3], times: [number, number, number, number], t: number): Vec3 {
  const [t0, t1, t2, t3] = times;
  const mix = (a: Vec3, b: Vec3, ta: number, tb: number): Vec3 => lerp(a, b, (t - ta) / (tb - ta));
  const a1 = mix(p[0], p[1], t0, t1), a2 = mix(p[1], p[2], t1, t2), a3 = mix(p[2], p[3], t2, t3);
  const b1 = mix(a1, a2, t0, t2), b2 = mix(a2, a3, t1, t3);
  return mix(b1, b2, t1, t2);
}

function keyedSpline(points: Vec3[], frames: number[], frame: number): Vec3 {
  const n = points.length;
  if (frame <= frames[0]) return [...points[0]];
  if (frame >= frames[n - 1]) return [...points[n - 1]];
  let seg = 0;
  while (frame >= frames[seg + 1]) seg++;
  const p1 = points[seg], p2 = points[seg + 1];
  const t1 = frames[seg], t2 = frames[seg + 1];
  const p0 = seg > 0 ? points[seg - 1] : sub(scale(p1, 2), p2);
  const t0 = seg > 0 ? frames[seg - 1] : t1 - (t2 - t1);
  const p3 = seg + 2 < n ? points[seg + 2] : sub(scale(p2, 2), p1);
  const t3 = seg + 2 < n ? frames[seg + 2] : t2 + (t2 - t1);
  return timedSpline([p0, p1, p2, p3], [t0, t1, t2, t3], frame);
}

function checkPath(path: CameraPath): void {
  if (path.keys.length < 2) throw new RangeError('a camera path needs at least two keys');
  if (!(path.frames >= 2)) throw new RangeError('a camera path needs at least 2 frames');
  const framed = path.keys.filter((k) => k.frame !== undefined).length;
  if (framed !== 0 && framed !== path.keys.length) throw new RangeError('give a frame to every key or to none');
  for (let i = 1; framed && i < path.keys.length; i++) {
    if (!(path.keys[i].frame! > path.keys[i - 1].frame!)) throw new RangeError(`key frames must be strictly increasing (key ${i}: ${path.keys[i].frame} after ${path.keys[i - 1].frame})`);
  }
}

/** The camera at path frame `frame` (0-based). Holds the first pose before the path and the last pose after it. */
export function sampleCamera(path: CameraPath, frame: number): Key {
  checkPath(path);
  if (path.keys[0].frame !== undefined) {
    const frames = path.keys.map((k) => k.frame!);
    return { eye: keyedSpline(path.keys.map((k) => k.eye), frames, frame), target: keyedSpline(path.keys.map((k) => k.target), frames, frame) };
  }
  const u = frame / (path.frames - 1);
  const s = progress(u, path.easeIn ?? DEFAULT_EASE, path.easeOut ?? DEFAULT_EASE);
  return { eye: spline(path.keys.map((k) => k.eye), s), target: spline(path.keys.map((k) => k.target), s) };
}

/** Eye speed in m/s between each pair of consecutive frames (frames - 1 values). */
export function eyeSpeeds(path: CameraPath, fps = FPS): number[] {
  checkPath(path);
  const out: number[] = [];
  let prev = sampleCamera(path, 0).eye;
  for (let f = 1; f < path.frames; f++) {
    const eye = sampleCamera(path, f).eye;
    out.push(dist(eye, prev) * fps);
    prev = eye;
  }
  return out;
}

export function peakSpeed(path: CameraPath, fps = FPS): number {
  return Math.max(...eyeSpeeds(path, fps));
}

export interface OrbitOptions {
  centre: Vec3;
  radius: number;
  /** Eye height at the start, metres. */
  height: number;
  /** Eye height at the end (default: the same, a flat orbit). */
  heightEnd?: number;
  /** Compass-free angle in the x-z plane: atan2(z, x) measured from the centre. */
  startDeg: number;
  /** Positive turns from +x towards +z (south). */
  sweepDeg: number;
  /** Keys, both ends included. 13 gives one every 30 degrees on a full turn. */
  count: number;
  /** Height the camera looks at (default: the centre's y). */
  targetY?: number;
}

/** Keys on a circle round `centre`, each looking at the centre column. */
export function orbitKeys(o: OrbitOptions): Key[] {
  if (o.count < 2) throw new RangeError('an orbit needs at least two keys');
  const targetY = o.targetY ?? o.centre[1];
  return Array.from({ length: o.count }, (_, i) => {
    const k = i / (o.count - 1);
    const a = ((o.startDeg + o.sweepDeg * k) * Math.PI) / 180;
    const y = o.height + ((o.heightEnd ?? o.height) - o.height) * k;
    return {
      eye: [o.centre[0] + o.radius * Math.cos(a), y, o.centre[2] + o.radius * Math.sin(a)] as Vec3,
      target: [o.centre[0], targetY, o.centre[2]] as Vec3,
    };
  });
}

// ---- poses and the frustum -------------------------------------------------------------------------------------------

/** The pose of a no-roll camera at `eye` looking at `target`, as the game's player camera (yaw and pitch only) renders it. */
export function lookPose(eye: Vec3, target: Vec3): CameraPose {
  const forward = normalize(sub(target, eye));
  let right = cross(forward, [0, 1, 0]);
  right = length(right) < 1e-9 ? [1, 0, 0] : normalize(right);
  return { eye: [eye[0], eye[1], eye[2]], forward, up: cross(right, forward) };
}

export interface ViewOptions {
  vfovDeg?: number;
  aspect?: number;
  /** Share of the half-width and half-height that counts as central (default 0.8). */
  fraction?: number;
}

/** True when `point` is in front of the camera and projects inside the central `fraction` of its view. */
export function inCentralView(pose: CameraPose, point: Vec3, opts: ViewOptions = {}): boolean {
  const tanV = Math.tan((((opts.vfovDeg ?? FOV_DEG) * Math.PI) / 180) / 2);
  const tanH = tanV * (opts.aspect ?? ASPECT);
  const fraction = opts.fraction ?? 0.8;
  const d = sub(point, pose.eye);
  const depth = dot(d, pose.forward);
  if (!(depth > NEAR)) return false;
  const right = cross(pose.forward, pose.up);
  return Math.abs(dot(d, right) / (depth * tanH)) <= fraction && Math.abs(dot(d, pose.up) / (depth * tanV)) <= fraction;
}

/**
 * Where `point` lands across the view of `pose`: x from -1 (left edge) to 1 (right edge), y from -1 (bottom) to 1 (top),
 * so a point inside the central 80% has both within 0.8. Undefined when the point is not in front of the lens.
 */
export function screenOf(pose: CameraPose, point: Vec3, opts: ViewOptions = {}): { x: number; y: number } | undefined {
  const tanV = Math.tan((((opts.vfovDeg ?? FOV_DEG) * Math.PI) / 180) / 2);
  const tanH = tanV * (opts.aspect ?? ASPECT);
  const d = sub(point, pose.eye);
  const depth = dot(d, pose.forward);
  if (!(depth > NEAR)) return undefined;
  return { x: dot(d, cross(pose.forward, pose.up)) / (depth * tanH), y: dot(d, pose.up) / (depth * tanV) };
}
