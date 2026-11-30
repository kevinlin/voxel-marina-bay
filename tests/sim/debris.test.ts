import RAPIER from '@dimforge/rapier3d-compat';
import type { RigidBody } from '@dimforge/rapier3d-compat';
import { Mesh, MeshBasicMaterial, Scene, Vector3 } from 'three';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZONE } from '../../src/config';
import { BODY_LIMIT, Debris, debrisHookPart } from '../../src/sim/debris';
import { meshIsland } from '../../src/sim/debris-mesh';
import { createSimCore } from '../../src/sim/sim.worker';
import { StaticColliders } from '../../src/sim/static-colliders';
import type { CarveShape, FromSim, GroundData, Island, Tower, Vec2, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M, MATERIALS } from '../../src/voxel/materials';

const dt = 1 / 60;
const land: GroundData = {
  land: [{ outer: [[-100, -100], [0, -100], [0, 100], [-100, 100]], holes: [] }],
  water: [], parks: [], construction: [], roads: [],
};
const towerFootprints: Record<Tower, Vec2[]> = {
  T1: [[-24, 0], [-8, 0], [-8, 16], [-24, 16]], T2: [], T3: [],
};

function cube(min: Vec3, size: Vec3 = [2, 2, 2], material: number = M.Concrete): Island {
  const data = new Uint8Array(size[0] * size[1] * size[2]).fill(material);
  const com: Vec3 = [min[0] + size[0] / 4, min[1] + size[1] / 4, min[2] + size[2] / 4];
  return { min, size, data, voxelSize: 0.5, mass: data.length * MATERIALS[material].density, com };
}

let world: RAPIER.World;
let scene: Scene;
let material: MeshBasicMaterial;
let debris: Debris;
let statics: StaticColliders;

beforeAll(async () => { await RAPIER.init(); });
beforeEach(() => {
  world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  scene = new Scene();
  material = new MeshBasicMaterial({ vertexColors: true });
  statics = new StaticColliders(RAPIER, world, land);
  debris = new Debris(RAPIER, world, scene, material, towerFootprints);
});
afterEach(() => {
  debris.clear();
  statics.clear();
  world.free();
  material.dispose();
});

function bodies(): RigidBody[] {
  const result: RigidBody[] = [];
  world.forEachRigidBody((body) => result.push(body));
  return result;
}

function advance(frames: number): CarveShape[] {
  const result: CarveShape[] = [];
  for (let i = 0; i < frames; i++) {
    const shapes = debris.step(dt);
    expect(shapes.length).toBeLessThanOrEqual(6);
    result.push(...shapes);
  }
  return result;
}

function expectPattern(mesh: Mesh, originalOrigin: Vec3, worldOrigin: Vector3, rotation: Mesh['quaternion']) {
  mesh.updateMatrixWorld();
  const p = mesh.geometry.getAttribute('position');
  const texPos = mesh.geometry.getAttribute('texPos');
  expect(texPos?.count).toBe(p.count);
  expect(texPos.itemSize).toBe(3);
  for (let i = 0; i < p.count; i++) {
    const local = new Vector3().fromBufferAttribute(p, i);
    expect(new Vector3().fromBufferAttribute(texPos, i).toArray()).toEqual(local.clone().add(new Vector3(...originalOrigin)).toArray());
    const expected = local.clone().applyQuaternion(rotation).add(worldOrigin);
    expect(mesh.localToWorld(local).distanceTo(expected)).toBeLessThan(0.0001);
  }
}

describe('Debris', () => {
  function concreteSlab(material: number = M.Concrete) {
    const grid = new SparseGrid(0.5, [-48, 2, 0], [32, 32, 32]);
    for (let z = 8; z < 16; z++) for (let x = 8; x < 16; x++) grid.set(x, 0, z, material);
    statics.applyChunks(grid, grid.takeDirty());
    return grid;
  }

  function elevatedSlab() {
    const origin: Vec3 = [-48, 2, 0];
    const grid = new SparseGrid(0.5, origin, [32, 32, 32]);
    for (let z = 8; z < 16; z++) for (let x = 8; x < 16; x++) grid.set(x, 12, z, M.Concrete);
    for (let z = 8; z < 10; z++) for (let x = 8; x < 10; x++) {
      grid.set(x, 0, z, M.Anchor);
      for (let y = 1; y < 12; y++) grid.set(x, y, z, M.Concrete);
    }
    const mirror = new SparseGrid(grid.voxelSize, origin, grid.dims);
    let reply: Extract<FromSim, { t: 'carved' }> | undefined;
    const core = createSimCore({ build: () => grid, post: (msg) => {
      if ('chunks' in msg) {
        for (const { key, data } of msg.chunks) mirror.setChunk(...mirror.unkey(key), data);
        statics.applyChunks(mirror, mirror.takeDirty());
      }
      if (msg.t === 'carved') reply = msg;
    } });
    core.handle({ t: 'init', zone: ZONE, gen: 0 });
    return (c: Vec3, r: number) => {
      core.handle({ t: 'carve', gen: 0, id: 1, cause: 'charge', shapes: [{ kind: 'sphere', c, r }] });
      if (!reply?.result.removedBounds) throw new Error('expected removedBounds in carved reply');
      return reply.result.removedBounds;
    };
  }

  it('a resting cube freezes', () => {
    debris.spawn(cube([-30, 6, 0], [8, 8, 8]));
    expect(debris.awakeCount()).toBe(1);
    expect(debris.movingBounds()).toEqual([{ min: [-30, 6, 0], max: [-26, 10, 4] }]);
    advance(240);
    const [body] = bodies();
    expect(debris.awakeCount()).toBe(0);
    expect(debris.movingBounds()).toEqual([]);
    expect(body.bodyType()).toBe(RAPIER.RigidBodyType.Fixed);
    expect(body.isCcdEnabled()).toBe(false);
    for (let i = 0; i < body.numColliders(); i++) expect(body.collider(i).activeEvents()).toBe(0);
  });

  it('freezes contact jitter bounded to the same place even when reported speeds stay high', () => {
    debris.spawn(cube([-30, 2.01, 0]));
    const [body] = bodies();
    for (let i = 0; i < 600 && body.isDynamic(); i++) {
      body.setLinvel({ x: i % 2 ? -0.6 : 0.6, y: 0, z: 0 }, true);
      debris.step(dt);
    }
    expect(body.translation().x).toBeCloseTo(-30, 1);
    expect(body.isFixed()).toBe(true);
  });

  it.each([{ x: 0.1, y: 0, z: 0 }, { x: 0, y: -0.1, z: 0 }])('keeps resolving slow travel at %j', (velocity) => {
    debris.spawn(cube([-30, 10, 0]));
    const [body] = bodies();
    body.setGravityScale(0, true);
    for (let i = 0; i < 480; i++) {
      body.setLinvel(velocity, true);
      debris.step(dt);
    }
    const p = body.translation();
    expect(Math.hypot(p.x + 30, p.y - 10)).toBeGreaterThan(0.75);
    expect(body.isDynamic()).toBe(true);
  });

  it('lets 200 voxels of rubble rest on concrete for ten seconds without crushing it', () => {
    concreteSlab();
    debris.spawn(cube([-43.5, 2.51, 4.5], [5, 8, 5]));
    expect(advance(600)).toEqual([]);
    expect(bodies()[0].isFixed()).toBe(true);
    expect(bodies()[0].worldCom().y).toBeCloseTo(4.5, 1);
  });

  it('crushes concrete under a sustained heavy load at most four times per simulated second', () => {
    concreteSlab();
    debris.spawn(cube([-47, 2.51, 1], [20, 20, 20], M.Steel));
    const frames: number[] = [];
    for (let i = 0; i < 60; i++) {
      const shapes = advance(1);
      if (!shapes.length) continue;
      expect(shapes).toHaveLength(1);
      expect(shapes[0]).toMatchObject({ kind: 'sphere', r: 1.5 });
      expect(shapes[0].c[1]).toBeGreaterThanOrEqual(2);
      expect(shapes[0].c[1]).toBeLessThanOrEqual(2.5);
      frames.push(i);
    }
    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(frames.length).toBeLessThanOrEqual(4);
    for (let i = 1; i < frames.length; i++) expect(frames[i] - frames[i - 1]).toBeGreaterThanOrEqual(15);
    advance(180);
    expect(bodies()[0].isFixed()).toBe(true);
    expect(advance(60)).toEqual([]);
  });

  it('wakes when its support is carved', () => {
    const cut = elevatedSlab();
    debris.spawn(cube([-42, 8.51, 6]));
    advance(360);
    const [body] = bodies();
    expect(body.isFixed()).toBe(true);
    const y = body.worldCom().y;

    const bounds = cut([-41.5, 8.25, 6.5], 1.5);
    debris.wakeInBox(bounds.min, bounds.max);
    expect(body.isDynamic()).toBe(true);
    debris.step(dt);
    expect(body.linvel().y).toBeLessThan(0);
    advance(59);
    expect(body.worldCom().y).toBeLessThan(y - 0.5);
  });

  it('wakes when a remote cut releases its support in the same reply', () => {
    const cut = elevatedSlab();
    debris.spawn(cube([-42, 8.51, 6]));
    advance(240);
    const [body] = bodies();
    expect(body.isFixed()).toBe(true);

    const bounds = cut([-43.5, 3.25, 4.5], 0.8);
    expect(bounds.max[1]).toBe(8.5);
    // Allow for the Rapier contact margin, as Game.handleReply does.
    debris.wakeInBox(bounds.min, [bounds.max[0], bounds.max[1] + 1, bounds.max[2]]);
    expect(body.isDynamic()).toBe(true);
  });

  it('a frozen pile falls when its base piece is evicted', () => {
    debris.spawn(cube([-42, 2.01, -2], [6, 2, 6]));
    advance(240);
    debris.spawn(cube([-42, 3.01, -2], [6, 3, 6]));
    advance(240);
    debris.spawn(cube([-42, 4.51, -2], [6, 3, 6]));
    advance(300);
    const [base, middle, top] = bodies().sort((a, b) => a.translation().y - b.translation().y);
    expect([base, middle, top].every((body) => body.isFixed())).toBe(true);
    expect(top.worldCom().y).toBeCloseTo(5.25, 1);
    for (let i = 0; i < BODY_LIMIT - 2; i++) debris.spawn(cube([10_000 + i * 4, 20, 0], [6, 3, 6]));
    expect(base.isValid()).toBe(false);
    expect(middle.isDynamic()).toBe(true);
    expect(top.isDynamic()).toBe(true);
    const y = top.worldCom().y;
    advance(30);
    expect(top.worldCom().y).toBeLessThan(y - 0.5);
  });

  it('wakes in a blast', () => {
    debris.spawn(cube([-30, 2.01, 0]));
    debris.spawn(cube([-20, 2.01, 0]));
    advance(240);
    const [near, far] = bodies().sort((a, b) => a.translation().x - b.translation().x);
    expect(near.isFixed() && far.isFixed()).toBe(true);
    debris.wakeNear([-35.9, 2.5, 0.5], 6);
    expect(near.isDynamic()).toBe(true);
    expect(near.isCcdEnabled()).toBe(true);
    expect(near.collider(0).activeEvents()).toBe(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS);
    expect(far.isFixed()).toBe(true);
    expect(debris.awakeCount()).toBe(1);
  });

  it('wakes on an energetic hit from moving debris', () => {
    debris.spawn(cube([-40, 2.01, 0], [4, 4, 4]));
    advance(240);
    const [stationary] = bodies();
    expect(stationary.isFixed()).toBe(true);
    debris.spawn(cube([-46, 2.5, 0], [4, 4, 4], M.Steel));
    const striker = bodies().find((body) => body.isDynamic())!;
    striker.setLinvel({ x: 36, y: 0, z: 0 }, true);
    advance(12);
    expect(stationary.isDynamic()).toBe(true);
  });

  it('a resting heavy piece stops crushing', () => {
    concreteSlab(M.Anchor);
    debris.spawn(cube([-44, 2.51, 4], [10, 20, 10], M.Steel));
    advance(240);
    expect(bodies()[0].isFixed()).toBe(true);
    expect(advance(300)).toEqual([]);
  });

  it('water test is O(1)', () => {
    const sample = cube([30, 5, 0], [20, 20, 20]);
    // The empty corner dips under before any solid part of the piece does.
    sample.data.fill(0);
    for (let i = 0; i < sample.data.length; i++) {
      const x = i % 20, y = Math.floor(i / 20) % 20;
      if (x <= 2 || y >= 17) sample.data[i] = M.Concrete;
    }
    debris.spawn(sample);
    const [body] = bodies();
    body.setRotation({ x: 0, y: 0, z: -Math.sin(Math.PI / 8), w: Math.cos(Math.PI / 8) }, true);
    const positions = (scene.children[0] as Mesh).geometry.getAttribute('position');
    const reads = [vi.spyOn(positions, 'getX'), vi.spyOn(positions, 'getY'), vi.spyOn(positions, 'getZ')];
    debris.step(dt);
    expect(body.linearDamping()).toBe(0);
    body.setTranslation({ x: 30, y: 0.75, z: 0 }, true);
    debris.step(dt);
    expect(body.linearDamping()).toBe(3);
    // The first dip computes the piece's mesh extrema once (lazily, not at spawn); every later step is O(1).
    reads.forEach((spy) => spy.mockClear());
    debris.step(dt);
    expect(body.linearDamping()).toBe(3);
    expect(reads.reduce((total, spy) => total + spy.mock.calls.length, 0)).toBeLessThanOrEqual(8);
    reads.forEach((spy) => spy.mockRestore());
  });

  it('settles a 10³ island from 20 m on the land trimesh within five seconds', () => {
    debris.spawn(cube([-20, 20, 0], [10, 10, 10]));
    expect(advance(300)).toEqual([]);
    const [body] = bodies();
    expect(body.isFixed()).toBe(true);
    expect(body.worldCom().y).toBeCloseTo(4.5, 1);
  });

  it('splashes once and settles at −6 m on the water side of the shoreline', () => {
    const splashes: Vec3[] = [];
    debris.onEvent((event) => { if (event.kind === 'splash') splashes.push(event.p); });
    debris.spawn(cube([-2, 10, 0]));
    debris.spawn(cube([1, 10, 0]));
    advance(600);
    const [onLand, inWater] = bodies().sort((a, b) => a.worldCom().x - b.worldCom().x);
    expect(onLand.worldCom().y).toBeCloseTo(2.5, 1);
    expect(inWater.worldCom().y).toBeCloseTo(-5.5, 1);
    expect(inWater.linearDamping()).toBeGreaterThan(onLand.linearDamping());
    expect(inWater.angularDamping()).toBeGreaterThan(onLand.angularDamping());
    expect(splashes).toHaveLength(1);
    expect(splashes[0][0]).toBeGreaterThan(0);
    expect(splashes[0][1]).toBe(0);
  });

  it('removes the smallest bodies as dust when 400 islands spawn', () => {
    let shatters = 0;
    debris.onEvent((event) => { if (event.kind === 'shatter') shatters++; });
    debris.spawn(cube([0, 20, 0], [1, 1, 1], M.Steel));
    const smallest = bodies()[0];
    for (let i = 1; i < 400; i++) debris.spawn(cube([i * 2, 20, 0], [2, 2, 2], M.Foliage));
    expect(smallest.isValid()).toBe(false);
    expect(debris.count()).toBe(BODY_LIMIT);
    expect(bodies()).toHaveLength(BODY_LIMIT);
    expect(scene.children).toHaveLength(BODY_LIMIT);
    expect(shatters).toBe(400 - BODY_LIMIT);
  });

  it.each(['NaN velocity', 'outside WORLD_BOX', 'below −50 m'])('removes a body with %s in one step', (problem) => {
    debris.spawn(cube([0, 15, 0]));
    const [body] = bodies();
    if (problem === 'NaN velocity') body.setLinvel({ x: NaN, y: 0, z: 0 }, true);
    if (problem === 'outside WORLD_BOX') body.setTranslation({ x: 10_000, y: 15, z: 0 }, true);
    if (problem === 'below −50 m') body.setTranslation({ x: 0, y: -60, z: 0 }, true);
    expect(debris.step(dt)).toEqual([]);
    expect(debris.count()).toBe(0);
    expect(body.isValid()).toBe(false);
    expect(scene.children).toHaveLength(0);
  });

  it('emits one shatter per face-connected glass cluster and strips glass from geometry and physics', () => {
    const sample = cube([0, 20, 0], [5, 1, 1], M.Glass);
    sample.data[2] = M.Concrete;
    sample.mesh = meshIsland(sample, false);
    const shatters: Vec3[] = [];
    debris.onEvent((event) => { if (event.kind === 'shatter') shatters.push(event.p); });
    debris.spawn(sample);
    const mesh = scene.children[0] as Mesh;
    expect(mesh.geometry.getAttribute('position').array).toBe(sample.mesh.positions);
    expect(shatters).toEqual([[0.5, 20.25, 0.25], [2, 20.25, 0.25]]);
    expect(bodies()[0].mass()).toBeCloseTo(MATERIALS[M.Concrete].density);
    expect(bodies()[0].worldCom().x).toBeCloseTo(1.25);
    expect(mesh.geometry.boundingBox?.getSize(mesh.position.clone()).x).toBeCloseTo(0.5);
    expect(mesh.geometry.getAttribute('color').normalized).toBe(true);
    expect(sample.data[0]).toBe(M.Glass);
    debris.spawn(cube([0, 25, 0], [2, 2, 2], M.Glass));
    expect(shatters).toHaveLength(3);
    expect(debris.count()).toBe(1);
  });

  it('keeps glass on large islands until hard contact creates small fragments', () => {
    const island = cube([-70, 15, 0], [28, 28, 28]);
    island.data.fill(M.Glass, 0, 28 * 28); // one glass skin at the original minimum Z
    island.mass += 28 * 28 * (MATERIALS[M.Glass].density - MATERIALS[M.Concrete].density);
    const shatters: Vec3[] = [];
    debris.onEvent((event) => { if (event.kind === 'shatter') shatters.push(event.p); });
    debris.spawn(island);
    expect(shatters).toEqual([]);
    expect(bodies()[0].mass()).toBeCloseTo(island.mass, 1);
    expect((scene.children[0] as Mesh).geometry.boundingBox?.min.z).toBe(0);

    for (let i = 0; debris.count() === 1 && i < 300; i++) debris.step(dt);
    expect(debris.count()).toBe(2);
    expect(shatters[0][1]).toBeCloseTo(2, 0);
    expect(shatters).toHaveLength(3); // impact and one glass cluster from each half
    expect(bodies().reduce((mass, body) => mass + body.mass(), 0)).toBeCloseTo(island.mass - 28 * 28 * MATERIALS[M.Glass].density, 1);
    expect(scene.children.every((mesh) => (mesh as Mesh).geometry.boundingBox!.min.z >= 0.5)).toBe(true);
  });

  it('carves the fixture tower at a real contact and keeps the six strongest impacts', () => {
    const grid = new SparseGrid(0.5, [-48, 2, 0], [96, 48, 32]);
    for (let i = 0; i < 8; i++) {
      const x = 12 * i;
      for (let z = 0; z < 10; z++) for (let y = 0; y < 36; y++) for (let dx = 0; dx < 10; dx++) {
        grid.set(x + dx, y, z, M.Concrete);
      }
      // Equal size, drop distance and touchdown frame. Only the material (mass) differs.
      debris.spawn(cube([-47.5 + i * 6, 27, 0.5], [8, 8, 8], i < 2 ? M.Concrete : M.Steel));
    }
    statics.applyChunks(grid, grid.chunkKeys());
    const shapes = advance(160);
    expect(shapes).toHaveLength(6);
    expect(shapes.every((shape) => shape.kind === 'sphere' && Math.abs(shape.c[1] - 20) < 2)).toBe(true);
    expect(shapes.every((shape) => shape.c[0] >= -36 && shape.c[2] >= 0 && shape.c[2] <= 5)).toBe(true);
    const hook = debrisHookPart(debris, () => grid);
    expect(hook.stats?.().impactCarves).toBe(6);
    expect(hook.stats?.().bodies).toBe(8);
  });

  it('fractures a large body on landing and retains both halves in the simulation', () => {
    const island = cube([-50, 22, 0], [24, 4, 4]);
    debris.spawn(island);
    let frames = 0;
    while (debris.count() === 1 && frames++ < 240) debris.step(dt);
    expect(bodies()).toHaveLength(2);
    expect(scene.children).toHaveLength(2);
    expect(bodies().reduce((mass, body) => mass + body.mass(), 0)).toBeCloseTo(island.mass, 1);
    expect(bodies().map((body) => body.worldCom().x).sort((a, b) => a - b)).toEqual([
      expect.closeTo(-47, 1), expect.closeTo(-41, 1),
    ]);
    expect(advance(240)).toEqual([]);
    expect(bodies().every((body) => body.isFixed())).toBe(true);
  });

  it('keeps the source world pattern on a translated, rotated island and both impact fragments', () => {
    const island = cube([-50, 22, 3], [24, 4, 4]);
    island.mesh = meshIsland(island);
    debris.spawn(island);
    const parent = scene.children[0] as Mesh;
    const [body] = bodies();
    // A quarter turn about Y leaves the box level for the impact while changing its horizontal axes.
    const rotation = parent.quaternion.clone().set(0, Math.SQRT1_2, 0, Math.SQRT1_2);
    body.setRotation(rotation, true);
    body.setTranslation({ x: -45, y: 22, z: 8 }, true);
    debris.step(dt);
    expect(parent.geometry.getAttribute('position').array).toBe(island.mesh.positions);
    expectPattern(parent, island.min, new Vector3().copy(body.translation()), rotation);
    let frames = 0;
    while (debris.count() === 1 && frames++ < 240) debris.step(dt);
    expect(scene.children).toHaveLength(2);
    for (const [i, mesh] of (scene.children as Mesh[]).entries()) {
      const offset = i * 6;
      const worldOrigin = new Vector3(offset, 0, 0).applyQuaternion(parent.quaternion).add(parent.position);
      expectPattern(mesh, [-50 + offset, 22, 3], worldOrigin, parent.quaternion);
    }
  });

  it('traces a fast lateral impact on a one-voxel wall against the struck face', () => {
    world.gravity.y = 0;
    const grid = new SparseGrid(0.5, [0, 8, 0], [32, 32, 32]);
    for (let y = 0; y < 32; y++) for (let z = 0; z < 32; z++) grid.set(0, y, z, M.Concrete);
    statics.applyChunks(grid, grid.takeDirty());
    debris.spawn(cube([-6, 12, 4], [8, 8, 8], M.Steel));
    const [body] = bodies();
    body.setLinvel({ x: 100, y: 0, z: 0 }, true);
    const hits = advance(8);
    expect(hits).toHaveLength(1);
    expect(hits[0].c[0]).toBeCloseTo(0, 1);
    expect(hits[0].c[1]).toBeGreaterThan(11.5);
    expect(body.worldCom().x).toBeLessThan(0);
  });

  it('does not re-carve the same impact patch while its collider is unchanged', () => {
    world.gravity.y = 0;
    const grid = new SparseGrid(0.5, [0, 8, 0], [32, 32, 32]);
    for (let y = 0; y < 32; y++) for (let z = 0; z < 32; z++) grid.set(0, y, z, M.Concrete);
    statics.applyChunks(grid, grid.takeDirty());
    const start = { x: -4.05, y: 12, z: 4 };
    debris.spawn(cube([start.x, start.y, start.z], [8, 8, 8], M.Steel));
    const [body] = bodies();
    function strike() {
      body.setTranslation(start, true);
      body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      body.setLinvel({ x: 100, y: 0, z: 0 }, true);
      return advance(2);
    }
    expect(strike()).toHaveLength(1);
    expect(strike()).toEqual([]);
    grid.set(0, 0, 0, M.Air);
    statics.applyChunks(grid, grid.takeDirty());
    expect(strike()).toHaveLength(1);
  });

  it('follows the roof through a fall and a fracture; standingTop ignores debris', () => {
    const grid = new SparseGrid(0.5, [-24, 0, 0], [64, 400, 32]);
    grid.set(2, 160, 2, M.Concrete); // a standing stump inside T1's footprint, top at 80.5 m
    const hook = debrisHookPart(debris, () => grid);
    expect(hook.roofTop?.('T1')).toBe(80.5); // nothing detached yet: the standing top

    debris.spawn(cube([-40, 180, 4], [48, 20, 8])); // 24 m long, reaches 190 m, overlaps T1 from x = -24
    expect(hook.roofTop?.('T1')).toBeCloseTo(189.75, 5);
    expect(hook.standingTop?.('T1')).toBe(80.5);

    advance(600); // falls ~180 m onto the land at +2 and fractures on landing
    expect(bodies().length).toBeGreaterThanOrEqual(2);
    const roof = hook.roofTop?.('T1') ?? NaN;
    expect(roof).toBeGreaterThan(1);
    expect(roof).toBeLessThan(15);
    expect(hook.standingTop?.('T1')).toBe(80.5);
    expect(hook.trackedTop?.('T1')).toBe(80.5); // the stump dominates trackedTop; roofTop tells the roof apart

    debris.clear();
    expect(hook.roofTop?.('T1')).toBe(80.5); // markers go with the debris
  });

  it('tracks a tagged body after leaving the footprint and reads the current mirror on reset', () => {
    let grid = new SparseGrid(0.5, [-24, 150, 0], [64, 100, 32]);
    grid.set(2, 2, 2, M.Concrete);
    grid.set(3, 80, 2, M.Concrete);
    grid.set(40, 95, 2, M.Concrete);
    const hook = debrisHookPart(debris, () => grid);
    expect(hook.trackedTop?.('T1')).toBe(190.5);
    expect(hook.towerVoxels?.('T1')).toBe(2);
    expect(hook.deckVoxelsAbove?.('T1')).toBe(1);

    debris.spawn({ ...cube([-8.5, 200, 6]), tip: [0, 0, 0.2] }); // only the edge of this island overlaps T1
    debris.spawn(cube([30, 215, 0]));
    expect(bodies()[0].angvel().z).toBeCloseTo(0.2);
    bodies()[0].setLinvel({ x: 60, y: 0, z: 0 }, true);
    advance(60);
    expect(bodies()[0].worldCom().x).toBeGreaterThan(10);
    expect(hook.trackedTop?.('T1')).toBeGreaterThan(191);
    expect(hook.trackedTop?.('T1')).toBeLessThan(200);

    debris.clear();
    grid = new SparseGrid(0.5, [-24, 150, 0], [64, 100, 32]);
    expect(hook.trackedTop?.('T1')).toBe(0);
    expect(hook.stats?.().bodies).toBe(0);
    expect(hook.stats?.().impactCarves).toBe(0);
  });

  it('clear disposes the debris geometry, bodies and attached colliders and permits another spawn', () => {
    debris.spawn(cube([0, 20, 0]));
    debris.spawn(cube([4, 20, 0]));
    const meshes = scene.children as Mesh[];
    let disposals = 0;
    for (const mesh of meshes) mesh.geometry.addEventListener('dispose', () => { disposals++; });
    debris.clear();
    expect(debris.count()).toBe(0);
    expect(bodies()).toHaveLength(0);
    expect(world.colliders.len()).toBe(2);
    expect(scene.children).toHaveLength(0);
    expect(disposals).toBe(2);
    debris.spawn(cube([0, 20, 0]));
    advance(1);
    expect(debris.count()).toBe(1);
  });
});
