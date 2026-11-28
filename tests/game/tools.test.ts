import { beforeAll, describe, expect, it } from 'vitest';
import buildingsText from '../../public/data/buildings.json?raw';
import { project } from '../../src/geo/project';
import { mbs } from '../../src/landmarks/mbs';
import { PLAYER, spawnState } from '../../src/game/player';
import { BackdropIndex } from '../../src/game/raycast';
import { CHARGE, MAX_CHARGES, ROCKET, Tools, legRing, mbsTowerFootprints, throughDepth, toolsHookPart, type ExplosionEvent, type ToolSim } from '../../src/game/tools';
import { carve, findFailures } from '../../src/sim/collapse';
import type { CarveShape, Footprint, MarinaTestHook, Vec2, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';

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

  it('a rocket at a backdrop footprint returns { backdrop: true }, issues no carve and still explodes', () => {
    const g = mk();
    const sim = new FakeSim(g);
    const backdrop = new BackdropIndex([building('way/9', square(100, 2, 10), 40)]);
    const events: ExplosionEvent[] = [];
    const tools = new Tools({ sim, backdrop, onExplosion: (e) => events.push(e) });
    const res = tools.fireRocket([0, 12, 2], [1, 0, 0]);
    expect(res).toMatchObject({ backdrop: true });
    expect(res!.p[0]).toBeCloseTo(90, 1);
    expect(sim.calls).toHaveLength(0);
    expect(tools.explosions()).toBe(1);
    expect(tools.lastHit()).toMatchObject({ backdrop: true });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'rocket', backdrop: true });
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

  it('use("charge") does not place on a backdrop building (it cannot be cut)', () => {
    const g = mk();
    const backdrop = new BackdropIndex([building('way/9', square(100, 2, 10), 40)]);
    const tools = new Tools({ sim: new FakeSim(g), backdrop });
    expect(tools.use('charge', [0, 12, 2], [1, 0, 0])).toBe(false);
    expect(tools.charges()).toHaveLength(0);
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
