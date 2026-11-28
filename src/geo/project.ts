// The only lat/lon <-> local-metre conversion in the project.
// Local metres: Y up, x east, z south, so north is -z.
import { ORIGIN } from '../config';
import type { Vec2 } from '../types';

const DEG = Math.PI / 180;

// Metres per degree on the WGS84 ellipsoid at latitude `lat` (standard series).
function metresPerDegree(lat: number): { lat: number; lon: number } {
  const p = lat * DEG;
  return {
    lat: 111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p) - 0.0023 * Math.cos(6 * p),
    lon: 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p) + 0.118 * Math.cos(5 * p),
  };
}

/** lat/lon (degrees) -> [x, z] metres from `origin` (default ORIGIN). Linear, so unproject is its exact inverse. */
export function project(lat: number, lon: number, origin: { lat: number; lon: number } = ORIGIN): Vec2 {
  const m = metresPerDegree(origin.lat);
  return [(lon - origin.lon) * m.lon, -(lat - origin.lat) * m.lat];
}

export function unproject(
  x: number,
  z: number,
  origin: { lat: number; lon: number } = ORIGIN,
): [lat: number, lon: number] {
  const m = metresPerDegree(origin.lat);
  return [origin.lat - z / m.lat, origin.lon + x / m.lon];
}
