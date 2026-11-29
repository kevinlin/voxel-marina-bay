import { LEVELS } from '../config';
import type { Landmark, Vec2, Vec3 } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

/**
 * ArtScience Museum: a lotus of 10 fingers around a central bowl, on a lobed base.
 *
 * Local frame: origin = centre of the OSM relation's bounding box, +x east, +z south, y = metres above the bay surface
 * (land = +2). rotY = 0, so the base outline below is already in this frame.
 *
 * From OSM relation/14314416: the centre, the base outline (way/261191086, simplified to 0.6 m) and the 10 finger
 * azimuths (read off the cluster of building:part ways that point the same way). OSM tags the fingers as stepped roofs
 * no higher than 26 m, so the 60 m tallest finger is the design spec; OSM only ranks the fingers (tallest = the one
 * facing the bay, to the north) and the heights below keep that order.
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

// way/261191086, local metres
const BASE_OUTLINE: Vec2[] = [
  [-11.6, 26.1], [-13.6, 28.7], [-25, 25.3], [-25.2, 19.4], [-30.8, 21.8], [-38.4, 10.7], [-34.8, 5.7], [-40.1, 4.6],
  [-40.1, -7.8], [-35.5, -10.5], [-39.6, -15.3], [-31.9, -25.7], [-26.7, -24.6], [-26.7, -32.1], [-14.2, -35.7],
  [-16.8, -20.9], [-9.5, -34.9], [-6.9, -35], [-4.9, -32.7], [-3.7, -34.9], [-4.1, -39.1], [-7.3, -43.8], [2.3, -41.9],
  [12.6, -37.2], [7.6, -29], [9.7, -30], [11, -28.4], [17.8, -28.5], [21.6, -25.8], [24, -27.1], [27.9, -22.7],
  [30.9, -17.6], [29, -15.3], [22.6, -11.4], [31.5, -8], [36.9, -3.6], [40, -3.1], [39.7, 9.1], [22.2, 8.9], [34.5, 26.2],
  [27.9, 35.7], [9.2, 24.5], [9.9, 42], [-1.5, 46.1],
];

/** [azimuth in degrees (atan2(z, x) in the local frame), top height in metres] */
const FINGERS: [number, number][] = [
  [-176, 50], [-149, 50], [-126, 50], [-90, 60], [-43, 58], [1, 56], [45, 54], [86, 53], [128, 50], [157, 50],
];

const BASE_TOP = 9; // roof slab of the base: y in [8, 9)
const RHO0 = 11; // finger axis starts this far from the centre ...
const Y0 = 7; // ... at this height (inside the base roof slab)
const PHI = (70 * Math.PI) / 180; // elevation of a finger axis
const A0 = 5, A1 = 3; // tangential semi-axis at base / tip
const B0 = 2.5, B1 = 1.5; // semi-axis in the radial-vertical plane at base / tip
const WALL = 1; // finger shell thickness
const BOWL = { y: 22, r: 13, wall: 1.2 };

function finger(w: VoxelWriter, azDeg: number, top: number): void {
  const az = (azDeg * Math.PI) / 180;
  const ux = Math.cos(az), uz = Math.sin(az); // radial
  const tx = -uz, tz = ux; // tangential
  const cp = Math.cos(PHI), sp = Math.sin(PHI);
  const y1 = top - B1 * cp; // top of the flat tip cap = y1 + B1 cos(phi)
  const len = (y1 - Y0) / sp;
  const rho1 = RHO0 + len * cp;
  const m = Math.max(A0, B0) + 0.5;
  const ex = [RHO0 * ux, rho1 * ux], ez = [RHO0 * uz, rho1 * uz];
  const min: Vec3 = [Math.min(...ex) - m, Y0 - m, Math.min(...ez) - m];
  const max: Vec3 = [Math.max(...ex) + m, top + 0.5, Math.max(...ez) + m];
  w.fill(min, max, (p) => {
    const rho = p[0] * ux + p[2] * uz - RHO0;
    const q = p[0] * tx + p[2] * tz;
    const dy = p[1] - Y0;
    const s = rho * cp + dy * sp;
    if (s < 0 || s > len) return 0;
    const n = -rho * sp + dy * cp;
    const f = s / len;
    const a = A0 + (A1 - A0) * f;
    const b = B0 + (B1 - B0) * f;
    if ((q / a) ** 2 + (n / b) ** 2 > 1) return 0;
    // hollow shell, closed at the tip, open at the base (inside the base)
    const ia = a - WALL, ib = b - WALL;
    const hollow = s < len - WALL && (q / ia) ** 2 + (n / ib) ** 2 < 1;
    return hollow ? 0 : M.ArtSkin;
  });
}

function build(w: VoxelWriter): void {
  const land = LEVELS.land;
  // base: anchor footing, floor slab, white walls, roof slab
  w.prism(BASE_OUTLINE, land - 0.5, land, M.Anchor);
  w.prism(BASE_OUTLINE, land, land + 1, M.Concrete);
  w.prism(BASE_OUTLINE, land + 1, BASE_TOP - 1, M.ArtSkin, { shell: 1.5 });
  w.prism(BASE_OUTLINE, BASE_TOP - 1, BASE_TOP, M.Concrete);

  // central bowl: a hemispherical white shell resting on the roof slab
  const { y: by, r, wall } = BOWL;
  w.fill([-r, BASE_TOP - 0.5, -r], [r, by + 0.5, r], (p) => {
    const d = Math.hypot(p[0], p[1] - by, p[2]);
    return p[1] <= by && d <= r && d > r - wall ? M.ArtSkin : 0;
  });

  for (const [az, top] of FINGERS) finger(w, az, top);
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
