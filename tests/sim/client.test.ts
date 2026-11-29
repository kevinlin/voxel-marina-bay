import { describe, expect, it } from 'vitest';
import { GRID, ZONE } from '../../src/config';
import { SimClient, type SimWorkerLike } from '../../src/sim/client';
import { carve, findFailures } from '../../src/sim/collapse';
import { hashGrid } from '../../src/sim/hash';
import { createSimCore, type SimCore } from '../../src/sim/sim.worker';
import type { ActivateItem, CarveShape, ChunkUpdate, FromSim, ToSim, Vec3 } from '../../src/types';
import { CHUNK, SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { aFrameTower, threeTowers } from './fixtures';

/** In-process stand-in for the worker. Auto mode answers on a timer tick; manual mode answers when step() is called. */
class FakeWorker implements SimWorkerLike {
  onmessage: ((e: { data: FromSim }) => void) | null = null;
  readonly core: SimCore;
  readonly inbox: ToSim[] = [];
  readonly seen: ToSim[] = [];
  readonly delivered: FromSim[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly auto: boolean,
    build: () => SparseGrid = threeTowers,
  ) {
    this.core = createSimCore({ build, post: (msg) => this.reply(msg) });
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

  /** Worker processes the next queued message; its replies reach the client. */
  step(): boolean {
    const msg = this.inbox.shift();
    if (!msg) return false;
    this.core.handle(msg);
    return true;
  }

  private reply(msg: FromSim): void {
    this.delivered.push(msg);
    this.onmessage?.({ data: msg });
  }
}

/** Zone box whose grid dims equal the threeTowers fixture (100 x 65 x 14 voxels at 0.5 m). */
const FIXTURE_ZONE: typeof ZONE = { voxel: 0.5, min: [0, 0, 0], max: [50, 32.5, 7] };

const settle = () => new Promise((r) => setTimeout(r, 0));

/** The same batch applied to an untouched copy of the fixture, the way the worker must apply it. */
function reference(batches: { shapes: CarveShape[]; resist: boolean }[]): SparseGrid {
  const g = threeTowers();
  g.takeDirty();
  for (const b of batches) {
    let region: { min: [number, number, number]; max: [number, number, number] } | undefined;
    for (const s of b.shapes) {
      const r = carve(g, s, b.resist);
      if (r.removed === 0) continue;
      if (!region) region = { min: [...r.region.min], max: [...r.region.max] };
      else
        for (let i = 0; i < 3; i++) {
          region.min[i] = Math.min(region.min[i], r.region.min[i]);
          region.max[i] = Math.max(region.max[i], r.region.max[i]);
        }
    }
    if (region) findFailures(g, region);
  }
  return g;
}

const sphere = (x: number, y: number, z: number, r: number): CarveShape => ({ kind: 'sphere', c: [x, y, z], r });

const activationItem: ActivateItem = {
  id: 'osm:way/1', kind: 'building', footprints: [
    { osm: 'way/1', outer: [[-500, 0], [-494, 0], [-494, 6], [-500, 6]], holes: [], minHeight: 0, height: 6, kind: 'building', seed: 2 },
  ],
};
const hit: Vec3 = [-499.75, 2.75, 2.25];

async function activationRig() {
  const w = new FakeWorker(false, () => new SparseGrid(0.5, GRID.min, GRID.max.map((n, i) => (n - GRID.min[i]) * 2) as Vec3));
  const client = new SimClient(w);
  const ready = client.init();
  w.step();
  await ready;
  return { w, client, voxel: client.mirror.toVoxel(hit) };
}

describe('SimClient activation', () => {
  it('activate then carve is ordered', async () => {
    const { w, client, voxel } = await activationRig();
    expect(client.mirror.origin).toEqual(w.core.grid.origin);
    expect(client.mirror.dims).toEqual(w.core.grid.dims);
    const activated = client.activate([activationItem]);
    const carved = client.carve([sphere(...hit, 0.3)], 'charge');
    expect(w.inbox.map((m) => m.t)).toEqual(['activate']);
    w.step();
    expect(await activated).toMatchObject({ t: 'activated', ids: [activationItem.id] });
    expect(client.mirror.get(...voxel)).toBeGreaterThan(M.Anchor);
    w.step();
    expect(await carved).toMatchObject({ result: { removed: 1 } });
    expect(client.mirror.get(...voxel)).toBe(M.Air);
    expect(client.hash()).toBe(hashGrid(w.core.grid));
  });

  it('reset resolves a pending activate as stale, without onApplied', async () => {
    const { w, client } = await activationRig();
    const calls: string[] = [];
    const inflight = client.activate([activationItem], () => calls.push('in flight'));
    const queued = client.activate([{ ...activationItem, id: 'osm:way/2' }], () => calls.push('queued'));
    const joined = client.joinActivation(activationItem.id, () => calls.push('joined'));
    expect(joined).toBeDefined();
    const reset = client.reset();
    expect(await Promise.all([inflight, queued, joined])).toEqual(Array(3).fill({ stale: true }));
    expect(client.joinActivation(activationItem.id, () => calls.push('late'))).toBeUndefined();
    while (w.step());
    await reset;
    expect(calls).toEqual([]);
    expect(client.mirror.chunkKeys()).toEqual([]);
  });

  it('carves submitted in onApplied run before requests queued earlier', async () => {
    const { w, client, voxel } = await activationRig();
    const events: string[] = [];
    const cut = (cause: 'rocket' | 'charge' | 'impact') => client.carve([sphere(...hit, 0.3)], cause);
    client.onChunks(() => events.push('chunks'));
    const activated = client.activate([activationItem], () => {
      expect(client.mirror.get(...voxel)).toBeGreaterThan(M.Anchor);
      events.push('first');
      void cut('charge');
      expect(w.inbox).toHaveLength(0);
    });
    const joined = client.joinActivation(activationItem.id, () => {
      events.push('joined');
      void cut('rocket');
      expect(w.inbox).toHaveLength(0);
    });
    expect(joined).toBeDefined();
    const later = cut('impact');
    w.step();
    expect(events).toEqual(['chunks', 'first', 'joined']);
    expect(await activated).toBe(await joined);
    while (w.step());
    await later;
    const causes = w.seen.flatMap((msg) => msg.t === 'carve' ? [msg.cause] : []);
    expect(causes).toEqual(['charge', 'rocket', 'impact']);
  });
});

describe('SimClient with an in-process worker', () => {
  it('removedBounds is in world metres and covers cuts, crushes and islands', () => {
    const original = aFrameTower();
    const grid = new SparseGrid(0.5, [-84, 2, 10], original.dims);
    for (const key of original.chunkKeys()) {
      const chunk = original.unkey(key);
      grid.setChunk(...chunk, original.getChunk(...chunk)!.slice());
    }
    grid.set(2, 3, 3, M.Anchor);
    const w = new FakeWorker(false, () => grid);
    w.core.handle({ t: 'init', zone: FIXTURE_ZONE, gen: 0 });
    w.core.handle({ t: 'carve', gen: 0, id: 1, cause: 'charge', shapes: [{
      kind: 'slot', c: grid.toMetres([5, 6.5, 3]), normal: [0, 0, -1], width: 3, depth: 3, height: 0.5,
    }] });
    const reply = w.delivered.at(-1);
    if (reply?.t !== 'carved') throw new Error('expected carved reply');
    expect(reply.result.region).toEqual({ min: [2, 6, 3], max: [7, 6, 8] });
    expect(reply.result.removed).toBeGreaterThan(36); // direct cuts plus crushed supports
    expect(reply.islands.length).toBeGreaterThan(0);
    // The crushed stub extends down to 2.5 m and the islands extend up to 32.5 m.
    expect(reply.result.removedBounds).toEqual({ min: [-83, 2.5, 11.5], max: [-69.5, 32.5, 14.5] });
    w.core.handle({ t: 'carve', gen: 0, id: 2, cause: 'charge', shapes: [sphere(0, 0, 0, 1)] });
    expect(w.delivered.at(-1)).toMatchObject({ t: 'carved', result: { removedBounds: null } });
  });

  it('init applies every chunk to the mirror; its hash equals the worker hash', async () => {
    const w = new FakeWorker(true);
    const client = new SimClient(w, { zone: FIXTURE_ZONE });
    const updates: ChunkUpdate[][] = [];
    client.onChunks((u) => updates.push(u));
    await client.init();
    expect(client.mirror.chunkKeys().length).toBeGreaterThan(0);
    expect(client.mirror.dims).toEqual(w.core.grid.dims);
    expect(hashGrid(client.mirror)).toBe(hashGrid(w.core.grid));
    expect(updates.length).toBe(1);
    expect(updates[0].every((u) => u.mesh && u.data)).toBe(true);
    const ready = w.delivered.find((m) => m.t === 'ready') as Extract<FromSim, { t: 'ready' }>;
    expect(ready.hash).toBe(hashGrid(client.mirror));
    expect(ready.voxels).toBe(client.mirror.count());
  });

  it('20 back-to-back carves resolve in order, each applied once, mirror hash = worker hash', async () => {
    const w = new FakeWorker(true);
    const client = new SimClient(w, { zone: FIXTURE_ZONE });
    await client.init();
    const resolved: number[] = [];
    const shapes: CarveShape[] = [];
    for (let i = 0; i < 20; i++) shapes.push(sphere(5 + i * 2.1, 31, 3 + (i % 3), 0.9 + (i % 4) * 0.2));
    // issue all 20 without awaiting
    const promises = shapes.map((s, i) =>
      client.carve([s], 'charge').then((r) => {
        resolved.push(i);
        return r;
      }),
    );
    // one in flight, 19 queued
    expect(client.pending()).toBe(20);
    expect(w.seen.filter((m) => m.t === 'carve').length).toBe(1);
    const replies = await Promise.all(promises);
    expect(resolved).toEqual([...Array(20).keys()]);
    const ids = replies.map((r) => ('stale' in r ? -1 : r.id));
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(new Set(ids).size).toBe(20);
    expect(client.pending()).toBe(0);
    // the worker saw exactly 20 carve requests, one at a time, in order
    const sent = w.seen.filter((m): m is Extract<ToSim, { t: 'carve' }> => m.t === 'carve');
    expect(sent.map((m) => m.id)).toEqual(ids);
    // applied once: same as applying the 20 batches to a fresh fixture
    const ref = reference(shapes.map((s) => ({ shapes: [s], resist: false })));
    expect(hashGrid(w.core.grid)).toBe(hashGrid(ref));
    expect(hashGrid(client.mirror)).toBe(hashGrid(w.core.grid));
    expect(client.mirror.count()).toBe(ref.count());
    const removed = replies.reduce((n, r) => n + ('stale' in r ? 0 : r.result.removed), 0);
    expect(removed).toBeGreaterThan(0);
  });

  it('a carve batch is carved whole and analysed once, rockets resist', async () => {
    const w = new FakeWorker(true);
    const client = new SimClient(w, { zone: FIXTURE_ZONE });
    await client.init();
    const shapes = [sphere(10, 31, 4, 2.5), sphere(30, 31, 4, 2.5)]; // rocket radius; steel resists 1 m of it
    const r = await client.carve(shapes, 'rocket');
    if ('stale' in r) throw new Error('unexpected stale');
    expect(r.result.removed).toBeGreaterThan(0);
    const ref = reference([{ shapes, resist: true }]);
    expect(hashGrid(client.mirror)).toBe(hashGrid(ref));
  });

  it('reset during an in-flight carve drops the stale reply; queued carves resolve stale; mirror = initial', async () => {
    const w = new FakeWorker(false);
    const client = new SimClient(w, { zone: FIXTURE_ZONE });
    const seenChunks: number[] = [];
    client.onChunks((u) => seenChunks.push(u.length));
    const initP = client.init();
    expect(w.step()).toBe(true);
    await initP;
    const initialHash = hashGrid(client.mirror);
    const initialVoxels = client.mirror.count();
    const oldGrid = w.core.grid;
    const afterInit = seenChunks.length;

    // a heavy carve is in flight (cuts the whole west leg of tower 1), two more are queued behind it
    const cut = sphere(3, 4, 5, 6);
    const p1 = client.carve([cut], 'charge');
    const p2 = client.carve([sphere(30, 31, 4, 2)], 'charge');
    const p3 = client.carve([sphere(60, 31, 4, 2)], 'impact');
    expect(client.pending()).toBe(3);
    expect(w.inbox.filter((m) => m.t === 'carve').length).toBe(1);

    const gen0 = client.gen;
    const resetP = client.reset();
    expect(client.gen).toBe(gen0 + 1);
    expect(await p1).toEqual({ stale: true });
    expect(await p2).toEqual({ stale: true });
    expect(await p3).toEqual({ stale: true });
    expect(client.pending()).toBe(0);
    // queued carves never reached the worker
    expect(w.inbox.filter((m) => m.t === 'carve').length).toBe(1);
    expect(w.inbox.map((m) => m.t)).toEqual(['carve', 'reset']);

    // worker finishes the old carve first; its reply is late and carries the old gen
    expect(w.step()).toBe(true);
    const late = w.delivered.find((m) => m.t === 'carved') as Extract<FromSim, { t: 'carved' }>;
    expect(late.gen).toBe(gen0);
    expect(late.result.removed).toBeGreaterThan(0);
    expect(hashGrid(client.mirror)).toBe(initialHash); // the stale reply changed nothing
    expect(seenChunks.length).toBe(afterInit); // and was not announced to chunk listeners

    expect(w.step()).toBe(true); // reset
    await resetP;
    expect(w.core.grid).not.toBe(oldGrid); // a NEW grid, never cleared in place
    expect(hashGrid(client.mirror)).toBe(initialHash);
    expect(client.mirror.count()).toBe(initialVoxels);
    expect(hashGrid(w.core.grid)).toBe(initialHash);
    const done = w.delivered.find((m) => m.t === 'reset-done') as Extract<FromSim, { t: 'reset-done' }>;
    expect(done.gen).toBe(gen0 + 1);
    expect(done.hash).toBe(initialHash);
    await settle();
    expect(hashGrid(client.mirror)).toBe(initialHash);
  });

  it('two resets in a row: the first reset-done is stale and must not settle the second', async () => {
    const w = new FakeWorker(false);
    const client = new SimClient(w, { zone: FIXTURE_ZONE });
    const initP = client.init();
    w.step();
    await initP;
    const initialHash = hashGrid(client.mirror);
    const r1 = client.reset();
    const r2 = client.reset();
    let settled = 0;
    void r1.then(() => settled++);
    void r2.then(() => settled++);
    w.step(); // reset gen 2: stale by now
    await settle();
    expect(settled).toBe(0);
    w.step(); // reset gen 3: current
    await Promise.all([r1, r2]);
    expect(settled).toBe(2);
    expect(hashGrid(client.mirror)).toBe(initialHash);
    expect(client.gen).toBe(3);
  });

  it('carves issued after a reset wait for reset-done and then apply to the new world', async () => {
    const w = new FakeWorker(true);
    const client = new SimClient(w, { zone: FIXTURE_ZONE });
    await client.init();
    const initialHash = hashGrid(client.mirror);
    await client.carve([sphere(5, 31, 4, 2)], 'charge');
    expect(hashGrid(client.mirror)).not.toBe(initialHash);
    const resetP = client.reset();
    const after = client.carve([sphere(5, 31, 4, 2)], 'charge');
    await resetP;
    const r = await after;
    expect('stale' in r).toBe(false);
    expect(hashGrid(client.mirror)).toBe(hashGrid(w.core.grid));
    expect(hashGrid(client.mirror)).not.toBe(initialHash);
    await client.reset();
    expect(hashGrid(client.mirror)).toBe(initialHash);
  });

  it('a reset sends chunk removals for chunks the new grid no longer has', async () => {
    const w = new FakeWorker(true);
    const client = new SimClient(w, { zone: FIXTURE_ZONE });
    await client.init();
    const keys = client.mirror.chunkKeys();
    const updates: ChunkUpdate[][] = [];
    client.onChunks((u) => updates.push(u));
    // fully remove one tower's chunk so the live mirror loses it, then reset
    await client.carve([sphere(8, 15, 5, 40)], 'charge');
    updates.length = 0;
    await client.reset();
    const touched = new Set(updates.flat().map((u) => u.key));
    for (const k of keys) expect(touched.has(k), `chunk ${k} re-announced`).toBe(true);
  });

  it('a carve on a chunk-border voxel remeshes the neighbour chunk too', async () => {
    const w = new FakeWorker(true);
    const client = new SimClient(w, { zone: FIXTURE_ZONE });
    await client.init();
    // deck of the fixture (y 61..64 voxels = 30.5..32 m) spans the x = 16 m chunk border (voxel 32)
    const g = client.mirror;
    const [bx, by, bz] = [31, 62, 4];
    expect(g.get(bx, by, bz)).toBeGreaterThan(1);
    expect(g.get(bx + 1, by, bz)).toBeGreaterThan(1);
    const c = g.toMetres([bx, by, bz]);
    // tiny sphere centred on voxel 31's centre: reaches no voxel of chunk x=1
    const shape = sphere(c[0] + 0.25, c[1] + 0.25, c[2] + 0.25, 0.3);
    const r = await client.carve([shape], 'charge');
    if ('stale' in r) throw new Error('unexpected stale');
    expect(r.result.removed).toBe(1);
    const left = g.key(Math.floor(bx / CHUNK), Math.floor(by / CHUNK), Math.floor(bz / CHUNK));
    const right = g.key(Math.floor((bx + 1) / CHUNK), Math.floor(by / CHUNK), Math.floor(bz / CHUNK));
    expect(left).not.toBe(right);
    const keys = r.chunks.map((u) => u.key);
    expect(keys).toContain(left);
    expect(keys).toContain(right);
    const rightUpdate = r.chunks.find((u) => u.key === right)!;
    expect(rightUpdate.mesh).toBeDefined();
    expect(rightUpdate.mesh!.indices.length).toBeGreaterThan(0);
    expect(rightUpdate.data).toBeDefined();
    expect(g.get(bx, by, bz)).toBe(0);
    expect(hashGrid(g)).toBe(hashGrid(w.core.grid));
  });

  it('every chunk update is a full state: empty chunks carry no data and no mesh, and leave the mirror', async () => {
    const w = new FakeWorker(true);
    const client = new SimClient(w, { zone: FIXTURE_ZONE });
    await client.init();
    const before = client.mirror.chunkKeys().length;
    const r = await client.carve([sphere(8, 15, 5, 60)], 'charge');
    if ('stale' in r) throw new Error('unexpected stale');
    const empties = r.chunks.filter((u) => !u.data);
    expect(empties.length).toBeGreaterThan(0);
    for (const e of empties) {
      expect(e.mesh).toBeUndefined();
      const [cx, cy, cz] = client.mirror.unkey(e.key);
      expect(client.mirror.getChunk(cx, cy, cz)).toBeUndefined();
    }
    expect(client.mirror.chunkKeys().length).toBeLessThan(before);
    expect(client.mirror.takeDirty()).toEqual([]); // client drains the mirror's dirty set
  });
});

describe('hashGrid', () => {
  it('depends on contents, not on allocation order or empty chunks', () => {
    const a = new SparseGrid(0.5, [0, 0, 0], [96, 32, 32]);
    const b = new SparseGrid(0.5, [0, 0, 0], [96, 32, 32]);
    a.set(1, 1, 1, 2);
    a.set(70, 3, 3, 3);
    b.set(70, 3, 3, 3);
    b.set(1, 1, 1, 2);
    b.set(40, 0, 0, 5);
    b.set(40, 0, 0, 0); // chunk stays allocated but empty
    expect(hashGrid(a)).toBe(hashGrid(b));
    b.set(1, 1, 1, 3);
    expect(hashGrid(a)).not.toBe(hashGrid(b));
    expect(ZONE.voxel).toBe(0.5);
  });
});
