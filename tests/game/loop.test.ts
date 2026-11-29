import RAPIER from '@dimforge/rapier3d-compat';
import { MeshBasicMaterial, Scene } from 'three';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FRAME_HISTORY, GameLoop, STEP } from '../../src/game/loop';
import {
  Game,
  SOUND,
  createGameHook,
  createReadiness,
  landmarkBoxes,
  type AudioLike,
  type HudLike,
  type ParticlesLike,
} from '../../src/game/hook-wiring';
import { BackdropIndex } from '../../src/game/raycast';
import { merlion } from '../../src/landmarks/merlion';
import { project } from '../../src/geo/project';
import { Debris } from '../../src/sim/debris';
import { SimClient, type SimWorkerLike } from '../../src/sim/client';
import { hashGrid } from '../../src/sim/hash';
import { createSimCore, type SimCore } from '../../src/sim/sim.worker';
import { StaticColliders } from '../../src/sim/static-colliders';
import type { ZONE } from '../../src/config';
import type { CarveShape, ChunkUpdate, FromSim, GroundData, Island, MarinaTestHook, ToSim, ToolId, Vec3 } from '../../src/types';
import type { SparseGrid } from '../../src/voxel/grid';
import { M, MATERIALS } from '../../src/voxel/materials';
import { DamageTally } from '../../src/ui/hud';
import { threeTowers } from '../sim/fixtures';

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

// ---- GameLoop ------------------------------------------------------------------------------------------------------

/** A requestAnimationFrame stand-in the test drives by hand. */
function fakeRaf() {
  const queue: ((t: number) => void)[] = [];
  return {
    raf: (cb: (t: number) => void) => {
      queue.push(cb);
      return queue.length;
    },
    caf: () => {},
    /** Runs the next scheduled frame at time `t` (ms). */
    frame(t: number) {
      const cb = queue.shift();
      if (!cb) throw new Error('no frame scheduled');
      cb(t);
    },
    pending: () => queue.length,
  };
}

describe('GameLoop.advance', () => {
  it('advance(1) still runs 60 steps', async () => {
    const loop = new GameLoop({ step: () => {} });
    await loop.advance(1);
    expect(loop.steps).toBe(60);
  });

  it('runs exactly round(seconds x 60) fixed steps of 1/60 s', async () => {
    const dts: number[] = [];
    const loop = new GameLoop({ step: (dt) => void dts.push(dt) });
    await loop.advance(90 / 60);
    expect(dts).toHaveLength(90);
    await loop.advance(0.3333); // 19.998 -> 20
    expect(dts).toHaveLength(110);
    await loop.advance(0.01); // 0.6 -> 1
    await loop.advance(0);
    expect(dts).toHaveLength(111);
    expect(new Set(dts)).toEqual(new Set([STEP]));
    expect(STEP).toBe(1 / 60);
    expect(loop.steps).toBe(111);
  });

  it('waits for an in-flight reply before the next step', async () => {
    const order: string[] = [];
    let outstanding = false;
    let n = 0;
    const loop = new GameLoop({
      step: () => {
        order.push(`step${++n}`);
        if (n === 2) {
          outstanding = true;
          setTimeout(() => {
            order.push('reply');
            outstanding = false;
          }, 5);
        }
      },
      busy: () => outstanding,
      settle: () => new Promise<void>((r) => {
        const poll = setInterval(() => {
          if (!outstanding) {
            clearInterval(poll);
            r();
          }
        }, 1);
      }),
    });
    await loop.advance(4 / 60);
    expect(order).toEqual(['step1', 'step2', 'reply', 'step3', 'step4']);
  });

  it('keeps real-time frames from stepping while an advance is running', async () => {
    const f = fakeRaf();
    let loop!: GameLoop;
    let injected = false;
    loop = new GameLoop({
      raf: f.raf,
      caf: f.caf,
      step: () => {
        if (!injected && loop.steps === 2) {
          injected = true;
          f.frame(5_000); // a rAF callback lands in the middle of the advance
        }
      },
    });
    loop.start();
    f.frame(0);
    await loop.advance(10 / 60);
    expect(loop.steps).toBe(10);
  });
});

describe('GameLoop real time', () => {
  it('steps on a fixed 1/60 s accumulator', () => {
    const f = fakeRaf();
    const dts: number[] = [];
    const loop = new GameLoop({ raf: f.raf, caf: f.caf, step: (dt) => void dts.push(dt) });
    loop.start();
    f.frame(0);
    expect(dts).toHaveLength(0); // the first frame has no delta
    f.frame(1000 / 120); // half a step: none yet
    expect(dts).toHaveLength(0);
    f.frame(2 * (1000 / 120)); // one full step
    expect(dts).toHaveLength(1);
    f.frame(3 * (1000 / 60)); // two more full steps
    expect(dts).toHaveLength(3);
    expect(new Set(dts)).toEqual(new Set([STEP]));
  });

  it('a 500 ms frame runs at most 2 steps', () => {
    const f = fakeRaf();
    let steps = 0;
    const loop = new GameLoop({ raf: f.raf, caf: f.caf, step: () => void steps++ });
    loop.start();
    f.frame(0);
    f.frame(500);
    expect(steps).toBe(2);
    f.frame(505);
    expect(steps).toBe(2);
  });

  it('keeps the last 1,200 real rAF deltas in order', () => {
    const f = fakeRaf();
    const loop = new GameLoop({ raf: f.raf, caf: f.caf, step: () => {} });
    loop.start();
    let t = 100;
    f.frame(t);
    expect(loop.frameTimes()).toEqual([]);
    for (let k = 1; k <= 1500; k++) {
      t += k; // delta of frame k is k ms
      f.frame(t);
    }
    const times = loop.frameTimes();
    expect(FRAME_HISTORY).toBe(1200);
    expect(times).toHaveLength(1200);
    expect(times[0]).toBe(301);
    expect(times[1199]).toBe(1500);
    expect(times).toEqual(Array.from({ length: 1200 }, (_, i) => 301 + i));
  });

  it('stop() cancels the next frame', () => {
    const f = fakeRaf();
    const loop = new GameLoop({ raf: f.raf, caf: f.caf, step: () => {} });
    loop.start();
    f.frame(0);
    loop.stop();
    f.frame(16); // the already scheduled callback fires once more but does not reschedule
    expect(f.pending()).toBe(0);
  });
});

// ---- Game wiring ---------------------------------------------------------------------------------------------------

/** Zone box whose grid dims equal the threeTowers fixture (100 x 65 x 14 voxels at 0.5 m). */
const FIXTURE_ZONE: typeof ZONE = { voxel: 0.5, min: [0, 0, 0], max: [50, 32.5, 7] };
const land: GroundData = {
  land: [{ outer: [[-100, -100], [200, -100], [200, 100], [-100, 100]], holes: [] }],
  water: [], parks: [], construction: [], roads: [],
};

/** In-process worker. Auto mode answers on a timer tick; manual mode answers when step() is called. */
class FakeWorker implements SimWorkerLike {
  onmessage: ((e: { data: FromSim }) => void) | null = null;
  readonly core: SimCore;
  readonly inbox: ToSim[] = [];
  readonly seen: ToSim[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly auto: boolean) {
    this.core = createSimCore({ build: threeTowers, post: (msg) => this.onmessage?.({ data: msg }) });
  }

  postMessage(msg: ToSim): void {
    this.inbox.push(msg);
    this.seen.push(msg);
    if (this.auto && this.timer === undefined) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        while (this.step());
      }, 0);
    }
  }

  step(): boolean {
    const msg = this.inbox.shift();
    if (!msg) return false;
    this.core.handle(msg);
    return true;
  }

  carves() {
    return this.seen.filter((m): m is Extract<ToSim, { t: 'carve' }> => m.t === 'carve');
  }
}

type Played = { name: string; p?: Vec3; gain?: number };

interface Rig {
  game: Game;
  worker: FakeWorker;
  client: SimClient;
  debris: Debris;
  hud: HudLike & { tally: DamageTally; charges: number };
  played: Played[];
  log: string[];
  meshBatches: ChunkUpdate[][];
  staticBatches: number[][];
  counters: { stopAll: number; particlesCleared: number; staticClears: number; carveFx: number; explosionFx: number; glassFx: number };
  listener: { pos: Vec3 };
  spawned: Island[];
  initialHash: number;
}

let rapierWorld: RAPIER.World | undefined;
let disposables: (() => void)[] = [];

beforeAll(async () => {
  await RAPIER.init();
});
afterEach(() => {
  for (const d of disposables.splice(0)) d();
  rapierWorld?.free();
  rapierWorld = undefined;
});

async function makeRig(auto = true): Promise<Rig> {
  const worker = new FakeWorker(auto);
  const client = new SimClient(worker, { zone: FIXTURE_ZONE });
  const world = (rapierWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 }));
  const material = new MeshBasicMaterial({ vertexColors: true });
  disposables.push(() => material.dispose());
  const debris = new Debris(RAPIER, world, new Scene(), material);
  const realStatics = new StaticColliders(RAPIER, world, land);

  const log: string[] = [];
  const played: Played[] = [];
  const meshBatches: ChunkUpdate[][] = [];
  const staticBatches: number[][] = [];
  const counters = { stopAll: 0, particlesCleared: 0, staticClears: 0, carveFx: 0, explosionFx: 0, glassFx: 0 };
  const listener = { pos: [0, 0, 0] as Vec3 };
  const tally = new DamageTally();
  const hud = {
    tally,
    charges: 0,
    addDamage: (by: Record<number, number>) => tally.add(by),
    reset() { tally.reset(); this.charges = 0; },
    setCharges(n: number) { this.charges = n; },
    get destroyed() { return tally.voxels; },
    get bill() { return tally.bill; },
  };
  const audio: AudioLike = {
    play: (name, p, gain) => void played.push({ name, p, gain }),
    stopAll: () => void counters.stopAll++,
  };
  const particles: ParticlesLike = {
    explosion: () => void counters.explosionFx++,
    carve: () => void counters.carveFx++,
    glass: () => void counters.glassFx++,
    handleEvent: () => {},
    clear: () => void counters.particlesCleared++,
  };

  const game = new Game({
    client,
    meshes: { apply: (u) => { log.push('mesh'); meshBatches.push(u); }, drawCalls: () => 3 },
    statics: {
      applyChunks: (g: SparseGrid, keys: number[]) => { log.push('static'); staticBatches.push([...keys]); realStatics.applyChunks(g, keys); },
      clear: () => { counters.staticClears++; realStatics.clear(); },
    },
    debris,
    particles,
    audio,
    hud,
    listener: () => listener.pos,
    tools: {},
  });
  disposables.push(() => { debris.clear(); realStatics.clear(); });

  const spawned: Island[] = [];
  const realSpawn = debris.spawn.bind(debris);
  debris.spawn = (island, tag) => {
    spawned.push(island);
    realSpawn(island, tag);
  };

  const init = client.init();
  if (!auto) worker.step();
  await init;
  await game.loadColliders();
  const initialHash = hashGrid(client.mirror);
  log.length = 0;
  meshBatches.length = 0;
  staticBatches.length = 0;
  return { game, worker, client, debris, hud, played, log, meshBatches, staticBatches, counters, listener, spawned, initialHash };
}

const sphere = (x: number, y: number, z: number, r: number): CarveShape => ({ kind: 'sphere', c: [x, y, z], r });
/** A sphere that removes the whole straight leg of the first fixture tower at y = 3 m. */
const LEG_CUT: CarveShape = sphere(2.5, 3, 3, 4);

describe('Game wiring', () => {
  it('an unchanged remesh neighbour wakes nothing', async () => {
    const rig = await makeRig(false);
    const min: Vec3 = [25, 2.01, 6];
    rig.debris.spawn({ min, size: [2, 2, 2], voxelSize: 0.5, data: new Uint8Array(8).fill(M.Concrete), mass: 19.2, com: [25.5, 2.51, 6.5] });
    for (let i = 0; i < 240; i++) rig.game.step(STEP);
    expect(rig.game.readStats()).toMatchObject({ bodies: 1, awake: 0 });
    const key = rig.client.mirror.key(1, 0, 0);
    const reply: FromSim = {
      t: 'carved', gen: rig.client.gen, id: 1, islands: [],
      chunks: [{ key, data: rig.client.mirror.getChunk(1, 0, 0)!.slice() }],
      result: { removed: 0, byMaterial: {}, region: { min: [0, 0, 0], max: [-1, -1, -1] }, removedBounds: null },
    };
    const carved = rig.game.sim.carve([sphere(100, 20, 3, 1)], 'charge');
    rig.worker.onmessage?.({ data: reply });
    await carved;
    expect(rig.staticBatches).toContainEqual([key]);
    expect(rig.game.readStats()).toMatchObject({ bodies: 1, awake: 0 });

    // A later cut within the 1 m margin wakes it without waiting for the loop.
    rig.game.handleReply({ ...reply, result: {
      ...reply.result, removedBounds: { min: [23.5, 2, 6], max: [24.25, 2.5, 6.5] },
    } }, [], 'charge');
    expect(rig.game.readStats()).toMatchObject({ bodies: 1, awake: 1 });
  });

  it('sends sim chunk updates to ChunkMeshes and StaticColliders with the same keys in the same turn', async () => {
    const rig = await makeRig();
    const hit = rig.game.tools.fireRocket([-5, 3.2, 3.2], [1, 0, 0]);
    expect(hit?.backdrop).toBe(false);
    await rig.game.settled();
    expect(rig.meshBatches.length).toBeGreaterThan(0);
    expect(rig.staticBatches).toHaveLength(rig.meshBatches.length);
    for (let i = 0; i < rig.meshBatches.length; i++) {
      expect([...rig.staticBatches[i]].sort()).toEqual(rig.meshBatches[i].map((u) => u.key).sort());
    }
    expect(rig.log).toEqual(rig.meshBatches.flatMap(() => ['mesh', 'static']));
  });

  it('counts a carve plus its spawned islands exactly once and turns islands into bodies', async () => {
    const rig = await makeRig();
    const reply = await rig.game.sim.carve([LEG_CUT], 'charge');
    if (!reply || typeof reply !== 'object' || !('result' in reply)) throw new Error('expected a carved reply');
    const carved = (reply as { result: { removed: number }; islands: Island[] });
    expect(carved.islands.length).toBeGreaterThan(0);
    const islandVoxels = carved.islands.reduce((n, i) => n + i.data.reduce((c, m) => c + (m ? 1 : 0), 0), 0);
    expect(rig.spawned).toHaveLength(carved.islands.length);
    expect(rig.debris.count()).toBeGreaterThan(0);
    expect(rig.hud.destroyed).toBe(carved.result.removed + islandVoxels);
    expect(rig.hud.bill).toBeGreaterThan(0);
    // dust from an island that later crumbles does not add to the count again
    const before = rig.hud.destroyed;
    for (let i = 0; i < 30; i++) rig.game.step(STEP);
    expect(rig.hud.destroyed).toBe(before);
  });

  it('sends all impact carves of one frame as ONE batch with cause "impact" and queues the rest in order', async () => {
    const rig = await makeRig();
    const a = [sphere(30, 20, 3, 1), sphere(31, 20, 3, 1), sphere(32, 20, 3, 1)];
    const b = [sphere(40, 20, 3, 1)];
    const c = [sphere(41, 20, 3, 1), sphere(42, 20, 3, 1)];
    const queue = [a, b, c];
    rig.debris.step = () => queue.shift() ?? [];
    rig.game.step(STEP);
    expect(rig.worker.carves()).toHaveLength(1);
    expect(rig.worker.carves()[0].cause).toBe('impact');
    expect(rig.worker.carves()[0].shapes).toEqual(a);
    rig.game.step(STEP); // the first batch is still in flight: nothing is dropped, nothing is sent yet
    rig.game.step(STEP);
    expect(rig.worker.carves()).toHaveLength(1);
    await rig.game.settled();
    const sent = rig.worker.carves();
    expect(sent).toHaveLength(2);
    expect(sent[1].cause).toBe('impact');
    expect(sent[1].shapes).toEqual([...b, ...c]);
    expect(rig.client.pending()).toBe(0);
  });

  it('routes an explosion to particles and to explosion_near or explosion_far by distance', async () => {
    const rig = await makeRig();
    rig.game.tools.fireRocket([-5, 3.2, 3.2], [1, 0, 0]);
    await rig.game.settled();
    expect(rig.counters.explosionFx).toBe(1);
    expect(rig.played.map((p) => p.name)).toContain('explosion_near');
    rig.played.length = 0;
    rig.listener.pos = [2_000, 50, 0];
    rig.game.tools.fireRocket([-5, 4.2, 3.2], [1, 0, 0]);
    await rig.game.settled();
    expect(rig.played.map((p) => p.name)).toContain('explosion_far');
    expect(rig.played.map((p) => p.name)).not.toContain('explosion_near');
  });

  it('plays charge_detonate once per detonation, however many charges fire', async () => {
    const rig = await makeRig();
    for (let i = 0; i < 4; i++) rig.game.tools.placeCharge([1 + i * 0.1, 3, 2.9], [0, 0, -1]);
    rig.game.step(STEP);
    expect(rig.hud.charges).toBe(4);
    void rig.game.tools.detonate();
    await rig.game.settled();
    expect(rig.played.filter((p) => p.name === 'charge_detonate')).toHaveLength(1);
    rig.game.step(STEP);
    expect(rig.hud.charges).toBe(0);
  });

  it('picks crumble_small or crumble_large by removed count and glass_shatter when glass was removed', () => {
    const run = async () => {
      const rig = await makeRig();
      const reply = (removed: number, byMaterial: Record<number, number>) => ({
        t: 'carved' as const, gen: rig.client.gen, id: 1, chunks: [], islands: [],
        result: { removed, byMaterial, region: { min: [0, 0, 0] as Vec3, max: [1, 1, 1] as Vec3 } },
      });
      const shapes = [sphere(10, 10, 3, 1)];
      rig.game.handleReply(reply(5, { [M.Concrete]: 5 }), shapes, 'rocket');
      rig.game.handleReply(reply(SOUND.crumbleLargeVoxels + 1, { [M.Concrete]: SOUND.crumbleLargeVoxels + 1 }), shapes, 'rocket');
      const names = rig.played.map((p) => p.name);
      expect(names).toContain('crumble_small');
      expect(names).toContain('crumble_large');
      expect(names).not.toContain('glass_shatter');
      rig.game.handleReply(reply(20, { [M.Glass]: 20 }), shapes, 'rocket');
      expect(rig.played.map((p) => p.name)).toContain('glass_shatter');
      expect(rig.counters.glassFx).toBeGreaterThan(0);
    };
    return run();
  });

  it('plays steel_groan on big islands and collapse_rumble when an island is very heavy', async () => {
    const rig = await makeRig();
    rig.debris.spawn = () => {}; // sounds and counting only, no body
    const island = (n: number, material = M.Concrete): Island => {
      const data = new Uint8Array(n * n * n).fill(material);
      return { min: [0, 10, 0], size: [n, n, n], data, voxelSize: 0.5, mass: data.length * MATERIALS[material].density, com: [1, 12, 1] };
    };
    rig.game.spawnIslands([island(4)]);
    expect(rig.played).toHaveLength(0);
    rig.game.spawnIslands([island(Math.ceil(Math.cbrt(SOUND.groanMass / 2.4)) + 1)]);
    expect(rig.played.map((p) => p.name)).toEqual(['steel_groan']);
    rig.played.length = 0;
    rig.game.spawnIslands([island(Math.ceil(Math.cbrt(SOUND.rumbleMass / 2.4)) + 1)]);
    expect(rig.played.map((p) => p.name)).toContain('collapse_rumble');
  });

  it('turns debris events into particles and splash_small / splash_large sounds', async () => {
    const rig = await makeRig();
    // Debris has one listener list; the game registered its own at construction. Drive it through the real emitter.
    const emit = (kind: 'impact' | 'splash' | 'shatter', energy: number) =>
      (rig.debris as unknown as { emit(e: unknown[]): void }).emit([{ kind, p: [5, 0, 5], energy }]);
    emit('splash', 10);
    emit('splash', SOUND.splashLargeEnergy * 2);
    rig.game.step(STEP * 20); // throttles use sim time; move it on
    emit('shatter', 50);
    expect(rig.played.map((p) => p.name)).toEqual(['splash_small', 'splash_large', 'glass_shatter']);
  });

  it('reset() resolves only after reset-done, clears bodies/particles/voices/charges/damage and rebuilds colliders', async () => {
    const rig = await makeRig(false);
    // a collapse in progress: bodies exist, a charge is placed, damage is counted
    const first = rig.game.sim.carve([LEG_CUT], 'charge');
    rig.worker.step();
    await first;
    expect(rig.debris.count()).toBeGreaterThan(0);
    expect(rig.hud.destroyed).toBeGreaterThan(0);
    rig.game.tools.placeCharge([1, 3, 2.9], [0, 0, -1]);
    rig.staticBatches.length = 0;
    rig.counters.staticClears = 0;
    const mirrorKeys = () => rig.client.mirror.chunkKeys().sort();
    expect(rig.client.hash()).not.toBe(rig.initialHash);

    // another carve is in flight when R is pressed
    const late = rig.game.sim.carve([sphere(10, 3, 3, 3)], 'charge');
    let done = false;
    const reset = rig.game.reset().then(() => void (done = true));
    await tick();
    expect(done).toBe(false); // waiting for the worker's reset-done
    expect(rig.debris.count()).toBe(0); // cleared at once, not after the reply
    expect(rig.game.tools.charges()).toHaveLength(0);
    expect(rig.counters.stopAll).toBeGreaterThan(0);
    expect(rig.counters.particlesCleared).toBeGreaterThan(0);
    expect(rig.hud.destroyed).toBe(0);

    // the worker still processes the old carve first; its reply carries the old generation and must not revive anything
    expect(rig.worker.step()).toBe(true);
    await tick();
    expect(done).toBe(false);
    expect(rig.debris.count()).toBe(0);
    expect(rig.worker.step()).toBe(true); // reset-done
    await reset;
    expect(done).toBe(true);
    expect(await late).toEqual({ stale: true });
    expect(rig.debris.count()).toBe(0);
    expect(rig.hud.destroyed).toBe(0);
    expect(rig.client.hash()).toBe(rig.initialHash);
    expect(rig.counters.staticClears).toBeGreaterThan(0);
    expect(rig.staticBatches.flat().sort()).toEqual(mirrorKeys());
    // ... and nothing comes back later
    await tick();
    await tick();
    expect(rig.debris.count()).toBe(0);
    expect(rig.hud.destroyed).toBe(0);
  });

  it('advance steps the game N times and applies each worker reply before the next step', async () => {
    const rig = await makeRig();
    const loop = new GameLoop({ step: (dt) => rig.game.step(dt), busy: () => rig.game.busy(), settle: () => rig.game.settled() });
    const hash = rig.client.hash();
    rig.game.tools.fireRocket([-5, 3.2, 3.2], [1, 0, 0]);
    await loop.advance(30 / 60);
    expect(loop.steps).toBe(30);
    expect(rig.hud.destroyed).toBeGreaterThan(0);
    expect(rig.client.hash()).not.toBe(hash);
    expect(rig.client.pending()).toBe(0);
  });
});

// ---- hook composition ----------------------------------------------------------------------------------------------

describe('window.__marina composition', () => {
  it('readiness resolves once, stamping readyAt at that moment', async () => {
    let clock = 100;
    const r = createReadiness(() => clock);
    let resolved = false;
    void r.ready.then(() => void (resolved = true));
    await tick();
    expect(resolved).toBe(false);
    clock = 4321;
    r.resolve();
    clock = 9999;
    r.resolve();
    await r.ready;
    expect(r.readyAt).toBe(4321);
  });

  it('exposes ready/readyAt before the game exists and has no "not wired" method once wired', async () => {
    let clock = 0;
    const readiness = createReadiness(() => clock);
    const { hook, wire } = createGameHook(readiness);
    expect(() => hook.stats()).toThrow(/not wired/);
    expect(hook.ready).toBe(readiness.ready);

    const rig = await makeRig();
    const loop = new GameLoop({ step: (dt) => rig.game.step(dt), busy: () => rig.game.busy(), settle: () => rig.game.settled() });
    wire(rig.game, loop);
    clock = 1234;
    readiness.resolve();
    await hook.ready;
    expect(hook.readyAt).toBe(1234);

    const names: (keyof MarinaTestHook)[] = [
      'placeCharge', 'detonate', 'fireRocket', 'advance', 'legRing', 'trackedTop', 'towerVoxels', 'deckVoxelsAbove',
      'gridHash', 'lastHit', 'stats', 'frameTimes', 'reset',
    ];
    const args: Record<string, unknown[]> = {
      placeCharge: [[1, 3, 2.9], [0, 0, -1]],
      fireRocket: [[-5, 3.2, 3.2], [1, 0, 0]],
      advance: [0.05],
      legRing: ['T1', 'west', 8],
      trackedTop: ['T1'], towerVoxels: ['T1'], deckVoxelsAbove: ['T1'],
    };
    for (const name of names) {
      let err: unknown;
      try {
        await (hook[name] as (...a: unknown[]) => unknown)(...(args[name] ?? []));
      } catch (e) {
        err = e;
      }
      expect(String(err), `hook.${name}`).not.toMatch(/not wired/);
    }

    expect(hook.gridHash()).toBe(hashGrid(rig.client.mirror));
    expect(hook.frameTimes()).toEqual([]);
    const s = hook.stats();
    expect(s.zoneDrawCalls).toBe(3);
    expect(Number.isFinite(s.voxels) && s.voxels > 0).toBe(true);
    expect(s.bodies).toBe(0);
    expect(s.backdropTiles).toEqual({ loaded: 0, expected: 0 });
  });

  it('hook.advance(1) is exactly 60 steps and hook.reset() restores the grid hash', async () => {
    const readiness = createReadiness();
    const { hook, wire } = createGameHook(readiness);
    const rig = await makeRig();
    const loop = new GameLoop({ step: (dt) => rig.game.step(dt), busy: () => rig.game.busy(), settle: () => rig.game.settled() });
    wire(rig.game, loop);
    const before = hook.gridHash();
    hook.fireRocket([-5, 3.2, 3.2], [1, 0, 0]);
    await hook.advance(1);
    expect(loop.steps).toBe(60);
    expect(hook.gridHash()).not.toBe(before);
    expect(hook.stats().destroyed).toBeGreaterThan(0);
    expect(hook.stats().explosions).toBe(1);
    expect(hook.lastHit()?.backdrop).toBe(false);
    await hook.reset();
    expect(hook.gridHash()).toBe(before);
    expect(hook.stats().bodies).toBe(0);
    await hook.advance(2);
    expect(hook.gridHash()).toBe(before);
    expect(hook.stats().bodies).toBe(0);
  });
});

describe('hook: useTool, tool, voxelAt', () => {
  const wired = async () => {
    const readiness = createReadiness();
    const { hook, wire } = createGameHook(readiness);
    const rig = await makeRig();
    const loop = new GameLoop({ step: (dt) => rig.game.step(dt), busy: () => rig.game.busy(), settle: () => rig.game.settled() });
    let held: ToolId = 'cannon';
    wire(rig.game, loop, () => held);
    return { hook, rig, hold: (t: ToolId) => { held = t; } };
  };

  it('tool() reads the player\'s selection live, and is "not wired" when wire() is not given one', async () => {
    const { hook, hold } = await wired();
    expect(hook.tool()).toBe('cannon');
    hold('meteor');
    expect(hook.tool()).toBe('meteor');
    const bare = createGameHook(createReadiness());
    const rig = await makeRig();
    bare.wire(rig.game, new GameLoop({ step: () => {} }));
    expect(() => bare.hook.tool()).toThrow(/not wired: tool/);
  });

  it('voxelAt returns the mirror\'s material id, 0 for air and outside, and follows a carve', async () => {
    const { hook, rig } = await wired();
    const inWall: Vec3 = [3, 3.2, 3.2];
    const m = hook.voxelAt(inWall);
    expect(m).toBe(rig.client.mirror.get(...rig.client.mirror.toVoxel(inWall)));
    expect(m).toBeGreaterThan(0);
    expect(hook.voxelAt([-500, 3, 3])).toBe(0);
    hook.fireRocket([-5, 3.2, 3.2], [1, 0, 0]);
    await hook.advance(0.2);
    expect(hook.voxelAt([2, 3.2, 3.2])).toBe(0);
  });

  it('useTool goes through Game.use: each new tool carves, with no rocket sound, and the rocket still has its sound', async () => {
    for (const tool of ['cannon', 'satchel', 'airstrike', 'meteor'] as const) {
      const { hook, rig } = await wired();
      const before = hook.stats().destroyed;
      hook.useTool(tool, [-5, 3.2, 3.2], [1, 0, 0]);
      await hook.advance(5);
      expect(hook.stats().destroyed, tool).toBeGreaterThan(before);
      expect(rig.played.map((p) => p.name), tool).not.toContain('rocket_launch');
      disposables.splice(0).forEach((d) => d()); // each tool gets a fresh rig
      rapierWorld?.free();
      rapierWorld = undefined;
    }
    const { hook, rig } = await wired();
    hook.useTool('rocket', [-5, 3.2, 3.2], [1, 0, 0]);
    expect(rig.played.map((p) => p.name)).toContain('rocket_launch');
  });

  it('reset() through the hook clears a pending air strike', async () => {
    const { hook, rig } = await wired();
    hook.useTool('airstrike', [-5, 3.2, 3.2], [1, 0, 0]);
    await hook.advance(0.5);
    await hook.reset();
    const hash = hook.gridHash();
    await hook.advance(5);
    expect(hook.gridHash()).toBe(hash);
    expect(rig.worker.carves()).toHaveLength(0);
  });
});

// ---- backdrop landmark collision boxes -----------------------------------------------------------------------------

describe('landmarkBoxes', () => {
  it('covers a landmark with boxes a rocket can hit, and not the empty ground around it', async () => {
    const boxes = await landmarkBoxes([merlion], { yieldBetween: async () => {} });
    expect(boxes.length).toBeGreaterThan(0);
    const [x, z] = project(merlion.placement.lat, merlion.placement.lon);
    const index = new BackdropIndex([], { boxes });
    const near = index.raycast([x - 60, 8, z], [1, 0, 0], 120);
    expect(near).not.toBeNull();
    expect(Math.hypot(near!.point[0] - x, near!.point[2] - z)).toBeLessThan(25);
    expect(index.raycast([x - 60, 120, z], [1, 0, 0], 120)).toBeNull(); // far above the statue
  });
});
