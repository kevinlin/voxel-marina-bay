// Render variants appended to MATERIALS after the base rows. Files here import only types and pure geometry,
// never src/voxel/materials.ts at runtime, so materials.ts can import this module without a cycle.
import type { Surface } from '../materials';

import { DOME_SURFACES } from './landmark-domes';

export const SURFACES: Surface[] = [...DOME_SURFACES];
