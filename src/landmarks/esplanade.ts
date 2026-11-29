import { LEVELS } from '../config';
import type { Landmark, Vec2 } from '../types';
import { M } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

// Esplanade - Theatres on the Bay: two glass "durian" domes covered in aluminium sunshade spikes, on a low foyer
// block. Local frame: origin midway between the two dome centres, +x east, +z south (rotY 0), metres.
// OSM: way/256163011 (Concert Hall) and way/256163012 (Theatre) give each dome's footprint, way/97582570 the whole
// complex outline and way/325895782 the annexe. Domes are ellipses fitted to the footprints' minimum bounding
// rectangles (+4% so the area matches). y is absolute (water 0, land +2).

const LAND = LEVELS.land;
const FOYER_TOP = LAND + 7;
const SHELL = 2; // glass shell thickness, m
const SPIKE = 3.4; // sunshade spike length, m
const PITCH = 3; // spikes sit on a regular 3 m lattice

interface Dome {
  cx: number;
  cz: number;
  rot: number; // direction of the "u" axis, atan2(dz, dx)
  au: number; // semi-axis along u
  av: number; // semi-axis along v
  h: number; // shell height above land
}

const DOMES: Dome[] = [
  { cx: -20.4, cz: 46.2, rot: 1.2699, au: 32.5, av: 50.0, h: 30 }, // Concert Hall
  { cx: 20.4, cz: -46.2, rot: 1.1633, au: 55.6, av: 33.0, h: 30 }, // Theatre
];

// complex outline (way/97582570) and annexe (way/325895782), simplified to 1.2 m, local metres
const COMPLEX: Vec2[] = [
  [110.3, 62.9], [112.6, 63.1], [115.9, -0.1], [118.7, -0.4], [114.7, -18.8], [105.6, -30.4], [96.4, -37.6], [86.8, -41.7],
  [85.0, -38.3], [75.3, -41.9], [69.2, -41.8], [64.3, -56.8], [50.5, -52.3], [59.0, -18.8], [56.9, -7.8], [45.0, 1.3],
  [35.5, 5.4], [24.3, 7.7], [15.5, 6.5], [9.3, 2.6], [-12.7, -46.7], [-28.2, -31.2], [-35.6, -19.7], [-45.5, 5.5],
  [-46.4, 21.7], [1.5, 10.2], [9.1, 10.1], [14.5, 12.9], [24.3, 28.4], [28.3, 41.2], [28.4, 48.2], [25.7, 56.1],
  [21.3, 61.0], [-5.7, 71.3], [-4.1, 73.5], [-8.4, 76.6], [-2.7, 82.3], [0.6, 78.9], [10.2, 84.3], [21.4, 85.7],
  [27.6, 84.6], [37.2, 79.8], [44.5, 71.4], [48.5, 57.4], [59.5, 58.0], [67.7, 48.7], [63.1, 43.5], [62.6, 36.0],
  [66.3, 30.0], [72.6, 27.2], [79.5, 28.4], [84.8, 34.0], [85.1, 43.2], [79.2, 49.5], [86.5, 61.0],
];
const ANNEXE: Vec2[] = [
  [110.3, 62.9], [112.6, 63.1], [115.3, 10.3], [123.2, 11.1], [120.1, 64.5], [122.9, 68.2], [127.2, 68.9], [130.3, 66.6],
  [134.2, 16.6], [158.5, 18.3], [155.6, 67.0], [140.5, 65.8], [137.0, 72.5], [130.8, 77.4], [123.9, 78.8], [115.5, 75.1],
  [110.8, 67.1],
];

/** A low block: hollow walls, solid roof. */
function block(w: VoxelWriter, poly: Vec2[], top: number, m: number): void {
  w.prism(poly, 0, top, m, { shell: 2 });
  w.prism(poly, top - 1, top, M.Roof);
}

const mod = (a: number, n: number) => ((a % n) + n) % n;

function dome(w: VoxelWriter, d: Dome): void {
  const cos = Math.cos(d.rot), sin = Math.sin(d.rot);
  const reach = Math.max(d.au, d.av) + SPIKE + 1;
  w.fill([d.cx - reach, 0, d.cz - reach], [d.cx + reach, LAND + d.h + SPIKE + 1, d.cz + reach], (p) => {
    const dx = p[0] - d.cx, dz = p[2] - d.cz;
    const y = p[1] - LAND;
    const u = dx * cos + dz * sin;
    const v = -dx * sin + dz * cos;
    const qu = u / d.au, qy = y / d.h, qv = v / d.av;
    const rho = Math.hypot(qu, qy, qv);
    if (rho < 0.5) return 0;
    // first-order distance from the ellipsoid surface (negative inside) and its outward normal
    const gu = qu / d.au, gy = qy / d.h, gv = qv / d.av;
    const g = Math.hypot(gu, gy, gv);
    const dist = ((rho - 1) * rho) / g;
    if (dist <= 0) return dist > -SHELL ? M.Glass : 0;
    if (dist > SPIKE) return 0;
    // sunshade spike: project back onto the shell; sit spikes on a 3 m lattice, in plan on the crown and
    // in (height, distance round the dome) on the flanks
    const nu = gu / g, ny = gy / g, nv = gv / g;
    const pu = u - dist * nu, py = y - dist * ny, pv = v - dist * nv;
    let a: number, b: number;
    if (ny > 0.6) {
      a = pu;
      b = pv;
    } else {
      a = py;
      b = Math.atan2(pv / d.av, pu / d.au) * ((d.au + d.av) / 2);
    }
    return mod(a, PITCH) < 1 && mod(b, PITCH) < 1 ? M.EspFin : 0;
  });
}

function build(w: VoxelWriter): void {
  block(w, COMPLEX, FOYER_TOP, M.Concrete);
  block(w, ANNEXE, FOYER_TOP - 1, M.Concrete);
  for (const d of DOMES) dome(w, d);
}

export const esplanade: Landmark = {
  id: 'esplanade',
  layer: 'backdrop',
  placement: {
    lat: 1.2897939,
    lon: 103.8553596,
    rotY: 0,
    replacesOsm: ['way/97582570', 'way/256163011', 'way/256163012', 'way/325895782'],
  },
  build,
};
