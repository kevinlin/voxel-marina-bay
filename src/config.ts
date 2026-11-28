import type { Vec3 } from './types';

export type { Vec2, Vec3 } from './types';

// T1: 1.2834, 103.8607; T2 replaces with the MBS Tower 2 base from OSM
export const ORIGIN: { lat: number; lon: number } = { lat: 1.283589, lon: 103.860688 };

export const WORLD_BOX = { s: 1.274, n: 1.295, w: 103.844, e: 103.873 } as const;

export const LEVELS = { water: 0, land: 2, bayFloor: -6 } as const;

// metres; T1 placeholder [-300,-6,-560]..[300,230,250]; T7 finalises
export const ZONE: { voxel: 0.5; min: Vec3; max: Vec3 } = {
  voxel: 0.5,
  min: [-300, -6, -560],
  max: [300, 230, 250],
};

export const BACKDROP = { voxel: 1 } as const;
