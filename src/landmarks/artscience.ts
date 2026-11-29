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
  [-13, -15], [13, -15], [18, -10], [18, 10], [13, 15], [-13, 15], [-18, 10], [-18, -10],
];

/** [azimuth in degrees (atan2(z, x)), top height, radial reach at the cap centre, optional window sill] */
const FINGERS = [
  [-176, 50, 44], [-149, 50, 40], [-126, 50, 43], [-90, 60, 40, 25], [-43, 58, 40],
  [1, 56, 43, 25], [45, 54, 45], [86, 53, 46], [128, 50, 44], [157, 50, 41],
] as const;

export const ARTSCIENCE_PETALS = FINGERS.map(([azimuth, top, reach, sill]) => {
  const angle = (azimuth * Math.PI) / 180;
  const tip: Vec3 = [reach * Math.cos(angle), top - 1.5, reach * Math.sin(angle)];
  return { angle, top, reach, tip, sill };
});

const ROOT_Y = 14;
const ROOT_RADIUS = 10;
const MAX_HALF_WIDTH = 14.5;
const CAMBER = 2;
const WALL = 2;
const DISH_RADIUS = 22;

function petal(w: VoxelWriter, { angle, top, reach, tip, sill }: (typeof ARTSCIENCE_PETALS)[number]): void {
  const tipY = tip[1];
  // Shorter petals flare earlier. Cache the profile for each 0.5 m course before rasterising.
  const sweep = 2.65 + 0.22 * (60 - top);
  const rows = Array.from({ length: 2 * (top + 1 - ROOT_Y) }, (_, row) => {
    const t = Math.min(1, (row * 0.5 + 0.25) / (tipY - ROOT_Y));
    return {
      spine: reach - (reach - ROOT_RADIUS) * (1 - t) ** sweep,
      width: 5.5 + 9 * Math.sin(0.85 * Math.PI * t ** 0.65),
      depth: 4.5 - 0.5 * t,
    };
  });

  // In the petal's frame, x is radial and z runs across the spoon.
  const frame = w.at([0, 0, 0], -angle);
  const sample = (p: Vec3): number => {
    const y = p[1];
    const row = rows[Math.floor(2 * (y - ROOT_Y))];
    const lateral = Math.abs(p[2]);
    const edge = row.width - lateral;
    if (edge <= 0) return 0;
    const cap = tipY + 0.3 * (p[0] - reach) + 0.09 * p[2];
    if (y > cap) return 0;
    const across = lateral / row.width;
    const radial = p[0] - row.spine + CAMBER * across * across;
    const surface = row.depth - Math.max(0, 2 - edge);
    if (Math.abs(radial) > surface) return 0;

    if (sill !== undefined && y >= sill && y < sill + 4 && lateral < 3.75 && radial > surface - WALL) {
      if (y < sill + 0.5 || y >= sill + 3.5 || lateral >= 3.25) return M.ArtSkin;
      return radial <= surface - 1 ? M.Glass : 0;
    }
    return edge < WALL || Math.abs(radial) >= surface - WALL || y >= cap - WALL ? M.ArtSkin : 0;
  };
  // Limit each scan to the radial reach of an eight-row band.
  for (let start = 0; start < rows.length; start += 8) {
    const end = Math.min(start + 8, rows.length);
    frame.fill(
      [rows[start].spine - 4.5 - CAMBER, ROOT_Y + start * 0.5, -MAX_HALF_WIDTH],
      [rows[end - 1].spine + 4.5, ROOT_Y + end * 0.5, MAX_HALF_WIDTH],
      sample,
    );
  }
}

function build(w: VoxelWriter): void {
  const land = LEVELS.land;
  w.prism(BASE, land - 0.5, land, M.Anchor);
  w.prism(BASE, land, land + 1, M.Concrete);
  w.prism([[-12, -8], [-8, -11], [8, -11], [12, -7], [12, 8], [8, 11], [-9, 11], [-12, 7]],
    land + 1, 15, M.Stone, { shell: 2 });
  for (const x of [-1, 1]) {
    for (const z of [-1, 1]) {
      w.tube([9 * x, land + 3, 7 * z], [14 * x, 16.5, 9 * z], 2.25, M.Steel);
    }
  }
  const entry = w.at([0, 0, 0], Math.PI / 6);
  const glazing: Vec2[] = [[6, -6], [16, -6], [16, 6], [6, 6]];
  entry.prism(glazing, land + 1, 15, M.Glass, { shell: 0.75 });
  for (const y of [6, 10.5, 15]) entry.prism(glazing, y, y + 0.5, M.Frame, { shell: 0.75 });
  for (const z of [-6, -2, 2, 5.5]) entry.box([15.25, land + 1, z], [16, 15.5, z + 0.5], M.Frame);

  // The annular dish falls to the open oculus. Its outer rim meets the petal roots.
  w.fill([-DISH_RADIUS, ROOT_Y, -DISH_RADIUS], [DISH_RADIUS, 25, DISH_RADIUS], (p) => {
    const r2 = p[0] * p[0] + p[2] * p[2];
    if (r2 < 3.5 ** 2 || r2 > DISH_RADIUS ** 2) return 0;
    const surface = 16 + 8 * r2 / DISH_RADIUS ** 2;
    const rim = r2 >= 9 ** 2 && r2 <= 10 ** 2 ? 1 : 0;
    return p[1] <= surface + rim && p[1] > surface - WALL ? M.ArtSkin : 0;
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
