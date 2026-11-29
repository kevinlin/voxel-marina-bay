import { ZONE } from '../config';
import type { CarveShape, ChunkUpdate, Footprint, FromSim, ToSim } from '../types';
import { SparseGrid } from '../voxel/grid';
import { hashGrid } from './hash';

export type CarvedReply = Extract<FromSim, { t: 'carved' }>;
export type Stale = { stale: true };
export type CarveCause = Extract<ToSim, { t: 'carve' }>['cause'];

/** Not part of the protocol rules: how the worker receives the OSM footprints it builds the zone from. */
export interface SimSetup {
  t: 'setup';
  footprints: Footprint[];
}

/** The slice of Worker the client uses; a test can implement it in-process. */
export interface SimWorkerLike {
  postMessage(msg: ToSim | SimSetup, transfer?: Transferable[]): void;
  onmessage: ((e: { data: FromSim }) => void) | null;
}

/** Voxel dimensions of the zone grid. The worker's grid and the client's mirror must agree. */
export function zoneDims(zone: typeof ZONE): [number, number, number] {
  return [0, 1, 2].map((i) => Math.ceil((zone.max[i] - zone.min[i]) / zone.voxel - 1e-9)) as [number, number, number];
}

interface Request {
  id: number;
  shapes: CarveShape[];
  cause: CarveCause;
  resolve: (r: CarvedReply | Stale) => void;
}

/**
 * Main-thread side of the sim worker: a FIFO of carve batches with one request in flight, and the mirror grid.
 * Protocol rules (src/types.ts): every request carries the current generation, a reply whose gen differs is dropped,
 * reset bumps the generation and settles everything queued or in flight as `{ stale: true }`, and the mirror is
 * updated from each reply's ChunkUpdate data before the promise resolves.
 */
export class SimClient {
  readonly mirror: SparseGrid;
  gen = 1;

  private readonly worker: SimWorkerLike;
  private readonly zone: typeof ZONE;
  private readonly footprints: Footprint[] | undefined;
  private readonly listeners: ((u: ChunkUpdate[]) => void)[] = [];
  private queue: Request[] = [];
  private inflight: Request | undefined;
  private nextId = 1;
  // 'init' and 'reset' mean the worker is busy building a grid: carves wait for its reply.
  private phase: 'new' | 'init' | 'idle' | 'carving' | 'reset' = 'new';
  private waiters: { resolve: () => void; reject: (e: Error) => void }[] = [];

  constructor(worker: Worker | SimWorkerLike, opts: { zone?: typeof ZONE; footprints?: Footprint[] } = {}) {
    this.worker = worker as SimWorkerLike;
    this.zone = opts.zone ?? ZONE;
    this.footprints = opts.footprints;
    this.mirror = new SparseGrid(this.zone.voxel, this.zone.min, zoneDims(this.zone));
    this.worker.onmessage = (e) => this.onReply(e.data);
    const w = worker as Partial<Worker>;
    w.addEventListener?.('error', (e) => {
      const err = new Error(`sim worker failed: ${(e as ErrorEvent).message ?? 'unknown error'}`);
      for (const waiter of this.waiters.splice(0)) waiter.reject(err);
    });
  }

  /** Builds the zone in the worker and loads it into the mirror. Resolves once the 'ready' reply is applied. */
  init(): Promise<void> {
    if (this.phase !== 'new') return Promise.reject(new Error('SimClient.init called twice'));
    this.phase = 'init';
    if (this.footprints) this.worker.postMessage({ t: 'setup', footprints: this.footprints });
    this.worker.postMessage({ t: 'init', gen: this.gen, zone: this.zone });
    return this.wait();
  }

  /** Queues one batch: every shape is carved, then the collapse check runs once over the union. */
  carve(shapes: CarveShape[], cause: CarveCause): Promise<CarvedReply | Stale> {
    return new Promise((resolve) => {
      this.queue.push({ id: this.nextId++, shapes, cause, resolve });
      this.pump();
    });
  }

  /**
   * Bumps the generation, settles queued and in-flight carves as stale and waits for the worker's fresh grid. Carves
   * issued after this call run against the new world once 'reset-done' has been applied.
   */
  reset(): Promise<void> {
    this.gen++;
    for (const r of this.queue.splice(0)) r.resolve({ stale: true });
    if (this.inflight) {
      this.inflight.resolve({ stale: true });
      this.inflight = undefined;
    }
    this.phase = 'reset';
    this.worker.postMessage({ t: 'reset', gen: this.gen });
    return this.wait();
  }

  /** Requests not yet answered: queued plus in flight. */
  pending(): number {
    return this.queue.length + (this.inflight ? 1 : 0);
  }

  /** Called with every applied batch of chunk updates (init, each carve, reset), after the mirror is up to date. */
  onChunks(cb: (u: ChunkUpdate[]) => void): () => void {
    this.listeners.push(cb);
    return () => {
      const i = this.listeners.indexOf(cb);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  /** Hash of the mirror grid, the same function the worker uses on its own grid. */
  hash(): number {
    return hashGrid(this.mirror);
  }

  private wait(): Promise<void> {
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  private pump(): void {
    if (this.phase !== 'idle' || this.inflight) return;
    const next = this.queue.shift();
    if (!next) return;
    this.inflight = next;
    this.phase = 'carving';
    this.worker.postMessage({ t: 'carve', gen: this.gen, id: next.id, shapes: next.shapes, cause: next.cause });
  }

  private onReply(msg: FromSim): void {
    if (msg.gen !== this.gen) return; // late reply from before a reset
    if (msg.t === 'ready' || msg.t === 'reset-done') {
      if ((msg.t === 'ready') !== (this.phase === 'init')) return;
      this.applyAll(msg.chunks);
      this.phase = 'idle';
      for (const w of this.waiters.splice(0)) w.resolve();
      this.pump();
      return;
    }
    if (msg.t === 'activated') return; // C0 placeholder: T3b adds SimClient.activate
    const req = this.inflight;
    if (!req || req.id !== msg.id) return;
    this.apply(msg.chunks);
    this.inflight = undefined;
    this.phase = 'idle';
    req.resolve(msg);
    this.pump();
  }

  /** Full replacement: chunks the new world no longer has are dropped and announced as removals. */
  private applyAll(chunks: ChunkUpdate[]): void {
    const incoming = new Set(chunks.map((c) => c.key));
    const removals: ChunkUpdate[] = [];
    for (const key of this.mirror.chunkKeys()) {
      if (incoming.has(key)) continue;
      const [cx, cy, cz] = this.mirror.unkey(key);
      this.mirror.setChunk(cx, cy, cz, undefined);
      removals.push({ key });
    }
    this.apply([...removals, ...chunks]);
  }

  private apply(chunks: ChunkUpdate[]): void {
    for (const u of chunks) {
      const [cx, cy, cz] = this.mirror.unkey(u.key);
      this.mirror.setChunk(cx, cy, cz, u.data);
    }
    this.mirror.takeDirty();
    for (const cb of this.listeners) cb(chunks);
  }
}
