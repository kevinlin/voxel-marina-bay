import { LEVELS } from '../config';
import type { Landmark, Vec2, Vec3 } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

/**
 * Marina Bay Sands expansion site (IR2), as it might stand in November 2026: a fenced site with an excavation and two
 * tower cranes. There is no progress report to go on, so what is inside the fence is a guess.
 *
 * Placed from way/1229470019 (building=construction, name IR2, "Site of planned expansion of Marina Bay Sands"). Note it
 * lies south-west of the three towers, not east of them as the plan guessed; OSM wins. There is no landuse=construction
 * polygon for it (the neighbouring landuse=construction ways are other parcels and are left alone).
 *
 * Local frame: origin = centroid of that way, rotY = the angle of its minimum bounding rectangle (the site is a
 * 260 x 130 m rectangle with a notch), so +x runs along the long side. y = metres above the bay (land +2).
 *
 * The ground is a mesh (T6) and cannot be dug, so the "excavation" is drawn as a concrete retaining wall 3 m high round
 * a raft with starter bars: it reads as a sunken pit from outside the wall.
 */

// way/1229470019, local metres (closing point dropped)
const SITE: Vec2[] = [
  [-127.8, -47.3], [-129.2, -7.7], [-127.9, 63.6], [129.1, 61.6], [133.1, 50.2], [132.5, -61.4], [49.4, -62.5],
  [49.7, -55.2], [-29.3, -56], [-30.7, -66.8], [-127.2, -69.7],
];

/** where things are inside the site (local metres, x/z); the test reads these */
export const IR2_LAYOUT = {
  basin: { min: [-100, -22] as Vec2, max: [10, 38] as Vec2 },
  cranes: [[62, 10], [-55, -40]] as Vec2[],
};

const LAND = LEVELS.land;
const MAST_TOP = 84;
const JIB = 60;
const COUNTER_JIB = 20;

/** Anchor footing under a ground-level footprint. */
function footing(w: VoxelWriter, min: Vec3, max: Vec3): void {
  w.box([min[0], LAND - 0.5, min[2]], [max[0], LAND, max[2]], M.Anchor);
}

function crane(w: VoxelWriter, x: number, z: number, jibRot: number): void {
  footing(w, [x - 4, 0, z - 4], [x + 4, 0, z + 4]);
  w.box([x - 3.5, LAND, z - 3.5], [x + 3.5, LAND + 2, z + 3.5], M.Concrete); // ballast base
  const c = w.at([x, 0, z]);
  const base = LAND + 2;

  // mast: four 1 m chords, ties and zig-zag bracing every 3 m
  for (const cx of [-1, 1]) for (const cz of [-1, 1]) c.box([cx - 0.5, base, cz - 0.5], [cx + 0.5, MAST_TOP, cz + 0.5], M.Steel);
  for (let y = base, k = 0; y < MAST_TOP; y += 3, k++) {
    const top = Math.min(y + 3, MAST_TOP);
    c.box([-1, y, -1.25], [1, y + 0.5, -0.75], M.Steel);
    c.box([-1, y, 0.75], [1, y + 0.5, 1.25], M.Steel);
    c.box([-1.25, y, -1], [-0.75, y + 0.5, 1], M.Steel);
    c.box([0.75, y, -1], [1.25, y + 0.5, 1], M.Steel);
    const s = k % 2 ? -1 : 1;
    c.tube([-1, y, -s], [-1, top, s], 0.5, M.Steel);
    c.tube([1, y, s], [1, top, -s], 0.5, M.Steel);
    c.tube([-s, y, -1], [s, top, -1], 0.5, M.Steel);
    c.tube([s, y, 1], [-s, top, 1], 0.5, M.Steel);
  }

  // slewing unit and cab
  c.box([-2, MAST_TOP, -2], [2, MAST_TOP + 1, 2], M.Steel);
  c.box([2, MAST_TOP + 1, -1.25], [4.5, MAST_TOP + 3.5, 1.25], M.Frame);

  // jib and counter-jib: triangular lattice (two lower chords, one upper), tower head, pendants, weights, trolley
  const j = w.at([x, 0, z], jibRot);
  const y0 = MAST_TOP + 1; // lower chord height
  const yt = y0 + 2.5; // upper chord height
  const head = y0 + 10;
  const beam = (from: number, to: number) => {
    j.tube([from, y0, -1], [to, y0, -1], 0.5, M.Steel);
    j.tube([from, y0, 1], [to, y0, 1], 0.5, M.Steel);
    j.tube([from, yt, 0], [to, yt, 0], 0.5, M.Steel);
    const step = to > from ? 3 : -3;
    for (let a = from, k = 0; step > 0 ? a < to : a > to; a += step, k++) {
      const b = a + step;
      j.tube([a, y0, -1], [a, y0, 1], 0.5, M.Steel); // cross tie
      j.tube([a, k % 2 ? yt : y0, k % 2 ? 0 : -1], [b, k % 2 ? y0 : yt, k % 2 ? -1 : 0], 0.5, M.Steel);
      j.tube([a, k % 2 ? yt : y0, k % 2 ? 0 : 1], [b, k % 2 ? y0 : yt, k % 2 ? 1 : 0], 0.5, M.Steel);
    }
  };
  beam(0, JIB);
  beam(0, -COUNTER_JIB);
  j.tube([0, y0, 0], [0, head, 0], 0.6, M.Steel); // tower head
  j.tube([0, head, 0], [JIB * 0.5, yt, 0], 0.5, M.Steel);
  j.tube([0, head, 0], [JIB * 0.95, yt, 0], 0.5, M.Steel);
  j.tube([0, head, 0], [-COUNTER_JIB * 0.9, yt, 0], 0.5, M.Steel);
  j.box([-COUNTER_JIB + 1, y0 - 3, -1.5], [-COUNTER_JIB + 5, y0, 1.5], M.Concrete); // counterweights
  j.box([JIB * 0.7 - 1, y0 - 1, -1.5], [JIB * 0.7 + 1, y0, 1.5], M.Steel); // trolley
  j.tube([JIB * 0.7, y0 - 1, 0], [JIB * 0.7, y0 - 16, 0], 0.5, M.Steel); // hoist rope
  j.box([JIB * 0.7 - 1, y0 - 18, -1], [JIB * 0.7 + 1, y0 - 16, 1], M.Steel); // hook block
}

function mound(w: VoxelWriter, cx: number, cz: number, r: number, h: number): void {
  w.cylinder([cx, LAND - 0.5, cz], r, 0.5, M.Anchor);
  w.fill([cx - r, LAND, cz - r], [cx + r, LAND + h, cz + r], (p) => {
    const dx = (p[0] - cx) / r, dz = (p[2] - cz) / r, dy = (p[1] - LAND) / h;
    return dx * dx + dz * dz + dy * dy <= 1 ? M.Soil : 0;
  });
}

function build(w: VoxelWriter): void {
  // hoarding all round the OSM outline: anchor strip, 3 m steel panels, dark top rail
  w.prism(SITE, LAND - 0.5, LAND, M.Anchor, { shell: 1.2 });
  w.prism(SITE, LAND, LAND + 3, M.Steel, { shell: 1 });
  w.prism(SITE, LAND + 2.5, LAND + 3, M.Frame, { shell: 1 });

  // excavation: retaining wall ring, raft, starter bars
  const { min, max } = IR2_LAYOUT.basin;
  const t = 1.5;
  footing(w, [min[0] - t, 0, min[1] - t], [max[0] + t, 0, max[1] + t]);
  w.box([min[0], LAND, min[1]], [max[0], LAND + 0.5, max[1]], M.Concrete);
  w.box([min[0] - t, LAND, min[1] - t], [max[0] + t, LAND + 3, min[1]], M.Concrete);
  w.box([min[0] - t, LAND, max[1]], [max[0] + t, LAND + 3, max[1] + t], M.Concrete);
  w.box([min[0] - t, LAND, min[1]], [min[0], LAND + 3, max[1]], M.Concrete);
  w.box([max[0], LAND, min[1]], [max[0] + t, LAND + 3, max[1]], M.Concrete);
  for (let x = min[0] + 6; x < max[0] - 3; x += 8) {
    for (let z = min[1] + 6; z < max[1] - 3; z += 8) w.box([x - 0.5, LAND + 0.5, z - 0.5], [x + 0.5, LAND + 6.5, z + 0.5], M.Steel);
  }

  // two tower cranes
  crane(w, IR2_LAYOUT.cranes[0][0], IR2_LAYOUT.cranes[0][1], 0.5);
  crane(w, IR2_LAYOUT.cranes[1][0], IR2_LAYOUT.cranes[1][1], 3.6);

  // spoil heaps and two stacks of site cabins
  for (const [x, z, r, h] of [[95, -35, 6, 3.5], [105, 35, 7, 4], [115, 0, 5, 3], [-115, -30, 6, 3.5], [-112, 40, 5, 3], [25, -35, 6, 3]]) {
    mound(w, x, z, r, h);
  }
  for (const x of [95, 103, 111]) {
    footing(w, [x, 0, 50], [x + 7, 0, 52.6]);
    w.box([x, LAND, 50], [x + 7, LAND + 2.6, 52.6], M.White);
    w.box([x, LAND + 2.6, 50], [x + 7, LAND + 5.2, 52.6], M.White);
    w.box([x, LAND + 5.2, 50], [x + 7, LAND + 5.7, 52.6], M.Roof);
  }
}

export const ir2Site: Landmark = {
  id: 'ir2-site',
  layer: 'zone',
  placement: { lat: 1.2808722519312261, lon: 103.85931420210048, rotY: 1.0210176124166828, replacesOsm: ['way/1229470019'] },
  build,
};
