import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GRID, LEVELS } from '../../src/config';
import { raycastGrid } from '../../src/game/raycast';
import { project } from '../../src/geo/project';
import { HERO_LANDMARKS } from '../../src/landmarks/towers/index';
import type { Footprint, Vec2, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';
import { activateItems, RemovedMask } from '../../src/world/activate';
import { centroidOf, inFootprint } from '../../src/world/registry';

const tower2 = 'mbfc-t2';
const heights = [[tower2, 245], ['marina-bay-residences', 227]] as const;
const footprints = JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[];
const footprint = footprints.find((f) => f.osm === 'way/116905042')!;
const centroid = centroidOf(footprint.outer);

function emptyGrid(size: number): SparseGrid {
  return new SparseGrid(size, GRID.min, GRID.max.map((v, i) => (v - GRID.min[i]) / size) as Vec3);
}

function build(id: string, size: number): SparseGrid {
  const landmark = HERO_LANDMARKS.find((l) => l.id === id);
  expect(landmark, id).toBeDefined();
  const { lat, lon, rotY } = landmark!.placement;
  const [x, z] = project(lat, lon);
  const grid = emptyGrid(size);
  landmark!.build(new VoxelWriter(grid, [x, 0, z], rotY));
  return grid;
}

function roofY(grid: SparseGrid, [x, z]: Vec2): number {
  const hit = raycastGrid(grid, [x, 400, z], [0, -1, 0], 400);
  expect(hit, `downward ray at ${x}, ${z}`).not.toBeNull();
  return hit!.point[1];
}

describe('Marina South pilot towers', () => {
  it.each(heights)('%s reaches %d m above land', (id, height) => {
    const grid = build(id, 1);
    const top = grid.toMetres(grid.bounds()!.max)[1] + grid.voxelSize / 2;
    expect(Math.abs(top - LEVELS.land - height)).toBeLessThanOrEqual(2);
  });

  it('MBFC Tower 2 has an arched bay-face crown', () => {
    const grid = build(tower2, 1);
    // The long bay-facing OSM edge runs from the last vertex to the first.
    const [ax, az] = footprint.outer.at(-1)!;
    const [bx, bz] = footprint.outer[0];
    const dx = bx - ax, dz = bz - az;
    const inset = 3 / Math.hypot(dx, dz);
    const heightAt = (t: number) => roofY(grid, [ax + t * dx - inset * dz, az + t * dz + inset * dx]);
    const ends = Math.max(heightAt(0.1), heightAt(0.9));
    expect(heightAt(0.5) - ends).toBeGreaterThanOrEqual(3);
  });

  it.each([1, 0.5])('MB-16 shot hits the roof at %s m', (size) => {
    expect(roofY(build(tower2, size), centroid)).toBeGreaterThan(200);
  });

  it('MB-16 control cell is solid', () => {
    const size = 0.5;
    const grid = emptyGrid(size);
    activateItems(grid, [{ id: `landmark:${tower2}`, kind: 'landmark', landmark: tower2 }], new RemovedMask());

    // Same as MB-16: step 0.25 m toward the centroid, then choose the nearest
    // interior cell centre in the 3 × 3 neighbourhood of the stepped point.
    const [vx, vz] = footprint.outer[0];
    const dx = centroid[0] - vx, dz = centroid[1] - vz;
    const step = 0.25 / Math.hypot(dx, dz);
    const sx = vx + dx * step, sz = vz + dz * step;
    const ix = Math.floor(sx / size), iz = Math.floor(sz / size);
    let best: Vec2 | undefined;
    let distance = Infinity;
    for (let z = iz - 1; z <= iz + 1; z++) {
      for (let x = ix - 1; x <= ix + 1; x++) {
        const cx = (x + 0.5) * size, cz = (z + 0.5) * size;
        const d = Math.hypot(cx - sx, cz - sz);
        if (d < distance && inFootprint(footprint, cx, cz)) {
          best = [cx, cz];
          distance = d;
        }
      }
    }
    expect(best).toBeDefined();
    const cell = grid.toVoxel([best![0], LEVELS.land + 30 + size / 2, best![1]]);
    expect(grid.get(...cell)).not.toBe(M.Air);
  });

  it('every tower in the task is registered in HERO_LANDMARKS', () => {
    expect(HERO_LANDMARKS.map((l) => l.id)).toEqual(expect.arrayContaining(heights.map(([id]) => id)));
  });
});

const frontageHeights = [
  ['mbfc-t1', 192],
  ['mbfc-t3', 239],
  ['marina-bay-suites', 227],
  ['the-sail-marina-bay', 245],
  ['the-sail-central-park', 215],
  ['asia-square-t1', 229],
  ['asia-square-t2', 221],
  ['one-raffles-quay-north', 245],
  ['one-raffles-quay-south', 140],
] as const;

describe('Marina South frontage towers', () => {
  it.each(frontageHeights)('%s reaches %d m above land', (id, height) => {
    const grid = build(id, 1);
    const top = grid.toMetres(grid.bounds()!.max)[1] + grid.voxelSize / 2;
    expect(Math.abs(top - LEVELS.land - height)).toBeLessThanOrEqual(2);
  });

  it('MBFC Tower 1 crown is at least 4 m higher on the bay side', () => {
    const grid = build('mbfc-t1', 1);
    const [x, z] = centroidOf(footprints.find((f) => f.osm === 'way/116905040')!.outer);
    // Compare interior points in the two halves along the centreline toward the bay.
    const bay = roofY(grid, [x + 6, z - 12]);
    const landward = roofY(grid, [x - 6, z + 12]);
    expect(bay - landward).toBeGreaterThanOrEqual(4);
  });

  it.each([
    { id: 'mbfc-t3', height: 239, within: 15, from: [-650, 529], toward: [-1, -0.13] },
    { id: 'one-raffles-quay-north', height: 245, within: 12, from: [-914, 213], toward: [-0.85, 0.53] },
  ])('$id has a recessed storey within $within m of the top', ({ id, height, within, from, toward }) => {
    const grid = build(id, 0.5);
    const depth = (at: number) => {
      const hit = raycastGrid(grid, [from[0], LEVELS.land + at, from[1]], [toward[0], 0, toward[1]], 30);
      expect(hit, `${id} bay wall at ${at} m`).not.toBeNull();
      return hit!.distance;
    };
    const depths = Array.from({ length: within - 1 }, (_, i) => depth(height - within + 0.5 + i));
    expect(depths.some((d, i) =>
      i > 0 && i + 4 < depths.length
      && depths.slice(i, i + 4).every((at) => at >= Math.max(depths[i - 1], depths[i + 4]) + 1),
    )).toBe(true);
  });

  it.each([
    ['the-sail-marina-bay', 245, 120],
    ['the-sail-central-park', 215, 104],
  ] as const)('%s top 10 m covers less than 35 percent of its mid-height area', (id, height, midFloor) => {
    const grid = build(id, 0.5);
    const { min, max } = grid.bounds()!;
    const [, mid] = grid.toVoxel([0, LEVELS.land + midFloor, 0]);
    const [, from] = grid.toVoxel([0, LEVELS.land + height - 10, 0]);
    const [, end] = grid.toVoxel([0, LEVELS.land + height, 0]);
    let midArea = 0, topArea = 0;
    for (let z = min[2]; z <= max[2]; z++) {
      for (let x = min[0]; x <= max[0]; x++) {
        if (grid.get(x, mid, z) !== M.Air) midArea++;
        for (let y = from; y < end; y++) {
          if (grid.get(x, y, z) === M.Air) continue;
          topArea++;
          break;
        }
      }
    }
    expect(midArea).toBeGreaterThan(0);
    expect(topArea).toBeLessThan(0.35 * midArea);
  });

  it('every tower in the task is registered in HERO_LANDMARKS', () => {
    expect(HERO_LANDMARKS.map((l) => l.id)).toEqual(expect.arrayContaining(frontageHeights.map(([id]) => id)));
  });
});
