import { LEVELS } from '../../src/config';
import { project } from '../../src/geo/project';
import type { Vec3 } from '../../src/types';
import type { ChargePoint, Leg } from './game';

// Where to aim rockets and which charges to use first. Pure geometry, no browser.

/** Esplanade, a backdrop landmark (not breakable). Spec position. */
export const ESPLANADE = { lat: 1.2897, lon: 103.8553 } as const;

/** Rocket hit points further than this (horizontally) from the aimed point do not count as "at the Esplanade". */
export const ESPLANADE_HIT_RADIUS_M = 200;

const length = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
const unit = (v: Vec3): Vec3 => {
  const l = length(v);
  return [v[0] / l, v[1] / l, v[2] / l];
};
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (v: Vec3, k: number): Vec3 => [v[0] * k, v[1] * k, v[2] * k];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/**
 * A rocket aimed at the Esplanade, using the one projection the game uses (src/geo/project.ts), so it follows ORIGIN
 * if the project moves it. The shot starts 200 m short of the target, on the line back toward the origin, with a
 * gentle descent onto the aimed point, so it crosses open bay water and only the backdrop can be in the way.
 */
export function rocketAtEsplanade(): { from: Vec3; dir: Vec3; target: Vec3 } {
  const [x, z] = project(ESPLANADE.lat, ESPLANADE.lon);
  const target: Vec3 = [x, 20, z];
  const towardOrigin = unit([-x, 0, -z]);
  const from = add(target, add(scale(towardOrigin, 200), [0, 10, 0]));
  return { from, dir: unit(sub(target, from)), target };
}

/**
 * A rocket aimed at a leg: start `standoff` m outside the leg along the outward normal of the ring point that faces
 * most squarely away from the tower (west leg: most -x, east leg: most +x), fly straight back in along -n.
 * legRing() points sit on the leg 3 m above its anchor, so the rocket meets the leg's own surface first.
 */
export function rocketAtLeg(ring: ChargePoint[], leg: Leg, standoff = 25): { from: Vec3; dir: Vec3 } {
  const best = outermostPoint(ring, leg);
  const n = unit(best.n);
  return { from: add(best.p, scale(n, standoff)), dir: scale(n, -1) };
}

/** The ring point whose outward normal faces most squarely away from the tower (west leg: most -x, east leg: most +x). */
function outermostPoint(ring: ChargePoint[], leg: Leg): ChargePoint {
  const outwardness = (c: ChargePoint) => (leg === 'west' ? -c.n[0] : c.n[0]);
  return ring.reduce((a, b) => (outwardness(b) > outwardness(a) ? b : a));
}

/** The shot line's far end lies this far past the leg's far face, so the far skin's last cell is inside the scanned range. */
const FAR_FACE_MARGIN_M = 0.5;

export interface LegShot {
  from: Vec3;
  /** Unit vector, horizontal, straight at the leg. */
  dir: Vec3;
  /** Distance along the shot from `from` to the leg's near face (the ring point it aims at). */
  entryM: number;
  /** Distance along the shot from `from` to just past the leg's far face (MB-11 scans [0, exitM] for solid cells). */
  exitM: number;
}

/**
 * A shot straight across a leg at ring height: `rocketAtLeg`'s line, plus where that line leaves the leg. The far face is
 * found from the ring itself: the leg is a rectangle, the ring has points on every face, and a point on the far face has an
 * outward normal along the shot. Its depth along the shot is the leg's thickness in that direction. Throws if the ring has
 * no such point, so a changed ring fails loudly instead of scanning the wrong range.
 */
export function legShot(ring: ChargePoint[], leg: Leg, standoff = 25): LegShot {
  const { from, dir } = rocketAtLeg(ring, leg, standoff);
  const entry = add(from, scale(dir, standoff));
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const farFace = ring.filter((c) => dot(unit(c.n), dir) > 0.9);
  if (farFace.length === 0) throw new Error(`legShot: no ring point on the far face of the ${leg} leg (normals ${JSON.stringify(ring.map((c) => c.n))})`);
  const depth = Math.max(...farFace.map((c) => dot(sub(c.p, entry), dir)));
  if (!(depth > 0)) throw new Error(`legShot: the ${leg} leg's far face is not beyond its near face (depth ${depth})`);
  return { from, dir, entryM: standoff, exitM: standoff + depth + FAR_FACE_MARGIN_M };
}

/** Ground level (land), m. The zone has no ground voxels outside building footprints; this is the walkable surface. */
const LAND_Y = LEVELS.land;
/** A standing player's eye height above the ground, m. `?cam=` takes an eye position, so this is only the choice of height. */
const EYE_ABOVE_GROUND_M = 1.62;

export interface GroundCam {
  eye: Vec3;
  /** The ground point at the foot of the leg's near face, `distance` m ahead of the eye. */
  target: Vec3;
  /** Query string for Game.open(): `?cam=ex,ey,ez,tx,ty,tz` (src/main.ts puts the flying player there, looking at the target). */
  search: string;
}

/**
 * Where to stand to look at the ground at the foot of a leg, `distance` m ahead: on the leg's outward normal at the ring
 * point `rocketAtLeg` aims at, at standing eye height, looking at the land surface right at the leg's near face. A thrown
 * satchel that falls short of that point still lands within its blast radius of the leg; one that carries on sticks to it.
 */
export function camAtLegFoot(ring: ChargePoint[], leg: Leg, distance = 10): GroundCam {
  const best = outermostPoint(ring, leg);
  const n = unit([best.n[0], 0, best.n[2]]);
  const eye: Vec3 = [best.p[0] + n[0] * distance, LAND_Y + EYE_ABOVE_GROUND_M, best.p[2] + n[2] * distance];
  const target: Vec3 = [best.p[0], LAND_Y, best.p[2]];
  return { eye, target, search: `?cam=${[...eye, ...target].map((v) => v.toFixed(3)).join(',')}` };
}

/** Horizontal [x, z] centroid of charge points. */
function centroidXZ(points: ChargePoint[]): [number, number] {
  const n = points.length;
  return [points.reduce((a, c) => a + c.p[0], 0) / n, points.reduce((a, c) => a + c.p[2], 0) / n];
}

/**
 * Horizontal unit direction [x, z] from one tower to another: from the centroid of `from`'s leg-ring points to the
 * centroid of `to`'s. Pass the points of both legs of each tower. The MBS tower row is rotated (T2 is north-north-east of
 * T1, not due north), so the direction comes from geometry, never from an assumed axis. legRing() only reads geometry;
 * fetching a ring for the target tower is not a tool used on it.
 */
export function horizontalDirection(from: ChargePoint[], to: ChargePoint[]): [number, number] {
  const [fx, fz] = centroidXZ(from);
  const [tx, tz] = centroidXZ(to);
  const length = Math.hypot(tx - fx, tz - fz);
  if (!(length > 0)) throw new Error('the two leg-ring centroids coincide: no horizontal direction between the towers');
  return [(tx - fx) / length, (tz - fz) / length];
}

/**
 * Split charges by the side they sit on relative to `dir`: `facing` have an outward normal with a positive horizontal
 * dot product with it, `rest` do not. A tower tips toward the side that loses its support (the notch in tree felling),
 * so for T1 to fall onto T2 the charges facing T2 go first (dir = T1 -> T2).
 */
export function splitFacing(points: ChargePoint[], dir: [number, number]): { facing: ChargePoint[]; rest: ChargePoint[] } {
  const isFacing = (c: ChargePoint) => c.n[0] * dir[0] + c.n[2] * dir[1] > 0;
  return { facing: points.filter(isFacing), rest: points.filter((c) => !isFacing(c)) };
}

/** Horizontal (x/z) distance between two points, m. */
export const horizontalDistance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2]);
