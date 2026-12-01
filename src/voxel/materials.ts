import type { Vec2, Vec3 } from '../types';
import { SURFACES } from './surfaces/index';

export const M = {
  Air: 0,
  Anchor: 1,
  Concrete: 2,
  Steel: 3,
  Glass: 4,
  Frame: 5,
  Stone: 6,
  White: 7,
  Foliage: 8,
  Paving: 9,
  Roof: 10,
  Trunk: 11,
  Soil: 12,
  MbsGlass: 13,
  SkyPark: 14,
  ArtSkin: 15,
  EspFin: 16,
  HelixSteel: 17,
  Supertree: 18,
} as const;

/** A logo rectangle on a wall, in world metres. The artwork maps once over it, read from outside. */
export interface LogoRect {
  /** Material name of the wall voxels this logo sits on; shown where the logo has no ink. */
  wall: string;
  /** Bottom-left corner of the artwork as seen from outside. */
  origin: Vec3;
  /** Metres along the wall (toward image right). */
  width: number;
  /** Metres up. */
  height: number;
  /** World (x, z) unit outward normal of the wall. */
  outward: Vec2;
}

export interface MaterialDef {
  name: string;
  rgb: [number, number, number];
  strength: number;
  rocketResist: number;
  shatters: boolean;
  density: number;
  price: number;
  /** Texture repeat size in metres. */
  tile: number;
  roughness: number;
  metalness: number;
  /** Texture layer name in public/tex/voxel-textures.json. Default: `name`. Several materials may share one. */
  layer?: string;
  /** 'absolute': the layer texel is the albedo, and `rgb` is the layer's mean colour. Default 'detail'. */
  colour?: 'detail' | 'absolute';
  /** Vertical faces map along this world direction (radians; image right = (cos a, 0, sin a)); v = world y. Default: voxel face axes. */
  wallAngle?: number;
  logo?: LogoRect;
  /** Id of the material whose gameplay numbers this row copies. Base rows point at themselves. */
  base: number;
}

/** A render variant declared outside this file (src/voxel/surfaces/). Gameplay numbers are copied from `base`. */
export type Surface = Omit<MaterialDef, 'strength' | 'rocketResist' | 'shatters' | 'density' | 'price' | 'base'> & {
  base: keyof typeof M;
};

// Indexed by material id. strength is T4's to tune, price is T10's; values are placeholders.
// Anchor is the only material that never breaks and the only one collapse treats as ground.
const BASE: MaterialDef[] = [
  { name: 'Air', rgb: [0, 0, 0], strength: 0, rocketResist: 0, shatters: false, density: 0, price: 0, tile: 1, roughness: 0.88, metalness: 0, base: M.Air },
  { name: 'Anchor', rgb: [92, 88, 82], strength: Infinity, rocketResist: Infinity, shatters: false, density: 1, price: 0, tile: 4, roughness: 0.88, metalness: 0, base: M.Anchor },
  { name: 'Concrete', rgb: [178, 170, 158], strength: 12, rocketResist: 0, shatters: false, density: 2.4, price: 3200, tile: 4, roughness: 0.88, metalness: 0, base: M.Concrete },
  { name: 'Steel', rgb: [96, 102, 110], strength: 36, rocketResist: 1, shatters: false, density: 7.8, price: 9000, tile: 2, roughness: 0.5, metalness: 0.25, base: M.Steel },
  { name: 'Glass', rgb: [120, 148, 168], strength: 0.25, rocketResist: 0, shatters: true, density: 2.5, price: 5200, tile: 3, roughness: 0.08, metalness: 0, base: M.Glass },
  { name: 'Frame', rgb: [44, 48, 54], strength: 4, rocketResist: 0, shatters: false, density: 2.7, price: 6400, tile: 2, roughness: 0.5, metalness: 0.3, base: M.Frame },
  { name: 'Stone', rgb: [150, 146, 140], strength: 14, rocketResist: 0, shatters: false, density: 2.6, price: 3800, tile: 2, roughness: 0.88, metalness: 0, base: M.Stone },
  { name: 'White', rgb: [236, 236, 232], strength: 8, rocketResist: 0, shatters: false, density: 2.0, price: 3500, tile: 3, roughness: 0.88, metalness: 0, base: M.White },
  { name: 'Foliage', rgb: [72, 130, 60], strength: 1, rocketResist: 0, shatters: false, density: 0.3, price: 120, tile: 2, roughness: 0.88, metalness: 0, base: M.Foliage },
  { name: 'Paving', rgb: [190, 190, 186], strength: 6, rocketResist: 0, shatters: false, density: 2.2, price: 900, tile: 2, roughness: 0.88, metalness: 0, base: M.Paving },
  { name: 'Roof', rgb: [118, 112, 108], strength: 5, rocketResist: 0, shatters: false, density: 1.5, price: 2400, tile: 4, roughness: 0.88, metalness: 0, base: M.Roof },
  { name: 'Trunk', rgb: [64, 52, 44], strength: 4, rocketResist: 0, shatters: false, density: 0.8, price: 400, tile: 2, roughness: 0.88, metalness: 0, base: M.Trunk },
  { name: 'Soil', rgb: [110, 90, 70], strength: 3, rocketResist: 0, shatters: false, density: 1.6, price: 60, tile: 4, roughness: 0.88, metalness: 0, base: M.Soil },
  // Copies of the material they replace for gameplay; only the render fields differ (one texture layer per id).
  { name: 'MbsGlass', rgb: [120, 148, 168], strength: 0.25, rocketResist: 0, shatters: true, density: 2.5, price: 5200, tile: 6.4, roughness: 0.08, metalness: 0, base: M.Glass },
  { name: 'SkyPark', rgb: [236, 236, 232], strength: 8, rocketResist: 0, shatters: false, density: 2.0, price: 3500, tile: 6, roughness: 0.5, metalness: 0.3, base: M.White },
  { name: 'ArtSkin', rgb: [236, 236, 232], strength: 8, rocketResist: 0, shatters: false, density: 2.0, price: 3500, tile: 6, roughness: 0.55, metalness: 0, base: M.White },
  { name: 'EspFin', rgb: [150, 146, 140], strength: 14, rocketResist: 0, shatters: false, density: 2.6, price: 3800, tile: 3, roughness: 0.4, metalness: 0.8, base: M.Stone },
  { name: 'HelixSteel', rgb: [96, 102, 110], strength: 36, rocketResist: 1, shatters: false, density: 7.8, price: 9000, tile: 2, roughness: 0.35, metalness: 0.9, base: M.Steel },
  { name: 'Supertree', rgb: [72, 130, 60], strength: 1, rocketResist: 0, shatters: false, density: 0.3, price: 120, tile: 4, roughness: 0.88, metalness: 0, base: M.Foliage },
];

const GAMEPLAY = ['strength', 'rocketResist', 'shatters', 'density', 'price'] as const;

function resolve(s: Surface): MaterialDef {
  const base = BASE[M[s.base]];
  const row = { ...s, base: M[s.base] } as MaterialDef;
  for (const k of GAMEPLAY) (row as unknown as Record<string, unknown>)[k] = base[k];
  return row;
}

/** Indexed by material id: the base rows above, then every surface from src/voxel/surfaces/ in declaration order. */
export const MATERIALS: MaterialDef[] = [...BASE, ...SURFACES.map(resolve)];

const ids = new Map(MATERIALS.map((m, id) => [m.name, id]));

/** Material id by name; throws on an unknown name. */
export function materialId(name: string): number {
  const id = ids.get(name);
  if (id === undefined) throw new Error(`unknown material: ${name}`);
  return id;
}
