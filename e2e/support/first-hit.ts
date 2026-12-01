import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { TestInfo } from '@playwright/test';
import { LEVELS } from '../../src/config';
import type { Footprint, Vec2, Vec3 } from '../../src/types';

// Targets and control cells for the first-hit scenarios (MB-06, MB-16). Pure geometry, no browser. The Esplanade's own
// control is in ./esplanade.ts.

/** How far past a re-cast hit point `p` along the shot the "hit cell" is read: a quarter metre, half a 0.5 m voxel, so inside the voxel the ray entered. */
export const RECAST_STEP_M = 0.25;

/** The point `s` metres from `p` along `dir` (unit). */
export const pointAlong = (p: Vec3, dir: Vec3, s: number): Vec3 => [p[0] + dir[0] * s, p[1] + dir[1] * s, p[2] + dir[2] * s];

// ---- MB-16: MBFC Tower 2 ---------------------------------------------------------------------------------------

/** MBFC Tower 2, the tower the meteor hits (OSM way/116905042, 245 m). */
export const TOWER_2 = { osm: 'way/116905042', item: 'landmark:mbfc-t2' } as const;
/** Marina Bay Residences, the neighbour about 150 m away that must stay untouched (OSM way/116905045). */
export const RESIDENCES = { osm: 'way/116905045', item: 'landmark:marina-bay-residences' } as const;

/** The meteor starts this high above the sea (design: "from 400 m"), straight above the target. */
export const METEOR_START_Y_M = 400;
/** The facade control is this far above land, m. */
export const FACADE_ABOVE_LAND_M = 30;
/** The facade control is stepped this far inside the outline's first vertex, m. */
export const FACADE_INSET_M = 0.25;
/** The zone's voxel size, m. A cell is solid when its centre is inside the outline (extrudeFootprint), and its edges lie on multiples of this. */
const VOXEL_M = 0.5;
/** The neighbour must be at least this far from the target, m, or "not activated" would not be a fair control (the meteor's blast is 12 m). */
export const NEIGHBOUR_MIN_DISTANCE_M = 100;

/** The footprints the game was built from: public/data/buildings.json, found from the config file's directory (the repo root). */
export function loadFootprints(testInfo: TestInfo): Footprint[] {
  const root = path.dirname(testInfo.config.configFile ?? path.resolve('playwright.config.ts'));
  return JSON.parse(readFileSync(path.join(root, 'public', 'data', 'buildings.json'), 'utf8')) as Footprint[];
}

function footprintOf(all: Footprint[], osm: string): Footprint {
  const f = all.find((q) => q.osm === osm);
  if (!f) throw new Error(`${osm} is not in public/data/buildings.json`);
  return f;
}

/** Area centroid of a simple polygon (shoelace). */
export function centroidOf(ring: Vec2[]): Vec2 {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    const w = xj * zi - xi * zj;
    a += w;
    cx += (xj + xi) * w;
    cz += (zj + zi) * w;
  }
  if (Math.abs(a) < 1e-9) throw new Error('degenerate outline: no area');
  return [cx / (3 * a), cz / (3 * a)];
}

/** Even-odd test, the one the zone uses for a voxel column (inFootprint, outer ring). */
export function insideRing(ring: Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export interface Tower2Targets {
  /** Centroid of Tower 2's outline, [x, z] world metres. */
  centroid: Vec2;
  /** The meteor: straight down onto the centroid from 400 m. */
  shot: { from: Vec3; dir: Vec3 };
  /** The control cell: the facade 30 m above land at the outline's first vertex, stepped 0.25 m inside. Its centre, world metres. */
  facade: Vec3;
  /** Horizontal distance from Tower 2's centroid to the neighbour's centroid, m. */
  neighbourM: number;
}

/**
 * Everything MB-16 aims at or reads, from the footprints (the data the game was built from).
 *
 * The facade cell: the first outline vertex, stepped FACADE_INSET_M towards the centroid (inside, for this outline), then
 * snapped to the zone cell that the rasteriser fills there. A cell is filled when its centre is inside the outline, so at a
 * corner the cell containing the stepped point can have its centre outside; the nearest of the 3 x 3 cells around it whose
 * centre is inside is used instead, 30 m above land (the middle of that cell).
 */
export function tower2Targets(all: Footprint[]): Tower2Targets {
  const tower = footprintOf(all, TOWER_2.osm);
  const neighbour = footprintOf(all, RESIDENCES.osm);
  const centroid = centroidOf(tower.outer);
  if (!insideRing(tower.outer, centroid[0], centroid[1])) throw new Error(`the centroid ${JSON.stringify(centroid)} of ${TOWER_2.osm} is outside its outline`);

  const [vx, vz] = tower.outer[0];
  const len = Math.hypot(centroid[0] - vx, centroid[1] - vz);
  const sx = vx + ((centroid[0] - vx) / len) * FACADE_INSET_M;
  const sz = vz + ((centroid[1] - vz) / len) * FACADE_INSET_M;
  const ix = Math.floor(sx / VOXEL_M), iz = Math.floor(sz / VOXEL_M);
  let best: Vec2 | undefined;
  let bestD = Infinity;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = (ix + dx + 0.5) * VOXEL_M, z = (iz + dz + 0.5) * VOXEL_M;
      const d = Math.hypot(x - sx, z - sz);
      if (insideRing(tower.outer, x, z) && d < bestD) {
        best = [x, z];
        bestD = d;
      }
    }
  }
  if (!best) throw new Error(`no zone cell with its centre inside ${TOWER_2.osm} next to its first vertex ${JSON.stringify(tower.outer[0])}`);

  const [nx, nz] = centroidOf(neighbour.outer);
  return {
    centroid,
    shot: { from: [centroid[0], METEOR_START_Y_M, centroid[1]], dir: [0, -1, 0] },
    facade: [best[0], LEVELS.land + FACADE_ABOVE_LAND_M + VOXEL_M / 2, best[1]],
    neighbourM: Math.hypot(nx - centroid[0], nz - centroid[1]),
  };
}
