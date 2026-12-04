import RAPIER from '@dimforge/rapier3d-compat';
import { MeshBasicMaterial, Scene, type Mesh } from 'three';
import { beforeAll, expect, it } from 'vitest';
import { LEVELS } from '../../src/config';
import { Debris } from '../../src/sim/debris';
import { StaticColliders } from '../../src/sim/static-colliders';
import type { GroundData, Island, Vec3 } from '../../src/types';
import { M, MATERIALS } from '../../src/voxel/materials';

beforeAll(async () => { await RAPIER.init(); });

function fixture(land: GroundData['land']) {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const scene = new Scene();
  const material = new MeshBasicMaterial();
  const statics = new StaticColliders(RAPIER, world, { land, water: [], parks: [], construction: [], roads: [] });
  const debris = new Debris(RAPIER, world, scene, material);
  return {
    debris, scene, world,
    advance(seconds: number) {
      for (let step = 0; step < seconds * 60; step++) debris.step(1 / 60);
    },
    dispose() {
      debris.clear();
      statics.clear();
      world.free();
      material.dispose();
    },
  };
}

function island(min: Vec3, size: Vec3, occupied = (_x: number, _y: number, _z: number) => true): Island {
  const [width, height, depth] = size;
  const data = new Uint8Array(width * height * depth);
  const sum: Vec3 = [0, 0, 0];
  let voxels = 0;
  for (let z = 0; z < depth; z++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!occupied(x, y, z)) continue;
    data[x + width * (y + height * z)] = M.Concrete;
    sum[0] += x;
    sum[1] += y;
    sum[2] += z;
    voxels++;
  }
  return {
    min, size, data, voxelSize: 0.5, mass: voxels * MATERIALS[M.Concrete].density,
    com: sum.map((value, axis) => min[axis] + (value / voxels + 0.5) * 0.5) as Vec3,
  };
}

it('settles two overlapping 42 m coarse pieces on the bay floor', () => {
  const { debris, advance, dispose, world } = fixture([]);
  try {
    // Exercise the slow contact correction seen in the bay without an impact from the initial overlap.
    world.integrationParameters.contact_natural_frequency = 1;
    debris.spawn(island([-265, LEVELS.bayFloor, -324], [84, 60, 84]));
    debris.spawn(island([-303, LEVELS.bayFloor, -324], [84, 60, 84]));
    expect(debris.awakeCount()).toBe(2);
    advance(8);
    expect(debris.count()).toBe(2);
    expect(debris.awakeCount()).toBe(0);
  } finally {
    dispose();
  }
});

it('recovers a buried coarse heel that its contact boxes omit once the rest of the pile is still', () => {
  const { debris, scene, advance, dispose } = fixture([
    { outer: [[-100, -100], [100, -100], [100, 100], [-100, 100]], holes: [] },
  ]);
  try {
    debris.spawn(island([60, LEVELS.land, 60], [2, 2, 2]));
    advance(5);
    expect(debris.awakeCount()).toBe(0);
    // The dense upper block gets a coarse collider, but its thin concrete heel does not.
    debris.spawn(island([-10, -8.8, -8], [44, 38, 36], (x, y, z) => y >= 22 || (x === 22 && z === 18)));
    advance(8);
    expect(debris.count()).toBe(2);
    expect(debris.awakeCount()).toBe(0);
    const mesh = scene.children[1] as Mesh;
    const vertices = mesh.geometry.getAttribute('position');
    const m = mesh.matrix.elements;
    let lowest = Infinity;
    for (let i = 0; i < vertices.count; i++) {
      lowest = Math.min(lowest, m[1] * vertices.getX(i) + m[5] * vertices.getY(i) + m[9] * vertices.getZ(i) + m[13]);
    }
    expect(lowest).toBeGreaterThan(LEVELS.land - 0.05);
  } finally {
    dispose();
  }
});
