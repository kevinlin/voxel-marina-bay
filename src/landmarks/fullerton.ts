import { LEVELS } from '../config';
import type { Landmark } from '../types';
import { M, materialId } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';
import { FULLERTON_LETTERING } from './fullerton-lettering';
import { paintLogo } from './towers/kit';

// The Fullerton Hotel (the old General Post Office): a neo-classical granite block, 37 m, with a two-storey Doric
// colonnade across its front and a taller portico with a pediment in the middle. OSM way/46595395: a block
// 83 x 119 m (minimum bounding rectangle). Local frame: origin at the block centre, +x is the front (facing the
// bay), z runs along the 119 m facade. y is absolute (water 0, land +2); the writer's rotY turns it to the OSM
// orientation. Walls and the portico are warm cream granite (FullertonGranite), window bands and the front recess a dark
// warm grey (FullertonWindow); "THE FULLERTON HOTEL" is painted on the portico frieze last.

const LAND = LEVELS.land;
const HX = 41.5; // half depth
const HZ = 59.5; // half width
const WALL = 2;
const FLOOR = 4; // storey height
const GRANITE = materialId('FullertonGranite');
const WINDOW = materialId('FullertonWindow');
const ROOF = LAND + 34; // roof slab occupies ROOF..ROOF+1, parapet one more: top at LAND + 36 = 38

function build(w: VoxelWriter): void {
  // walls: a hollow ring of granite with a courtyard in the middle; dark window bands on every storey,
  // the whole front below the colonnade entablature is a dark recess
  w.fill([-HX, 0, -HZ], [HX, ROOF, HZ], ([x, y, z]) => {
    if (Math.abs(x) < HX - WALL && Math.abs(z) < HZ - WALL) return 0;
    if (y < LAND) return GRANITE;
    const front = x >= HX - WALL;
    if (front && y < LAND + 12) return WINDOW;
    const inRow = (y - LAND) % FLOOR;
    const along = front || x <= -HX + WALL ? z : x; // coordinate along this wall
    const nearCorner = Math.abs(Math.abs(x) - HX) < 4 && Math.abs(Math.abs(z) - HZ) < 4;
    if (inRow >= 1 && inRow < 3 && !nearCorner && ((Math.floor(along) % 3) + 3) % 3 === 1) return WINDOW;
    return GRANITE;
  });

  // flat roof with a granite parapet
  w.box([-HX, ROOF, -HZ], [HX, ROOF + 1, HZ], M.Roof);
  w.fill([-HX, ROOF + 1, -HZ], [HX, ROOF + 2, HZ], ([x, , z]) => (Math.abs(x) >= HX - 1 || Math.abs(z) >= HZ - 1 ? GRANITE : 0));

  // colonnade: a column every 4 m, floor to entablature, one metre wide, standing 2 m clear of the wall
  for (let z = -HZ + 3.5; z < HZ - 2; z += 4) w.box([HX + 1.5, LAND, Math.floor(z)], [HX + 2.5, LAND + 10, Math.floor(z) + 1], GRANITE);
  w.box([HX + 0.5, LAND + 10, -HZ + 2], [HX + 3.5, LAND + 13, HZ - 2], GRANITE);

  // portico: seven taller columns, entablature and a triangular pediment
  for (let z = -12; z <= 12; z += 4) w.box([HX + 4.5, LAND, z], [HX + 5.5, LAND + 10, z + 1], GRANITE);
  w.box([HX + 0.5, LAND + 10, -14], [HX + 6.5, LAND + 13, 14], GRANITE);
  w.fill([HX + 0.5, LAND + 13, -14], [HX + 6.5, LAND + 18, 14], ([, y, z]) => (Math.abs(z) < 14 * (1 - (y - LAND - 13) / 5) ? GRANITE : 0));

  paintLogo(w, FULLERTON_LETTERING);
}

export const fullerton: Landmark = {
  id: 'fullerton',
  layer: 'backdrop',
  placement: {
    lat: 1.2862164,
    lon: 103.8530643,
    rotY: -0.5281, // +x (the front) faces east-south-east at 30.3 deg, towards the bay
    replacesOsm: ['way/46595395'],
  },
  build,
};
