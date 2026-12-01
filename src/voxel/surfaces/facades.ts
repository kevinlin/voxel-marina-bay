// Generic facades for extruded OSM buildings. Render-only: each row copies the gameplay numbers of its base material,
// and `facadeMaterial()` (src/world/registry.ts) picks the variant of the base a building already had. Detail colour
// mode, voxel face axes. Imports types only (surfaces import rule).
import type { Surface } from '../materials';

/** Curtain-wall names, in `seed % 3` order. Base Glass. */
export const CURTAIN_WALLS = ['CurtainBlue', 'CurtainGrey', 'CurtainSilver'] as const;

export const FACADES: Surface[] = [
  { name: 'CurtainBlue', rgb: [84, 122, 150], tile: 6, roughness: 0.08, metalness: 0, base: 'Glass' },
  { name: 'CurtainGrey', rgb: [72, 82, 94], tile: 6, roughness: 0.08, metalness: 0, base: 'Glass' },
  { name: 'CurtainSilver', rgb: [164, 176, 186], tile: 6, roughness: 0.1, metalness: 0, base: 'Glass' },
  { name: 'Residential', rgb: [224, 222, 214], tile: 6, roughness: 0.88, metalness: 0, base: 'White' },
  { name: 'Shophouse', rgb: [228, 210, 176], tile: 8, roughness: 0.88, metalness: 0, base: 'White' },
  { name: 'Masonry', rgb: [152, 134, 116], tile: 4, roughness: 0.88, metalness: 0, base: 'Stone' },
  { name: 'StoneClad', rgb: [172, 166, 156], tile: 6, roughness: 0.7, metalness: 0, base: 'Stone' },
  { name: 'Precast', rgb: [184, 178, 168], tile: 18, roughness: 0.88, metalness: 0, base: 'Concrete' },
];
