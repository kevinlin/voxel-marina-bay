import RAPIER from '@dimforge/rapier3d-compat';
import { MeshBasicMaterial, Scene } from 'three';
import { beforeAll, expect, it } from 'vitest';
import { LEVELS } from '../../src/config';
import { Debris } from '../../src/sim/debris';
import { StaticColliders } from '../../src/sim/static-colliders';
import type { GroundData, Island, Vec3 } from '../../src/types';
import { M, MATERIALS } from '../../src/voxel/materials';

beforeAll(async () => { await RAPIER.init(); });

const LAND: GroundData['land'] = [{ outer: [[-100, -100], [100, -100], [100, 100], [-100, 100]], holes: [] }];

function fixture(land: GroundData['land']) {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const material = new MeshBasicMaterial();
  const statics = new StaticColliders(RAPIER, world, { land, water: [], parks: [], construction: [], roads: [] });
  const debris = new Debris(RAPIER, world, new Scene(), material);
  return {
    debris, world,
    /** Steps the debris; `each` runs before every step (a stand-in for the solver's slow drift). */
    advance(seconds: number, each?: () => void) {
      for (let step = 0; step < seconds * 60; step++) {
        each?.();
        debris.step(1 / 60);
      }
    },
    dispose() {
      debris.clear();
      statics.clear();
      world.free();
      material.dispose();
    },
  };
}

function island(min: Vec3, size: Vec3): Island {
  const data = new Uint8Array(size[0] * size[1] * size[2]).fill(M.Concrete);
  return {
    min, size, data, voxelSize: 0.5, mass: data.length * MATERIALS[M.Concrete].density,
    com: min.map((n, axis) => n + size[axis] * 0.25) as Vec3,
  };
}

/** Moves the only dynamic body sideways by `speed` m/s, awake, as solver drift would. */
function drift(world: RAPIER.World, speed: number) {
  return () => world.forEachRigidBody((body) => {
    if (!body.isDynamic()) return;
    const p = body.translation();
    body.setTranslation({ x: p.x + speed / 60, y: p.y, z: p.z }, true);
  });
}

it('freezes two overlapping coarse pieces creeping on the bay floor once the pile is quiet', () => {
  const { debris, world, advance, dispose } = fixture([]);
  try {
    // The MB-15 bay straggler: contact correction between overlapping hulls, slowed so it creeps.
    world.integrationParameters.contact_natural_frequency = 1;
    debris.spawn(island([-265, LEVELS.bayFloor, -324], [84, 60, 84]));
    debris.spawn(island([-303, LEVELS.bayFloor, -324], [84, 60, 84]));
    expect(debris.awakeCount()).toBe(2);
    advance(10);
    expect(debris.count()).toBe(2);
    expect(debris.awakeCount()).toBe(0);
  } finally {
    dispose();
  }
});

it('freezes a coarse piece creeping across land at 0.1 m/s once the pile is quiet', () => {
  const { debris, world, advance, dispose } = fixture(LAND);
  try {
    debris.spawn(island([-10, LEVELS.land + 0.01, -10], [40, 20, 40]));
    advance(10, drift(world, 0.1));
    expect(debris.awakeCount()).toBe(0);
  } finally {
    dispose();
  }
});

it('keeps a coarse piece awake while it slides faster than a creep', () => {
  const { debris, world, advance, dispose } = fixture(LAND);
  try {
    debris.spawn(island([-10, LEVELS.land + 0.01, -10], [40, 20, 40]));
    advance(10, drift(world, 0.6));
    expect(debris.awakeCount()).toBe(1);
  } finally {
    dispose();
  }
});

it('leaves a coarse piece that sank into the land where it rests, with no pop out of the ground', () => {
  const { debris, world, advance, dispose } = fixture(LAND);
  try {
    // Deep enough to fall through the thin land collider onto the bay-floor plane, which also runs under the land.
    debris.spawn(island([-10, LEVELS.land - 6, -10], [40, 20, 40]));
    const last = new Map<number, number>();
    let biggestRise = 0;
    advance(10, () => world.forEachRigidBody((body) => {
      const y = body.translation().y, before = last.get(body.handle);
      if (before !== undefined) biggestRise = Math.max(biggestRise, y - before);
      last.set(body.handle, y);
    }));
    world.forEachRigidBody((body) => {
      const y = body.translation().y, before = last.get(body.handle);
      if (before !== undefined) biggestRise = Math.max(biggestRise, y - before);
    });
    expect(debris.awakeCount()).toBe(0);
    expect(biggestRise, 'largest rise between two steps, m').toBeLessThan(0.25);
  } finally {
    dispose();
  }
});

it('supports deeply embedded debris above the bay floor on land', () => {
  const { debris, world, advance, dispose } = fixture(LAND);
  try {
    debris.spawn(island([-10, LEVELS.land - 6, -10], [40, 20, 40]));
    let lowest = Infinity;
    advance(10, () => world.forEachRigidBody((body) => {
      lowest = Math.min(lowest, body.translation().y);
    }));
    expect(debris.count()).toBeGreaterThan(0);
    expect(debris.awakeCount()).toBe(0);
    expect(lowest).toBeGreaterThan(LEVELS.bayFloor + 0.5);
    world.forEachRigidBody((body) => {
      expect(body.translation().y).toBeGreaterThanOrEqual(LEVELS.land - 1);
    });
  } finally {
    dispose();
  }
});
