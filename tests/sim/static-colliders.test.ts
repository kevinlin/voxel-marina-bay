import RAPIER from '@dimforge/rapier3d-compat';
import type { Collider } from '@dimforge/rapier3d-compat';
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { chunkSupport, StaticColliders } from '../../src/sim/static-colliders';
import type { GroundData } from '../../src/types';
import { CHUNK, SparseGrid } from '../../src/voxel/grid';
import { M, MATERIALS } from '../../src/voxel/materials';

const ground: GroundData = {
  land: [{ outer: [[-20, -20], [20, -20], [20, 20], [-20, 20]], holes: [
    [[-2, -2], [-2, 2], [2, 2], [2, -2]],
  ] }],
  water: [], parks: [], construction: [], roads: [],
};

let world: RAPIER.World;
let statics: StaticColliders;
beforeAll(async () => { await RAPIER.init(); });
beforeEach(() => {
  world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  statics = new StaticColliders(RAPIER, world, ground);
});
afterEach(() => { statics.clear(); world.free(); });

function chunks(): Collider[] {
  const result: Collider[] = [];
  world.forEachCollider((collider) => {
    if (collider.shapeType() === RAPIER.ShapeType.Voxels) result.push(collider);
  });
  return result;
}

it('ignores a chunk update that arrives after the physics world is freed', () => {
  const closed = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const colliders = new StaticColliders(RAPIER, closed, ground);
  colliders.clear();
  closed.free();
  const grid = new SparseGrid(0.5, [0, 2, 0], [32, 32, 32]);
  grid.set(0, 0, 0, M.Concrete);
  expect(() => colliders.applyChunks(grid, grid.takeDirty())).not.toThrow();
});

it('wakes a nearby sleeper within the one-metre margin when a previously empty chunk is added', () => {
  const near = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(16.75, 12, 4).setSleeping(true));
  const far = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(18, 12, 4).setSleeping(true));
  world.createCollider(RAPIER.ColliderDesc.ball(0.25), near);
  world.createCollider(RAPIER.ColliderDesc.ball(0.25), far);
  world.step();
  expect(near.isSleeping()).toBe(true);
  expect(far.isSleeping()).toBe(true);

  const grid = new SparseGrid(0.5, [0, 2, 0], [32, 32, 32]);
  grid.set(0, 0, 0, M.Concrete);
  statics.applyChunks(grid, grid.takeDirty());
  expect(near.isSleeping()).toBe(false);
  expect(far.isSleeping()).toBe(true);
});

it('creates one fixed voxel collider per occupied chunk, aligned to its world origin', () => {
  const grid = new SparseGrid(0.5, [4, 15, 7], [64, 32, 32]);
  grid.set(31, 8, 0, M.Concrete);
  grid.set(32, 10, 0, M.Steel);
  statics.applyChunks(grid, grid.takeDirty());
  const [left, right] = chunks().sort((a, b) => a.translation().x - b.translation().x);
  expect(chunks()).toHaveLength(2);
  expect(world.bodies.len()).toBe(0);
  expect(left.containsPoint({ x: 19.75, y: 19.25, z: 7.25 })).toBe(true);
  expect(right.containsPoint({ x: 20.25, y: 20.25, z: 7.25 })).toBe(true);
  expect(right.containsPoint({ x: 20.25, y: 19.25, z: 7.25 })).toBe(false);
});

it('reads the contacted material and changes the estimated support area after a chunk update', () => {
  const grid = new SparseGrid(0.5, [8, 10, 16], [32, 32, 32]);
  for (let z = 0; z < 3; z++) for (let x = 0; x < 3; x++) grid.set(x, 0, z, M.Concrete);
  grid.set(1, 0, 1, M.Steel);
  statics.applyChunks(grid, grid.takeDirty());
  const p = { x: 8.75, y: 10.5, z: 16.75 };
  const down = { x: 0, y: -1, z: 0 };
  expect(chunkSupport(chunks()[0], p, down)).toMatchObject({ strength: MATERIALS[M.Steel].strength, area: 2.25 });

  grid.set(1, 0, 1, M.Anchor);
  grid.set(0, 0, 0, M.Air);
  statics.applyChunks(grid, grid.takeDirty());
  expect(chunkSupport(chunks()[0], p, down)).toMatchObject({ strength: Infinity, area: 2 });
});

it('rebuilds only supplied keys and removes both absent and allocated-empty chunks', () => {
  const grid = new SparseGrid(0.5, [0, 2, 0], [96, 32, 32]);
  const data = new Uint8Array(CHUNK ** 3).fill(M.Concrete);
  grid.setChunk(0, 0, 0, data.slice());
  grid.setChunk(1, 0, 0, data.slice());
  grid.setChunk(2, 0, 0, data.slice());
  statics.applyChunks(grid, grid.takeDirty());
  const initial = chunks().sort((a, b) => a.translation().x - b.translation().x);

  grid.set(0, 0, 0, M.Air);
  grid.setChunk(1, 0, 0, undefined);
  grid.setChunk(2, 0, 0, new Uint8Array(CHUNK ** 3));
  statics.applyChunks(grid, [grid.key(0, 0, 0)]);
  expect(initial.map((collider) => collider.isValid())).toEqual([false, true, true]);
  const [rebuilt] = chunks().sort((a, b) => a.translation().x - b.translation().x);
  expect(rebuilt.containsPoint({ x: 0.25, y: 2.25, z: 0.25 })).toBe(false);
  expect(rebuilt.containsPoint({ x: 0.75, y: 2.25, z: 0.25 })).toBe(true);

  statics.applyChunks(grid, [grid.key(1, 0, 0), grid.key(2, 0, 0)]);
  expect(chunks()).toEqual([rebuilt]);
});

it('preserves a collider when a remesh update replaces its buffer with identical voxels', () => {
  const grid = new SparseGrid(0.5, [0, 2, 0], [32, 32, 32]);
  grid.set(0, 0, 0, M.Concrete);
  statics.applyChunks(grid, grid.takeDirty());
  const [original] = chunks();
  grid.setChunk(0, 0, 0, grid.getChunk(0, 0, 0)!.slice());
  statics.applyChunks(grid, grid.takeDirty());
  expect(chunks()).toEqual([original]);
});

it('leaves land holes open to the bay floor and can rebuild after clear', () => {
  function heightAt(x: number): number | undefined {
    const ray = new RAPIER.Ray({ x, y: 10, z: 0 }, { x: 0, y: -1, z: 0 });
    const hit = world.castRay(ray, 50, true);
    return hit ? 10 - hit.timeOfImpact : undefined;
  }
  world.step();
  expect(heightAt(-3)).toBeCloseTo(2);
  expect(heightAt(0)).toBeCloseTo(-6);
  const grid = new SparseGrid(0.5, [5, 10, 5], [32, 32, 32]);
  grid.set(0, 0, 0, M.Concrete);
  statics.applyChunks(grid, grid.chunkKeys());
  statics.clear();
  expect(world.colliders.len()).toBe(0);
  statics.applyChunks(grid, grid.chunkKeys());
  expect(world.colliders.len()).toBe(3);
  world.step();
  expect(heightAt(0)).toBeCloseTo(-6);
});
