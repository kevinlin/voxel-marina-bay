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
