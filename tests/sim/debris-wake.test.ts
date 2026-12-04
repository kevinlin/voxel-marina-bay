import RAPIER from '@dimforge/rapier3d-compat';
import { MeshBasicMaterial, Scene } from 'three';
import { expect, it } from 'vitest';
import { Debris } from '../../src/sim/debris';
import { StaticColliders } from '../../src/sim/static-colliders';
import type { Vec3 } from '../../src/types';
import { M, MATERIALS } from '../../src/voxel/materials';

it('wakes a supported fragment without disturbing a nearby piece on the ground', async () => {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const material = new MeshBasicMaterial();
  const statics = new StaticColliders(RAPIER, world, {
    land: [{ outer: [[-20, -20], [20, -20], [20, 20], [-20, 20]], holes: [] }],
    water: [], parks: [], construction: [], roads: [],
  });
  const debris = new Debris(RAPIER, world, new Scene(), material);
  const spawn = (min: Vec3) => {
    const data = new Uint8Array(8).fill(M.Concrete);
    debris.spawn({
      min, size: [2, 2, 2], voxelSize: 0.5, data,
      mass: data.length * MATERIALS[M.Concrete].density,
      com: [min[0] + 0.5, min[1] + 0.5, min[2] + 0.5],
    });
  };
  const settle = () => {
    for (let i = 0; i < 300; i++) debris.step(1 / 60);
    expect(debris.awakeCount()).toBe(0);
  };
  try {
    spawn([0, 2.01, 0]);
    spawn([1.2, 2.01, 0]);
    settle();
    spawn([0, 3.01, 0]);
    settle();

    debris.wakeNear([0.5, 2.5, 0.5], 0.1);
    expect(debris.awakeCount()).toBe(2);
    world.forEachRigidBody((body) => {
      expect(body.isFixed()).toBe(body.translation().x > 1);
    });
  } finally {
    debris.clear();
    statics.clear();
    world.free();
    material.dispose();
  }
});
