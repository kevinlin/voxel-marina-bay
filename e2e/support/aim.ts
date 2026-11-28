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
  const outwardness = (c: ChargePoint) => (leg === 'west' ? -c.n[0] : c.n[0]);
  const best = ring.reduce((a, b) => (outwardness(b) > outwardness(a) ? b : a));
  const n = unit(best.n);
  return { from: add(best.p, scale(n, standoff)), dir: scale(n, -1) };
}

/**
 * Charges on the side of the leg facing away from T2. T1 is the southernmost tower and T2 lies to its north (-z), so
 * "away from T2" is south, normal z > 0. A small dead band keeps charges whose normal points due east/west (z ~ 0,
 * float noise decides its sign) out of the "away" group.
 */
export function splitAwayFromT2(points: ChargePoint[]): { away: ChargePoint[]; rest: ChargePoint[] } {
  const away = points.filter((c) => c.n[2] > 0.1);
  const rest = points.filter((c) => !(c.n[2] > 0.1));
  return { away, rest };
}

/** Horizontal (x/z) distance between two points, m. */
export const horizontalDistance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2]);
