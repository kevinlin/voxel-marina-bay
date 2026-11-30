import { readFileSync } from 'node:fs';
import RAPIER from '@dimforge/rapier3d-compat';
import { MeshBasicMaterial, Scene } from 'three';
import type { ZONE } from '../../src/config';
import { CHARGE, legRing, mbsTowerFootprints, throughDepth } from '../../src/game/tools';
import { Debris } from '../../src/sim/debris';
import { StaticColliders } from '../../src/sim/static-colliders';
import type { CarveShape, ChunkUpdate, Footprint, GroundData, Tower } from '../../src/types';
import type { SparseGrid } from '../../src/voxel/grid';
import { buildZone } from '../../src/world/zone';

export const footprints = JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[];
const ground = JSON.parse(readFileSync('public/data/ground.json', 'utf8')) as GroundData;

export async function makeTowerFallFixture() {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const material = new MeshBasicMaterial();
  const towers = mbsTowerFootprints(footprints);
  const statics = new StaticColliders(RAPIER, world, ground);
  const debris = new Debris(RAPIER, world, new Scene(), material, towers);
  return {
    debris,
    world,
    build: (zone: typeof ZONE) => buildZone(footprints, zone),
    applyChunks(mirror: SparseGrid, updates: ChunkUpdate[], colliderOffset = 0) {
      for (const { key, data } of updates) mirror.setChunk(...mirror.unkey(key), data);
      const dirty = mirror.takeDirty();
      if (colliderOffset) dirty.push(...dirty.splice(0, colliderOffset));
      statics.applyChunks(mirror, dirty);
    },
    cuts(grid: SparseGrid, tower: Tower, legs: ('west' | 'east')[]): CarveShape[] {
      return legs.flatMap((leg) => legRing(grid, towers[tower], leg, 8).map(({ p, n }) => ({
        kind: 'slot', c: p, normal: n, width: CHARGE.width, height: CHARGE.height,
        depth: throughDepth(grid, p, n, CHARGE.width, CHARGE.maxDepth),
      })));
    },
    dispose() {
      debris.clear();
      statics.clear();
      world.free();
      material.dispose();
    },
  };
}
