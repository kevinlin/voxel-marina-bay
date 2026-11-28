import { LEVELS } from '../config';
import type { Landmark, Vec3 } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

// Merlion Park: the 8.6 m Merlion on a plinth at the river mouth, spouting a jet into the bay, with the cub
// statue beside it. Local frame: origin at the statue's centre, +x is the way it faces (towards the bay), +z to its
// left. y is absolute (water 0, land +2); the writer's rotY turns the statue to face Marina Bay Sands.
// OSM way/164881352 (the "Merlion Park" paved strip, 73 x 13 m) is the plaza it stands on.

const LAND = LEVELS.land;
const PLINTH = 2;

/**
 * One Merlion, lion head over a fish body, in units of `s` (1 = full size: the head tops out 8.6 m above y0) standing on y0.
 * Parts are spheres and boxes that the 1 m grid merges into a readable silhouette.
 */
function statue(w: VoxelWriter, s: number, y0: number, at: Vec3 = [0, 0, 0]): void {
  const v = w.at(at);
  const P = (x: number, y: number, z: number): Vec3 => [x * s, y0 + y * s, z * s];
  const sphere = (x: number, y: number, z: number, r: number) => v.sphere(P(x, y, z), r * s, M.White);
  const box = (x0: number, y0_: number, z0: number, x1: number, y1: number, z1: number) =>
    v.box(P(x0, y0_, z0), P(x1, y1, z1), M.White);

  // waves at the base, fish body and chest
  v.cylinder([0, y0, 0], 2.6 * s, 1.2 * s, M.White);
  sphere(0, 2.9, 0, 2.6);
  sphere(0.5, 4.0, 0, 1.6);

  // tail curling up and back, ending in a fan
  sphere(-2.0, 2.2, 0, 1.6);
  sphere(-3.4, 3.4, 0, 1.3);
  sphere(-4.2, 5.0, 0, 1.1);
  sphere(-4.0, 6.6, 0, 0.9);
  sphere(-3.0, 7.4, 1.2, 0.8);
  sphere(-3.0, 7.4, -1.2, 0.8);

  // lion head: mane behind, skull, muzzle, open mouth and lower jaw (head top = 8.6)
  sphere(-0.4, 6.4, 0, 2.2);
  sphere(0.5, 7.0, 0, 1.6);
  box(1.5, 6.2, -0.9, 3.6, 7.6, 0.9);
  box(1.5, 4.9, -0.8, 3.1, 5.2, 0.8);
  sphere(0.2, 8.0, 1.5, 0.6); // ears
  sphere(0.2, 8.0, -1.5, 0.6);
}

function build(w: VoxelWriter): void {
  // the pier the statue stands on, down to the bay floor, and its plinth
  w.cylinder([0, LEVELS.bayFloor, 0], 9, LAND - LEVELS.bayFloor, M.Paving);
  w.cylinder([0, LAND, 0], 3.2, PLINTH, M.Stone);
  statue(w, 1, LAND + PLINTH);

  // water jet: a parabola from the mouth down to the water, ~9 m ahead
  const x0 = 3.2, yMouth = LAND + PLINTH + 5.6, c = 0.1045;
  let prev: Vec3 = [x0, yMouth, 0];
  for (let x = x0 + 1; x <= 12.7; x += 1) {
    const y = yMouth - c * (x - x0) * (x - x0);
    w.tube(prev, [x, y, 0], 0.8, M.White);
    prev = [x, y, 0];
  }

  // the cub: a 40% copy (3.4 m, so it still reads at 1 m voxels) on a small plinth at the statue's left
  w.box([-2, LAND, 6], [0, LAND + 1, 8], M.Stone);
  statue(w, 0.4, LAND + 1, [-1, 0, 7]);
}

export const merlion: Landmark = {
  id: 'merlion',
  layer: 'backdrop',
  placement: {
    lat: 1.2869451,
    lon: 103.8544129,
    rotY: -0.5107, // +x towards the origin (Marina Bay Sands), bearing 29 deg south of east
    replacesOsm: ['way/164881352'],
  },
  build,
};
