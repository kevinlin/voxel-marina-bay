// Flower Dome and Cloud Forest, the two glass conservatories at Gardens by the Bay (backdrop, 1 m voxels).
//
// Placement: centre of each OSM outline's principal-axis box (way/171142595 Flower Dome, way/171142597 Cloud Forest),
// rotY = heading of the long axis, so local x runs along the dome. Semi-axes are half of that box: they come from the
// OSM outline, and match the research doc's floor areas (Flower Dome 1.2 ha, Cloud Forest 0.8 ha as ellipses).
//
// Heights are metres above the water datum; land is +2, so the shell rises (top - 2) m above the ground.
// GUESSES: Flower Dome top 35 m is OSM's roof:height (OSM also says height=30, which contradicts it).
// Cloud Forest top 50 m is a guess: OSM says 30 m, but the research doc has a 42 m mountain inside, which needs a taller shell.
import { LEVELS } from '../config';
import type { Landmark } from '../types';
import { M, materialId } from '../voxel/materials';
import type { VoxelWriter } from '../voxel/writer';

const DOME_GLASS = materialId('DomeGlass');
const DOME_RIB = materialId('DomeRib');

const THICK = 1.6; // shell thickness: >1 m so a 1 m grid never leaves holes
const RIB = 9; // metres between diagrid ribs

const frac = (v: number) => v - Math.floor(v);

/** Half-ellipsoid glass shell with a diagonal frame lattice, standing on the land. */
function glassShell(w: VoxelWriter, a: number, b: number, top: number): void {
  const base = LEVELS.land;
  const H = top - base;
  const arc = Math.sqrt((a * a + b * b) / 2); // metres per radian of azimuth, roughly
  const lift = (arc + H) / 2; // metres per radian of elevation, roughly
  w.fill([-a, base, -b], [a, top, b], (p) => {
    const x = p[0], y = p[1] - base, z = p[2];
    if ((x / a) ** 2 + (z / b) ** 2 + (y / H) ** 2 > 1) return 0;
    if ((x / (a - THICK)) ** 2 + (z / (b - THICK)) ** 2 + (y / (H - THICK)) ** 2 <= 1) return 0;
    const u = Math.atan2(z / b, x / a) * arc;
    const v = Math.atan2(y / H, Math.hypot(x / a, z / b)) * lift;
    const rib = frac((u + v) / RIB) < 0.13 || frac((u - v) / RIB) < 0.13;
    return rib ? DOME_RIB : DOME_GLASS;
  });
}

function hash2(x: number, z: number): number {
  const h = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return h - Math.floor(h);
}

/** Cloud Mountain: a planted cone with a waterfall down its east face. */
function cloudMountain(w: VoxelWriter, cx: number, cz: number, radius: number, top: number): void {
  const base = LEVELS.land;
  const rise = top - base;
  w.fill([cx - radius, base, cz - radius], [cx + radius, top, cz + radius], (p) => {
    const dx = p[0] - cx, dz = p[2] - cz;
    const d = Math.hypot(dx, dz);
    if (d >= radius) return 0;
    const wobble = 1.5 * hash2(Math.floor(p[0]), Math.floor(p[2])) * Math.min(1, d / 12);
    const surface = base + rise * (1 - Math.pow(d / radius, 1.2)) - wobble;
    if (p[1] > surface) return 0;
    const surfaceR = radius * Math.pow(1 - (p[1] - base) / rise, 1 / 1.2);
    if (Math.abs(dz) < 1.4 && dx > 0 && p[1] > base + 2 && d > surfaceR - 1.6) return M.White; // waterfall
    return hash2(Math.floor(p[0]) + 7, Math.floor(p[1]) * 3 + Math.floor(p[2])) > 0.3 ? M.Foliage : M.Stone;
  });
}

export const flowerDome: Landmark = {
  id: 'flower-dome',
  layer: 'backdrop',
  placement: { lat: 1.284498, lon: 103.864636, rotY: -0.3818, replacesOsm: ['way/171142595'] },
  build(w) {
    glassShell(w, 85.4, 49, 35);
  },
};

export const cloudForest: Landmark = {
  id: 'cloud-forest',
  layer: 'backdrop',
  placement: { lat: 1.283837, lon: 103.866028, rotY: -0.6027, replacesOsm: ['way/171142597'] },
  build(w) {
    glassShell(w, 60.5, 43, 50);
    cloudMountain(w, -5.5, 0.5, 24, 42); // centre on a cell centre so the peak reaches the full 42 m
  },
};
