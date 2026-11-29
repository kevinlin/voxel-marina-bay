// Run from the repo root with npx tsx scripts/benchmark-debris.ts. Add --settle to check the follow-up window.
import { ZONE } from '../src/config';
import { createSimCore } from '../src/sim/sim.worker';
import type { CarveShape } from '../src/types';
import { SparseGrid } from '../src/voxel/grid';
import { makeTowerFallFixture } from '../tests/sim/tower-fall-fixture';

const STEPS_PER_SECOND = 60;
const WINDOW_SECONDS = 20;
const dt = 1 / STEPS_PER_SECOND;
const fixture = await makeTowerFallFixture();
const { debris } = fixture;
let mirror: SparseGrid;
const core = createSimCore({
  build: fixture.build,
  post(reply) {
    if (reply.t === 'ready') mirror = new SparseGrid(core.grid.voxelSize, core.grid.origin, core.grid.dims);
    fixture.applyChunks(mirror, reply.chunks);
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
  debris.step(dt);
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
  for (let step = 0; step < STEPS_PER_SECOND * WINDOW_SECONDS; step++) {
    if (step === 2 * STEPS_PER_SECOND) carve(t2, 'charge');
    const start = performance.now();
    const shapes = debris.step(dt);
    samples.push(performance.now() - start);
    carve(shapes, 'impact');
    peakBodies = Math.max(peakBodies, debris.count());
    peakAwake = Math.max(peakAwake, debris.awakeCount());
  }
  samples.sort((a, b) => a - b);
  const percentile = (fraction: number) => samples[Math.ceil(fraction * samples.length) - 1];
  console.log(JSON.stringify({
    steps: samples.length,
    stepMs: { p50: percentile(0.5), p95: percentile(0.95), max: samples.at(-1) },
    peak: { bodies: peakBodies, awake: peakAwake },
    end: { bodies: debris.count(), awake: debris.awakeCount() },
    roofs: { T1: debris.roofTop('T1'), T2: debris.roofTop('T2') },
    impactCarves: debris.impactCarves(),
  }, null, 2));

  if (process.argv.includes('--settle')) {
    let steps = 0;
    while (debris.awakeCount() && steps < 60 * STEPS_PER_SECOND) {
      carve(debris.step(dt), 'impact');
      steps++;
    }
    const awake = debris.awakeCount();
    const carves = debris.impactCarves();
    for (let step = 0; step < 5 * STEPS_PER_SECOND; step++) carve(debris.step(dt), 'impact');
    console.log(JSON.stringify({
      settling: {
        extraSeconds: steps * dt,
        awake,
        awakeAfterQuietWindow: debris.awakeCount(),
        impactCarvesDuringQuietWindow: debris.impactCarves() - carves,
      },
    }, null, 2));
  }
} finally {
  fixture.dispose();
}
