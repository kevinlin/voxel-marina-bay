// Run from the repo root. Use --browser --scenario=t1 or --scenario=ir2 for a single collapse.
// Use --settle --browser --seed=1 to replay a jittered two-tower workload.
import { ZONE } from '../src/config';
import { GameLoop, STEP } from '../src/game/loop';
import { CHARGE, outlineRing, throughDepth } from '../src/game/tools';
import { IR2 } from '../src/landmarks/ir2';
import { createSimCore } from '../src/sim/sim.worker';
import type { CarveShape } from '../src/types';
import { SparseGrid } from '../src/voxel/grid';
import { makeTowerFallFixture } from '../tests/sim/tower-fall-fixture';

const STEPS_PER_SECOND = 60;
const WINDOW_SECONDS = 20;
// Deterministic frame arrivals with fast frames and hitches that exercise the two-step cap.
const FRAME_MS = [9.2, 16.7, 9.2, 16.7, 25, 9.2, 58, 16.7, 9.2, 16.7, 87, 9.2];

type Scenario = 't1-t2' | 't1' | 'ir2';

function jitteredFrameTimes(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const sample = state / 2 ** 32;
    // Mostly 120 Hz arrivals, with missed refreshes and occasional main-thread hitches.
    if (sample < 0.80) return 7 + 3 * (sample / 0.80);
    if (sample < 0.97) return 15 + 6 * ((sample - 0.80) / 0.17);
    return 33 + 100 * ((sample - 0.97) / 0.03);
  };
}

export async function runDebrisBenchmark({
  settle = false, browser = false, rotate = 0, replyFrames = 0, scenario = 't1-t2' as Scenario,
  seed = undefined as number | undefined,
} = {}) {
  if (seed !== undefined && (!browser || !Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32)) {
    throw new Error('a seed must be an unsigned 32-bit integer and requires browser mode');
  }
  const fixture = await makeTowerFallFixture();
  const { debris, world } = fixture;
  let mirror: SparseGrid;
  let replyMs = 0;
  const core = createSimCore({
    build: fixture.build,
    post(reply) {
      const start = performance.now();
      if (reply.t === 'ready') mirror = new SparseGrid(core.grid.voxelSize, core.grid.origin, core.grid.dims);
      fixture.applyChunks(mirror, reply.chunks, reply.t === 'ready' ? rotate : 0);
      if (reply.t !== 'carved') return;
      if (reply.result.removedBounds) {
        const { min, max } = reply.result.removedBounds;
        debris.wakeInBox([min[0] - 1, min[1] - 1, min[2] - 1], [max[0] + 1, max[1] + 1, max[2] + 1]);
      }
      for (const island of reply.islands) debris.spawn(island);
      replyMs += performance.now() - start;
    },
  });

  try {
    core.handle({ t: 'init', gen: 0, zone: ZONE });
    debris.step(STEP);
    const first: CarveShape[] = scenario === 'ir2'
      ? outlineRing(core.grid, IR2.towerOutline, 24).map(({ p, n }) => ({
        kind: 'slot', c: p, normal: n, width: CHARGE.width, height: CHARGE.height,
        depth: throughDepth(core.grid, p, n, CHARGE.width, CHARGE.maxDepth),
      }))
      : fixture.cuts(core.grid, 'T1', ['west', 'east']);
    const second = scenario === 't1-t2' ? fixture.cuts(core.grid, 'T2', ['west', 'east']) : [];
    if (first.length !== (scenario === 'ir2' ? 24 : 16) || (scenario === 't1-t2' && second.length !== 16)) {
      throw new Error('unexpected number of charges');
    }
    let id = 0;
    const carve = (shapes: CarveShape[], cause: 'charge' | 'impact') => {
      if (shapes.length) core.handle({ t: 'carve', gen: 0, id: ++id, cause, shapes });
    };
    carve(first, 'charge');
    const samples: number[] = [], frameSamples: number[] = [];
    let peakBodies = 0;
    let peakAwake = 0;
    const measure = () => {
      const start = performance.now();
      const shapes = debris.step(STEP);
      samples.push(performance.now() - start);
      return shapes;
    };
    const observe = () => {
      peakBodies = Math.max(peakBodies, debris.count());
      peakAwake = Math.max(peakAwake, debris.awakeCount());
    };
    if (browser) {
      let pending: { shapes: CarveShape[]; due: number } | undefined;
      let buffered: CarveShape[] = [];
      let frame = 0;
      const send = () => {
        if (pending || !buffered.length) return;
        pending = { shapes: buffered, due: frame + replyFrames };
        buffered = [];
      };
      const applyReplies = () => {
        while (pending && pending.due <= frame) {
          carve(pending.shapes, 'impact');
          pending = undefined;
          send();
        }
      };
      let callback!: (t: number) => void;
      const loop = new GameLoop({
        step: () => {
          buffered.push(...measure());
          send();
        },
        raf: (cb) => { callback = cb; return 0; },
        caf: () => {},
      });
      loop.start();
      callback(0);
      let secondDetonation = false;
      let now = 0;
      const jitter = seed === undefined ? undefined : jitteredFrameTimes(seed);
      for (; now < WINDOW_SECONDS * 1000; frame++) {
        now = Math.min(now + (jitter?.() ?? FRAME_MS[frame % FRAME_MS.length]), WINDOW_SECONDS * 1000);
        if (second.length && now >= 2_000 && !secondDetonation) {
          carve(second, 'charge');
          secondDetonation = true;
        }
        const start = performance.now();
        callback(now);
        // Attribute the interval between renders to one frame, including reply application.
        frameSamples.push(replyMs + performance.now() - start);
        replyMs = 0;
        // A worker reply cannot run during the frame's consecutive physics steps.
        applyReplies();
        observe();
      }
      loop.stop();
      frame = Infinity;
      applyReplies();
    } else {
      for (let step = 0; step < STEPS_PER_SECOND * WINDOW_SECONDS; step++) {
        if (step === 2 * STEPS_PER_SECOND) carve(second, 'charge');
        carve(measure(), 'impact');
        observe();
      }
    }
    const distribution = (values: number[]) => {
      values.sort((a, b) => a - b);
      const percentile = (fraction: number) => values[Math.ceil(fraction * values.length) - 1];
      return { p50: percentile(0.5), p95: percentile(0.95), max: values.at(-1) };
    };
    const window = {
      scenario, browser, rotate, replyFrames, seed, steps: samples.length,
      stepMs: distribution(samples),
      frameMs: browser ? distribution(frameSamples) : undefined,
      peak: { bodies: peakBodies, awake: peakAwake },
      end: { bodies: debris.count(), awake: debris.awakeCount(), belowLand: debris.belowLandCount() },
      roofs: { T1: debris.roofTop('T1'), T2: debris.roofTop('T2') },
      impactCarves: debris.impactCarves(),
    };
    if (!settle) return { window };
    let steps = 0;
    const checkEvery = browser ? STEPS_PER_SECOND : 1;
    while (debris.awakeCount() && steps < 60 * STEPS_PER_SECOND) {
      for (let i = 0; i < checkEvery; i++) carve(debris.step(STEP), 'impact');
      steps += checkEvery;
    }
    const awake = debris.awakeCount();
    const belowLand = debris.belowLandCount();
    const stuck: object[] = [];
    if (awake) world.forEachRigidBody((body) => {
      if (body.isDynamic() && !body.isSleeping()) stuck.push({
        handle: body.handle, mass: body.mass(), position: body.translation(),
        velocity: body.linvel(), angularVelocity: body.angvel(), damping: body.linearDamping(), colliders: body.numColliders(),
      });
    });
    const carves = debris.impactCarves();
    for (let step = 0; step < 5 * STEPS_PER_SECOND; step++) carve(debris.step(STEP), 'impact');
    return { window, settling: {
      extraSeconds: steps * STEP,
      awake,
      belowLand,
      awakeAfterQuietWindow: debris.awakeCount(),
      impactCarvesDuringQuietWindow: debris.impactCarves() - carves,
      stuck,
    } };
  } finally {
    fixture.dispose();
  }
}

if (import.meta.main) {
  const rotate = Number(process.argv.find((arg) => arg.startsWith('--rotate='))?.split('=')[1] ?? 0);
  const replyFrames = Number(process.argv.find((arg) => arg.startsWith('--reply-frames='))?.split('=')[1] ?? 0);
  const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
  const scenario = process.argv.find((arg) => arg.startsWith('--scenario='))?.split('=')[1] ?? 't1-t2';
  if (scenario !== 't1-t2' && scenario !== 't1' && scenario !== 'ir2') throw new Error(`unknown scenario: ${scenario}`);
  console.log(JSON.stringify(await runDebrisBenchmark({
    scenario, rotate, replyFrames, seed: seedArg === undefined ? undefined : Number(seedArg.slice('--seed='.length)),
    browser: process.argv.includes('--browser'), settle: process.argv.includes('--settle'),
  }), null, 2));
}
