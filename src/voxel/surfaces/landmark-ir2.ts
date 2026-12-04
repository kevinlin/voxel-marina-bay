// Render variants for the hotel tower, Skyloop and arena. Gameplay values come from the base rows.
import type { Surface } from '../materials';

export const IR2_SURFACES: Surface[] = [
  { name: 'Ir2Wing', rgb: [115, 143, 146], tile: 8, roughness: 0.12, metalness: 0, layer: 'ir2-wing', base: 'Glass' },
  { name: 'Ir2Spine', rgb: [230, 228, 218], tile: 6, roughness: 0.72, metalness: 0, layer: 'ir2-spine', base: 'White' },
  { name: 'Ir2Hull', rgb: [224, 220, 204], tile: 5, roughness: 0.45, metalness: 0.35, layer: 'ir2-hull', base: 'White' },
  { name: 'Ir2HullLower', rgb: [213, 209, 193], tile: 5, roughness: 0.45, metalness: 0.35, layer: 'ir2-hull-lower', base: 'White' },
  { name: 'Ir2Glass', rgb: [156, 170, 163], tile: 8, roughness: 0.08, metalness: 0, layer: 'ir2-glass', base: 'Glass' },
  { name: 'Ir2Pool', rgb: [59, 158, 173], tile: 5, roughness: 0.12, metalness: 0, layer: 'ir2-pool', base: 'Glass' },
  // Arena: the silver ribbed pillow roof, and the pale metal wall that closes the back of the bowl.
  { name: 'Ir2ArenaRoof', rgb: [196, 202, 208], tile: 6, roughness: 0.38, metalness: 0.45, layer: 'ir2-arena-roof', base: 'White' },
  { name: 'Ir2ArenaWall', rgb: [182, 190, 196], tile: 6, roughness: 0.55, metalness: 0.25, layer: 'ir2-arena-wall', base: 'White' },
];
