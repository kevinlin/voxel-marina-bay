import { readFileSync } from 'node:fs';
import RAPIER from '@dimforge/rapier3d-compat';
import { MeshBasicMaterial, Scene } from 'three';
import { expect, it } from 'vitest';
import { ZONE } from '../../src/config';
import { CHARGE, legRing, mbsTowerFootprints, throughDepth } from '../../src/game/tools';
import { Debris, debrisHookPart } from '../../src/sim/debris';
import { createSimCore } from '../../src/sim/sim.worker';
import { StaticColliders } from '../../src/sim/static-colliders';
import type { CarveShape, Footprint, GroundData } from '../../src/types';
import { buildZone } from '../../src/world/zone';

const footprints = JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[];
const ground = JSON.parse(readFileSync('public/data/ground.json', 'utf8')) as GroundData;

async function runTowerFall(legs: ('west' | 'east')[], seconds: number) {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const material = new MeshBasicMaterial();
  const towers = mbsTowerFootprints(footprints);
  const statics = new StaticColliders(RAPIER, world, ground);
  const debris = new Debris(RAPIER, world, new Scene(), material, towers);
  let mainIslandVoxels = 0;
  let spawnMs = 0;
  const core = createSimCore({
    build: (zone) => buildZone(footprints, zone),
    post: (reply, transfer) => {
      statics.applyChunks(core.grid, reply.chunks.map(({ key }) => key));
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
    },
  });
  const hook = debrisHookPart(debris, () => core.grid);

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
    expect(mainIslandVoxels).toBeGreaterThan(legs.length === 1 ? 500_000 : 700_000);
    expect(debris.trackedTop('T1')).toBeGreaterThan(150);

    let id = 1;
    let firstStepMs = 0;
    let firstDebrisBelow60: number | undefined;
    let firstTrackedBelow60: number | undefined;
    let trackedTopAt25: number | undefined;
    let lastCheckedCarve = 0;
    for (let frame = 0; frame < seconds * 60; frame++) {
      const t0 = performance.now();
      const shapes = debris.step(1 / 60);
      if (frame === 0) firstStepMs = performance.now() - t0;
      if (shapes.length) core.handle({ t: 'carve', gen: 0, id: ++id, shapes, cause: 'impact' });
      if (legs.length === 1 && firstTrackedBelow60 === undefined && debris.trackedTop('T1') < 60) {
        firstDebrisBelow60 ??= (frame + 1) / 60;
        if (id !== lastCheckedCarve) {
          lastCheckedCarve = id;
          if (hook.trackedTop('T1') < 60) firstTrackedBelow60 = (frame + 1) / 60;
        }
      }
      if (frame === 25 * 60 - 1) trackedTopAt25 = hook.trackedTop('T1');
    }
    const top = debris.trackedTop('T1');
    return {
      voxels: mainIslandVoxels, spawnMs, firstStepMs, top, trackedTop: hook.trackedTop('T1'),
      firstDebrisBelow60, firstTrackedBelow60, trackedTopAt25, carves: debris.impactCarves(),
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

it('drops the real T1 off the east stump after through-cutting only the west leg', async () => {
  const result = await runTowerFall(['west'], 30);
  console.info('West leg, T1 after 30 s', result);
  expect(Number.isFinite(result.top)).toBe(true);
  expect(result.top).toBeLessThan(60);
  // With debris below 60 m, the combined hook can only exceed 90 m due to a standing voxel.
  expect(result.trackedTop).toBeLessThanOrEqual(90);
  expect(result.firstDebrisBelow60).toBeDefined();
}, 150_000);
