import RAPIER from '@dimforge/rapier3d-compat';
import { MeshBasicMaterial, Scene } from 'three';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import buildingsText from '../../public/data/buildings.json?raw';
import { project } from '../../src/geo/project';
import { IR2 } from '../../src/landmarks/ir2';
import { mbs } from '../../src/landmarks/mbs';
import { PLAYER, spawnState } from '../../src/game/player';
import { BackdropIndex } from '../../src/game/raycast';
import { AIRSTRIKE, CANNON, CHARGE, MAX_CHARGES, METEOR, ROCKET, SATCHEL, Tools, cannonPath, legRing, mbsTowerFootprints, throughDepth, toolsHookPart, type ExplosionEvent, type ToolEvent, type ToolSim, type ToolsOptions } from '../../src/game/tools';
import { createHook } from '../../src/game/hook';
import { IR2_CROWN_Y, ir2HookPart, ir2StandingTop } from '../../src/game/hook-wiring';
import { carve, findFailures } from '../../src/sim/collapse';
import { Debris } from '../../src/sim/debris';
import type { CarveShape, Footprint, Island, MarinaTestHook, Vec2, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M, MATERIALS } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';
import { pointInRing } from '../../src/world/ground';
import { buildZone } from '../../src/world/zone';

interface Call { shapes: CarveShape[]; cause: 'rocket' | 'charge' }

/** Records every carve; with `apply` it also cuts the mirror with the real carve(), like the worker would. */
class FakeSim implements ToolSim {
  calls: Call[] = [];
  constructor(readonly mirror: SparseGrid, private readonly apply = false) {}
  async carve(shapes: CarveShape[], cause: 'rocket' | 'charge'): Promise<unknown> {
    this.calls.push({ shapes: shapes.map((s) => ({ ...s })), cause });
    if (this.apply) for (const s of shapes) carve(this.mirror, s, cause === 'rocket');
    return { removed: 0 };
  }
}

const mk = () => new SparseGrid(0.5, [-20, 0, -20], [160, 120, 160]);
const fillBox = (g: SparseGrid, a: Vec3, b: Vec3, m: number) => {
  for (let z = a[2]; z <= b[2]; z++) for (let y = a[1]; y <= b[1]; y++) for (let x = a[0]; x <= b[0]; x++) g.set(x, y, z, m);
};
const square = (cx: number, cz: number, half: number): Vec2[] => [[cx - half, cz - half], [cx + half, cz - half], [cx + half, cz + half], [cx - half, cz + half]];
const building = (osm: string, outer: Vec2[], height: number): Footprint => ({ osm, outer, holes: [], height, minHeight: 0, kind: 'office', seed: 1 });

/** The proxy starts at x = 10, the activated wall at x = 11. Release the reply explicitly. */
function backdropWall() {
  const sim = new FakeSim(mk());
  const backdrop = new BackdropIndex([building('way/9', square(15, 2, 5), 40)]);
  const item = 'osm:way/9';
  const explosions: ExplosionEvent[] = [];
  const replies: (() => void)[] = [];
  const activator: NonNullable<ToolsOptions['activator']> = {
    bounds: () => ({ min: [10, 2, -3], max: [20, 42, 7] }),
    ensure: (ids: string[], onApplied?: () => void) => new Promise((resolve) => {
      expect(ids).toEqual([item]);
      replies.push(() => { onApplied?.(); resolve('ok'); });
    }),
  };
  const tools = new Tools({ sim, backdrop, activator, onExplosion: (e) => explosions.push(e) });
  const apply = () => {
    fillBox(sim.mirror, [62, 4, 34], [69, 83, 53], M.Concrete);
    backdrop.hide([item]);
    for (const reply of replies.splice(0)) reply();
  };
  return { sim, tools, explosions, apply, item, replies };
}

/** A block at x 10..12 m, y 2..6 m, z 0..4 m. */
function wallWorld(apply = false) {
  const g = mk();
  fillBox(g, [60, 4, 40], [63, 11, 47], M.Concrete);
  return { g, sim: new FakeSim(g, apply) };
}

describe('rocket', () => {
  it('hits the zone and issues exactly one sphere carve with cause "rocket"', async () => {
    const { g, sim } = wallWorld();
    const tools = new Tools({ sim });
    const res = tools.fireRocket([0, 4.25, 2.25], [1, 0, 0])!;
    expect(res.backdrop).toBe(false);
    await res.carved;
    expect(sim.calls).toHaveLength(1);
    expect(sim.calls[0].cause).toBe('rocket');
    const [shape] = sim.calls[0].shapes;
    expect(sim.calls[0].shapes).toHaveLength(1);
    expect(shape.kind).toBe('sphere');
    if (shape.kind !== 'sphere') return;
    expect(shape.r).toBe(ROCKET.radius);
    expect(ROCKET.radius).toBe(2.5);
    // centred just inside the wall face at x = 10, so the blast bites into it instead of splashing on the surface
    expect(shape.c[0]).toBeGreaterThan(10);
    expect(shape.c[0]).toBeLessThan(11.5);
    expect(g.get(60, 8, 44)).toBe(M.Concrete); // the fake does not apply carves unless asked
    expect(tools.explosions()).toBe(1);
    expect(tools.lastHit()).toMatchObject({ backdrop: false });
    expect(tools.lastHit()!.p[0]).toBeCloseTo(10, 6);
  });

  it('a rocket at a backdrop footprint explodes immediately and carves the activated wall', async () => {
    const { tools, sim, explosions, apply, item } = backdropWall();
    const res = tools.fireRocket([0, 12, 2], [1, 0, 0])!;
    expect(res).toMatchObject({ backdrop: true });
    expect(res.p[0]).toBeCloseTo(10, 6);
    expect(sim.calls).toHaveLength(0);
    expect(explosions).toEqual([expect.objectContaining({ kind: 'rocket', backdrop: true })]);
    apply();
    await res.carved;
    expect(sim.calls).toMatchObject([{ cause: 'rocket', shapes: [{ c: [expect.closeTo(11.5, 6), 12, 2], r: ROCKET.radius }] }]);
    expect(explosions).toHaveLength(1);
    expect(tools.lastHit()).toEqual({ backdrop: true, item, p: [expect.closeTo(11, 6), 12, 2] });
  });

  it('a launched rocket re-casts beyond its collision step after activation', () => {
    const { tools, sim, apply } = backdropWall();
    tools.launchRocket([9, 12, 2], [1, 0, 0]);
    tools.update(1.5 / ROCKET.speed);
    expect(tools.rocketsInFlight()).toBe(0);
    expect(tools.explosions()).toBe(1);
    expect(sim.calls).toHaveLength(0);
    apply();
    expect(sim.calls[0].shapes[0].c).toEqual([expect.closeTo(11.5, 6), 12, 2]);
  });

  it('a miss returns null: no carve, no explosion, lastHit unchanged', () => {
    const { sim } = wallWorld();
    const tools = new Tools({ sim });
    expect(tools.fireRocket([0, 50, 0], [1, 0, 0])).toBeNull();
    expect(sim.calls).toHaveLength(0);
    expect(tools.explosions()).toBe(0);
    expect(tools.lastHit()).toBeNull();
  });

  it('a launched rocket flies at ~120 m/s and explodes when it reaches the wall', async () => {
    const { sim } = wallWorld();
    const tools = new Tools({ sim });
    tools.launchRocket([0, 4.25, 2.25], [1, 0, 0]);
    expect(tools.rocketsInFlight()).toBe(1);
    let frames = 0;
    while (tools.rocketsInFlight() > 0 && frames < 600) { tools.update(1 / 60); frames++; }
    // 10 m at 120 m/s = 5 frames (+1 for the frame it lands in)
    expect(ROCKET.speed).toBe(120);
    expect(frames).toBeGreaterThanOrEqual(5);
    expect(frames).toBeLessThanOrEqual(6);
    await Promise.resolve();
    expect(sim.calls).toHaveLength(1);
    expect(tools.explosions()).toBe(1);
  });

  it('a launched rocket cannot tunnel through a thin wall at 2 m per frame', () => {
    const g = mk();
    fillBox(g, [60, 0, 0], [60, 20, 79], M.Steel); // one voxel (0.5 m) thick
    const sim = new FakeSim(g);
    const tools = new Tools({ sim });
    tools.launchRocket([0, 4.25, 2.25], [1, 0, 0]);
    for (let i = 0; i < 20; i++) tools.update(1 / 60);
    expect(sim.calls).toHaveLength(1);
  });

  it('a rocket that flies out of range is discarded without exploding', () => {
    const { sim } = wallWorld();
    const tools = new Tools({ sim });
    tools.launchRocket([0, 50, 0], [1, 0, 0]);
    for (let i = 0; i < 1500; i++) tools.update(1 / 60);
    expect(tools.rocketsInFlight()).toBe(0);
    expect(sim.calls).toHaveLength(0);
    expect(tools.explosions()).toBe(0);
  });
});

describe('cutting charges', () => {
  const n: Vec3 = [-1, 0, 0];

  it('detonate() fires every charge as one slot batch (CHARGE width, 1.5 m high, cut through the wall) with cause "charge"', async () => {
    const { sim } = wallWorld();
    const tools = new Tools({ sim });
    for (let i = 0; i < 5; i++) tools.placeCharge([10, 3 + i * 0.5, 2], n);
    expect(tools.charges()).toHaveLength(5);
    await tools.detonate();
    expect(sim.calls).toHaveLength(1);
    expect(sim.calls[0].cause).toBe('charge');
    expect(sim.calls[0].shapes).toHaveLength(5);
    // the wall is 2 m thick (x 10..12): the slot goes through it and a skin past the far face
    const [shape] = sim.calls[0].shapes as Extract<CarveShape, { kind: 'slot' }>[];
    expect(shape).toMatchObject({ kind: 'slot', c: [10, 3, 2], normal: n, width: CHARGE.width, height: 1.5 });
    expect(shape.depth).toBeGreaterThanOrEqual(2);
    expect(shape.depth).toBeLessThan(2.5);
    expect([CHARGE.width, CHARGE.height, CHARGE.maxDepth]).toEqual([5, 1.5, 15]);
    expect(tools.charges()).toHaveLength(0);
    expect(tools.explosions()).toBe(5);
  });

  it('computes each charge\'s depth when it is placed, from the grid as it is then', async () => {
    const { g, sim } = wallWorld();
    const tools = new Tools({ sim });
    tools.placeCharge([10, 3, 2], n);
    const [c] = tools.charges();
    expect(c.depth).toBeGreaterThanOrEqual(2);
    expect(c.depth).toBeLessThan(2.5);
    fillBox(g, [64, 4, 40], [90, 11, 47], M.Concrete); // the wall grows after placement: the stored depth does not
    await tools.detonate();
    expect((sim.calls[0].shapes[0] as { depth: number }).depth).toBe(c.depth);
  });

  describe('throughDepth', () => {
    it('goes through a solid member to its far face and a little past it, whatever the normal', () => {
      const { g } = wallWorld();
      for (const [p, nn] of [[[10, 3, 2], [-1, 0, 0]], [[12, 3, 2], [1, 0, 0]], [[11, 6, 2], [0, 1, 0]]] as [Vec3, Vec3][]) {
        const d = throughDepth(g, p, nn, 5, 15);
        const thick = nn[1] ? 4 : 2; // the block is 2 m (x) by 4 m (y)
        expect(d).toBeGreaterThanOrEqual(thick);
        expect(d).toBeLessThan(thick + 0.5);
      }
    });

    it('treats a hollow member as one piece: two skins 8 m apart are cut through together', () => {
      const g = mk();
      fillBox(g, [60, 0, 40], [61, 11, 47], M.Concrete); // x 10..11
      fillBox(g, [76, 0, 40], [77, 11, 47], M.Concrete); // x 18..19
      expect(throughDepth(g, [10, 3, 2], [-1, 0, 0], 5, 15)).toBeCloseTo(9.25, 0);
    });

    it('stops at 15 m in a long member, and at the far face when that is nearer', () => {
      const g = mk();
      fillBox(g, [40, 0, 40], [150, 11, 47], M.Concrete); // x 0..55
      expect(throughDepth(g, [0, 3, 2], [-1, 0, 0], 5, 15)).toBe(15);
      expect(throughDepth(g, [0, 3, 2], [-1, 0, 0], 5, 8)).toBe(8);
    });

    it('cuts a token slot when there is nothing solid behind the point', () => {
      expect(throughDepth(mk(), [10, 3, 2], [-1, 0, 0], 5, 15)).toBe(1);
    });

    it('takes the deepest of three rays across the width, so a ragged far side is still cut through', () => {
      const g = mk();
      fillBox(g, [60, 0, 40], [63, 11, 47], M.Concrete); // 2 m thick...
      fillBox(g, [64, 0, 44], [71, 11, 47], M.Concrete); // ...with a 4 m bulge on the +z side only
      const d = throughDepth(g, [10, 3, 2], [-1, 0, 0], 6, 15); // the slot's local u axis for n = -x points along +z
      expect(d).toBeGreaterThan(5.5);
    });
  });

  it('allows at most 24 live charges and refuses the rest', () => {
    const { sim } = wallWorld();
    const tools = new Tools({ sim });
    const results = Array.from({ length: 26 }, (_, i) => tools.placeCharge([10, 2 + i * 0.1, 1], n));
    expect(MAX_CHARGES).toBe(24);
    expect(results.filter(Boolean)).toHaveLength(24);
    expect(results.slice(24)).toEqual([false, false]);
    expect(tools.charges()).toHaveLength(24);
  });

  it('detonate() with nothing placed does nothing', async () => {
    const { sim } = wallWorld();
    const tools = new Tools({ sim });
    expect(await tools.detonate()).toBeNull();
    expect(sim.calls).toHaveLength(0);
    expect(tools.explosions()).toBe(0);
  });

  it('two detonations are two ordered batches and never re-fire old charges', async () => {
    const { sim } = wallWorld();
    const tools = new Tools({ sim });
    tools.placeCharge([10, 3, 1], n);
    const a = tools.detonate();
    tools.placeCharge([10, 4, 1], n);
    tools.placeCharge([10, 5, 1], n);
    const b = tools.detonate();
    await Promise.all([a, b]);
    expect(sim.calls.map((c) => c.shapes.length)).toEqual([1, 2]);
  });

  it('use("charge") sticks a charge on the face the crosshair hits, along its normal', () => {
    const { sim } = wallWorld();
    const tools = new Tools({ sim });
    expect(tools.use('charge', [0, 4.25, 2.25], [1, 0, 0])).toBe(true);
    const [c] = tools.charges();
    expect(c.p[0]).toBeCloseTo(10, 6);
    expect(c.n).toEqual([-1, 0, 0]);
    expect(tools.use('charge', [0, 50, 0], [1, 0, 0])).toBe(false); // nothing there
  });

  it('use("charge") places on the re-cast face after backdrop activation', async () => {
    const { tools, apply } = backdropWall();
    const placed = tools.use('charge', [0, 12, 2], [1, 0, 0]);
    expect(tools.charges()).toHaveLength(0);
    apply();
    expect(await placed).toBe(true);
    expect(tools.charges()[0]).toMatchObject({ p: [expect.closeTo(11, 6), 12, 2], n: [-1, 0, 0] });
  });

  it('reset() drops charges and rockets in flight', async () => {
    const { sim } = wallWorld();
    const tools = new Tools({ sim });
    tools.placeCharge([10, 3, 1], n);
    tools.launchRocket([0, 4.25, 2.25], [1, 0, 0]);
    tools.reset();
    expect(tools.charges()).toHaveLength(0);
    expect(tools.rocketsInFlight()).toBe(0);
    for (let i = 0; i < 20; i++) tools.update(1 / 60);
    expect(await tools.detonate()).toBeNull();
    expect(sim.calls).toHaveLength(0);
  });

  it('a failed carve does not leave an unhandled rejection', async () => {
    const g = mk();
    const sim: ToolSim = { mirror: g, carve: () => Promise.reject(new Error('worker died')) };
    const errors: unknown[] = [];
    const tools = new Tools({ sim, onError: (e) => errors.push(e) });
    tools.placeCharge([10, 3, 1], n);
    await expect(tools.detonate()).resolves.toBeNull();
    expect(errors).toHaveLength(1);
  });
});

// ---- leg ring ------------------------------------------------------------------------------------------------------

/** A tower row rotated like the real one, standing at an offset: two solid concrete legs on anchors. */
const ROT = -0.4156;
const FRAME = { origin: [40, -25] as Vec2, rotY: ROT };
const LEG_W = 4, LEG_L = 6, LEG_H = 20;
const WEST_X = -13, EAST_X = 9; // local x of each leg's west face

function legTower() {
  const g = new SparseGrid(0.5, [0, -6, -60], [160, 80, 140]);
  const w = new VoxelWriter(g, [FRAME.origin[0], 0, FRAME.origin[1]], ROT);
  for (const x of [WEST_X, EAST_X]) {
    w.box([x, 1, -LEG_L / 2], [x + LEG_W, 2, LEG_L / 2], M.Anchor);
    w.box([x, 2, -LEG_L / 2], [x + LEG_W, 2 + LEG_H, LEG_L / 2], M.Concrete);
  }
  // a thin podium wall growing out of the east leg's east face (anchored, 1 m thick, 4 m tall)
  w.box([EAST_X + LEG_W, 1, -0.5], [EAST_X + LEG_W + 5, 2, 0.5], M.Anchor);
  w.box([EAST_X + LEG_W, 2, -0.5], [EAST_X + LEG_W + 5, 6, 0.5], M.Stone);
  // a podium-like anchor strip outside the tower's footprint box, higher than the legs' anchors
  w.box([30, 1, -6], [34, 4, 6], M.Anchor);
  w.box([30, 4, -6], [34, 12, 6], M.Concrete);
  const cos = Math.cos(ROT), sin = Math.sin(ROT);
  const world = (lx: number, lz: number): Vec2 => [lx * cos + lz * sin + FRAME.origin[0], -lx * sin + lz * cos + FRAME.origin[1]];
  const footprint: Vec2[] = [world(-16, -9), world(16, -9), world(16, 9), world(-16, 9)];
  return { g, footprint };
}

/** Local frame helpers for the assertions. */
const toLocal = (p: Vec3): Vec2 => {
  const dx = p[0] - FRAME.origin[0], dz = p[2] - FRAME.origin[1];
  return [dx * Math.cos(ROT) - dz * Math.sin(ROT), dx * Math.sin(ROT) + dz * Math.cos(ROT)];
};

describe('legRing', () => {
  const { g, footprint } = legTower();
  const slice = (grid: SparseGrid, leg: 'west' | 'east') => {
    // solid voxels of one leg at the ring height (5.25 m: anchors end at y = 2, ring is 3 m above)
    const iy = Math.floor((5.25 - grid.origin[1]) / 0.5);
    let n = 0;
    for (let iz = 0; iz < grid.dims[2]; iz++) for (let ix = 0; ix < grid.dims[0]; ix++) {
      if (grid.get(ix, iy, iz) === 0) continue;
      const [lx] = toLocal([grid.origin[0] + (ix + 0.5) * 0.5, 0, grid.origin[2] + (iz + 0.5) * 0.5]);
      if (leg === 'west' ? lx < 0 : lx > 0 && lx < 20) n++;
    }
    return n;
  };

  it.each([6, 8, 10])('returns exactly %i points per leg', (count) => {
    expect(legRing(g, footprint, 'west', count, FRAME)).toHaveLength(count);
    expect(legRing(g, footprint, 'east', count, FRAME)).toHaveLength(count);
  });

  it('puts west points on the west leg and east points on the east leg', () => {
    for (const p of legRing(g, footprint, 'west', 8, FRAME)) expect(toLocal(p.p)[0]).toBeLessThan(0);
    for (const p of legRing(g, footprint, 'east', 8, FRAME)) expect(toLocal(p.p)[0]).toBeGreaterThan(0);
  });

  it('every point is on the leg surface, 3 m above the anchors, with a horizontal outward unit normal', () => {
    for (const leg of ['west', 'east'] as const) {
      const ring = legRing(g, footprint, leg, 8, FRAME);
      const cx = ring.reduce((a, r) => a + r.p[0], 0) / ring.length, cz = ring.reduce((a, r) => a + r.p[2], 0) / ring.length;
      for (const { p, n } of ring) {
        expect(Math.hypot(...n)).toBeCloseTo(1, 6);
        expect(n[1]).toBe(0);
        expect(p[1]).toBeGreaterThanOrEqual(5);
        expect(p[1]).toBeLessThan(5.5);
        const inside = g.toVoxel([p[0] - n[0] * 0.2, p[1], p[2] - n[2] * 0.2]);
        const outside = g.toVoxel([p[0] + n[0] * 0.2, p[1], p[2] + n[2] * 0.2]);
        expect(g.get(...inside), 'solid just behind the point').not.toBe(0);
        expect(g.get(...outside), 'air just in front of the point').toBe(0);
        expect((p[0] - cx) * n[0] + (p[2] - cz) * n[2], 'normal points away from the leg centre').toBeGreaterThan(0);
      }
    }
  });

  it('spreads the points around the leg instead of bunching them', () => {
    const ring = legRing(g, footprint, 'west', 8, FRAME);
    let min = Infinity;
    for (let i = 0; i < ring.length; i++) for (let j = i + 1; j < ring.length; j++) {
      min = Math.min(min, Math.hypot(ring[i].p[0] - ring[j].p[0], ring[i].p[2] - ring[j].p[2]));
    }
    // perimeter 20 m / 8 = 2.5 m between neighbours; two points either side of a corner are ~1.8 m apart
    expect(min).toBeGreaterThan(1.5);
    // all four sides are used
    const sides = new Set(ring.map((r) => { const l = toLocal([r.p[0] + r.n[0], 0, r.p[2] + r.n[2]]); const c = toLocal(r.p); return `${Math.sign(Math.round((l[0] - c[0]) * 10))},${Math.sign(Math.round((l[1] - c[1]) * 10))}`; }));
    expect(sides.size).toBe(4);
  });

  it('puts every east point on the leg, not on the thin podium wall growing out of it', () => {
    for (const { p } of legRing(g, footprint, 'east', 8, FRAME)) {
      const [lx, lz] = toLocal(p);
      expect(lx).toBeGreaterThan(EAST_X - 0.6);
      expect(lx).toBeLessThan(EAST_X + LEG_W + 0.6);
      expect(Math.abs(lz)).toBeLessThan(LEG_L / 2 + 0.6);
      expect(g.get(...g.toVoxel([p[0], p[1], p[2]]))).not.toBe(M.Stone);
    }
  });

  it('is not fooled by taller anchors elsewhere in the footprint box region', () => {
    const ring = legRing(g, footprint, 'west', 8, FRAME);
    for (const r of ring) expect(r.p[1]).toBeLessThan(5.5);
  });

  it('8 charges from legRing remove more than 60% of the leg cross-section when detonated as one batch', async () => {
    const t = legTower();
    const sim = new FakeSim(t.g, true);
    const tools = new Tools({ sim, towers: { T1: t.footprint }, frame: FRAME });
    const before = slice(t.g, 'west');
    expect(before).toBeGreaterThan(0);
    for (const { p, n } of tools.legRing('T1', 'west', 8)) tools.placeCharge(p, n);
    expect(tools.charges()).toHaveLength(8);
    await tools.detonate();
    expect(sim.calls).toHaveLength(1); // one batch for the whole ring
    expect(sim.calls[0].shapes).toHaveLength(8);
    const after = slice(t.g, 'west');
    expect((before - after) / before).toBeGreaterThan(0.6);
    expect(slice(t.g, 'east')).toBe(slice(legTower().g, 'east')); // the other leg is untouched
  });

  it('throws a clear error for a tower it has no footprint for, or a leg it cannot find', () => {
    const tools = new Tools({ sim: new FakeSim(g), towers: { T1: footprint }, frame: FRAME });
    expect(() => tools.legRing('T2', 'west', 8)).toThrow(/T2/);
    const empty = new Tools({ sim: new FakeSim(mk()), towers: { T1: footprint }, frame: FRAME });
    expect(() => empty.legRing('T1', 'west', 8)).toThrow(/leg/);
  });
});

describe('toolsHookPart', () => {
  it('provides the hook methods and an explosions counter for stats()', async () => {
    const { sim } = wallWorld();
    const part = toolsHookPart({ sim });
    for (const k of ['placeCharge', 'detonate', 'fireRocket', 'legRing', 'lastHit', 'explosions'] as const) {
      expect(typeof part[k], k).toBe('function');
    }
    const asHook: Partial<MarinaTestHook> = part; // structurally a hook part
    expect(asHook.lastHit!()).toBeNull();
    expect(part.explosions()).toBe(0);

    part.fireRocket([0, 4.25, 2.25], [1, 0, 0]);
    expect(part.lastHit()).toMatchObject({ backdrop: false });
    expect(part.explosions()).toBe(1);
    part.placeCharge([10, 3, 1], [-1, 0, 0]);
    part.detonate();
    await Promise.resolve();
    expect(sim.calls.map((c) => c.cause)).toEqual(['rocket', 'charge']);
    expect(part.explosions()).toBe(2);
  });

  it('wraps an existing Tools instance so the player and the hook share charges', () => {
    const { sim } = wallWorld();
    const tools = new Tools({ sim });
    const part = toolsHookPart(tools);
    part.placeCharge([10, 3, 1], [-1, 0, 0]);
    expect(tools.charges()).toHaveLength(1);
  });

  it('legRing through the hook uses the configured tower footprints', () => {
    const t = legTower();
    const part = toolsHookPart({ sim: new FakeSim(t.g), towers: { T1: t.footprint }, frame: FRAME });
    expect(part.legRing('T1', 'east', 7)).toHaveLength(7);
  });
});

// ---- the real Marina Bay Sands -------------------------------------------------------------------------------------

describe('legRing on the real MBS grid', () => {
  let grid: SparseGrid;
  let towers: ReturnType<typeof mbsTowerFootprints>;
  beforeAll(() => {
    towers = mbsTowerFootprints(JSON.parse(buildingsText) as Footprint[]);
    const [x, z] = project(mbs.placement.lat, mbs.placement.lon);
    grid = new SparseGrid(0.5, [-460, -6, -380], [1240, 472, 1280]);
    mbs.build(new VoxelWriter(grid, [x, 0, z], mbs.placement.rotY));
  }, 60_000);

  const legs = (['T1', 'T2', 'T3'] as const).flatMap((t) => (['west', 'east'] as const).map((l) => [t, l] as const));

  it.each(legs)('%s %s leg: 8 sites on the leg surface, none on the podium', (tower, leg) => {
    const tools = new Tools({ sim: new FakeSim(grid), towers });
    const ring = tools.legRing(tower, leg, 8);
    expect(ring).toHaveLength(8);
    for (const { p, n } of ring) {
      expect(p[1]).toBeGreaterThan(5);
      expect(p[1]).toBeLessThan(5.6);
      expect(n[1]).toBe(0);
      const behind = grid.get(...grid.toVoxel([p[0] - n[0] * 0.1, p[1], p[2] - n[2] * 0.1]));
      const front = grid.get(...grid.toVoxel([p[0] + n[0] * 0.1, p[1], p[2] + n[2] * 0.1]));
      expect(behind, 'solid just behind').not.toBe(0);
      expect(behind, 'not podium stone').not.toBe(M.Stone);
      expect(front, 'air just in front').toBe(0);
    }
  });

  it('spawns the player on the Event Plaza paving, with headroom, facing Tower 2', () => {
    const s = spawnState();
    const v = grid.toVoxel(s.pos);
    expect(grid.get(v[0], v[1] - 1, v[2]), 'paving under the feet').toBe(M.Paving);
    for (let dy = 0; dy < Math.ceil(PLAYER.height / 0.5) + 1; dy++) {
      for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) expect(grid.get(v[0] + dx, v[1] + dy, v[2] + dz)).toBe(0);
    }
    const toTower = [-s.pos[0], -s.pos[2]], len = Math.hypot(toTower[0], toTower[1]);
    const facing = (-Math.sin(s.yaw) * toTower[0] - Math.cos(s.yaw) * toTower[1]) / len;
    expect(facing).toBeGreaterThan(0.99);
  });

  it('puts the west leg of a tower west of its east leg (local x after undoing rotY)', () => {
    const tools = new Tools({ sim: new FakeSim(grid), towers });
    const c = Math.cos(mbs.placement.rotY), s = Math.sin(mbs.placement.rotY);
    const localX = (ring: { p: Vec3 }[]) => ring.reduce((a, r) => a + (r.p[0] * c - r.p[2] * s), 0) / ring.length;
    for (const t of ['T1', 'T2', 'T3'] as const) {
      expect(localX(tools.legRing(t, 'west', 8))).toBeLessThan(localX(tools.legRing(t, 'east', 8)));
    }
  });

  // ---- the rule: a ring of ~8 spec-size charges around one real leg brings the tower down ---------------------------

  /** A fresh MBS whose carves apply to its own grid, remembering the union of the cut regions for findFailures. */
  function freshWorld() {
    const world = new SparseGrid(0.5, grid.origin, grid.dims); // a copy of the built MBS: cheaper than building it again
    for (const k of grid.chunkKeys()) {
      const [cx, cy, cz] = grid.unkey(k);
      world.setChunk(cx, cy, cz, grid.getChunk(cx, cy, cz)!.slice());
    }
    let region: { min: Vec3; max: Vec3 } | null = null;
    const sim: ToolSim = {
      mirror: world,
      async carve(shapes) {
        for (const s of shapes) {
          const r = carve(world, s).region;
          if (r.max[0] < r.min[0]) continue;
          region = region ? { min: region.min.map((v, i) => Math.min(v, r.min[i])) as Vec3, max: region.max.map((v, i) => Math.max(v, r.max[i])) as Vec3 } : r;
        }
        return null;
      },
    };
    return { world, tools: new Tools({ sim, towers }), failures: () => findFailures(world, region!) };
  }

  const inside = (poly: Vec2[], x: number, z: number) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, zi] = poly[i], [xj, zj] = poly[j];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
    }
    return c;
  };
  /** Solid voxels between y0 and y1 (metres) whose centre is over the tower's footprint. */
  const solidOver = (g: SparseGrid, poly: Vec2[], y0: number, y1: number) => {
    const xs = poly.map((q) => q[0]), zs = poly.map((q) => q[1]);
    const [ix0, , iz0] = g.toVoxel([Math.min(...xs), y0, Math.min(...zs)]);
    const [ix1, iy1, iz1] = g.toVoxel([Math.max(...xs), y1, Math.max(...zs)]);
    const iy0 = g.toVoxel([0, y0, 0])[1];
    let n = 0;
    for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
      const [mx, , mz] = g.toMetres([ix + 0.5, 0, iz + 0.5]);
      if (!inside(poly, mx, mz)) continue;
      for (let iy = iy0; iy < iy1; iy++) if (g.get(ix, iy, iz) !== 0) n++;
    }
    return n;
  };
  const BODY: [number, number] = [100, 180]; // the tower above the leg join (the legs have merged by 98 m, LEAN_TOP in mbs.ts), below the SkyPark
  const DECK: [number, number] = [186, 192]; // SkyPark deck, in mbs.ts (DECK_BOTTOM..DECK_TOP)

  /** Places a ring on each named leg of T1, fires them as one batch and returns the world after the collapse. */
  async function ringBatch(legsToCut: ('west' | 'east')[], count: number) {
    const w = freshWorld();
    for (const leg of legsToCut) for (const { p, n } of w.tools.legRing('T1', leg, count)) w.tools.placeCharge(p, n);
    expect(w.tools.charges()).toHaveLength(legsToCut.length * count);
    const t0 = performance.now();
    await w.tools.detonate();
    const islands = w.failures();
    return { ...w, islands, ms: performance.now() - t0 };
  }

  it.each(['west', 'east'] as const)('8 charges around the T1 %s leg detach the tower body above the leg join', async (leg) => {
    const before = solidOver(grid, towers.T1, ...BODY);
    expect(before).toBeGreaterThan(100_000);
    const { world, islands } = await ringBatch([leg], 8);
    const biggest = islands.reduce((a, i) => (i.mass > a.mass ? i : a), islands[0]);
    expect(biggest, 'an island detached').toBeDefined();
    expect(biggest.min[1] + biggest.size[1] * biggest.voxelSize).toBeGreaterThan(190); // it carries the roof
    expect(solidOver(world, towers.T1, ...BODY)).toBe(0);
  }, 90_000);

  it('8 + 8 charges around both T1 legs also leave no SkyPark deck over T1, and T2 and T3 stand', async () => {
    expect(solidOver(grid, towers.T1, ...DECK)).toBeGreaterThan(10_000);
    const { world, islands, ms } = await ringBatch(['west', 'east'], 8);
    expect(islands.length).toBeGreaterThan(0);
    expect(solidOver(world, towers.T1, ...BODY)).toBe(0);
    expect(solidOver(world, towers.T1, ...DECK)).toBe(0);
    for (const t of ['T2', 'T3'] as const) expect(solidOver(world, towers[t], ...BODY)).toBe(solidOver(grid, towers[t], ...BODY)); // the others stand
    console.info(`both-legs batch (16 charges): carve + findFailures ${ms.toFixed(0)} ms`);
  }, 90_000);

  it('control: 3 charges around one T1 leg do not detach the tower', async () => {
    const { world, islands } = await ringBatch(['west'], 3);
    expect(solidOver(world, towers.T1, ...BODY)).toBe(solidOver(grid, towers.T1, ...BODY));
    expect(islands.every((i) => i.size[1] * i.voxelSize < 10)).toBe(true); // only chips
  }, 90_000);

  it('the depths of the 8 T1 west-leg charges (informational): all cut through the 12 m member or hit the 15 m cap', () => {
    const tools = new Tools({ sim: new FakeSim(grid), towers }); // placing does not change the grid
    for (const { p, n } of tools.legRing('T1', 'west', 8)) tools.placeCharge(p, n);
    const depths = tools.charges().map((c) => c.depth);
    console.info(`T1 west-leg depths (m): ${depths.map((d) => d.toFixed(1)).join(' ')}`);
    for (const d of depths) {
      expect(d).toBeGreaterThan(11);
      expect(d).toBeLessThanOrEqual(15);
    }
  }, 60_000);
});

// ---- the new tools (T6) ----------------------------------------------------------------------------------------------

const STEP = 1 / 60;

/** Floor of concrete at y 0..2 m over x, z -20..60 m (the top face is y = 2). */
function floorWorld(apply = false) {
  const g = mk();
  fillBox(g, [0, 0, 0], [159, 3, 159], M.Concrete);
  const sim = new FakeSim(g, apply);
  const events: ToolEvent[] = [];
  const explosions: ExplosionEvent[] = [];
  const tools = new Tools({ sim, onToolEvent: (e) => events.push(e), onExplosion: (e) => explosions.push(e) });
  return { g, sim, tools, events, explosions };
}

/** Steps `tools` frame by frame and records the step number (1-based) at which each watched count first changed. */
function stepsUntil(tools: Tools, n: number, watch: () => number): number[] {
  const at: number[] = [];
  let seen = watch();
  for (let i = 1; i <= n; i++) {
    tools.update(STEP);
    const now = watch();
    while (seen < now) { at.push(i); seen++; }
  }
  return at;
}

describe('cannonPath', () => {
  it('through a 3 m concrete wall and out: the last shape is past the far face', () => {
    const g = mk();
    fillBox(g, [60, 0, 0], [65, 40, 159], M.Concrete); // x 10..13 m
    const path = cannonPath(g, [0, 5.25, 5.25], [1, 0, 0], CANNON.budget);
    expect(path.length).toBeGreaterThan(2);
    for (const s of path) expect(s).toMatchObject({ kind: 'sphere', r: CANNON.radius });
    const xs = path.map((s) => s.c[0]);
    expect(Math.min(...xs)).toBeGreaterThan(9.9);
    expect(Math.max(...xs)).toBeGreaterThan(13);
    expect(Math.max(...xs)).toBeLessThan(15); // it does not run on through the air behind the wall
    for (const s of path) { expect(s.c[1]).toBeCloseTo(5.25, 6); expect(s.c[2]).toBeCloseTo(5.25, 6); }
  });

  it('into a 30 m steel block it stops inside, where the budget runs out', () => {
    const g = mk();
    fillBox(g, [60, 0, 0], [119, 40, 159], M.Steel); // x 10..40 m
    const path = cannonPath(g, [0, 5.25, 5.25], [1, 0, 0], CANNON.budget);
    const last = path[path.length - 1].c[0];
    expect(last).toBeGreaterThan(14);
    expect(last).toBeLessThan(40);
    // spent as strength per voxel crossed: 600 / 36 = 16.7 voxels = 8.3 m
    expect(last - 10).toBeGreaterThan(7);
    expect(last - 10).toBeLessThan(10);
  });

  it('concrete costs less than steel, so the same budget goes further', () => {
    const run = (m: number) => {
      const g = mk();
      fillBox(g, [60, 0, 0], [139, 40, 159], m);
      return cannonPath(g, [0, 5.25, 5.25], [1, 0, 0], CANNON.budget).length;
    };
    expect(run(M.Concrete)).toBeGreaterThan(run(M.Steel) * 2);
  });

  it('is empty when nothing solid is in the way, and a bad direction gives nothing', () => {
    const g = mk();
    expect(cannonPath(g, [0, 50, 0], [1, 0, 0], CANNON.budget)).toEqual([]);
    expect(cannonPath(g, [0, 50, 0], [0, 0, 0], CANNON.budget)).toEqual([]);
  });
});

describe('satchel', () => {
  /** Thrown straight down onto the floor from 2 m above; returns once it has landed. */
  function landed() {
    const w = floorWorld();
    expect(w.tools.use('satchel', [10, 4, 10], [0, -1, 0])).toBe(true);
    let frames = 0;
    while (w.tools.satchelsLanded() < 1 && frames++ < 120) w.tools.update(STEP);
    expect(w.tools.satchelsLanded()).toBe(1);
    return w;
  }

  it('carves one sphere r 6 with cause "rocket" 3.5 s after landing, not before', () => {
    const { tools, sim } = landed();
    expect([SATCHEL.speed, SATCHEL.fuse, SATCHEL.radius]).toEqual([25, 3.5, 6]);
    for (let i = 0; i < 209; i++) tools.update(STEP); // 3.483 s
    expect(sim.calls).toHaveLength(0);
    for (let i = 0; i < 2; i++) tools.update(STEP);
    expect(sim.calls).toHaveLength(1);
    expect(sim.calls[0].cause).toBe('rocket');
    expect(sim.calls[0].shapes).toHaveLength(1);
    expect(sim.calls[0].shapes[0]).toMatchObject({ kind: 'sphere', r: 6 });
    const c = sim.calls[0].shapes[0].c;
    expect(c[0]).toBeCloseTo(10, 1);
    expect(c[1]).toBeGreaterThan(1.2);
    expect(c[1]).toBeLessThan(2.1); // just inside the floor's top face
    for (let i = 0; i < 600; i++) tools.update(STEP);
    expect(sim.calls).toHaveLength(1);
    expect(tools.satchelsLanded()).toBe(0);
  });

  it('flies in an arc: gravity pulls a level throw down onto the floor and the fuse starts only there', () => {
    const w = floorWorld();
    w.tools.use('satchel', [0, 8, 10], [1, 0, 0]);
    let landedAt = -1, firedAt = -1;
    for (let i = 1; i <= 400; i++) {
      w.tools.update(STEP);
      if (landedAt < 0 && w.tools.satchelsLanded() > 0) landedAt = i;
      if (firedAt < 0 && w.sim.calls.length > 0) firedAt = i;
    }
    // a 6 m drop at g = 9.81 takes ~1.1 s (~67 frames), over which it covers ~28 m: it landed well past the thrower
    expect(landedAt).toBeGreaterThan(40);
    expect(landedAt).toBeLessThan(90);
    expect((firedAt - landedAt) * STEP).toBeCloseTo(SATCHEL.fuse, 1); // the fuse started on landing
    expect(w.sim.calls[0].shapes[0].c[0]).toBeGreaterThan(20);
  });

  it('G before the fuse fires it at once', async () => {
    const { tools, sim } = landed();
    for (let i = 0; i < 30; i++) tools.update(STEP);
    expect(sim.calls).toHaveLength(0);
    await tools.detonate();
    expect(sim.calls).toHaveLength(1);
    expect(sim.calls[0].cause).toBe('rocket');
    for (let i = 0; i < 600; i++) tools.update(STEP);
    expect(sim.calls).toHaveLength(1); // the fuse does not fire it a second time
  });

  it('G with a charge and a satchel live gives a "charge" batch, then a "rocket" batch', async () => {
    const { tools, sim, g } = landed();
    fillBox(g, [60, 4, 40], [63, 11, 47], M.Concrete);
    tools.placeCharge([10, 3, 2], [-1, 0, 0]);
    await tools.detonate();
    expect(sim.calls.map((c) => c.cause)).toEqual(['charge', 'rocket']);
    expect(sim.calls[0].shapes[0].kind).toBe('slot');
    expect(sim.calls[1].shapes[0]).toMatchObject({ kind: 'sphere', r: 6 });
  });

  it('G with only satchels live fires them; G with nothing stays null', async () => {
    const { tools, sim } = landed();
    await tools.detonate();
    expect(sim.calls).toHaveLength(1);
    expect(await tools.detonate()).toBeNull();
  });

  it('a satchel starts its fuse after sticking to the activated wall', () => {
    const { tools, sim, explosions, apply } = backdropWall();
    tools.use('satchel', [9, 20, 2], [1, 0, 0]);
    tools.update(0.05);
    tools.update(SATCHEL.fuse);
    expect(tools.satchelsLanded()).toBe(0);
    expect(explosions).toHaveLength(0);
    apply();
    expect(tools.satchelsLanded()).toBe(1);
    tools.update(SATCHEL.fuse);
    expect(sim.calls[0].shapes[0].c[0]).toBeCloseTo(11.5, 6);
    expect(explosions).toEqual([expect.objectContaining({ kind: 'satchel', backdrop: true, radius: 6 })]);
  });

  it('a satchel that never lands is dropped', () => {
    const { tools, sim } = floorWorld();
    tools.use('satchel', [100, 50, 100], [0, -1, 0]); // off the grid: nothing to land on
    for (let i = 0; i < 60 * 40; i++) tools.update(STEP);
    expect(tools.satchelsLanded()).toBe(0);
    expect(tools.satchelsLive()).toBe(0);
    expect(sim.calls).toHaveLength(0);
  });

  it('emits a throw event at the thrower', () => {
    const { tools, events } = floorWorld();
    tools.use('satchel', [10, 4, 10], [0, -1, 0]);
    expect(events).toEqual([{ kind: 'throw', tool: 'satchel', p: [10, 4, 10] }]);
  });
});

describe('air strike', () => {
  /** Mark on the floor ~6 m ahead of a player at x = 0 looking along +x and down. */
  function marked() {
    const w = floorWorld();
    expect(w.tools.use('airstrike', [0, 20, 5], [1, -3, 0])).toBe(true);
    return w;
  }

  it('drops 3 rocket batches of one sphere r 8, 15 m apart away from the player, at 2.0 / 2.4 / 2.8 s', () => {
    const { tools, sim } = marked();
    expect(AIRSTRIKE).toEqual({ delay: 2, bombs: 3, spacing: 15, interval: 0.4, radius: 8, dropHeight: 150 });
    const hits = stepsUntil(tools, 200, () => sim.calls.length);
    expect(hits).toHaveLength(3);
    expect(hits.map((i) => i * STEP)).toEqual([expect.closeTo(2.0, 1), expect.closeTo(2.4, 1), expect.closeTo(2.8, 1)]);
    expect(hits[0]).toBe(120);
    expect(hits[1]).toBe(144);
    expect(hits[2]).toBe(168);
    for (const c of sim.calls) {
      expect(c.cause).toBe('rocket');
      expect(c.shapes).toHaveLength(1);
      expect(c.shapes[0]).toMatchObject({ kind: 'sphere', r: 8 });
    }
    const [a, b, c] = sim.calls.map((x) => x.shapes[0].c);
    expect(b[0] - a[0]).toBeCloseTo(15, 6);
    expect(c[0] - b[0]).toBeCloseTo(15, 6);
    expect(b[2]).toBeCloseTo(a[2], 6);
    expect(c[1]).toBeCloseTo(a[1], 6);
    expect(a[0]).toBeCloseTo(6, 0); // the first lands on the mark: 20 m up at 3:1 meets the floor (y 2) at x = 6
  });

  it('an air strike centers its bombs on the activated surface and keeps their spacing', () => {
    const { tools, sim, explosions, apply, replies } = backdropWall();
    tools.use('airstrike', [0, 12, 2], [1, 0, 0]);
    tools.update(3);
    expect(replies).toHaveLength(1);
    expect(explosions).toHaveLength(3);
    expect(sim.calls).toHaveLength(0);
    apply();
    expect(sim.calls.map(({ shapes }) => shapes[0].c)).toEqual([[expect.closeTo(11.5, 6), 12, 2], [26.5, 12, 2], [41.5, 12, 2]]);
  });

  it('a release event comes 0.4 s before each hit', () => {
    const { tools, events, sim } = marked();
    const marks = events.filter((e) => e.kind === 'mark');
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ tool: 'airstrike' });
    const rel = stepsUntil(tools, 200, () => events.filter((e) => e.kind === 'release').length);
    expect(rel).toEqual([96, 120, 144]); // 1.6, 2.0, 2.4 s
    expect(sim.calls).toHaveLength(3);
    for (const e of events.filter((x) => x.kind === 'release')) {
      expect(e.tool).toBe('airstrike');
      expect(e.p[1]).toBeGreaterThan(100); // released high above the target
    }
  });

  it('runs away from the player along the horizontal aim, whichever way that points', () => {
    const w = floorWorld();
    w.tools.use('airstrike', [20, 20, 30], [0, -3, -1]); // looking north (-z)
    for (let i = 0; i < 180; i++) w.tools.update(STEP);
    const cs = w.sim.calls.map((x) => x.shapes[0].c);
    expect(cs).toHaveLength(3);
    expect(cs[1][2] - cs[0][2]).toBeCloseTo(-15, 6);
    expect(cs[1][0]).toBeCloseTo(cs[0][0], 6);
  });

  it('a mark on the sky returns false and does nothing', () => {
    const { tools, sim, events } = floorWorld();
    expect(tools.use('airstrike', [0, 50, 0], [0, 1, 0])).toBe(false);
    for (let i = 0; i < 300; i++) tools.update(STEP);
    expect(sim.calls).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it('keeps running while the caller keeps stepping, and reset() clears pending timed blasts', () => {
    const { tools, sim } = marked();
    for (let i = 0; i < 60; i++) tools.update(STEP);
    tools.reset();
    for (let i = 0; i < 600; i++) tools.update(STEP);
    expect(sim.calls).toHaveLength(0);
  });
});

describe('meteor', () => {
  it('one rocket batch 3 s after the mark: a sphere r 12 at the mark plus bore spheres r 3 straight down', () => {
    const { tools, sim, events } = floorWorld();
    expect(tools.use('meteor', [0, 20, 5], [1, -3, 0])).toBe(true);
    expect(METEOR).toEqual({ height: 400, fall: 3, radius: 12, boreDepth: 20, boreRadius: 3 });
    const hits = stepsUntil(tools, 300, () => sim.calls.length);
    expect(hits).toEqual([180]);
    const [call] = sim.calls;
    expect(call.cause).toBe('rocket');
    const [main, ...bore] = call.shapes;
    expect(main).toMatchObject({ kind: 'sphere', r: 12 });
    expect(main.c[0]).toBeCloseTo(6, 0);
    expect(main.c[1]).toBeGreaterThan(1.2);
    expect(main.c[1]).toBeLessThan(2.1);
    expect(bore.length).toBeGreaterThanOrEqual(5);
    for (const s of bore) {
      expect(s).toMatchObject({ kind: 'sphere', r: 3 });
      expect(s.c[0]).toBeCloseTo(main.c[0], 6);
      expect(s.c[2]).toBeCloseTo(main.c[2], 6);
      expect(s.c[1]).toBeLessThan(main.c[1]);
    }
    expect(Math.min(...bore.map((s) => s.c[1]))).toBeCloseTo(main.c[1] - 20, 6);
    expect(events.map((e) => e.kind)).toEqual(['mark', 'release']);
    expect(events[1].p[1]).toBeGreaterThan(300);
  });

  it('a mark on the sky returns false and does nothing', () => {
    const { tools, sim, events } = floorWorld();
    expect(tools.use('meteor', [0, 50, 0], [0, 1, 0])).toBe(false);
    for (let i = 0; i < 400; i++) tools.update(STEP);
    expect(sim.calls).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it('a meteor carves its blast and bore from the re-cast point', () => {
    const { tools, sim, explosions, apply, item } = backdropWall();
    tools.use('meteor', [12, 50, 2], [0, -1, 0]);
    tools.update(METEOR.fall);
    expect(explosions).toHaveLength(1);
    expect(sim.calls).toHaveLength(0);
    apply();
    expect(tools.lastHit()).toEqual({ backdrop: true, item, p: [12, 42, 2] });
    expect(sim.calls[0].shapes[0].c).toEqual([12, 41.5, 2]);
    expect(sim.calls[0].shapes.at(-1)?.c).toEqual([12, 21.5, 2]);
  });

  it('reset() clears a meteor in flight', () => {
    const { tools, sim } = floorWorld();
    tools.use('meteor', [0, 20, 5], [1, -3, 0]);
    for (let i = 0; i < 100; i++) tools.update(STEP);
    tools.reset();
    for (let i = 0; i < 600; i++) tools.update(STEP);
    expect(sim.calls).toHaveLength(0);
  });
});

describe('cannon', () => {
  it('fires at once: one "charge" batch of r 1.2 spheres through a 3 m wall, and a fire event', () => {
    const { g, sim, tools, events } = floorWorld();
    fillBox(g, [60, 8, 0], [65, 40, 159], M.Concrete); // x 10..13 m above the floor
    expect(CANNON).toEqual({ radius: 1.2, step: 1, budget: 600, range: 2500 });
    expect(tools.use('cannon', [0, 6, 5.25], [1, 0, 0])).toBe(true);
    expect(sim.calls).toHaveLength(1);
    expect(sim.calls[0].cause).toBe('charge');
    const xs = sim.calls[0].shapes.map((s) => s.c[0]);
    expect(Math.max(...xs)).toBeGreaterThan(13);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'fire', tool: 'cannon', p: [0, 6, 5.25] });
  });

  it('a shot at the sky returns false and does nothing', () => {
    const { tools, sim, events } = floorWorld();
    expect(tools.use('cannon', [0, 50, 0], [0, 1, 0])).toBe(false);
    expect(sim.calls).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it('a shot at a backdrop building bores through the activated voxels', () => {
    const { tools, sim, explosions, apply } = backdropWall();
    expect(tools.use('cannon', [0, 12, 2], [1, 0, 0])).toBe(true);
    expect(sim.calls).toHaveLength(0);
    expect(explosions).toEqual([expect.objectContaining({ kind: 'cannon', backdrop: true })]);
    apply();
    expect(sim.calls).toMatchObject([{ cause: 'charge', shapes: expect.any(Array) }]);
    expect(sim.calls[0].shapes[0].c[0]).toBeCloseTo(11, 2);
  });
});

describe('new tools and the existing ones', () => {
  it('counts every blast in explosions() and reports kinds from the belt', () => {
    const { tools, explosions } = floorWorld();
    tools.use('satchel', [10, 4, 10], [0, -1, 0]);
    tools.use('airstrike', [0, 20, 5], [1, -3, 0]);
    for (let i = 0; i < 400; i++) tools.update(STEP);
    expect(explosions.map((e) => e.kind).sort()).toEqual(['airstrike', 'airstrike', 'airstrike', 'satchel']);
    expect(tools.explosions()).toBe(4);
  });

  it('use("rocket") and use("charge") emit no tool events (their sounds stay as they are)', () => {
    const { tools, events } = floorWorld();
    tools.use('rocket', [0, 20, 5], [1, -3, 0]);
    tools.use('charge', [0, 20, 5], [1, -3, 0]);
    for (let i = 0; i < 60; i++) tools.update(STEP);
    expect(events).toEqual([]);
  });
});

// ---- the IR2 test hook (plan task I3) ---------------------------------------------------------------------------------

/** Distance (m) in plan from (x, z) to the nearest edge of a closed ring. */
function ringDistance(ring: Vec2[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length];
    const dx = bx - ax, dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, Math.hypot(x - (ax + t * dx), z - (az + t * dz)));
  }
  return best;
}
const meanOf = (ring: Vec2[]): Vec2 => [ring.reduce((a, q) => a + q[0], 0) / ring.length, ring.reduce((a, q) => a + q[1], 0) / ring.length];

describe('IR2 test hook', () => {
  let zone: SparseGrid;
  beforeAll(() => {
    zone = buildZone(JSON.parse(buildingsText) as Footprint[]);
  }, 120_000);

  it('ir2Ring returns count sites with outward normals on the IR2 tower', () => {
    const part = toolsHookPart({ sim: new FakeSim(zone) });
    for (const count of [8, 24]) expect(part.ir2Ring(count), `ir2Ring(${count})`).toHaveLength(count);
    const ring = part.ir2Ring(24);
    for (const { p, n } of ring) {
      expect(Math.hypot(...n)).toBeCloseTo(1, 6);
      expect(n[1], 'the normal is horizontal').toBe(0);
      expect(ringDistance(IR2.towerOutline, p[0], p[2]), 'the site is on the tower outline, m').toBeLessThan(0.75);
      expect(pointInRing(IR2.towerOutline, p[0] - n[0], p[2] - n[2]), '1 m against the normal is inside the tower').toBe(true);
      expect(pointInRing(IR2.towerOutline, p[0] + n[0], p[2] + n[2]), '1 m along the normal is outside the tower').toBe(false);
      expect(zone.get(...zone.toVoxel([p[0] - n[0] * 0.1, p[1], p[2] - n[2] * 0.1])), 'solid just behind the site').not.toBe(0);
      expect(zone.get(...zone.toVoxel([p[0] + n[0] * 0.1, p[1], p[2] + n[2] * 0.1])), 'air just in front of the site').toBe(0);
    }
    let nearest = Infinity;
    for (let i = 0; i < ring.length; i++) for (let j = i + 1; j < ring.length; j++) {
      nearest = Math.min(nearest, Math.hypot(ring[i].p[0] - ring[j].p[0], ring[i].p[2] - ring[j].p[2]));
    }
    expect(nearest, 'the sites are spread round the outline, m').toBeGreaterThan(4);
  });

  it('every ir2Ring site is accepted as a charge, up to the hook maximum of 24', () => {
    const tools = new Tools({ sim: new FakeSim(zone) });
    const part = toolsHookPart(tools);
    for (const { p, n } of part.ir2Ring(MAX_CHARGES)) expect(part.placeCharge(p, n)).toBe(true);
    expect(tools.charges()).toHaveLength(MAX_CHARGES);
  });

  it('ir2StandingTop is at least 240 on the intact zone', () => {
    expect(ir2StandingTop(zone)).toBeGreaterThanOrEqual(240);
  });

  it('ir2StandingTop reads the standing grid inside the tower outline only', () => {
    const [cx, cz] = meanOf(IR2.towerOutline);
    const grid = new SparseGrid(0.5, [Math.floor(cx) - 100, 0, Math.floor(cz) - 100], [400, 520, 400]);
    expect(ir2StandingTop(grid), 'an empty grid').toBe(0);
    const at = (x: number, y: number, z: number): Vec3 => grid.toVoxel([x, y, z]);
    grid.set(...at(cx, 100.25, cz), M.Concrete); // inside the outline, top face at 100.5 m
    grid.set(...at(cx + 60, 200.25, cz), M.Concrete); // 60 m out along x: past the 33 m half-length of the tower
    expect(ringDistance(IR2.towerOutline, cx + 60, cz), 'the second voxel is outside the tower').toBeGreaterThan(20);
    expect(ir2StandingTop(grid)).toBe(100.5);
    grid.set(...at(cx, 100.25, cz), M.Air);
    expect(ir2StandingTop(grid), 'nothing left inside the outline').toBe(0);
  });

  it('IR2_CROWN_Y is where the hulls past the wing ends start', () => {
    // Columns of the Skyloop well clear of the tower outline hold hull and nothing else. Their lowest solid voxel above
    // 100 m is the underside of the crown, which landmarks/ir2.ts calls LOWER_HULL.
    const xs = IR2.skyloopOutline.map((q) => q[0]), zs = IR2.skyloopOutline.map((q) => q[1]);
    const y0 = zone.toVoxel([0, 100, 0])[1];
    let lowest = Infinity, columns = 0;
    for (let x = Math.min(...xs); x <= Math.max(...xs); x += 0.5) for (let z = Math.min(...zs); z <= Math.max(...zs); z += 0.5) {
      if (!pointInRing(IR2.skyloopOutline, x, z) || pointInRing(IR2.towerOutline, x, z) || ringDistance(IR2.towerOutline, x, z) < 3) continue;
      const [ix, , iz] = zone.toVoxel([x, 0, z]);
      for (let iy = y0; iy < zone.dims[1]; iy++) {
        if (!zone.get(ix, iy, iz)) continue;
        columns++;
        lowest = Math.min(lowest, zone.origin[1] + iy * zone.voxelSize);
        break;
      }
    }
    expect(columns, 'Skyloop columns outside the tower').toBeGreaterThan(100);
    expect(Math.abs(lowest - IR2_CROWN_Y), `lowest crown voxel at ${lowest} m`).toBeLessThanOrEqual(0.5);
  });

  describe('crown tracking', () => {
    const dt = 1 / 60;
    const [cx, cz] = meanOf(IR2.skyloopOutline);
    const origin: Vec3 = [Math.floor(cx) - 20, 200, Math.floor(cz) - 20];
    let world: RAPIER.World;
    let scene: Scene;
    let material: MeshBasicMaterial;
    let debris: Debris;

    beforeAll(async () => { await RAPIER.init(); });
    beforeEach(() => {
      world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
      scene = new Scene();
      material = new MeshBasicMaterial({ vertexColors: true });
      debris = new Debris(RAPIER, world, scene, material);
    });
    afterEach(() => {
      debris.clear();
      world.free();
      material.dispose();
    });

    const bodies = () => {
      const all: RAPIER.RigidBody[] = [];
      world.forEachRigidBody((body) => all.push(body));
      return all;
    };
    const solidIsland = (min: Vec3, size: Vec3): Island => {
      const data = new Uint8Array(size[0] * size[1] * size[2]).fill(M.Concrete);
      return { min, size, data, voxelSize: 0.5, mass: data.length * MATERIALS[M.Concrete].density, com: [min[0] + size[0] / 4, min[1] + size[1] / 4, min[2] + size[2] / 4] };
    };
    /** A 4 m x 4 m column standing from y 210 to 245 in the Skyloop's plan: its upper 23 m are above the hull (222 m). */
    function column() {
      const grid = new SparseGrid(0.5, origin, [80, 120, 80]);
      for (let z = 36; z < 44; z++) for (let y = 20; y < 90; y++) for (let x = 36; x < 44; x++) grid.set(x, y, z, M.Concrete);
      const island = solidIsland(grid.toMetres([36, 20, 36]), [8, 70, 8]);
      expect(island.min[1]).toBe(210);
      return {
        grid,
        island,
        /** The column leaves the grid and becomes one body, as the worker's island does. */
        detach() {
          for (let z = 36; z < 44; z++) for (let y = 20; y < 90; y++) for (let x = 36; x < 44; x++) grid.set(x, y, z, M.Air);
          debris.spawn(island);
        },
      };
    }

    it('ir2CrownTop follows the Skyloop once it detaches', () => {
      const { grid, detach } = column();
      const part = ir2HookPart(() => grid, debris);
      expect(part.ir2CrownTop(), 'standing: the highest standing voxel above the hull').toBe(245);

      detach();
      expect(bodies()).toHaveLength(1);
      expect(part.ir2CrownTop(), 'detached and not yet moved').toBeCloseTo(245, 3);

      for (let i = 0; i < 120; i++) debris.step(dt); // 2 s of free fall
      const dropped = 210 - bodies()[0].translation().y;
      expect(dropped, 'metres fallen').toBeGreaterThan(15);
      expect(part.ir2CrownTop(), 'the crown fell with the body').toBeCloseTo(245 - dropped, 3);
    });

    it('ir2CrownTop tracks the Skyloop cells, not the highest piece of whatever fell', () => {
      world.gravity.y = 0;
      const { grid, detach } = column();
      const part = ir2HookPart(() => grid, debris);
      detach();
      // The column turns over, so its old foot (210 m) is now the highest part of the body, and the hull's underside
      // (222 m, 12 m up the column) is the highest part of the crown.
      bodies()[0].setRotation({ x: 0, y: 0, z: 1, w: 0 }, true);
      debris.step(dt);
      expect(part.ir2CrownTop(), 'the crown part of the turned-over column').toBeCloseTo(210 - (IR2_CROWN_Y - 210), 3);

      // Lower tower debris carried above the crown, and a crown-height piece from somewhere else in the zone, are not the Skyloop.
      debris.spawn(solidIsland([origin[0] + 4, 100, origin[2] + 4], [8, 20, 8]));
      bodies().at(-1)!.setTranslation({ x: origin[0] + 4, y: 400, z: origin[2] + 4 }, true);
      debris.spawn(solidIsland([origin[0] + 400, 230, origin[2]], [8, 20, 8]));
      debris.step(dt);
      expect(part.ir2CrownTop()).toBeCloseTo(210 - (IR2_CROWN_Y - 210), 3);

      debris.clear();
      expect(part.ir2CrownTop(), 'no debris and nothing standing above the hull').toBe(0);
    });

    it('the hook composes the three IR2 methods and says "not wired" for a part that is missing', () => {
      expect(() => createHook([]).ir2Ring(8)).toThrow('not wired: ir2Ring');
      expect(() => createHook([]).ir2StandingTop()).toThrow('not wired: ir2StandingTop');
      expect(() => createHook([]).ir2CrownTop()).toThrow('not wired: ir2CrownTop');
      const hook = createHook([toolsHookPart({ sim: new FakeSim(zone) }), ir2HookPart(() => zone, debris)]);
      expect(hook.ir2Ring(6)).toHaveLength(6);
      expect(hook.ir2StandingTop()).toBeGreaterThanOrEqual(240);
      expect(hook.ir2CrownTop()).toBeGreaterThanOrEqual(240);
    });
  });
});
