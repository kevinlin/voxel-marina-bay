import { readFileSync } from 'node:fs';
import RAPIER from '@dimforge/rapier3d-compat';
import { MeshBasicMaterial, Scene } from 'three';
import { expect, it } from 'vitest';
import { ZONE } from '../../src/config';
import { CHARGE, legRing, mbsTowerFootprints, throughDepth } from '../../src/game/tools';
import { Debris } from '../../src/sim/debris';
import { createSimCore } from '../../src/sim/sim.worker';
import { StaticColliders } from '../../src/sim/static-colliders';
import type { CarveShape, Footprint, GroundData } from '../../src/types';
import { buildZone } from '../../src/world/zone';

const footprints = JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[];
const ground = JSON.parse(readFileSync('public/data/ground.json', 'utf8')) as GroundData;

it('drops the real T1 below 60 m after through-cutting both legs and applying impact carves', async () => {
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

  try {
    core.handle({ t: 'init', gen: 0, zone: ZONE });
    debris.step(1 / 60); // register the fixed colliders before timing the first collapse step
    const cuts: CarveShape[] = (['west', 'east'] as const).flatMap((leg) =>
      legRing(core.grid, towers.T1, leg, 8).map(({ p, n }) => ({
        kind: 'slot', c: p, normal: n, width: CHARGE.width, height: CHARGE.height,
        depth: throughDepth(core.grid, p, n, CHARGE.width, CHARGE.maxDepth),
      })),
    );
    core.handle({ t: 'carve', gen: 0, id: 1, shapes: cuts, cause: 'charge' });
    expect(mainIslandVoxels).toBeGreaterThan(700_000);
    expect(debris.trackedTop('T1')).toBeGreaterThan(150);

    let id = 1;
    let firstStepMs = 0;
    for (let frame = 0; frame < 20 * 60; frame++) {
      const t0 = performance.now();
      const shapes = debris.step(1 / 60);
      if (frame === 0) firstStepMs = performance.now() - t0;
      if (shapes.length) core.handle({ t: 'carve', gen: 0, id: ++id, shapes, cause: 'impact' });
    }
    const top = debris.trackedTop('T1');
    console.info('T1 after 20 s', { voxels: mainIslandVoxels, spawnMs, firstStepMs, top, impactCarves: debris.impactCarves() });
    expect(Number.isFinite(top)).toBe(true);
    expect(top).toBeLessThan(60);
  } finally {
    debris.clear();
    statics.clear();
    world.free();
    material.dispose();
  }
}, 120_000);
