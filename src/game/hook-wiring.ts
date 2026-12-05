import { LANDMARK_Y } from '../config';
import type { Audio, SfxName } from '../audio/audio';
import type { Mesh } from 'three';
import { project } from '../geo/project';
import { IR2 } from '../landmarks/ir2';
import { Tools, toolsHookPart, type ExplosionEvent, type ToolEvent, type ToolSim, type ToolsOptions } from './tools';
import type { Particles } from '../fx/particles';
import { debrisHookPart, type Debris } from '../sim/debris';
import type { CarvedReply, SimClient, Stale } from '../sim/client';
import type { StaticColliders } from '../sim/static-colliders';
import type { Hud } from '../ui/hud';
import type { BackdropItemId, CameraPose, CarveShape, ChunkUpdate, Island, Landmark, MarinaTestHook, SoundEntry, ToolId, Vec3 } from '../types';
import { CHUNK, SparseGrid } from '../voxel/grid';
import { MATERIALS } from '../voxel/materials';
import { VoxelWriter } from '../voxel/writer';
import { pointInRing, rectOf, type Rect } from '../world/ground';
import type { Activator } from './activation';
import { createHook } from './hook';
import type { GameLoop } from './loop';
import type { Aabb } from './raycast';
import { BELT } from './belt';

/** Sound and effect thresholds. Masses are the Island/material density sums (about 2.4 per concrete voxel). */
export const SOUND = {
  /** Carves that remove at least this many voxels play crumble_large, smaller ones crumble_small. */
  crumbleLargeVoxels: 200,
  /** An island at least this heavy groans (about 2,000 voxels = 250 m3 of concrete). */
  groanMass: 5_000,
  /** An island at least this heavy also rumbles (about 20,000 voxels = 2,500 m3). */
  rumbleMass: 50_000,
  /** Splash energy (0.5 m v^2, mass in density units) from which splash_large plays. */
  splashLargeEnergy: 50_000,
  /** Rocket impacts farther than this from the listener play explosion_far. */
  farDistance: 150,
  /** The same sound is not started twice within this much simulated time. */
  minGapSeconds: 0.12,
} as const;

/** Main-thread time one collider-building slice may use before it gives the thread back. */
const COLLIDER_SLICE_MS = 8;
/** An island that takes this long to spawn is reported with console.info. */
const SLOW_SPAWN_MS = 50;

export type ParticlesLike = Pick<Particles, 'explosion' | 'carve' | 'glass' | 'handleEvent' | 'clear'>;
export type AudioLike = Pick<Audio, 'play' | 'stopAll'>;
export type HudLike = Pick<Hud, 'addDamage' | 'reset' | 'setCharges' | 'destroyed' | 'bill'>;
export type SimClientLike = Pick<SimClient, 'mirror' | 'gen' | 'carve' | 'reset' | 'pending' | 'onChunks' | 'hash'>;
type DebrisEvent = Parameters<Debris['onEvent']>[0] extends (e: infer E) => void ? E : never;

export interface GameDeps {
  client: SimClientLike;
  activator?: Activator;
  meshes: { apply(updates: ChunkUpdate[]): void; drawCalls(): number };
  statics: Pick<StaticColliders, 'applyChunks' | 'clear'>;
  debris: Debris;
  particles: ParticlesLike;
  audio: AudioLike;
  hud: HudLike;
  /** Where the player's ears are (the camera), metres. */
  listener(): Vec3;
  /**
   * Tool options read lazily, so `get backdrop()` can supply the index once it is finished.
   */
  tools: Omit<ToolsOptions, 'sim' | 'activator' | 'track' | 'onExplosion' | 'onToolEvent' | 'onError'>;
  backdropTiles?(): { loaded: number; expected: number };
  /** Whether ambient occlusion is on (`stats().ao`); false when the render has no AO. */
  ao?(): boolean;
}

type CarveCause = Parameters<SimClientLike['carve']>[1];

function byMaterial(data: Uint8Array): Record<number, number> {
  const out: Record<number, number> = {};
  for (let i = 0; i < data.length; i++) {
    const m = data[i];
    if (m) out[m] = (out[m] ?? 0) + 1;
  }
  return out;
}

function centroid(shapes: CarveShape[]): Vec3 {
  const sum: Vec3 = [0, 0, 0];
  for (const s of shapes) for (let i = 0; i < 3; i++) sum[i] += s.c[i];
  return shapes.length ? [sum[0] / shapes.length, sum[1] / shapes.length, sum[2] / shapes.length] : sum;
}

/** `<ToolEvent kind>:<tool>` to its sound. Marks and the other pairs are silent. */
const TOOL_EVENT_SFX: Partial<Record<string, SfxName>> = {
  'throw:satchel': 'satchel_throw',
  'release:airstrike': 'airstrike_whistle',
  'release:meteor': 'meteor_incoming',
  'fire:cannon': 'cannon_fire',
};

const yieldThread = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/**
 * Everything that connects the finished modules: sim client replies to meshes, static colliders, debris, HUD, particles
 * and audio, and the carve requests of tools and debris impacts back to the sim client. Holds no DOM and no renderer,
 * so it runs under Vitest with fakes for the presentation parts.
 */
export class Game {
  readonly tools: Tools;
  readonly debris: Debris;
  readonly client: SimClientLike;
  /** What the tools carve through: submits to the sim client and applies the reply (meshes follow via onChunks). */
  readonly sim: ToolSim;
  readonly metrics = { worstSpawnMs: 0, worstStepMs: 0, worstChunksMs: 0, islands: 0 };
  /** Simulated seconds stepped so far. */
  simTime = 0;

  private readonly deps: GameDeps;
  private readonly inflight = new Set<Promise<unknown>>();
  private impactBuffer: CarveShape[] = [];
  private impactBusy = false;
  private bulk = true; // until loadColliders() has finished the first time, chunk updates only collect keys
  private readonly pending = new Set<number>();
  private resetting: Promise<void> | undefined;
  private version = 0;
  private counted = { version: -1, voxels: 0 };
  private readonly lastSfx = new Map<SfxName, number>();
  private shownCharges = -1;

  constructor(deps: GameDeps) {
    this.deps = deps;
    this.client = deps.client;
    this.debris = deps.debris;
    this.sim = {
      mirror: deps.client.mirror,
      carve: (shapes, cause) => this.submit(shapes, cause),
    };
    // prototype chain, not a spread: a getter in deps.tools must stay lazy
    const opts = Object.create(deps.tools) as ToolsOptions;
    opts.sim = this.sim;
    opts.activator = deps.activator;
    opts.track = (p) => this.track(p);
    opts.onExplosion = (e) => this.onExplosion(e);
    opts.onToolEvent = (e) => this.onToolEvent(e);
    opts.onError = (err) => console.error('[marina] carve request failed', err);
    this.tools = new Tools(opts);

    deps.client.onChunks((updates) => this.onChunks(updates));
    deps.debris.onEvent((e) => this.onDebrisEvent(e));
  }

  // ---- stepping ----------------------------------------------------------------------------------------------------

  /** One fixed simulation step: rockets, debris physics, and the impact carves that physics produced. */
  step(dt: number): void {
    this.simTime += dt;
    this.tools.update(dt);
    const t0 = performance.now();
    const shapes = this.debris.step(dt);
    this.metrics.worstStepMs = Math.max(this.metrics.worstStepMs, performance.now() - t0);
    this.deps.activator?.forBoxes(this.debris.movingBounds());
    if (shapes.length) this.impactBuffer.push(...shapes);
    this.flushImpacts();
    const charges = this.tools.charges().length;
    if (charges !== this.shownCharges) {
      this.shownCharges = charges;
      this.deps.hud.setCharges(charges);
    }
  }

  /** True while a first hit, activation, or carve is outstanding. */
  busy(): boolean {
    return this.inflight.size > 0 || (this.deps.activator?.busy() ?? false);
  }

  /** Waits for outstanding operations, including ones started while waiting. */
  async settled(): Promise<void> {
    while (this.busy()) await Promise.allSettled([...this.inflight, this.deps.activator?.settled()]);
  }

  /**
   * Player left click (and the hook's `useTool`): rocket launch, a charge on the surface under the crosshair, or one of
   * the belt's other tools. The new tools' launch sounds come from their `ToolEvent`s, their blasts through `onExplosion`.
   */
  use(tool: ToolId, origin: Vec3, dir: Vec3): void {
    if (tool === 'rocket') {
      this.tools.use('rocket', origin, dir);
      this.sfx('rocket_launch', origin);
    } else if (tool === 'charge') {
      const placed = this.tools.use('charge', origin, dir);
      const sound = (accepted: boolean) => {
        if (accepted) this.sfx('charge_place', this.tools.charges().at(-1)?.p);
      };
      if (typeof placed === 'boolean') sound(placed);
      else void placed.then(sound);
    } else {
      this.tools.use(tool, origin, dir);
    }
  }

  /** G: fire every placed charge as one batch, then every live satchel. */
  detonate(): void {
    void this.tools.detonate();
  }

  // ---- carve replies -----------------------------------------------------------------------------------------------

  private track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p);
    const done = () => void this.inflight.delete(p);
    p.then(done, done);
    return p;
  }

  private submit(shapes: CarveShape[], cause: CarveCause): Promise<CarvedReply | Stale> {
    const gen = this.client.gen;
    this.deps.activator?.forShapes(shapes);
    return this.track(
      this.client.carve(shapes, cause).then((r) => {
        if (!('stale' in r) && gen === this.client.gen && r.gen === this.client.gen) this.handleReply(r, shapes, cause);
        return r;
      }),
    );
  }

  /** Impact carves of one or more frames go out as one batch; while one is in flight the next frames' carves collect. */
  private flushImpacts(): void {
    if (this.impactBusy || this.impactBuffer.length === 0) return;
    const batch = this.impactBuffer;
    this.impactBuffer = [];
    this.impactBusy = true;
    this.track(
      this.submit(batch, 'impact')
        .catch((err) => console.error('[marina] impact carve failed', err))
        .finally(() => {
          this.impactBusy = false;
          this.flushImpacts();
        }),
    );
  }

  /** A fresh (current generation) carved reply: damage, effects, sounds, and the islands it released. */
  handleReply(reply: CarvedReply, shapes: CarveShape[], cause: CarveCause): void {
    const { result } = reply;
    if (result.removedBounds) {
      const { min, max } = result.removedBounds;
      this.debris.wakeInBox([min[0] - 1, min[1] - 1, min[2] - 1], [max[0] + 1, max[1] + 1, max[2] + 1]);
    }
    this.deps.hud.addDamage(result.byMaterial);
    const at = centroid(shapes);
    if (cause === 'impact') {
      for (const s of shapes) this.deps.particles.carve(s.c, s.kind === 'sphere' ? s.r : s.width / 2);
    }
    if (result.removed > 0) {
      this.sfx(result.removed >= SOUND.crumbleLargeVoxels ? 'crumble_large' : 'crumble_small', at);
    }
    let glass = 0;
    for (const [id, n] of Object.entries(result.byMaterial)) if (MATERIALS[Number(id)]?.shatters) glass += n;
    if (glass > 0) {
      this.deps.particles.glass(at, Math.min(1, glass / 400));
      this.sfx('glass_shatter', at);
    }
    this.spawnIslands(reply.islands);
  }

  /** Islands the worker cut out of the grid become bodies. Their voxels count as destroyed here, once. */
  spawnIslands(islands: Island[]): void {
    let heaviest: Island | undefined;
    for (const island of islands) {
      this.deps.hud.addDamage(byMaterial(island.data));
      const t0 = performance.now();
      this.debris.spawn(island); // Debris tags the body with the tower it came from (>150 m inside a footprint)
      const ms = performance.now() - t0;
      this.metrics.islands++;
      this.metrics.worstSpawnMs = Math.max(this.metrics.worstSpawnMs, ms);
      if (ms >= SLOW_SPAWN_MS) {
        console.info(`[marina] spawning an island of ${island.data.reduce((n, m) => n + (m ? 1 : 0), 0)} voxels took ${ms.toFixed(0)} ms`);
      }
      if (!heaviest || island.mass > heaviest.mass) heaviest = island;
    }
    if (heaviest && heaviest.mass >= SOUND.groanMass) this.sfx('steel_groan', heaviest.com);
    if (heaviest && heaviest.mass >= SOUND.rumbleMass) this.sfx('collapse_rumble', heaviest.com);
  }

  // ---- events ------------------------------------------------------------------------------------------------------

  private onToolEvent(e: ToolEvent): void {
    const name = TOOL_EVENT_SFX[`${e.kind}:${e.tool}`];
    if (name) this.sfx(name, e.p);
  }

  private onExplosion(e: ExplosionEvent): void {
    this.debris.wakeNear?.(e.p, 2 * e.radius);
    this.deps.particles.explosion(e.p, e.radius);
    if (e.kind === 'charge') {
      this.sfx('charge_detonate', e.p);
      return;
    }
    if (e.kind === 'meteor') this.sfx('meteor_impact', e.p);
    const l = this.deps.listener();
    const dist = Math.hypot(e.p[0] - l[0], e.p[1] - l[1], e.p[2] - l[2]);
    this.sfx(dist > SOUND.farDistance ? 'explosion_far' : 'explosion_near', e.p);
  }

  private onDebrisEvent(e: DebrisEvent): void {
    this.deps.particles.handleEvent(e);
    if (e.kind === 'shatter') this.sfx('glass_shatter', e.p);
    else if (e.kind === 'splash') this.sfx(e.energy >= SOUND.splashLargeEnergy ? 'splash_large' : 'splash_small', e.p);
  }

  private sfx(name: SfxName, p?: Vec3, gain?: number): void {
    const last = this.lastSfx.get(name);
    if (last !== undefined && this.simTime - last < SOUND.minGapSeconds) return;
    this.lastSfx.set(name, this.simTime);
    this.deps.audio.play(name, p, gain);
  }

  // ---- chunks and colliders ----------------------------------------------------------------------------------------

  private onChunks(updates: ChunkUpdate[]): void {
    const t0 = performance.now();
    this.version++;
    this.deps.meshes.apply(updates);
    const keys = updates.map((u) => u.key);
    if (this.bulk) for (const k of keys) this.pending.add(k);
    else this.deps.statics.applyChunks(this.deps.client.mirror, keys);
    const ms = performance.now() - t0;
    if (!this.bulk) this.metrics.worstChunksMs = Math.max(this.metrics.worstChunksMs, ms);
    if (!this.bulk && ms >= SLOW_SPAWN_MS) console.info(`[marina] applying ${updates.length} chunk updates took ${ms.toFixed(0)} ms`);
  }

  /**
   * Builds the static colliders for every chunk of the mirror (and any chunk that changes meanwhile), in slices so the
   * page keeps drawing. Chunk updates arriving during this call are queued and built before it returns.
   */
  async loadColliders(): Promise<void> {
    this.bulk = true;
    const mirror = this.deps.client.mirror;
    for (const k of mirror.chunkKeys()) this.pending.add(k);
    let sliceStart = performance.now();
    while (this.pending.size > 0) {
      const key = this.pending.values().next().value as number;
      this.pending.delete(key);
      this.deps.statics.applyChunks(mirror, [key]);
      if (performance.now() - sliceStart >= COLLIDER_SLICE_MS) {
        await yieldThread();
        sliceStart = performance.now();
      }
    }
    this.bulk = false; // same turn as the empty check above: no chunk update can slip in between
  }

  // ---- reset -------------------------------------------------------------------------------------------------------

  /** R: the world as it was at load. Late replies of the old generation cannot bring anything back. */
  reset(): Promise<void> {
    if (!this.resetting) {
      this.resetting = this.doReset().finally(() => {
        this.resetting = undefined;
      });
    }
    return this.resetting;
  }

  private async doReset(): Promise<void> {
    this.bulk = true;
    this.pending.clear();
    this.impactBuffer = [];
    this.tools.reset();
    this.debris.clear();
    this.deps.particles.clear();
    this.deps.audio.stopAll();
    this.deps.hud.reset();
    this.lastSfx.clear();
    this.shownCharges = -1;
    const reset = this.deps.client.reset(); // queued and in-flight operations settle as stale
    this.deps.activator?.reset();
    await reset;
    this.debris.clear();
    this.deps.statics.clear();
    await this.loadColliders();
  }

  activated(): BackdropItemId[] { return this.deps.activator?.activated() ?? []; }

  // ---- stats -------------------------------------------------------------------------------------------------------

  /** The base of `stats()`; the debris part adds `bodies` and `impactCarves`. */
  readStats = (): ReturnType<MarinaTestHook['stats']> => {
    if (this.counted.version !== this.version) {
      this.counted = { version: this.version, voxels: this.deps.client.mirror.count() };
    }
    return {
      destroyed: this.deps.hud.destroyed,
      bill: this.deps.hud.bill,
      bodies: this.debris.count(),
      awake: this.debris.awakeCount(),
      voxels: this.counted.voxels,
      explosions: this.tools.explosions(),
      impactCarves: this.debris.impactCarves(),
      zoneDrawCalls: this.deps.meshes.drawCalls(),
      backdropTiles: this.deps.backdropTiles?.() ?? { loaded: 0, expected: 0 },
      ao: this.deps.ao?.() ?? false,
    };
  };
}

// ---- capture controls -------------------------------------------------------------------------------------------------

/**
 * Every sound the game asks for once `start()` has been called, whether or not an AudioContext exists. `frame` is the
 * number of finished `stepFrame()` calls (each one ends with `advance()`), so a sound asked for before frame N's
 * `stepFrame()`, during it, or while it waits for the worker all carry N: the index, from 0, of the frame being produced.
 */
export class SoundLog {
  private on = false;
  private count = 0;
  private list: SoundEntry[] = [];

  get recording(): boolean {
    return this.on;
  }

  /** Finished `stepFrame()` calls since `start()`. */
  get frame(): number {
    return this.count;
  }

  /** Begins logging. Calling it again changes nothing: the count keeps running from the first call. */
  start(): void {
    this.on = true;
  }

  record(name: SfxName, p?: Vec3, gain?: number): void {
    if (this.on) this.list.push({ name, p: p && [p[0], p[1], p[2]], gain, frame: this.count });
  }

  /** One `stepFrame()` has finished. */
  advance(): void {
    if (this.on) this.count++;
  }

  /** A copy: the caller may change it freely. */
  entries(): SoundEntry[] {
    return this.list.map((e) => ({ ...e, p: e.p && [e.p[0], e.p[1], e.p[2]] }));
  }
}

/**
 * The game's audio as the rest of the game sees it: every `play` is logged first, then forwarded to the real audio if
 * there is one yet (it exists only after the "Click to play" gesture).
 */
export function recordingAudio(inner: () => AudioLike | undefined, log: SoundLog): AudioLike {
  return {
    play: (name, p, gain) => {
      log.record(name, p, gain);
      inner()?.play(name, p, gain);
    },
    stopAll: () => inner()?.stopAll(),
  };
}

export interface CaptureControls {
  loop: Pick<GameLoop, 'capture' | 'stepFrame'>;
  sounds: SoundLog;
  /** Runs once, on the first `capture()`: pin quality, hide the start screen and the controls panel. */
  enter(): void;
  /** Runs on every `capture()`: show or hide the HUD. */
  hud(visible: boolean): void;
}

/** `capture`, `stepFrame` and `sounds`. */
export function captureHookPart(c: CaptureControls): Pick<MarinaTestHook, 'capture' | 'stepFrame' | 'sounds'> {
  let entered = false;
  return {
    capture(opts) {
      if (!entered) {
        c.loop.capture(); // first, so rAF stops stepping and rendering at once
        c.sounds.start();
        c.enter();
        entered = true;
      }
      c.hud(opts?.hud === true);
    },
    async stepFrame() {
      await c.loop.stepFrame();
      c.sounds.advance();
    },
    sounds: () => c.sounds.entries(),
  };
}

export interface PlayerLike {
  select(tool: ToolId): void;
  view(eye: Vec3, target: Vec3): void;
}

/**
 * `view`, `select` and `camera`. `select` goes through the player's own selection, the path a key press takes, so the
 * HUD belt shows it and `tool()` returns it.
 */
export function playerHookPart(player: PlayerLike, camera: () => CameraPose): Pick<MarinaTestHook, 'view' | 'select' | 'camera'> {
  return {
    view: (eye, target) => player.view(eye, target),
    select: (tool) => {
      if (!BELT.some((b) => b.id === tool)) throw new Error(`select: unknown tool "${String(tool)}"`);
      player.select(tool);
    },
    camera,
  };
}

// ---- readiness and the hook ------------------------------------------------------------------------------------------

export interface Readiness {
  readonly ready: Promise<void>;
  /** ms since navigation start, set by the first resolve(). */
  readonly readyAt: number;
  /** Call once zone meshes and every backdrop tile are uploaded and pointer input is enabled. */
  resolve(): void;
}

export function createReadiness(now: () => number = () => performance.now()): Readiness {
  let readyAt = 0;
  let done = false;
  let release!: () => void;
  const ready = new Promise<void>((r) => (release = r));
  return {
    ready,
    get readyAt() {
      return readyAt;
    },
    resolve() {
      if (done) return;
      done = true;
      readyAt = now();
      release();
    },
  };
}

// ---- IR2: standing top and crown --------------------------------------------------------------------------------------

/**
 * Height (m) of the Skyloop's underside, where the crown starts: `LOWER_HULL` in landmarks/ir2.ts (land + 55 floors of
 * 4 m). A test builds IR2 and checks that the hulls past the wing ends start here.
 */
export const IR2_CROWN_Y = 222;

/** IR2's plot in plan, grown 1 m. Debris whose cells were never inside it is not IR2's, however high it reaches. */
const IR2_PLOT: Rect = (() => {
  const { x0, z0, x1, z1 } = rectOf(IR2.plot);
  return { x0: x0 - 1, z0: z0 - 1, x1: x1 + 1, z1: z1 + 1 };
})();
const IR2_TOWER: Rect = rectOf(IR2.towerOutline);
const inPlot = (x: number, z: number) => x >= IR2_PLOT.x0 && x <= IR2_PLOT.x1 && z >= IR2_PLOT.z0 && z <= IR2_PLOT.z1;

/**
 * Top face (m) of the highest standing voxel above `minY` whose centre lies over `rect` and passes `inside`, or
 * -Infinity. Each chunk column is read from the top down, and a chunk that cannot beat the best so far is skipped.
 */
function standingTopOver(grid: SparseGrid, rect: Rect, inside: (x: number, z: number) => boolean, minY = -Infinity): number {
  const vs = grid.voxelSize, [ox, oy, oz] = grid.origin;
  const chunks = grid.dims.map((n) => Math.ceil(n / CHUNK));
  const first = (v: number, o: number) => Math.max(0, Math.floor((v - o) / vs / CHUNK));
  const last = (v: number, o: number, n: number) => Math.min(n - 1, Math.floor((v - o) / vs / CHUNK));
  let top = -Infinity;
  for (let cz = first(rect.z0, oz); cz <= last(rect.z1, oz, chunks[2]); cz++) {
    for (let cx = first(rect.x0, ox); cx <= last(rect.x1, ox, chunks[0]); cx++) {
      let columns: Uint8Array | undefined; // which of this chunk column's 32 x 32 cells pass `inside`
      for (let cy = chunks[1] - 1; cy >= 0; cy--) {
        if (oy + (cy + 1) * CHUNK * vs <= Math.max(top, minY)) break;
        const chunk = grid.getChunk(cx, cy, cz);
        if (!chunk) continue;
        if (!columns) {
          columns = new Uint8Array(CHUNK * CHUNK);
          for (let c = 0; c < columns.length; c++) {
            const x = ox + (cx * CHUNK + (c % CHUNK) + 0.5) * vs, z = oz + (cz * CHUNK + Math.floor(c / CHUNK) + 0.5) * vs;
            columns[c] = inside(x, z) ? 1 : 0;
          }
        }
        for (let c = 0; c < columns.length; c++) {
          if (!columns[c]) continue;
          const start = (c % CHUNK) + Math.floor(c / CHUNK) * CHUNK * CHUNK; // chunk data is x + y*32 + z*1024
          for (let y = CHUNK - 1; y >= 0; y--) {
            if (!chunk[start + y * CHUNK]) continue;
            const height = oy + (cy * CHUNK + y + 1) * vs;
            if (height > minY && height > top) top = height;
            break;
          }
        }
      }
    }
  }
  return top;
}

/** Max y (m) of standing grid voxels inside IR2's tower outline (debris excluded); 0 when there are none. */
export function ir2StandingTop(grid: SparseGrid): number {
  const top = standingTopOver(grid, IR2_TOWER, (x, z) => pointInRing(IR2.towerOutline, x, z));
  return Number.isFinite(top) ? top : 0;
}

/**
 * The Skyloop's points on one debris mesh, in the mesh's own frame (x, y, z triples). A vertex belongs to the crown when
 * its original position (`texPos`, which every fragment keeps through a fracture) is in IR2's plot at or above the
 * crown's underside. A face that spans the underside also gives the point where its edge crosses it, because once the
 * crown has tipped over that point, not any vertex, is its highest.
 */
function crownPoints(mesh: Mesh): Float32Array {
  const { geometry } = mesh;
  const position = geometry.getAttribute('position'), original = geometry.getAttribute('texPos');
  const points: number[] = [];
  for (let i = 0; i < position.count; i++) {
    if (original.getY(i) >= IR2_CROWN_Y && inPlot(original.getX(i), original.getZ(i))) points.push(position.getX(i), position.getY(i), position.getZ(i));
  }
  const index = geometry.getIndex();
  if (index) {
    for (let i = 0; i + 2 < index.count; i += 3) {
      for (let edge = 0; edge < 3; edge++) {
        const a = index.getX(i + edge), b = index.getX(i + (edge + 1) % 3);
        const ay = original.getY(a), by = original.getY(b);
        if ((ay < IR2_CROWN_Y) === (by < IR2_CROWN_Y)) continue;
        const t = (IR2_CROWN_Y - ay) / (by - ay);
        const at = (get: (k: number) => number) => get(a) + t * (get(b) - get(a));
        if (!inPlot(at((k) => original.getX(k)), at((k) => original.getZ(k)))) continue;
        points.push(at((k) => position.getX(k)), at((k) => position.getY(k)), at((k) => position.getZ(k)));
      }
    }
  }
  return new Float32Array(points);
}

/**
 * `ir2StandingTop` and `ir2CrownTop`. The crown top is the highest of the standing voxels at or above the Skyloop's
 * underside and the Skyloop's points on every debris body (see crownPoints), wherever the bodies have gone; 0 when
 * neither exists. Debris keeps its meshes in the scene it was built with and offers no way to list them, so the scene is
 * read off the Debris itself.
 */
export function ir2HookPart(mirror: () => SparseGrid, debris: Debris): Pick<MarinaTestHook, 'ir2StandingTop' | 'ir2CrownTop'> {
  const crowns = new WeakMap<Mesh, Float32Array>();
  return {
    ir2StandingTop: () => ir2StandingTop(mirror()),
    ir2CrownTop: () => {
      let top = standingTopOver(mirror(), IR2_PLOT, () => true, IR2_CROWN_Y);
      for (const child of debris['scene'].children) {
        const mesh = child as Mesh;
        if (!mesh.isMesh || !mesh.geometry.getAttribute('texPos')) continue;
        let points = crowns.get(mesh);
        if (!points) crowns.set(mesh, points = crownPoints(mesh));
        const m = mesh.matrix.elements;
        for (let i = 0; i < points.length; i += 3) {
          top = Math.max(top, m[1] * points[i] + m[5] * points[i + 1] + m[9] * points[i + 2] + m[13]);
        }
      }
      return Number.isFinite(top) ? top : 0;
    },
  };
}

/**
 * `window.__marina`: exists from the start (so a test can await `ready` while the world loads), and `wire()` adds the
 * tool, debris and game parts once the game exists. Until then every other method throws "not wired".
 */
export function createGameHook(readiness: Readiness, textures?: Pick<MarinaTestHook, 'textures'>): {
  hook: MarinaTestHook;
  /**
   * `selected` is the player's current tool (for `hook.tool()`); without it `tool()` stays "not wired". `extra` are
   * parts for what only main.ts owns (the player, camera, audio, start screen, HUD); they are added last.
   */
  wire(game: Game, loop: GameLoop, selected?: () => ToolId, extra?: Partial<MarinaTestHook>[]): void;
} {
  const parts: Partial<MarinaTestHook>[] = [
    {
      ready: readiness.ready,
      get readyAt() {
        return readiness.readyAt;
      },
    },
  ];
  if (textures) parts.push(textures);
  const hook = createHook(parts);
  return {
    hook,
    wire(game, loop, selected, extra) {
      parts.push(
        toolsHookPart(game.tools),
        // stats: the game's counters plus the debris part's `bodies` and `impactCarves`
        debrisHookPart(game.debris, () => game.client.mirror, game.readStats),
        ir2HookPart(() => game.client.mirror, game.debris),
        {
          advance: (seconds) => loop.advance(seconds),
          reset: () => game.reset(),
          frameTimes: () => loop.frameTimes(),
          gridHash: () => game.client.hash(),
          useTool: (tool, from, dir) => game.use(tool, from, dir),
          voxelAt: (p) => game.client.mirror.get(...game.client.mirror.toVoxel(p)),
          activated: () => game.activated(),
        },
      );
      if (selected) parts.push({ tool: selected });
      if (extra) parts.push(...extra);
    },
  };
}

// ---- backdrop landmark collision -------------------------------------------------------------------------------------

const LANDMARK_HALF = 700; // as in world/backdrop.ts: a landmark grid only allocates the chunks it touches

/**
 * Collision boxes for the backdrop's hand-built landmarks (rockets and the player cannot see their voxels: the backdrop
 * worker meshes and discards them). Each landmark is rebuilt once on this thread and reduced to one box per `cell` x
 * `cell` metre column, spanning that column's lowest to highest voxel, so a long sparse landmark (a bridge) does not
 * become one huge box. `yieldBetween` runs after each landmark so loading keeps going.
 */
export async function landmarkBoxes(
  landmarks: Landmark[],
  opts: { cell?: number; yieldBetween?: () => Promise<void> } = {},
): Promise<(Aabb & { id: BackdropItemId })[]> {
  const cell = opts.cell ?? 4;
  const wait = opts.yieldBetween ?? yieldThread;
  const boxes: (Aabb & { id: BackdropItemId })[] = [];
  for (const l of landmarks) {
    const vs = 1;
    const id: BackdropItemId = `landmark:${l.id}`;
    const [x, z] = project(l.placement.lat, l.placement.lon);
    const origin: Vec3 = [Math.floor(x) - LANDMARK_HALF, LANDMARK_Y[0], Math.floor(z) - LANDMARK_HALF];
    const grid = new SparseGrid(vs, origin, [2 * LANDMARK_HALF / vs, (LANDMARK_Y[1] - LANDMARK_Y[0]) / vs, 2 * LANDMARK_HALF / vs]);
    l.build(new VoxelWriter(grid, [x, 0, z], l.placement.rotY));
    // column -> [x0, x1, z0, z1, y0, y1] in voxel indices
    const columns = new Map<number, [number, number, number, number, number, number]>();
    for (const key of grid.chunkKeys()) {
      const [cx, cy, cz] = grid.unkey(key);
      const data = grid.getChunk(cx, cy, cz)!;
      for (let lz = 0; lz < 32; lz++) for (let ly = 0; ly < 32; ly++) for (let lx = 0; lx < 32; lx++) {
        if (!data[lx + (ly << 5) + (lz << 10)]) continue;
        const ix = cx * 32 + lx, iy = cy * 32 + ly, iz = cz * 32 + lz;
        const col = Math.floor(ix / cell) * 4096 + Math.floor(iz / cell);
        const c = columns.get(col);
        if (!c) columns.set(col, [ix, ix, iz, iz, iy, iy]);
        else {
          if (ix < c[0]) c[0] = ix;
          if (ix > c[1]) c[1] = ix;
          if (iz < c[2]) c[2] = iz;
          if (iz > c[3]) c[3] = iz;
          if (iy < c[4]) c[4] = iy;
          if (iy > c[5]) c[5] = iy;
        }
      }
    }
    for (const c of columns.values()) {
      boxes.push({
        id,
        min: [origin[0] + c[0] * vs, origin[1] + c[4] * vs, origin[2] + c[2] * vs],
        max: [origin[0] + (c[1] + 1) * vs, origin[1] + (c[5] + 1) * vs, origin[2] + (c[3] + 1) * vs],
      });
    }
    await wait();
  }
  return boxes;
}
