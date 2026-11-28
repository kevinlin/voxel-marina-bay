import type { Landmark, Vec2 } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

/**
 * Louis Vuitton Island Maison: a two-storey glass-and-steel pavilion on piles in the bay, joined to the promenade by a
 * short walkway.
 *
 * Placement is an inference, not a tagged fact. raw.json has no Louis Vuitton element, but way/172013197 "Crystal
 * Pavilion North" (building=retail, height 14) is a pavilion standing in the water ~38 m off the shore, and its 1,313 m2
 * footprint over two floors matches the research doc's ~2,300 m2. It is used as the footprint and replaced.
 *
 * Local frame: origin = mean of that way's vertices, rotY = 0 (+x east, +z south), y = metres above the bay (water 0, land +2).
 * The shore east of the pavilion is ~40 m away at this latitude (relation/9542146, Marina Reservoir).
 */

// way/172013197, local metres (closing point dropped)
const OUTLINE: Vec2[] = [
  [-6.3, -35.3], [-18.4, -8], [-11.2, 8.4], [-5.1, 8.3], [-3.9, 8.3], [-4.1, 14.7], [-3.8, 19.6], [-3.7, 21.9],
  [3.5, 21.6], [4.5, 19.7], [5.5, 17.9], [23.3, -14.6], [19.3, -23.7], [0.2, -23.8], [0.1, -35.2],
];

const FLOOR = { y0: 0.5, y1: 2 }; // pavilion floor slab; top flush with the promenade (+2)
const ROOF = { y0: 13, y1: 14 }; // OSM height 14
const MID = 7; // upper floor slab y in [7, 7.5)
const LINK_Z = -14.6; // the walkway leaves the pavilion's east tip
const LINK_END = 48; // lands on the promenade (shore is at x ~ 40)

function inside(poly: Vec2[], x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

function distToEdges(poly: Vec2[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, az] = poly[j], [bx, bz] = poly[i];
    const ex = bx - ax, ez = bz - az;
    const l2 = ex * ex + ez * ez;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2));
    best = Math.min(best, Math.hypot(x - ax - t * ex, z - az - t * ez));
  }
  return best;
}

/** a 1 m pile from the bay floor to `top`, on a 2 m anchor footing at y = -6 */
function pile(w: VoxelWriter, x: number, z: number, top: number): void {
  w.box([x - 1, -6, z - 1], [x + 1, -5.5, z + 1], M.Anchor);
  w.box([x - 0.5, -5.5, z - 0.5], [x + 0.5, top, z + 0.5], M.Concrete);
}

function build(w: VoxelWriter): void {
  // piles under the pavilion on a 7 m grid, kept clear of the edge so each sits wholly under the slab
  for (let x = -21; x <= 25; x += 7) {
    for (let z = -35; z <= 23; z += 7) {
      if (inside(OUTLINE, x, z) && distToEdges(OUTLINE, x, z) > 1.5) pile(w, x, z, FLOOR.y0 + 0.5);
    }
  }
  w.prism(OUTLINE, FLOOR.y0, FLOOR.y1, M.Concrete);

  // walkway to the promenade: deck on two piles in the water, rails, anchored landing pad on dry land
  w.box([21, 1, LINK_Z - 2], [LINK_END, 2, LINK_Z + 2], M.Concrete);
  pile(w, 29, LINK_Z, 1.5);
  pile(w, 35, LINK_Z, 1.5);
  w.box([21, 2, LINK_Z - 2], [LINK_END, 3, LINK_Z - 1.5], M.Steel);
  w.box([21, 2, LINK_Z + 1.5], [LINK_END, 3, LINK_Z + 2], M.Steel);
  w.box([41, 1, LINK_Z - 2], [LINK_END, 2, LINK_Z + 2], M.Anchor);

  // upper floor, then the glazing, a dark frame band at the upper floor, steel columns and the steel roof
  w.prism(OUTLINE, MID, MID + 0.5, M.Concrete);
  w.prism(OUTLINE, FLOOR.y1, ROOF.y0, M.Glass, { shell: 0.5 });
  w.prism(OUTLINE, MID - 0.5, MID + 0.5, M.Frame, { shell: 1 });
  for (let i = 0; i < OUTLINE.length; i++) {
    const a = OUTLINE[i], b = OUTLINE[(i + 1) % OUTLINE.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 5));
    for (let k = 0; k < n; k++) {
      const x = a[0] + ((b[0] - a[0]) * k) / n, z = a[1] + ((b[1] - a[1]) * k) / n;
      w.box([x - 0.5, FLOOR.y1, z - 0.5], [x + 0.5, ROOF.y0, z + 0.5], M.Steel);
    }
  }
  w.prism(OUTLINE, ROOF.y0, ROOF.y1, M.Steel);
}

export const lvMaison: Landmark = {
  id: 'lv-maison',
  layer: 'zone',
  placement: { lat: 1.2850786, lon: 103.8585538, rotY: 0, replacesOsm: ['way/172013197'] },
  build,
};
