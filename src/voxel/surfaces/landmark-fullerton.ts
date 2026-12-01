// Render variants for the Fullerton Hotel (src/landmarks/fullerton.ts). Gameplay numbers come from `base`.
import type { Surface } from '../materials';

export const FULLERTON_SURFACES: Surface[] = [
  // Warm cream granite ashlar. Absolute colour: `rgb` is the mean of the generated swatch, which covers `tile` metres.
  { name: 'FullertonGranite', base: 'Stone', layer: 'fullerton-granite', colour: 'absolute', rgb: [214, 198, 168], tile: 8, roughness: 0.85, metalness: 0 },
  // Window bands and the front recess: dark warm grey, not black. Shares the Frame layer, tinted by `rgb`.
  { name: 'FullertonWindow', base: 'Frame', layer: 'Frame', rgb: [74, 66, 62], tile: 2, roughness: 0.3, metalness: 0.1 },
];
