import { readFileSync } from 'node:fs';
import RAPIER from '@dimforge/rapier3d-compat';
import { MeshBasicMaterial, Scene } from 'three';
import { expect, it } from 'vitest';
import { ZONE } from '../../src/config';
import { CHARGE, legRing, mbsTowerFootprints, throughDepth } from '../../src/game/tools';
import { Debris, debrisHookPart } from '../../src/sim/debris';
import { createSimCore } from '../../src/sim/sim.worker';
import { StaticColliders } from '../../src/sim/static-colliders';
import type { CarveShape, Footprint, FromSim, GroundData } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { buildZone } from '../../src/world/zone';

const footprints = JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[];
const ground = JSON.parse(readFileSync('public/data/ground.json', 'utf8')) as GroundData;

async function runTowerFall(legs: ('west' | 'east')[], seconds: number, delay = 0) {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const material = new MeshBasicMaterial();
  const towers = mbsTowerFootprints(footprints);
  const statics = new StaticColliders(RAPIER, world, ground);
  const debris = new Debris(RAPIER, world, new Scene(), material, towers);
  let mainIslandVoxels = 0;
  let spawnMs = 0;
  let firstTowerStep = 1;
  let mirror: SparseGrid;
  let step = 0;
  let pending: { reply: FromSim; transfer?: ArrayBuffer[]; due: number } | undefined;
  const apply = (reply: FromSim, transfer?: ArrayBuffer[]) => {
    for (const { key, data } of reply.chunks) mirror.setChunk(...mirror.unkey(key), data);
    statics.applyChunks(mirror, mirror.takeDirty());
    if (reply.t !== 'carved') return;
    for (const island of reply.islands) {
      const t0 = performance.now();
      debris.spawn(island);
      const elapsed = performance.now() - t0;
      if (reply.id !== 1) continue;
      const voxels = island.data.reduce((n, m) => n + Number(m !== 0), 0);
      if (voxels <= mainIslandVoxels) continue;
      mainIslandVoxels = voxels;
      spawnMs = elapsed;
      expect(island.mesh).toBeDefined();
      for (const view of Object.values(island.mesh!)) expect(transfer).toContain(view.buffer);
    }
    if (reply.id === 1) {
      firstTowerStep = step + 1;
      expect(mainIslandVoxels).toBeGreaterThan(legs.length === 1 ? 500_000 : 700_000);
      expect(debris.trackedTop('T1')).toBeGreaterThan(150);
    }
  };
  const core = createSimCore({
    build: (zone) => buildZone(footprints, zone),
    post: (reply, transfer) => {
      if (reply.t === 'ready') mirror = new SparseGrid(core.grid.voxelSize, core.grid.origin, core.grid.dims);
      if (reply.t === 'carved' && delay > 0) pending = { reply, transfer, due: step + delay };
      else apply(reply, transfer);
    },
  });
  const hook = debrisHookPart(debris, () => mirror);

  try {
    core.handle({ t: 'init', gen: 0, zone: ZONE });
    debris.step(1 / 60); // register the fixed colliders before timing the first collapse step
    const cuts: CarveShape[] = legs.flatMap((leg) =>
      legRing(core.grid, towers.T1, leg, 8).map(({ p, n }) => ({
        kind: 'slot', c: p, normal: n, width: CHARGE.width, height: CHARGE.height,
        depth: throughDepth(core.grid, p, n, CHARGE.width, CHARGE.maxDepth),
      })),
    );
    core.handle({ t: 'carve', gen: 0, id: 1, shapes: cuts, cause: 'charge' });
    let id = 1;
    let buffered: CarveShape[] = [];
    let firstStepMs = 0;
    let firstDebrisBelow60: number | undefined;
    for (step = 1; step <= seconds * 60; step++) {
      const t0 = performance.now();
      const shapes = debris.step(1 / 60);
      if (step === firstTowerStep) firstStepMs = performance.now() - t0;
      buffered.push(...shapes);
      if (pending?.due === step) {
        const { reply, transfer } = pending;
        pending = undefined;
        apply(reply, transfer);
      }
      // As in the frame loop, collect the next batch while one reply is outstanding.
      if (!pending && buffered.length) {
        const shapes = buffered;
        buffered = [];
        core.handle({ t: 'carve', gen: 0, id: ++id, shapes, cause: 'impact' });
      }
      if (legs.length === 1 && firstDebrisBelow60 === undefined && mainIslandVoxels) {
        const top = debris.trackedTop('T1');
        if (Number.isFinite(top) && top < 60) firstDebrisBelow60 = step / 60;
      }
    }
    const top = debris.trackedTop('T1');
    return {
      voxels: mainIslandVoxels, spawnMs, firstStepMs, top, trackedTop: hook.trackedTop('T1'),
      firstDebrisBelow60, carves: debris.impactCarves(),
    };
  } finally {
    debris.clear();
    statics.clear();
    world.free();
    material.dispose();
  }
}

it('drops the real T1 below 60 m after through-cutting both legs', async () => {
  const result = await runTowerFall(['west', 'east'], 20);
  console.info('Both legs, T1 after 20 s', result);
  expect(Number.isFinite(result.top)).toBe(true);
  expect(result.top).toBeLessThan(60);
}, 150_000);

it.each([0, 1, 3, 6])('drops T1 after the west-leg cut with %i steps of reply delay', async (delay) => {
  const result = await runTowerFall(['west'], 25, delay);
  console.info(`West leg, T1 after 25 s with ${delay} steps of reply delay`, result);
  expect(Number.isFinite(result.top)).toBe(true);
  expect(result.top).toBeLessThan(60);
  // With debris below 60 m, the combined hook can only exceed 90 m due to a standing voxel.
  expect(result.trackedTop).toBeLessThanOrEqual(90);
  expect(result.firstDebrisBelow60).toBeDefined();
}, 150_000);
