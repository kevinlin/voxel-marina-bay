import { GRID, ZONE } from '../config';
import type { ActivateItem, BackdropItemId, CarveShape, ChunkUpdate, Footprint, FromSim, ToSim } from '../types';
import { SparseGrid } from '../voxel/grid';
import { hashGrid } from './hash';

export type CarvedReply = Extract<FromSim, { t: 'carved' }>;
export type ActivatedReply = Extract<FromSim, { t: 'activated' }>;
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

/** Voxel dimensions shared by the worker's grid and the client's mirror. */
export function gridDims(bounds: typeof GRID, voxel: number): [number, number, number] {
  return [0, 1, 2].map((i) => Math.ceil((bounds.max[i] - bounds.min[i]) / voxel - 1e-9)) as [number, number, number];
}

type CarveRequest = Extract<ToSim, { t: 'carve' }> & {
  resolve: (r: CarvedReply | Stale) => void;
};

type ActivationRequest = Extract<ToSim, { t: 'activate' }> & {
  continuations: ((r: ActivatedReply | Stale) => void)[];
};

type Request = CarveRequest | ActivationRequest;

/**
 * Main-thread side of the sim worker: a FIFO of carves and activations with one request in flight, and the mirror grid.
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
  private continuationIndex: number | undefined;
  private phase: 'new' | 'init' | 'idle' | 'busy' | 'reset' = 'new';
  private waiters: { resolve: () => void; reject: (e: Error) => void }[] = [];

  constructor(worker: Worker | SimWorkerLike, opts: { zone?: typeof ZONE; footprints?: Footprint[] } = {}) {
    this.worker = worker as SimWorkerLike;
    this.zone = opts.zone ?? ZONE;
    this.footprints = opts.footprints;
    // In-process workers with their own fixture grid can supply its extent as the zone without a setup payload.
    const bounds = opts.footprints === undefined && opts.zone && opts.zone !== ZONE ? opts.zone : GRID;
    this.mirror = new SparseGrid(this.zone.voxel, bounds.min, gridDims(bounds, this.zone.voxel));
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
    const ready = this.wait();
    if (this.footprints) this.worker.postMessage({ t: 'setup', footprints: this.footprints });
    this.worker.postMessage({ t: 'init', gen: this.gen, zone: this.zone });
    return ready;
  }

  /** Queues one batch: every shape is carved, then the collapse check runs once over the union. */
  carve(shapes: CarveShape[], cause: CarveCause): Promise<CarvedReply | Stale> {
    return new Promise((resolve) => {
      this.enqueue({ t: 'carve', gen: this.gen, id: this.nextId++, shapes, cause, resolve });
    });
  }

  activate(items: ActivateItem[], onApplied?: () => void): Promise<ActivatedReply | Stale> {
    const request: ActivationRequest = { t: 'activate', gen: this.gen, id: this.nextId++, items, continuations: [] };
    const result = this.subscribe(request, onApplied);
    this.enqueue(request);
    return result;
  }

  /** Joins the pending request containing this item, if any. */
  joinActivation(id: BackdropItemId, onApplied: () => void): Promise<ActivatedReply | Stale> | undefined {
    const matches = (r?: Request): r is ActivationRequest => r?.t === 'activate' && r.items.some((item) => item.id === id);
    const request = matches(this.inflight) ? this.inflight : this.queue.find(matches);
    if (request && this.continuationIndex !== undefined && this.queue.indexOf(request) >= this.continuationIndex) this.enqueue(this.queue.splice(this.queue.indexOf(request), 1)[0]);
    if (request) return this.subscribe(request, onApplied);
  }

  /**
   * Bumps the generation, settles queued and in-flight requests as stale and waits for the worker's fresh grid.
   */
  reset(): Promise<void> {
    this.gen++;
    const stale = { stale: true } as const;
    const requests = this.queue.splice(0);
    if (this.inflight) requests.push(this.inflight);
    for (const r of requests) {
      if (r.t === 'carve') r.resolve(stale);
      else for (const continuation of r.continuations.splice(0)) continuation(stale);
    }
    this.inflight = undefined;
    this.continuationIndex = undefined;
    this.phase = 'reset';
    const ready = this.wait();
    this.worker.postMessage({ t: 'reset', gen: this.gen });
    return ready;
  }

  /** Requests not yet answered: queued plus in flight. */
  pending(): number {
    return this.queue.length + (this.inflight ? 1 : 0);
  }

  /** Called with every applied batch of chunk updates after the mirror is up to date. */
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

  private subscribe(request: ActivationRequest, onApplied?: () => void): Promise<ActivatedReply | Stale> {
    return new Promise((resolve, reject) => {
      request.continuations.push((reply) => {
        try {
          if (!('stale' in reply)) onApplied?.();
          resolve(reply);
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  private enqueue(request: Request): void {
    if (this.continuationIndex === undefined) this.queue.push(request);
    else this.queue.splice(this.continuationIndex++, 0, request);
    this.pump();
  }

  private pump(): void {
    if (this.phase !== 'idle' || this.inflight) return;
    const next = this.queue.shift();
    if (!next) return;
    this.inflight = next;
    this.phase = 'busy';
    if (next.t === 'carve') {
      const { t, gen, id, shapes, cause } = next;
      this.worker.postMessage({ t, gen, id, shapes, cause });
    } else {
      const { t, gen, id, items } = next;
      this.worker.postMessage({ t, gen, id, items });
    }
  }

  private onReply(msg: FromSim): void {
    if (msg.gen !== this.gen) return; // late reply from before a reset
    if (msg.t === 'ready' || msg.t === 'reset-done') {
      if ((msg.t === 'ready') !== (this.phase === 'init')) return;
      this.applyAll(msg.chunks);
      if (msg.gen !== this.gen) return;
      this.phase = 'idle';
      for (const w of this.waiters.splice(0)) w.resolve();
      this.pump();
      return;
    }
    const req = this.inflight;
    if (!req || req.id !== msg.id || (req.t === 'activate') !== (msg.t === 'activated')) return;
    this.apply(msg.chunks);
    if (msg.gen !== this.gen) return;
    if (req.t === 'activate' && msg.t === 'activated') {
      // Keep the worker busy until all continuations have queued their first-hit work.
      this.continuationIndex = 0;
      while (req.continuations.length) req.continuations.shift()!(msg);
      this.continuationIndex = undefined;
    } else if (req.t === 'carve' && msg.t === 'carved') {
      req.resolve(msg);
    }
    if (msg.gen !== this.gen) return;
    this.inflight = undefined;
    this.phase = 'idle';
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
