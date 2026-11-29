import { MeshBasicMaterial, Scene } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Activator } from '../../src/game/activation';
import { createGameHook, createReadiness, Game } from '../../src/game/hook-wiring';
import { GameLoop } from '../../src/game/loop';
import { BackdropIndex, raycastWorld } from '../../src/game/raycast';
import { BackdropTiles } from '../../src/render/backdrop-tiles';
import { SimClient, type SimWorkerLike } from '../../src/sim/client';
import type { Debris } from '../../src/sim/debris';
import type { ChunkUpdate, Footprint, FromSim, ToSim, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';

const A = 'osm:way/1', B = 'osm:way/2', C = 'osm:way/3';
const origin: Vec3 = [300, 0, 0];
const from: Vec3 = [301, 6.25, 5.25], dir: Vec3 = [1, 0, 0];

class FakeWorker implements SimWorkerLike {
  onmessage: SimWorkerLike['onmessage'] = null;
  sent: ToSim[] = [];
  inbox: ToSim[] = [];
  postMessage(msg: ToSim) { this.sent.push(msg); this.inbox.push(msg); }
  step(chunks: ChunkUpdate[] = []) {
    const req = this.inbox.shift()!;
    const { gen } = req;
    let reply: FromSim;
    switch (req.t) {
      case 'init':
      case 'reset':
        reply = { t: req.t === 'init' ? 'ready' : 'reset-done', gen, chunks, voxels: 0, hash: 0 };
        break;
      case 'activate':
        reply = { t: 'activated', gen, id: req.id, ids: req.items.map((item) => item.id), chunks };
        break;
      case 'carve':
        reply = { t: 'carved', gen, id: req.id, chunks, islands: [], result: { removed: 0, byMaterial: {}, region: { min: [0, 0, 0], max: [-1, -1, -1] } } };
        break;
    }
    this.onmessage?.({ data: reply });
  }
}

function fixtureChunks(...boxes: [min: Vec3, max: Vec3][]): ChunkUpdate[] {
  const grid = new SparseGrid(0.5, origin, [64, 64, 64]);
  for (const [min, max] of boxes) {
    const a = grid.toVoxel(min), b = grid.toVoxel(max);
    for (let z = a[2]; z < b[2]; z++) for (let y = a[1]; y < b[1]; y++) for (let x = a[0]; x < b[0]; x++) {
      grid.set(x, y, z, M.Concrete);
    }
  }
  return grid.chunkKeys().map((key) => ({ key, data: grid.getChunk(...grid.unkey(key)) }));
}
const facade = () => fixtureChunks([[305, 2, 2], [308, 12, 8]]);
const neighbour = () => fixtureChunks([[313, 2, 2], [316, 12, 8]]);
const opening = () => fixtureChunks([[305, 2, 2], [308, 4, 8]], [[310, 2, 2], [311, 12, 8]]);

async function rig() {
  const worker = new FakeWorker();
  const client = new SimClient(worker, { zone: { voxel: 0.5, min: origin, max: [332, 32, 32] } });
  const footprints: Footprint[] = [304, 312].map((x, i) => ({
    osm: `way/${i + 1}`, outer: [[x, 2], [x + 6, 2], [x + 6, 8], [x, 8]], holes: [],
    height: 10, minHeight: 0, kind: 'office', seed: 1,
  }));
  footprints.push({ ...footprints[1], osm: 'way/3', minHeight: 10, height: 16 });
  const index = new BackdropIndex(footprints);
  const tiles = new BackdropTiles(new Scene(), new MeshBasicMaterial());
  for (const [i, id] of [A, B, C].entries()) {
    const x = i === 0 ? 304 : 312;
    tiles.add([i, 0], {
      positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), normals: new Int8Array(9),
      colors: new Uint8Array(12), indices: Uint32Array.of(0, 1, 2),
    }, [{ id, start: 0, count: 3, min: [x, i === 2 ? 12 : 2, 2], max: [x + 6, i === 2 ? 18 : 12, 8] }]);
  }
  const activator = new Activator({ client, tiles, index: () => index, footprints });
  const movingBounds = vi.fn<Debris['movingBounds']>(() => []);
  const debris = { movingBounds, onEvent() {}, clear() {}, step: () => [] } as unknown as Debris;
  const game = new Game({
    client, activator, debris, tools: { backdrop: index },
    meshes: { apply() {}, drawCalls: () => 0 }, statics: { applyChunks() {}, clear() {} },
    particles: { explosion() {}, carve() {}, glass() {}, handleEvent() {}, clear() {} },
    audio: { play() {}, stopAll() {} }, hud: { addDamage() {}, reset() {}, setCharges() {}, destroyed: 0, bill: 0 },
    listener: () => from,
  });
  const { hook, wire } = createGameHook(createReadiness());
  wire(game, new GameLoop({ step: (dt) => game.step(dt), busy: () => game.busy(), settle: () => game.settled() }));
  const ready = client.init();
  worker.step();
  await ready;
  await game.loadColliders();
  return { worker, client, index, tiles, game, hook, movingBounds, activator };
}

describe('first-hit lifecycle', () => {
  it('a backdrop rocket activates, re-casts, then carves', async () => {
    const { game, hook, tiles, worker } = await rig();
    const rocket = game.tools.fireRocket(from, dir)!;
    expect(hook.lastHit()).toMatchObject({ backdrop: true, item: A, p: [expect.closeTo(304, 6), 6.25, 5.25] });
    expect(worker.sent.map((m) => m.t)).toEqual(['init', 'activate']);
    expect(game.busy()).toBe(true);
    expect(tiles.visible(A)).toBe(true);
    worker.step(facade());
    expect(worker.sent.at(-1)).toMatchObject({ t: 'carve', shapes: [{ c: [305.5, 6.25, 5.25] }] });
    worker.step();
    await rocket.carved;
    await game.settled();
    expect(hook.activated()).toEqual([A]);
    expect(tiles.visible(A)).toBe(false);
    expect(hook.lastHit()).toEqual({ backdrop: true, item: A, p: [305, 6.25, 5.25] });
  });

  it("the re-cast ignores a neighbour outside the item's bounds", async () => {
    const { game, worker, client, index } = await rig();
    const placed = game.tools.use('charge', from, dir);
    expect(worker.inbox[0]?.t).toBe('activate');
    worker.step(opening());
    expect(await placed).toBe(false);
    expect(raycastWorld(client.mirror, index, from, dir, 20)).toMatchObject({ backdrop: false, point: [310, 6.25, 5.25] });
    expect(game.tools.charges()).toHaveLength(0);
  });

  it('a miss through an opening', async () => {
    const { game, worker } = await rig();
    const rocket = game.tools.fireRocket(from, dir)!;
    const placed = game.tools.use('charge', from, dir);
    expect(rocket.backdrop).toBe(true);
    expect(worker.inbox[0]?.t).toBe('activate');
    worker.step(opening());
    expect(worker.sent.at(-1)).toMatchObject({ t: 'activate', items: [{ id: B }] }); // the blast reaches B
    worker.step(fixtureChunks([[305, 2, 2], [308, 4, 8]], [[310, 2, 2], [311, 12, 8]], [[313, 2, 2], [316, 12, 8]]));
    expect(worker.sent.at(-1)).toMatchObject({ t: 'carve', shapes: [{ c: [310.5, 6.25, 5.25] }] });
    worker.step();
    await rocket.carved;
    expect(await placed).toBe(false);

    const falling = await rig();
    falling.game.tools.use('satchel', [304.25, 12.5, 5.25], [0, -1, 0]);
    falling.game.step(0.05);
    expect(falling.worker.inbox[0]?.t).toBe('activate');
    falling.game.step(0.5);
    expect(falling.game.tools.satchelsLanded()).toBe(0);
    falling.worker.step(opening());
    await falling.game.settled();
    falling.game.step(1);
    expect(falling.game.tools.satchelsLanded()).toBe(0);
    expect(falling.game.tools.satchelsLive()).toBe(0); // resumed falling below the bay floor
  });

  it('a charge on a backdrop item is placed after activation with depth from the filled mirror', async () => {
    const { game, worker } = await rig();
    const placed = game.tools.use('charge', from, dir);
    expect(game.tools.charges()).toHaveLength(0);
    expect(worker.inbox[0]?.t).toBe('activate');
    worker.step(facade());
    expect(await placed).toBe(true);
    expect(game.tools.charges()[0]).toMatchObject({ p: [305, 6.25, 5.25], n: [-1, 0, 0], depth: expect.closeTo(3.15, 1) });
  });

  it('hit order', async () => {
    const { game, worker, activator } = await rig();
    const ready = activator.ensure([B]);
    worker.step(fixtureChunks([[313, 2, 2], [316, 12, 8]]));
    await ready;
    game.use('cannon', from, dir);
    const rocket = game.tools.fireRocket(from, dir)!;
    const later = game.tools.fireRocket([320, 6.25, 5.25], [-1, 0, 0])!;
    expect(later.backdrop).toBe(false);
    expect(worker.sent.slice(2).map((m) => m.t)).toEqual(['activate']);
    worker.step(fixtureChunks([[305, 2, 2], [308, 12, 8]], [[313, 2, 2], [316, 12, 8]]));
    worker.step();
    worker.step();
    worker.step();
    expect(worker.sent.slice(2)).toMatchObject([
      { t: 'activate', items: [{ id: A }] }, { t: 'carve', cause: 'charge' },
      { t: 'carve', cause: 'rocket', shapes: [{ c: [305.5, 6.25, 5.25] }] },
      { t: 'carve', cause: 'rocket', shapes: [{ c: [315.5, 6.25, 5.25] }] },
    ]);
    await Promise.all([rocket.carved, later.carved, game.settled()]);
  });

  it('a first-hit blast activates an already-queued neighbour before it carves', async () => {
    const { game, worker, activator } = await rig();
    const rocket = game.tools.fireRocket(from, dir)!;
    const other = game.sim.carve([{ kind: 'sphere', c: [325, 5, 5], r: 1 }], 'rocket');
    const ready = activator.ensure([B]);
    worker.step(opening());
    expect(worker.sent.at(-1)).toMatchObject({ t: 'activate', items: [{ id: B }] });
    worker.step(fixtureChunks([[310, 2, 2], [311, 12, 8]], [[313, 2, 2], [316, 12, 8]]));
    expect(worker.sent.at(-1)).toMatchObject({ t: 'carve', shapes: [{ c: [310.5, 6.25, 5.25] }] });
    worker.step();
    expect(worker.sent.at(-1)).toMatchObject({ t: 'carve', shapes: [{ c: [325, 5, 5] }] });
    worker.step();
    await Promise.all([rocket.carved, ready, other, game.settled()]);
  });

  it('a continued shot keeps an already-queued support ahead of its elevated target', async () => {
    const { game, worker, activator } = await rig();
    const rocket = game.tools.fireRocket([301, 8.25, 5.25], [1, 0.6, 0])!;
    const other = game.sim.carve([{ kind: 'sphere', c: [325, 5, 5], r: 1 }], 'rocket');
    const support = activator.ensure([B]);
    const elevated = activator.ensure([C]);
    worker.step();
    expect(worker.sent.at(-1)).toMatchObject({ t: 'activate', items: [{ id: B }] });
    worker.step(neighbour());
    expect(worker.sent.at(-1)).toMatchObject({ t: 'activate', items: [{ id: C }] });
    worker.step(fixtureChunks([[313, 2, 2], [316, 18, 8]]));
    expect(worker.sent.at(-1)).toMatchObject({ t: 'carve', shapes: [{ c: [313.5, expect.closeTo(15.45, 6), 5.25] }] });
    worker.step();
    worker.step();
    await Promise.all([rocket.carved, support, elevated, other, game.settled()]);
  });

  it('reset during a pending cannon hit', async () => {
    const { game, worker, index, tiles, hook } = await rig();
    const restore = vi.spyOn(tiles, 'showAll');
    const restoreIndex = vi.spyOn(index, 'showAll');
    game.use('cannon', from, dir);
    expect(game.busy()).toBe(true);
    const reset = hook.reset();
    worker.step(facade()); // late, from the previous generation
    worker.step();
    await reset;
    await game.settled();
    expect(worker.sent.map((m) => m.t)).toEqual(['init', 'activate', 'reset']);
    expect(tiles.visible(A)).toBe(true);
    expect(hook.activated()).toEqual([]);
    expect(restore).toHaveBeenCalledOnce();
    expect(restoreIndex).toHaveBeenCalledOnce();
    expect(game.busy()).toBe(false);
  });

  it('second rocket hits the grid', async () => {
    const { game, worker } = await rig();
    game.tools.fireRocket(from, dir);
    worker.step(facade());
    worker.step();
    await game.settled();
    expect(game.tools.fireRocket(from, dir)).toMatchObject({ backdrop: false, p: [305, 6.25, 5.25] });
    worker.step();
  });

  it('moving debris at grade does not activate what it touches', async () => {
    const { game, worker, movingBounds, hook } = await rig();
    movingBounds.mockReturnValue([{ min: [313, 3, 3], max: [314, 4, 4] }]); // within 3 m of the land (2 m)
    game.step(1 / 60);
    expect(worker.sent.slice(1)).toEqual([]);
    expect(hook.activated()).toEqual([]);
  });

  it('moving debris activates what it touches', async () => {
    const { game, worker, movingBounds, hook } = await rig();
    movingBounds.mockReturnValue([{ min: [313, 6, 3], max: [314, 7, 4] }]);
    game.step(1 / 60);
    game.step(1 / 60);
    expect(worker.sent.slice(1)).toMatchObject([{ t: 'activate', items: [{ id: B }] }]);
    worker.step(neighbour());
    game.step(1 / 60);
    expect(worker.sent.slice(1)).toHaveLength(1);
    expect(hook.activated()).toEqual([B]);
  });
});
