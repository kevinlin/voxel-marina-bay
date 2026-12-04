import type { Vec3 } from './types';

export type { Vec2, Vec3 } from './types';

// T1: 1.2834, 103.8607; T2 replaces with the MBS Tower 2 base from OSM
export const ORIGIN: { lat: number; lon: number } = { lat: 1.283589, lon: 103.860688 };

export const WORLD_BOX = { s: 1.274, n: 1.295, w: 103.844, e: 103.873 } as const;

// pavement: render only (raised kerb); physics, colliders and the player stay on `land`
export const LEVELS = { water: 0, land: 2, bayFloor: -6, pavement: 2.15 } as const;

// metres, final (T7). = union of the zone landmarks' voxel extents (MBS x -392.6..69.9 z -290.5..254.5; Helix z to -584.4;
// the IR2 plot reaches z 442.7) and the full extents of the OSM buildings whose centroid falls inside, + 20 m margin (the OSM set
// grows the box east to x 230.9). The 245 m Skyloop fits below the 260 m ceiling. tests/world/zone.test.ts checks fit.
export const ZONE: { voxel: 0.5; min: Vec3; max: Vec3 } = {
  voxel: 0.5,
  min: [-413, -6, -605],
  max: [231, 260, 463],
};

export const BACKDROP = { voxel: 1 } as const;

/** y extent (metres) of a backdrop landmark's own 1 m grid: up to GRID's 300 m so the 280 m hero towers fit. */
export const LANDMARK_Y: [number, number] = [-8, 300];

// The world box projected (src/geo/project.ts cannot be imported here: it imports ORIGIN from this file; the flat
// metres-per-degree below agree with its series within 1 m at this latitude), padded so every backdrop item fits:
// Riverside Point already reaches past the box's west edge (x -1899.6 vs -1858). The minimum corner then moves down to a
// whole number of chunks (32 voxels = 16 m) below ZONE.min, so the zone's chunks keep the alignment they had when the
// grid started at ZONE.min: the Rapier static colliders are built per chunk, and a shifted chunk grid changes contacts
// enough to change how a falling tower lands (tower-fall tests).
const GRID_PAD = 120;
const CHUNK_M = 32 * ZONE.voxel;
const M_PER_DEG_LAT = 110574;
const M_PER_DEG_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
const chunkAlignedBelow = (v: number, anchor: number) => anchor - Math.ceil((anchor - v) / CHUNK_M) * CHUNK_M;
/** Extent of the zone grid (sparse): the projected world box padded 120 m, y from -8 (both chunk-aligned to ZONE.min) to 300. ZONE stays the box built at load. */
export const GRID: { min: Vec3; max: Vec3 } = {
  min: [
    chunkAlignedBelow((WORLD_BOX.w - ORIGIN.lon) * M_PER_DEG_LON - GRID_PAD, ZONE.min[0]),
    chunkAlignedBelow(-8, ZONE.min[1]),
    chunkAlignedBelow(-(WORLD_BOX.n - ORIGIN.lat) * M_PER_DEG_LAT - GRID_PAD, ZONE.min[2]),
  ],
  max: [
    Math.ceil((WORLD_BOX.e - ORIGIN.lon) * M_PER_DEG_LON) + GRID_PAD,
    300,
    Math.ceil(-(WORLD_BOX.s - ORIGIN.lat) * M_PER_DEG_LAT) + GRID_PAD,
  ],
};
