import { describe, expect, it } from 'vitest';
import { carve, findFailures, takeCrushed } from '../../src/sim/collapse';
import { checkBalance, type VoxelRun } from '../../src/sim/support';
import type { CarveResult, CarveShape, Island, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M, MATERIALS } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';
import { aFrameTower, deckY, joinY, largeTower, neckBlock, span, threeTowers, towerLegX, towerPitch } from './fixtures';

const cutY = 6;

it('fails a leaning pier above a wide podium that masks its local bearing', () => {
  const grid = new SparseGrid(0.5, [0, 0, 0], [24, 28, 1]);
  const runs: VoxelRun[] = [];
  for (let x = 0; x < 24; x++) grid.set(x, 0, 0, M.Anchor);
  for (let y = 1; y < 28; y++) {
    const x = y < 4 ? 0 : Math.min(y, 13);
    const endX = y < 4 ? 23 : x + 3;
    for (let col = x; col <= endX; col++) grid.set(col, y, 0, M.Concrete);
    runs.push({ x, endX, y, z: 0 });
  }
  const balance = checkBalance(grid, runs, 4);
  expect(balance?.releaseY).toBe(8);
  expect(balance?.tip[2]).toBeLessThan(0);
});

function cutLeg(grid: SparseGrid, leg: 'straight' | 'leaning', tower?: number): CarveResult {
  const x = (tower ?? 0) * towerPitch + towerLegX(cutY, leg, tower === undefined ? undefined : 6);
  return carve(grid, {
    kind: 'slot', c: grid.toMetres([x + 3, cutY + 0.5, 3]), normal: [0, 0, -1],
    width: 3, depth: 3, height: 0.5,
  });
}

function cutLegCells(grid: SparseGrid, start: number, end: number): CarveResult['region'] {
  const x = towerLegX(cutY, 'straight');
  for (let i = start; i < end; i++) {
    const c = grid.toMetres([x + Math.floor(i / 6) + 0.5, cutY + 0.5, 3 + i % 6 + 0.5]);
    expect(carve(grid, { kind: 'sphere', c, r: 0.24 }).removed).toBe(1);
  }
  return { min: [x, cutY, 3], max: [x + 5, cutY, 8] };
}

function cutNeck(grid: SparseGrid): CarveResult {
  return carve(grid, { kind: 'sphere', c: grid.toMetres([4.5, 7.5, 2.5]), r: 0.24 });
}

function voxelsIn(grid: SparseGrid, min: Vec3, max: Vec3): number {
  let count = 0;
  for (let z = min[2]; z < max[2]; z++) {
    for (let y = min[1]; y < max[1]; y++) {
      for (let x = min[0]; x < max[0]; x++) count += Number(grid.get(x, y, z) !== M.Air);
    }
  }
  return count;
}

function islandVoxels(island: Island, minY = -Infinity): number {
  let count = 0;
  for (let i = 0; i < island.data.length; i++) {
    const y = Math.floor(i / island.size[0]) % island.size[1];
    if (island.min[1] + y * island.voxelSize >= minY && island.data[i] !== M.Air) count++;
  }
  return count;
}

function expectFallGap(grid: SparseGrid, islands: Island[]): void {
  for (const { min, size: [width, height, depth], data } of islands) {
    const [x0, y0, z0] = grid.toVoxel(min);
    for (let z = 0; z < depth; z++) {
      for (let x = 0; x < width; x++) {
        let y = 0;
        while (y < height && data[x + width * (y + height * z)] === M.Air) y++;
        if (y === height) continue;
        const underside = y0 + y;
        let stub = underside - 1;
        while (stub >= 0 && grid.get(x0 + x, stub, z0 + z) === M.Air) stub--;
        expect(underside - stub - 1).toBeGreaterThanOrEqual(3);
      }
    }
  }
}

describe('carve', () => {
  it('counts removed materials, preserves anchors, and reduces the rocket reach in steel', () => {
    const grid = neckBlock();
    const c = grid.toMetres([7.5, 6.5, 2.5]);
    const anchors = grid.count((material) => material === M.Anchor);
    const rocket = carve(grid, { kind: 'sphere', c, r: 1 }, true);
    const chargeGrid = neckBlock();
    const blast = carve(chargeGrid, { kind: 'sphere', c, r: 1 });
    expect(rocket.byMaterial[M.Concrete]).toBe(blast.byMaterial[M.Concrete]);
    expect(blast.byMaterial[M.Steel]).toBeGreaterThan(0);
    expect(rocket.byMaterial[M.Steel] ?? 0).toBeLessThan(blast.byMaterial[M.Steel]);
    expect(rocket.removed).toBe(Object.values(rocket.byMaterial).reduce((sum, count) => sum + count, 0));
    const anchor = grid.toMetres([2.5, 0.5, 2.5]);
    expect(carve(grid, { kind: 'sphere', c: anchor, r: 0.24 }).removed).toBe(0);
    expect(grid.count((material) => material === M.Anchor)).toBe(anchors);
  });

  it('cuts inward from the surface along a normalized slot normal', () => {
    const grid = aFrameTower();
    const result = carve(grid, {
      kind: 'slot', c: grid.toMetres([5, cutY + 0.5, 6]), normal: [0, 0, -7],
      width: 3, depth: 1.5, height: 0.5,
    });
    expect(result.byMaterial).toEqual({ [M.Concrete]: 18 });
    expect(result.region).toEqual({ min: [2, cutY, 6], max: [7, cutY, 8] });
    expect(grid.get(5, cutY, 5)).toBe(M.Concrete);
  });
});

describe('findFailures', () => {
  it.each(Object.entries({ neckBlock, span, aFrameTower, threeTowers }))('holds the intact %s fixture', (_name, build) => {
    const grid = build();
    const count = grid.count();
    expect(findFailures(grid, { min: [0, 0, 0], max: grid.dims.map((n) => n - 1) as Vec3 })).toEqual([]);
    expect(grid.count()).toBe(count);
    expect(takeCrushed(grid)).toEqual({ removed: 0, byMaterial: {} });
  });

  it('detaches exactly the block across the one-voxel neck', () => {
    const grid = neckBlock();
    const before = grid.count();
    const result = cutNeck(grid);
    const islands = findFailures(grid, result.region);
    expect(result.removed).toBe(1);
    expect(islands).toHaveLength(1);
    expect(islandVoxels(islands[0])).toBe(64);
    expect(grid.count()).toBe(before - 1 - 64);
  });

  it('detaches the deck as one island when both ends of the span are cut', () => {
    const grid = span();
    for (const x of [2, 19]) {
      expect(carve(grid, {
        kind: 'slot', c: grid.toMetres([x + 1.5, 11.5, 2]), normal: [0, 0, -1],
        width: 1.5, depth: 1.5, height: 0.5,
      }).removed).toBe(9);
    }
    const islands = findFailures(grid, { min: [2, 11, 2], max: [21, 11, 4] });
    expect(islands).toHaveLength(1);
    expect(islandVoxels(islands[0])).toBe(120);
    expect(takeCrushed(grid)).toEqual({ removed: 0, byMaterial: {} });
  });

  it('keeps a detached body and its hanging part in one island across a chunk boundary', () => {
    const grid = new SparseGrid(0.5, [0, 0, 0], [40, 8, 8]);
    const writer = new VoxelWriter(grid);
    writer.box([15, 0, 1], [15.5, 0.5, 1.5], M.Anchor);
    writer.box([15, 0.5, 1], [15.5, 2, 1.5], M.Concrete);
    writer.box([15, 2, 1], [17.5, 2.5, 1.5], M.Concrete);
    writer.box([17, 0.5, 1], [17.5, 2, 1.5], M.Steel);
    grid.takeDirty();
    const result = carve(grid, { kind: 'sphere', c: [15.25, 1.75, 1.25], r: 0.24 });
    expect(result.removed).toBe(1);
    const islands = findFailures(grid, result.region);
    expect(islands).toHaveLength(1);
    expect(islandVoxels(islands[0])).toBe(8);
    expect(grid.get(34, 1, 2)).toBe(M.Air);
    expect(grid.get(30, 2, 2)).toBe(M.Concrete);
    expect(new Set(grid.takeDirty())).toEqual(new Set([grid.key(0, 0, 0), grid.key(1, 0, 0)]));
  });

  it.each(['straight', 'leaning'] as const)('topples the tower when the %s leg is fully cut', (leg) => {
    const grid = aFrameTower();
    grid.set(towerLegX(cutY, leg), cutY - 3, 3, M.Anchor);
    const anchors = grid.count((material) => material === M.Anchor);
    const before = grid.count();
    const result = cutLeg(grid, leg);
    const islands = findFailures(grid, result.region);
    const fallenBody = islands.reduce((count, island) => count + islandVoxels(island, joinY * grid.voxelSize), 0);
    expect(result.removed).toBe(36);
    expect(fallenBody).toBeGreaterThanOrEqual(0.9 * 12 * 6 * 20);
    const tip = islands.find((island) => island.tip)?.tip;
    expect(tip).toBeDefined();
    expect(tip![2] * (leg === 'straight' ? 1 : -1)).toBeGreaterThan(0);
    const remnant = leg === 'straight' ? 'leaning' : 'straight';
    expect(grid.get(towerLegX(12, remnant), 12, 3)).toBe(leg === 'straight' ? M.Air : M.Concrete);
    if (leg === 'straight') {
      const eastLeg = islands.find((island) => island.min[1] < cutY * grid.voxelSize);
      expect(eastLeg?.tip?.[2]).toBeGreaterThan(0);
    }
    expectFallGap(grid, islands);
    expect(grid.count((material) => material === M.Anchor)).toBe(anchors);
    const crushed = takeCrushed(grid);
    const detached = islands.reduce((count, island) => count + islandVoxels(island), 0);
    expect(crushed.removed).toBeGreaterThan(0);
    expect(crushed.removed).toBe(before - grid.count() - result.removed - detached);
    expect(crushed.byMaterial).toEqual({ [M.Concrete]: crushed.removed });
    expect(takeCrushed(grid)).toEqual({ removed: 0, byMaterial: {} });
  });

  it.each([[11, false], [25, true]] as const)('cuts %i of 36 voxels from one leg cross-section (fails = %s)', (count, fails) => {
    const grid = aFrameTower();
    const islands = findFailures(grid, cutLegCells(grid, 0, count));
    expect(islands.length > 0).toBe(fails);
    if (!fails) expect(takeCrushed(grid)).toEqual({ removed: 0, byMaterial: {} });
  });

  it('fails a leg after separate carves cumulatively remove most of its section', () => {
    const grid = aFrameTower();
    expect(findFailures(grid, cutLegCells(grid, 0, 11))).toEqual([]);
    expect(findFailures(grid, cutLegCells(grid, 11, 25)).length).toBeGreaterThan(0);
  });

  it('holds after loss of most of the section when the concrete core is intact', () => {
    const grid = aFrameTower();
    const x0 = towerLegX(cutY, 'straight');
    for (let z = 0; z < 6; z++) {
      for (let x = 0; x < 6; x++) {
        if (x >= 1 && x < 4 && z >= 1 && z < 4) continue;
        grid.set(x0 + x, cutY, 3 + z, M.Glass);
        const c = grid.toMetres([x0 + x + 0.5, cutY + 0.5, 3 + z + 0.5]);
        expect(carve(grid, { kind: 'sphere', c, r: 0.24 }).removed).toBe(1);
      }
    }
    expect(findFailures(grid, { min: [x0, cutY, 3], max: [x0 + 5, cutY, 8] })).toEqual([]);
  });

  it.each([0, 2])('snaps the deck above fallen tower %i and preserves the other towers', (tower) => {
    const grid = threeTowers();
    const anchors = grid.count((material) => material === M.Anchor);
    const straight = cutLeg(grid, 'straight', tower);
    const leaning = cutLeg(grid, 'leaning', tower);
    const islands = findFailures(grid, { min: straight.region.min, max: leaning.region.max });
    expect(islands.reduce((count, island) => count + islandVoxels(island, joinY * grid.voxelSize), 0))
      .toBeGreaterThanOrEqual(12 * 6 * 20);
    for (let i = 0; i < 3; i++) {
      const x = i * towerPitch;
      expect(voxelsIn(grid, [x + 2, joinY, 3], [x + 14, deckY, 9])).toBe(i === tower ? 0 : 12 * 6 * 20);
      expect(voxelsIn(grid, [x + 2, deckY, 2], [x + 20, deckY + 3, 10])).toBe(i === tower ? 0 : 18 * 8 * 3);
    }
    expectFallGap(grid, islands);
    expect(grid.count((material) => material === M.Anchor)).toBe(anchors);
    expect(findFailures(grid, grid.bounds()!)).toEqual([]);
  });

  it('outputs dense x-major material data, density mass and world-space COM within the island', () => {
    const grid = neckBlock();
    const [island] = findFailures(grid, cutNeck(grid).region);
    expect(island.min).toEqual(grid.toMetres([5, 5, 1]));
    expect(island.size).toEqual([4, 4, 4]);
    expect(island.voxelSize).toBe(0.5);
    expect(Array.from(island.data.slice(0, 4))).toEqual([M.Concrete, M.Concrete, M.Concrete, M.Steel]);
    const mass = 48 * MATERIALS[M.Concrete].density + 16 * MATERIALS[M.Steel].density;
    expect(island.mass).toBeCloseTo(mass, 10);
    for (let axis = 0; axis < 3; axis++) {
      expect(island.com[axis]).toBeGreaterThan(island.min[axis]);
      expect(island.com[axis]).toBeLessThan(island.min[axis] + island.size[axis] * island.voxelSize);
    }
    const concreteX = island.min[0] + 1.5 * island.voxelSize;
    const steelX = island.min[0] + 3.5 * island.voxelSize;
    expect(island.com[0]).toBeCloseTo((concreteX * 48 * MATERIALS[M.Concrete].density + steelX * 16 * MATERIALS[M.Steel].density) / mass, 10);
  });

  it.for([
    ['rocket hit', { kind: 'sphere', c: [0, 4, 20], r: 2.5 }, []],
    ['full-width cut', { kind: 'slot', c: [25, 3.25, 0], normal: [0, 0, -1], width: 50, depth: 40, height: 0.5 }, [[100, 393, 80]]],
  ] satisfies [string, CarveShape, Vec3[]][])('processes a %s on a 100×400×80-voxel tower in under 150 ms', { retry: 2 }, ([name, shape, expectedSizes]) => {
    const grid = largeTower();
    const start = performance.now();
    const result = carve(grid, shape, shape.kind === 'sphere');
    const afterCarve = performance.now();
    const islands = findFailures(grid, result.region);
    const end = performance.now();
    console.info(`100×400×80 tower, ${name}: carve ${(afterCarve - start).toFixed(2)} ms, findFailures ${(end - afterCarve).toFixed(2)} ms, total ${(end - start).toFixed(2)} ms`);
    expect(result.removed).toBeGreaterThan(0);
    expect(islands.map((island) => island.size)).toEqual(expectedSizes);
    expect(end - start).toBeLessThan(150);
  });
});
