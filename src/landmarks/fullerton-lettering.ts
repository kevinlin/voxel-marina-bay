import type { Surface } from '../voxel/materials';
import { logoOnWall } from './towers/geometry';

// "THE FULLERTON HOTEL" in gilt capitals on the frieze of the bay-facing portico. Local frame of fullerton.ts:
// the portico entablature's front face is x = 41.5 + 6.5, y 10..13 above land, z -14..14. Walking +z along it keeps
// the outside (+x) on the left, so the artwork reads left to right as seen from the bay. The line is about 20 m long
// (artwork aspect 11.83, so 1.7 m high), centred on the frieze.
const SUBSTRATE = 'FullertonGranite';
const SUBSTRATE_RGB: Surface['rgb'] = [218, 209, 197]; // keep equal to the FullertonGranite row (checked by the test)

// logoOnWall only knows the base substrates, so it is asked for Stone (FullertonGranite's base) and the row is
// then re-pointed at FullertonGranite, the material that is actually under the ink.
export const FULLERTON_LETTERING: Surface[] = logoOnWall({
  name: 'fullerton-lettering',
  layer: 'logo-fullerton-hotel',
  origin: { lat: 1.2862164, lon: 103.8530643 }, // the placement point of fullerton.ts
  rotY: -0.5281,
  a: [48, -14],
  b: [48, 14],
  centre: 11.5, // metres above land
  width: 20,
  aspect: 11.83,
  substrates: ['Stone'],
}).map((row) => ({
  ...row,
  name: `fullerton-lettering@${SUBSTRATE}`,
  rgb: SUBSTRATE_RGB,
  logo: { ...row.logo!, wall: SUBSTRATE },
}));
