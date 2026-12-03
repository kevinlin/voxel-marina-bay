import RAPIER from '@dimforge/rapier3d-compat';
import { MeshBasicMaterial, Scene } from 'three';
import { expect, it } from 'vitest';
import { Debris } from '../../src/sim/debris';
import { StaticColliders } from '../../src/sim/static-colliders';
import { M, MATERIALS } from '../../src/voxel/materials';

it('settles when contacts on flat ground cause sub-voxel creep', async () => {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const material = new MeshBasicMaterial();
  const statics = new StaticColliders(RAPIER, world, {
    land: [{ outer: [[-20, -20], [20, -20], [20, 20], [-20, 20]], holes: [] }],
    water: [], parks: [], construction: [], roads: [],
  });
  const debris = new Debris(RAPIER, world, new Scene(), material);
  try {
    const data = new Uint8Array(4 ** 3).fill(M.Concrete);
    debris.spawn({
      min: [0, 2.01, 0], size: [4, 4, 4], voxelSize: 0.5, data,
      mass: data.length * MATERIALS[M.Concrete].density, com: [1, 3.01, 1],
    });
    let body!: RAPIER.RigidBody;
    world.forEachRigidBody((piece) => { body = piece; });
    for (let step = 0; step < 480 && body.isDynamic(); step++) {
      const { x, y, z } = body.translation();
      body.setTranslation({ x: x + 0.002, y, z }, true);
      debris.step(1 / 60);
    }
    expect(body.isFixed()).toBe(true);
    expect(body.translation().x).toBeLessThan(0.5);
  } finally {
    debris.clear();
    statics.clear();
    world.free();
    material.dispose();
  }
});
