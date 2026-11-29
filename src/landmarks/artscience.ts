import { LEVELS } from '../config';
import type { Landmark, Vec2, Vec3 } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

/**
 * ArtScience Museum: ten curved petals around a rainwater dish on a raised base.
 *
 * Local frame: origin = centre of the OSM relation's bounding box, +x east, +z south, y = metres above the bay surface
 * (land = +2). rotY = 0.
 *
 * The centre, azimuths and height order come from OSM relation/14314416. The petal profiles and smaller
 * base follow the bay and aerial photos, with the tallest petal at the specified 60 m.
 */

const MEMBER_WAYS = [
  261191086, 827855854, 827855864, 827855865, 827855866, 827855867, 827855868, 827855869, 827855870, 827855856,
  827855857, 827855858, 827855859, 827855860, 827855861, 827855862, 827855863, 827855896, 827855897, 827855898,
  827855899, 827855900, 827855901, 827855903, 827855888, 827855889, 827855890, 827855891, 827855892, 827855893,
  827855894, 827855895, 827855883, 827855884, 827855885, 827855886, 827855887, 827855928, 827855929, 827855930,
  827855920, 827855921, 827855922, 827855923, 827855924, 827855925, 827855926, 827855927, 827855912, 827855913,
  827855914, 827855915, 827855916, 827855917, 827855918, 827855919, 827855904, 827855905, 827855906, 827855907,
  827855908, 827855910, 827855911,
];

const BASE: Vec2[] = [
  [-10, -11], [10, -11], [14, -7], [14, 7], [10, 11], [-10, 11], [-14, 7], [-14, -7],
];

/** [azimuth in degrees (atan2(z, x)), top height, radial reach at the cap centre] */
const FINGERS = [
  [-176, 50, 36], [-149, 50, 30], [-126, 50, 35], [-90, 60, 38], [-43, 58, 36],
  [1, 56, 36], [45, 54, 37], [86, 53, 39], [128, 50, 36], [157, 50, 31],
] as const;

export const ARTSCIENCE_PETALS = FINGERS.map(([azimuth, top, reach]) => {
  const angle = (azimuth * Math.PI) / 180;
  const tip: Vec3 = [reach * Math.cos(angle), top - 1, reach * Math.sin(angle)];
  return { angle, reach, tip };
});

const ROOT_Y = 9.5;
const ROOT_RADIUS = 8.5;
const ROOT_HALF_WIDTH = 3.5;
const MAX_HALF_WIDTH = 10;
const WALL = 1.5;
const DISH_RADIUS = 18;

function petal(w: VoxelWriter, { angle, reach, tip }: (typeof ARTSCIENCE_PETALS)[number]): void {
  const tipY = tip[1];
  // In the petal's frame, x is radial and z runs across the spoon.
  const frame = w.at([0, 0, 0], -angle);
  frame.fill([0, ROOT_Y, -MAX_HALF_WIDTH], [reach + 4, tipY + 2, MAX_HALF_WIDTH], ([radius, y, lateral]) => {
    const t = Math.min(1, (y - ROOT_Y) / (tipY - ROOT_Y));
    const halfWidth = ROOT_HALF_WIDTH + (MAX_HALF_WIDTH - ROOT_HALF_WIDTH) * Math.sin(0.78 * Math.PI * t);
    if (Math.abs(lateral) > halfWidth) return 0;
    const across = lateral / halfWidth;
    // The lower sweep leans out quickly and turns upright. The edges curl toward the dish.
    const spine = reach - (reach - ROOT_RADIUS) * (1 - t) ** 2.5;
    const camber = (1.5 + 2 * t) * across ** 4;
    const depth = radius - spine + camber;
    const halfDepth = 3.5 - 0.7 * t;
    const cap = tipY + 0.22 * (radius - reach) + 0.07 * lateral;
    if (y > cap || across ** 4 + (depth / halfDepth) ** 2 > 1) return 0;
    const cavity = (lateral / (halfWidth - WALL)) ** 4 + (depth / (halfDepth - WALL)) ** 2 < 1;
    return cavity && y < cap - WALL ? 0 : M.ArtSkin;
  });
}

function build(w: VoxelWriter): void {
  const land = LEVELS.land;
  w.prism(BASE, land - 0.5, land, M.Anchor);
  w.prism(BASE, land, land + 0.5, M.Concrete);
  w.prism([[-5, -9.5], [5, -9.5], [5, 6], [-5, 6]], land + 0.5, 9, M.Glass, { shell: 0.5 });
  for (const x of [-1, 1]) {
    for (const z of [-1, 1]) {
      w.tube([8 * x, land + 1.5, 5 * z], [12 * x, 12, 6 * z], 1.5, M.Concrete);
    }
  }

  // The annular dish falls to the open oculus. Its outer rim meets the petal roots.
  w.fill([-DISH_RADIUS, 7, -DISH_RADIUS], [DISH_RADIUS, 18, DISH_RADIUS], ([x, y, z]) => {
    const r2 = x * x + z * z;
    if (r2 < 3.5 ** 2 || r2 > DISH_RADIUS ** 2) return 0;
    const surface = 8.5 + 9 * r2 / DISH_RADIUS ** 2;
    const rim = r2 >= 8.5 ** 2 && r2 <= 9.5 ** 2 ? 1.5 : 0;
    return y <= surface + rim && y > surface - WALL ? M.ArtSkin : 0;
  });

  for (const shape of ARTSCIENCE_PETALS) petal(w, shape);
}

export const artscience: Landmark = {
  id: 'artscience',
  layer: 'zone',
  placement: {
    lat: 1.2860633,
    lon: 103.8592603,
    rotY: 0,
    replacesOsm: ['relation/14314416', ...MEMBER_WAYS.map((id) => `way/${id}`)],
  },
  build,
};
