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
import { inFootprint } from '../../src/world/registry';
import { buildZone } from '../../src/world/zone';

const footprints = JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[];
const ground = JSON.parse(readFileSync('public/data/ground.json', 'utf8')) as GroundData;
const t1 = footprints.find(({ name }) => name === 'Marina Bay Sands Tower 1')!;

function standingAbove90(grid: SparseGrid): () => boolean {
  const xs = t1.outer.map(([x]) => x), zs = t1.outer.map(([, z]) => z);
  const [x0, y0, z0] = grid.toVoxel([Math.min(...xs), 90, Math.min(...zs)]);
  const [x1, , z1] = grid.toVoxel([Math.max(...xs), 90, Math.max(...zs)]);
  const columns: [number, number][] = [];
  for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
    const [wx, , wz] = grid.toMetres([x + 0.5, 0, z + 0.5]);
    if (inFootprint(t1, wx, wz)) columns.push([x, z]);
  }
  return () => columns.some(([x, z]) => {
    for (let y = grid.dims[1] - 1; y >= y0; y--) if (grid.get(x, y, z)) return true;
    return false;
  });
}

async function runTowerFall(legs: ('west' | 'east')[], seconds: number, delay = 0, colliderOffset = 0) {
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
  let hasStandingAbove90: () => boolean;
  let firstGridAtOrBelow90: number | undefined;
  let step = 0;
  let pending: { reply: FromSim; transfer?: ArrayBuffer[]; due: number } | undefined;
  const apply = (reply: FromSim, transfer?: ArrayBuffer[]) => {
    for (const { key, data } of reply.chunks) mirror.setChunk(...mirror.unkey(key), data);
    const dirty = mirror.takeDirty();
    // Perturb Rapier's insertion order without changing any voxel or later edit.
    if (reply.t === 'ready' && colliderOffset) dirty.push(...dirty.splice(0, colliderOffset));
    statics.applyChunks(mirror, dirty);
    if (reply.t !== 'carved') return;
    // This fixture applies worker replies directly, so it must wake supports as Game.handleReply does.
    if (reply.result.removedBounds) {
      const { min, max } = reply.result.removedBounds;
      debris.wakeInBox([min[0] - 1, min[1] - 1, min[2] - 1], [max[0] + 1, max[1] + 1, max[2] + 1]);
    }
    if (legs.length === 1 && firstGridAtOrBelow90 === undefined && !hasStandingAbove90()) {
      firstGridAtOrBelow90 = step / 60;
    }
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
      if (reply.t === 'ready') {
        mirror = new SparseGrid(core.grid.voxelSize, core.grid.origin, core.grid.dims);
        hasStandingAbove90 = standingAbove90(mirror);
      }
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
      voxels: mainIslandVoxels, spawnMs, firstStepMs, top, trackedTop: hook.trackedTop('T1'), roofTop: hook.roofTop('T1'),
      firstDebrisBelow60, firstGridAtOrBelow90, standingAbove90: hasStandingAbove90!(), carves: debris.impactCarves(),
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
  expect(result.roofTop).toBeLessThan(60);
}, 150_000);

it.each([0, 1, 3, 6])('drops T1 after the west-leg cut with %i steps of reply delay', async (delay) => {
  const result = await runTowerFall(['west'], 25, delay);
  console.info(`West leg, T1 after 25 s with ${delay} steps of reply delay`, result);
  expect(Number.isFinite(result.top)).toBe(true);
  expect(result.top).toBeLessThan(60);
  expect(result.standingAbove90).toBe(false);
  expect(result.firstGridAtOrBelow90 ?? Infinity).toBeLessThanOrEqual(25);
  expect(result.trackedTop).toBeLessThanOrEqual(90);
  expect(result.roofTop).toBeLessThan(60);
  expect(result.firstDebrisBelow60).toBeDefined();
}, 150_000);

// The one-leg topple must not depend on luck: any change to the zone's chunk set reorders the static colliders, and
// Rapier's results with them. Rotating the initial insertion order stands in for that.
it.each([1, 17, 97])('drops T1 below 60 m after rotating initial collider insertion by %i chunks', async (offset) => {
  const result = await runTowerFall(['west'], 25, 1, offset);
  expect(Number.isFinite(result.top)).toBe(true);
  expect(result.top).toBeLessThan(60);
}, 150_000);
