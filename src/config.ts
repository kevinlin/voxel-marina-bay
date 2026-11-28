import type { Vec3 } from './types';

export type { Vec2, Vec3 } from './types';

// T1: 1.2834, 103.8607; T2 replaces with the MBS Tower 2 base from OSM
export const ORIGIN: { lat: number; lon: number } = { lat: 1.283589, lon: 103.860688 };

export const WORLD_BOX = { s: 1.274, n: 1.295, w: 103.844, e: 103.873 } as const;

export const LEVELS = { water: 0, land: 2, bayFloor: -6 } as const;

// metres, final (T7). = union of the zone landmarks' voxel extents (MBS x -392.6..69.9 z -290.5..254.5; Helix z to -584.4;
// IR2 site z to 442.4) and the full extents of the OSM buildings whose centroid falls inside, + 20 m margin (the OSM set
// grows the box east to x 230.9). tests/world/zone.test.ts checks no landmark or building is clipped by it.
export const ZONE: { voxel: 0.5; min: Vec3; max: Vec3 } = {
  voxel: 0.5,
  min: [-413, -6, -605],
  max: [231, 230, 463],
};

export const BACKDROP = { voxel: 1 } as const;
