// Run from the repo root. Use --settle, --browser and --rotate=17 to exercise the acceptance workload.
import { ZONE } from '../src/config';
import { GameLoop, STEP } from '../src/game/loop';
import { createSimCore } from '../src/sim/sim.worker';
import type { CarveShape } from '../src/types';
import { SparseGrid } from '../src/voxel/grid';
import { makeTowerFallFixture } from '../tests/sim/tower-fall-fixture';

const STEPS_PER_SECOND = 60;
const WINDOW_SECONDS = 20;
// Deterministic frame arrivals with fast frames and hitches that exercise the two-step cap.
const FRAME_MS = [9.2, 16.7, 9.2, 16.7, 25, 9.2, 58, 16.7, 9.2, 16.7, 87, 9.2];

export async function runDebrisBenchmark({ settle = false, browser = false, rotate = 0, replyFrames = 0 } = {}) {
  const fixture = await makeTowerFallFixture();
  const { debris, world } = fixture;
  let mirror: SparseGrid;
  const core = createSimCore({
    build: fixture.build,
    post(reply) {
      if (reply.t === 'ready') mirror = new SparseGrid(core.grid.voxelSize, core.grid.origin, core.grid.dims);
      fixture.applyChunks(mirror, reply.chunks, reply.t === 'ready' ? rotate : 0);
      if (reply.t !== 'carved') return;
      if (reply.result.removedBounds) {
        const { min, max } = reply.result.removedBounds;
        debris.wakeInBox([min[0] - 1, min[1] - 1, min[2] - 1], [max[0] + 1, max[1] + 1, max[2] + 1]);
      }
      for (const island of reply.islands) debris.spawn(island);
    },
  });

  try {
    core.handle({ t: 'init', gen: 0, zone: ZONE });
    debris.step(STEP);
    const t1 = fixture.cuts(core.grid, 'T1', ['west', 'east']);
    const t2 = fixture.cuts(core.grid, 'T2', ['west', 'east']);
    if (t1.length !== 16 || t2.length !== 16) throw new Error('expected 16 cuts per tower');
    let id = 0;
    const carve = (shapes: CarveShape[], cause: 'charge' | 'impact') => {
      if (shapes.length) core.handle({ t: 'carve', gen: 0, id: ++id, cause, shapes });
    };
    carve(t1, 'charge');
    const samples: number[] = [];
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
      for (; now < WINDOW_SECONDS * 1000; frame++) {
        now = Math.min(now + FRAME_MS[frame % FRAME_MS.length], WINDOW_SECONDS * 1000);
        if (now >= 2_000 && !secondDetonation) {
          carve(t2, 'charge');
          secondDetonation = true;
        }
        callback(now);
        // A worker reply cannot run during the frame's consecutive physics steps.
        applyReplies();
        observe();
      }
      loop.stop();
      frame = Infinity;
      applyReplies();
    } else {
      for (let step = 0; step < STEPS_PER_SECOND * WINDOW_SECONDS; step++) {
        if (step === 2 * STEPS_PER_SECOND) carve(t2, 'charge');
        carve(measure(), 'impact');
        observe();
      }
    }
    samples.sort((a, b) => a - b);
    const percentile = (fraction: number) => samples[Math.ceil(fraction * samples.length) - 1];
    const window = {
      browser, rotate, replyFrames, steps: samples.length,
      stepMs: { p50: percentile(0.5), p95: percentile(0.95), max: samples.at(-1) },
      peak: { bodies: peakBodies, awake: peakAwake },
      end: { bodies: debris.count(), awake: debris.awakeCount() },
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
  console.log(JSON.stringify(await runDebrisBenchmark({
    rotate, replyFrames, browser: process.argv.includes('--browser'), settle: process.argv.includes('--settle'),
  }), null, 2));
}
