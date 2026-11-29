import { describe, expect, it } from 'vitest';
import { BackdropIndex, raycastGrid, raycastWorld } from '../../src/game/raycast';
import { stepPlayer, type PlayerInput, type PlayerState } from '../../src/game/player';
import type { Footprint, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';

// 0.5 m grid whose voxel (0,0,0) starts at (-10, 0, -10): voxel index = (metres + 10) * 2 for x and z.
const mk = () => new SparseGrid(0.5, [-10, 0, -10], [80, 80, 80]);
const fillBox = (g: SparseGrid, a: Vec3, b: Vec3, m: number) => {
  for (let z = a[2]; z <= b[2]; z++) for (let y = a[1]; y <= b[1]; y++) for (let x = a[0]; x <= b[0]; x++) g.set(x, y, z, m);
};

const square = (cx: number, cz: number, half: number): [number, number][] => [
  [cx - half, cz - half], [cx + half, cz - half], [cx + half, cz + half], [cx - half, cz + half],
];
const footprint = (osm: string, outer: [number, number][], height: number, holes: [number, number][][] = [], minHeight = 0): Footprint =>
  ({ osm, outer, holes, height, minHeight, kind: 'office', seed: 1 });

describe('raycastGrid (voxel DDA)', () => {
  it('returns the first solid voxel and the face it entered through', () => {
    const g = mk();
    fillBox(g, [30, 4, 20], [31, 6, 22], M.Concrete); // x 5..6 m, y 2..3.5 m, z 0..1.5 m
    g.set(40, 5, 21, M.Steel); // a second solid further along the ray
    const hit = raycastGrid(g, [0.25, 2.75, 0.75], [1, 0, 0], 100)!;
    expect(hit).not.toBeNull();
    expect(hit.voxel).toEqual([30, 5, 21]);
    expect(hit.normal).toEqual([-1, 0, 0]);
    expect(hit.material).toBe(M.Concrete);
    expect(hit.distance).toBeCloseTo(4.75, 6);
    expect(hit.point[0]).toBeCloseTo(5, 6);
    expect(hit.point[1]).toBeCloseTo(2.75, 6);
  });

  it.each([
    ['+x', [0, 2.5, 0.5], [1, 0, 0], [-1, 0, 0]],
    ['-x', [10, 2.5, 0.5], [-1, 0, 0], [1, 0, 0]],
    ['-y (downward)', [5.5, 9, 0.5], [0, -1, 0], [0, 1, 0]],
    ['+y (upward)', [5.5, 0.25, 0.5], [0, 1, 0], [0, -1, 0]],
    ['+z', [5.5, 2.5, -5], [0, 0, 1], [0, 0, -1]],
    ['-z', [5.5, 2.5, 6], [0, 0, -1], [0, 0, 1]],
  ] as [string, Vec3, Vec3, Vec3][])('reports the entry face for a ray travelling %s', (_name, from, dir, normal) => {
    const g = mk();
    fillBox(g, [30, 4, 20], [31, 5, 21], M.Concrete); // x 5..6 m, y 2..3 m, z 0..1 m
    const hit = raycastGrid(g, from, dir, 100);
    expect(hit).not.toBeNull();
    expect(hit!.normal).toEqual(normal);
  });

  it('hits along a diagonal and the normal is the axis the ray crossed last', () => {
    const g = mk();
    fillBox(g, [40, 0, 40], [60, 20, 40], M.Concrete); // a wall in the z = 10..10.5 m plane
    const dir: Vec3 = [1, 0.2, 1];
    const hit = raycastGrid(g, [5.1, 2, 5], dir, 100)!;
    expect(hit.normal).toEqual([0, 0, -1]);
    expect(hit.point[2]).toBeCloseTo(10, 6);
    expect(hit.voxel[2]).toBe(40);
    // The reported point is on the ray.
    const len = Math.hypot(...dir);
    const t = hit.distance;
    expect(hit.point[0]).toBeCloseTo(5.1 + (dir[0] / len) * t, 6);
    expect(hit.point[1]).toBeCloseTo(2 + (dir[1] / len) * t, 6);
  });

  it('starts outside the grid and still finds the voxel; ignores solid that is beyond maxDist', () => {
    const g = mk();
    g.set(10, 10, 10, M.Concrete);
    expect(raycastGrid(g, [-500, 5.25, -4.75], [1, 0, 0], 1000)?.voxel).toEqual([10, 10, 10]);
    expect(raycastGrid(g, [-500, 5.25, -4.75], [1, 0, 0], 100)).toBeNull();
  });

  it('returns null for a ray through air', () => {
    const g = mk();
    fillBox(g, [30, 4, 20], [31, 5, 21], M.Concrete);
    expect(raycastGrid(g, [0, 20, 0], [1, 0, 0], 200)).toBeNull();
    expect(raycastGrid(g, [0.25, 2.25, 0.25], [-1, 0, 0], 200)).toBeNull(); // pointing away
    expect(raycastGrid(g, [0, 0, 0], [0, 0, 0], 200)).toBeNull(); // no direction
  });

  it('a ray that starts inside a solid voxel hits at distance 0', () => {
    const g = mk();
    g.set(10, 10, 10, M.Steel);
    const hit = raycastGrid(g, [-4.75, 5.25, -4.75], [1, 0, 0], 10)!;
    expect(hit.distance).toBe(0);
    expect(hit.voxel).toEqual([10, 10, 10]);
  });
});

describe('BackdropIndex', () => {
  const tower = footprint('way/1', square(100, 100, 10), 30);
  const court = footprint('way/2', square(200, 100, 20), 40, [square(200, 100, 8)]);
  const idx = new BackdropIndex([tower, court]);

  it('hits a footprint wall below its height, with a horizontal outward normal', () => {
    const hit = idx.raycast([0, 12, 100], [1, 0, 0], 500)!;
    expect(hit).not.toBeNull();
    expect(hit.point[0]).toBeCloseTo(90, 1);
    expect(hit.normal).toEqual([-1, 0, 0]);
  });

  it('passes over a building taller than the ray, and into a courtyard hole', () => {
    expect(idx.raycast([0, 60, 100], [1, 0, 0], 500)).toBeNull();
    const hit = idx.raycast([200, 100, 100], [0, -1, 0], 500)!; // from above into the courtyard
    expect(hit).toBeNull();
  });

  it('hits the roof from above', () => {
    const hit = idx.raycast([100, 80, 100], [0, -1, 0], 500)!;
    expect(hit.normal).toEqual([0, 1, 0]);
    expect(hit.point[1]).toBeCloseTo(32, 1); // land at +2 plus 30 m
  });

  it('rests a building on the land (+2 m) and honours minHeight', () => {
    const bridge = new BackdropIndex([footprint('way/3', square(0, 0, 10), 30, [], 20)]);
    expect(bridge.raycast([-50, 10, 0], [1, 0, 0], 100)).toBeNull(); // below the raised part
    expect(bridge.raycast([-50, 30, 0], [1, 0, 0], 100)).not.toBeNull();
  });

  it('also hits supplied landmark boxes', () => {
    const withBox = new BackdropIndex([], { boxes: [{ id: 'landmark:box', min: [10, 0, 10], max: [20, 50, 20] }] });
    const hit = withBox.raycast([0, 5, 15], [1, 0, 0], 100)!;
    expect(hit.point[0]).toBeCloseTo(10, 6);
    expect(hit.normal).toEqual([-1, 0, 0]);
  });

  it('blocks() answers for a player-sized box', () => {
    expect(idx.blocks([95, 3, 95], [96, 5, 96])).toBe(true);
    expect(idx.blocks([95, 40, 95], [96, 42, 96])).toBe(false); // above the roof
    expect(idx.blocks([0, 3, 0], [1, 5, 1])).toBe(false);
  });
});

describe('BackdropIndex items', () => {
  // A (x 90..110) stands in front of B (x 190..210) on a ray along +x at z = 100.
  const a = footprint('way/A', square(100, 100, 10), 30);
  const b = footprint('way/B', square(200, 100, 10), 30);
  const ray = (idx: BackdropIndex) => idx.raycast([0, 12, 100], [1, 0, 0], 500);

  it('hits carry the item id: osm for footprints, the landmark id for boxes', () => {
    const idx = new BackdropIndex([a, b], { boxes: [{ id: 'landmark:L', min: [300, 0, 90], max: [320, 50, 110] }] });
    expect(ray(idx)!.item).toBe('osm:way/A');
    expect(idx.raycast([250, 12, 100], [1, 0, 0], 500)!.item).toBe('landmark:L');
  });

  it('hidden items are invisible to raycast and blocks', () => {
    const idx = new BackdropIndex([a, b]);
    idx.hide(['osm:way/A']);
    const hit = ray(idx)!;
    expect(hit.item).toBe('osm:way/B');
    expect(hit.point[0]).toBeCloseTo(190, 1);
    expect(idx.blocks([99, 3, 99], [101, 5, 101])).toBe(false);
    expect(idx.blocks([199, 3, 99], [201, 5, 101])).toBe(true);
    idx.showAll();
    expect(ray(idx)!.item).toBe('osm:way/A');
    expect(idx.blocks([99, 3, 99], [101, 5, 101])).toBe(true);
    expect(idx.blocks([199, 3, 99], [201, 5, 101])).toBe(true);
  });

  it('hides every polygon of one OSM id, and landmark boxes by landmark id', () => {
    const a2 = footprint('way/A', square(100, 300, 10), 30);
    const idx = new BackdropIndex([a, a2], { boxes: [{ id: 'landmark:L', min: [300, 0, 90], max: [320, 50, 110] }] });
    idx.hide(['osm:way/A', 'landmark:L', 'osm:unknown']);
    expect(idx.raycast([0, 12, 100], [1, 0, 0], 500)).toBeNull();
    expect(idx.raycast([0, 12, 300], [1, 0, 0], 500)).toBeNull();
    expect(idx.raycast([250, 12, 100], [1, 0, 0], 500)).toBeNull();
    idx.showAll();
    expect(idx.raycast([0, 12, 300], [1, 0, 0], 500)).not.toBeNull();
    expect(idx.raycast([250, 12, 100], [1, 0, 0], 500)).not.toBeNull();
  });
});

describe('raycastWorld', () => {
  it('picks the nearer of zone voxels and the backdrop', () => {
    const g = mk();
    g.set(40, 10, 20, M.Concrete); // x 10..10.5 m, y 5..5.5, z 0..0.5
    const near = new BackdropIndex([footprint('way/9', square(100, 0, 10), 30)]);
    const hitZone = raycastWorld(g, near, [0, 5.25, 0.25], [1, 0, 0], 500)!;
    expect(hitZone.backdrop).toBe(false);
    const hitBackdrop = raycastWorld(g, near, [20, 5.25, 0.25], [1, 0, 0], 500)!;
    expect(hitBackdrop.backdrop).toBe(true);
    expect(hitBackdrop.point[0]).toBeCloseTo(90, 1);
  });

  it('is null in open air and works without a backdrop', () => {
    const g = mk();
    expect(raycastWorld(g, null, [0, 50, 0], [1, 0, 0], 500)).toBeNull();
  });
});

describe('stepPlayer (collision)', () => {
  const none: PlayerInput = { forward: false, back: false, left: false, right: false, jump: false, down: false, fast: false };
  const stand = (x: number, y: number, z: number, fly = false): PlayerState => ({ pos: [x, y, z], vel: [0, 0, 0], yaw: 0, pitch: 0, fly, onGround: false });
  const run = (s: PlayerState, input: PlayerInput, world: Parameters<typeof stepPlayer>[3], seconds: number) => {
    for (let i = 0; i < seconds * 60; i++) stepPlayer(s, input, 1 / 60, world);
  };

  it('falls onto the zone voxels and stands on them', () => {
    const g = mk();
    fillBox(g, [0, 0, 0], [79, 7, 79], M.Paving); // slab up to y = 4 m
    const s = stand(0, 10, 0);
    run(s, none, { grid: g, groundY: () => 0 }, 3);
    expect(s.pos[1]).toBeCloseTo(4, 2);
    expect(s.onGround).toBe(true);
  });

  it('is stopped by a wall and slides along it', () => {
    const g = mk();
    fillBox(g, [0, 0, 0], [79, 3, 79], M.Paving); // floor to y = 2
    fillBox(g, [30, 4, 0], [31, 40, 79], M.Concrete); // wall at x = 5..6, z from -10 on
    const s = stand(0, 2, 0); // yaw 0 looks along -z, so strafe right (+x) into the wall
    run(s, { ...none, right: true, forward: true }, { grid: g, groundY: () => 0 }, 2);
    expect(s.pos[0]).toBeLessThan(5);
    expect(s.pos[0]).toBeGreaterThan(4); // flush with the wall: 5 m minus the 0.35 m radius
    expect(s.pos[2]).toBeLessThan(-3); // still slid forward (towards -z)
  });

  it('walks up a 0.5 m step but not a 2 m wall', () => {
    const g = mk();
    fillBox(g, [0, 0, 0], [79, 3, 79], M.Paving); // y = 2
    fillBox(g, [30, 4, 0], [79, 4, 79], M.Paving); // 0.5 m step at x >= 5
    const s = stand(0, 2, 0);
    s.yaw = -Math.PI / 2; // facing +x
    run(s, { ...none, forward: true }, { grid: g, groundY: () => 0 }, 3);
    expect(s.pos[0]).toBeGreaterThan(8);
    expect(s.pos[1]).toBeCloseTo(2.5, 2);
  });

  it('jumps, and fly mode ignores gravity', () => {
    const g = mk();
    const s = stand(0, 2, 0);
    s.onGround = true;
    stepPlayer(s, { ...none, jump: true }, 1 / 60, { grid: g, groundY: () => 2 });
    expect(s.vel[1]).toBeGreaterThan(5);
    const f = stand(0, 100, 0, true);
    run(f, none, { grid: g, groundY: () => 2 }, 2);
    expect(f.pos[1]).toBeCloseTo(100, 3);
    run(f, { ...none, jump: true }, { grid: g, groundY: () => 2 }, 1);
    expect(f.pos[1]).toBeGreaterThan(110);
  });

  it('cannot walk through a backdrop building but can land on its roof', () => {
    const g = mk();
    const b = new BackdropIndex([footprint('way/1', square(40, 0, 10), 30)]);
    const s = stand(0, 2, 0);
    s.yaw = -Math.PI / 2;
    run(s, { ...none, forward: true }, { grid: g, backdrop: b, groundY: () => 2 }, 5);
    expect(s.pos[0]).toBeLessThan(30);
    const roof = stand(40, 60, 0);
    run(roof, none, { grid: g, backdrop: b, groundY: () => 2 }, 4);
    expect(roof.pos[1]).toBeCloseTo(32, 1);
  });
});

describe('BackdropIndex.topsAt', () => {
  const idx = new BackdropIndex(
    [footprint('way/1', square(100, 100, 10), 30), footprint('way/2', square(200, 100, 20), 40, [square(200, 100, 8)])],
    { boxes: [{ id: 'landmark:box', min: [300, 0, 300], max: [310, 55, 310] }] },
  );

  it('returns the y1 of the items overlapping the x-z box', () => {
    expect(idx.topsAt([95, 0, 95], [96, 5, 96])).toEqual([32]); // land +2 plus 30 m
    expect(idx.topsAt([302, 0, 302], [303, 5, 303])).toEqual([55]);
  });

  it('is empty in open ground, inside a courtyard hole and above no item', () => {
    expect(idx.topsAt([0, 0, 0], [1, 5, 1])).toEqual([]);
    expect(idx.topsAt([199, 0, 99], [201, 5, 101])).toEqual([]);
  });

  it('lists every item the box touches', () => {
    const two = new BackdropIndex([footprint('way/1', square(0, 0, 10), 30), footprint('way/2', square(15, 0, 10), 50)]);
    expect([...two.topsAt([4, 0, -1], [6, 5, 1])].sort((a, b) => a - b)).toEqual([32, 52]);
  });
});

describe('BackdropIndex.itemsIn', () => {
  // A long landmark as two column boxes 400 m apart (a bridge's piers), and a small footprint.
  const idx = new BackdropIndex([footprint('way/7', square(200, 300, 3), 20)], {
    boxes: [
      { id: 'landmark:bridge', min: [0, 0, 0], max: [4, 30, 4] },
      { id: 'landmark:bridge', min: [400, 0, 0], max: [404, 30, 4] },
    ],
  });

  it('ignores a box inside a landmark\'s overall bounds but away from its columns', () => {
    expect(idx.itemsIn([200, 5, 0], [204, 10, 4])).toEqual([]);
  });

  it('reports a landmark once when the box meets one of its columns', () => {
    expect(idx.itemsIn([2, 5, 2], [6, 10, 6])).toEqual(['landmark:bridge']);
  });

  it('reports a small footprint lying wholly inside a large box', () => {
    expect(idx.itemsIn([150, 0, 250], [250, 40, 350])).toEqual(['osm:way/7']);
  });

  it('skips hidden items', () => {
    idx.hide(['osm:way/7']);
    expect(idx.itemsIn([150, 0, 250], [250, 40, 350])).toEqual([]);
    idx.showAll();
  });
});
