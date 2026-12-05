// Charge rings as the game's hook returned them (`legRing('T1', 'west', 8)`), so the S5 plan is tested on the real
// geometry, not on a made-up circle. Clear air is how far outward each site's click line is free of voxels
// (the runner measures it with voxelAt before the window; 24 means "at least that far").
import type { RingSite } from '../../trailer/shots';

export const T1_WEST: RingSite[] = [
  { p: [-58.8, 5.3, 69.0], n: [0.4, 0, -0.91] },
  { p: [-52.0, 5.3, 79.4], n: [0.91, 0, 0.4] },
  { p: [-59.0, 5.3, 95.5], n: [0.91, 0, 0.4] },
  { p: [-66.0, 5.3, 111.7], n: [0.91, 0, 0.4] },
  { p: [-74.0, 5.3, 124.8], n: [-0.4, 0, 0.91] },
  { p: [-81.0, 5.3, 114.5], n: [-0.91, 0, -0.4] },
  { p: [-74.0, 5.3, 98.3], n: [-0.91, 0, -0.4] },
  { p: [-67.0, 5.3, 82.1], n: [-0.91, 0, -0.4] },
];

/** Metres of clear air along each site's click line, measured on the real grid. */
export const T1_WEST_CLEAR = [7.8, 0.8, 24, 24, 24, 24, 24, 24];

export const t1WestClear = (s: RingSite): number => {
  const i = T1_WEST.findIndex((r) => r.p[0] === s.p[0] && r.p[2] === s.p[2]);
  return i < 0 ? Infinity : T1_WEST_CLEAR[i];
};
