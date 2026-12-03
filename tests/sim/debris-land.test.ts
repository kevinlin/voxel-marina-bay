import RAPIER from '@dimforge/rapier3d-compat';
import { MeshBasicMaterial, Scene } from 'three';
import { expect, it } from 'vitest';
import { LEVELS } from '../../src/config';
import { Debris } from '../../src/sim/debris';
import { StaticColliders } from '../../src/sim/static-colliders';
import type { Vec3 } from '../../src/types';
import { M, MATERIALS } from '../../src/voxel/materials';

it('keeps a fast fragment above land while a coarse island is dynamic', async () => {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const material = new MeshBasicMaterial();
  const statics = new StaticColliders(RAPIER, world, {
    land: [{ outer: [[-20, -20], [20, -20], [20, 20], [-20, 20]], holes: [] }],
    water: [], parks: [], construction: [], roads: [],
  });
  const debris = new Debris(RAPIER, world, new Scene(), material);
  const spawn = (min: Vec3, cells: number) => {
    const voxelSize = 0.5;
    const data = new Uint8Array(cells ** 3).fill(M.Concrete);
    debris.spawn({
      min, size: [cells, cells, cells], voxelSize, data,
      mass: data.length * MATERIALS[M.Concrete].density,
      com: min.map((n) => n + cells * voxelSize / 2) as Vec3,
    });
  };
  try {
    spawn([100, 100, 0], 28);
    spawn([0, LEVELS.land + 2, 0], 2);
    let fragment!: RAPIER.RigidBody;
    world.forEachRigidBody((body) => { if (body.translation().x === 0) fragment = body; });
    fragment.setLinvel({ x: 0, y: -360, z: 0 }, true);
    for (let i = 0; i < 120; i++) {
      debris.step(1 / 60);
      expect(fragment.translation().y).toBeGreaterThan(LEVELS.land - 0.05);
    }
  } finally {
    debris.clear();
    statics.clear();
    world.free();
    material.dispose();
  }
});
