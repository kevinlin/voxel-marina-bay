// Render surfaces for the Gardens by the Bay domes (Flower Dome, Cloud Forest). Pure: types only (C0 import rule).
import type { Surface } from '../materials';

/** Metres covered by the dome-glass swatch; also the tile. */
const DOME_GLASS_SPAN = 12;

export const DOME_SURFACES: Surface[] = [
  // Clear, slightly green-grey glazing in a fine grid. Detail colour: the texel modulates `rgb`.
  { name: 'DomeGlass', rgb: [158, 178, 174], tile: DOME_GLASS_SPAN, roughness: 0.06, metalness: 0, layer: 'dome-glass', colour: 'detail', base: 'Glass' },
  // Light grey steel arches of the diagrid.
  { name: 'DomeRib', rgb: [190, 194, 196], tile: 2, roughness: 0.45, metalness: 0.3, layer: 'Frame', base: 'Frame' },
];
