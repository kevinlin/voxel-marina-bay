import { describe, expect, it } from 'vitest';
import { BufferAttribute, Mesh, MeshBasicMaterial, Scene } from 'three';
import { BackdropTiles } from '../../src/render/backdrop-tiles';
import { ORIGIN } from '../../src/config';
import type { BackdropItemRange, Footprint, Landmark } from '../../src/types';
import { M } from '../../src/voxel/materials';
import { buildTile, tileKey, tileOf, type BackdropItem } from '../../src/world/backdrop';

const square = (cx: number, cz: number, half: number): [number, number][] => [
  [cx - half, cz - half], [cx + half, cz - half], [cx + half, cz + half], [cx - half, cz + half],
];
const footprint = (osm: string, cx: number, cz: number, half = 6, height = 20): Footprint =>
  ({ osm, outer: square(cx, cz, half), holes: [], height, minHeight: 0, kind: 'office', seed: 1 });
const building = (f: Footprint): BackdropItem => ({ kind: 'building', f });

// A small hand-built landmark: a 10 x 6 x 10 m block of concrete at the project origin.
const landmark: Landmark = {
  id: 'fixture',
  layer: 'backdrop',
  placement: { lat: ORIGIN.lat, lon: ORIGIN.lon, rotY: 0, replacesOsm: [] },
  build: (w) => w.box([-5, 2, -5], [5, 8, 5], M.Concrete),
};

describe('buildTile', () => {
  const items: BackdropItem[] = [
    building(footprint('way/1', 20, 20)),
    building(footprint('way/2', 60, 20)),
    building(footprint('way/1', 100, 20)), // a second polygon of way/1, not adjacent in plan order after way/2
    { kind: 'landmark', l: landmark },
  ];
  const tile = buildTile(items);

  it('ranges partition the tile', () => {
    const { mesh, items: ranges } = tile;
    expect(ranges.map((r) => r.id).sort()).toEqual(['landmark:fixture', 'osm:way/1', 'osm:way/2']);
    expect(new Set(ranges.map((r) => r.id)).size).toBe(ranges.length);
    let at = 0;
    for (const r of ranges) {
      expect(r.start).toBe(at); // sorted, disjoint, no gap
      expect(r.count).toBeGreaterThan(0);
      expect(r.count % 3).toBe(0);
      at += r.count;
    }
    expect(at).toBe(mesh.indices.length);
  });

  it('each range holds only its own triangles, inside its bounds', () => {
    const { mesh, items: ranges } = tile;
    for (const r of ranges) {
      for (let i = r.start; i < r.start + r.count; i++) {
        const v = mesh.indices[i];
        for (let a = 0; a < 3; a++) {
          const p = mesh.positions[v * 3 + a];
          expect(p).toBeGreaterThanOrEqual(r.min[a] - 1e-6);
          expect(p).toBeLessThanOrEqual(r.max[a] + 1e-6);
        }
      }
    }
    const one = ranges.find((r) => r.id === 'osm:way/1')!;
    expect(one.min[0]).toBeLessThan(15); // both polygons: x 14..26 and x 94..106
    expect(one.max[0]).toBeGreaterThan(105);
  });
});

/** Two tiles, one with ids A and B, one with A again: an id split across tiles. */
function setup() {
  const scene = new Scene();
  const tiles = new BackdropTiles(scene, new MeshBasicMaterial());
  const a1 = footprint('A', 20, 20), b1 = footprint('B', 60, 20), a2 = footprint('A', 300, 20);
  const t1 = buildTile([building(a1), building(b1)]);
  const t2 = buildTile([building(a2)]);
  expect(tileKey(tileOf(20, 20))).not.toBe(tileKey(tileOf(300, 20)));
  tiles.add([0, 0], t1.mesh, t1.items);
  tiles.add([1, 0], t2.mesh, t2.items);
  const meshes = scene.children.filter((c): c is Mesh => (c as Mesh).isMesh === true);
  const index = (m: Mesh) => m.geometry.getIndex() as BufferAttribute;
  return { scene, tiles, t1, t2, meshes, index };
}

describe('BackdropTiles', () => {
  it('adds one repacked mesh per non-empty tile', () => {
    const { meshes, tiles } = setup();
    expect(meshes).toHaveLength(2);
    expect(meshes[0].geometry.getAttribute('normal').itemSize).toBe(4);
    expect(meshes[0].matrixAutoUpdate).toBe(false);
    const empty = { positions: new Float32Array(0), normals: new Int8Array(0), colors: new Uint8Array(0), indices: new Uint32Array(0) };
    tiles.add([9, 9], empty, []);
    expect(tiles.visible('osm:A')).toBe(true);
  });

  it('an id split across tiles hides everywhere', () => {
    const { tiles, t1, t2, meshes, index } = setup();
    const rangeA1 = t1.items.find((r) => r.id === 'osm:A')!, rangeA2 = t2.items.find((r) => r.id === 'osm:A')!;
    const before1 = index(meshes[0]).array.slice(), before2 = index(meshes[1]).array.slice();
    tiles.hide(['osm:A']);
    for (const [m, r] of [[meshes[0], rangeA1], [meshes[1], rangeA2]] as const) {
      const arr = index(m).array;
      for (let i = r.start; i < r.start + r.count; i++) expect(arr[i]).toBe(0);
    }
    expect(tiles.visible('osm:A')).toBe(false);
    expect(tiles.visible('osm:B')).toBe(true);
    tiles.showAll();
    expect(index(meshes[0]).array).toEqual(before1);
    expect(index(meshes[1]).array).toEqual(before2);
    expect(tiles.visible('osm:A')).toBe(true);
  });

  it('hide zeroes exactly the range and showAll restores bytes', () => {
    const { tiles, t1, meshes, index } = setup();
    const attr = index(meshes[0]);
    const original = attr.array.slice();
    const r: BackdropItemRange = t1.items.find((x) => x.id === 'osm:B')!;
    tiles.hide(['osm:B']);
    const arr = attr.array;
    for (let i = 0; i < arr.length; i++) {
      if (i >= r.start && i < r.start + r.count) expect(arr[i]).toBe(0);
      else expect(arr[i]).toBe(original[i]);
    }
    expect(attr.updateRanges.some((u) => u.start <= r.start && u.start + u.count >= r.start + r.count)).toBe(true);
    tiles.hide(['osm:B']); // hiding twice must not overwrite the saved slice with zeros
    tiles.showAll();
    expect(attr.array).toEqual(original);
    expect(attr.updateRanges.some((u) => u.start <= r.start && u.start + u.count >= r.start + r.count)).toBe(true);
  });

  it('bounds is the union over tiles and overlapping lists only visible items', () => {
    const { tiles } = setup();
    const b = tiles.bounds('osm:A')!;
    expect(b.min[0]).toBeLessThan(15);
    expect(b.max[0]).toBeGreaterThan(305); // the second polygon's tile
    expect(tiles.bounds('osm:nope')).toBeUndefined();
    expect(tiles.overlapping([55, 0, 15], [65, 30, 25]).sort()).toEqual(['osm:B']);
    expect(tiles.overlapping([0, 0, 0], [400, 100, 40]).sort()).toEqual(['osm:A', 'osm:B']);
    expect(tiles.overlapping([500, 0, 0], [510, 10, 10])).toEqual([]);
    tiles.hide(['osm:B']);
    expect(tiles.overlapping([55, 0, 15], [65, 30, 25])).toEqual([]);
    expect(tiles.bounds('osm:B')).toBeDefined(); // still known while hidden
    tiles.showAll();
    expect(tiles.overlapping([55, 0, 15], [65, 30, 25])).toEqual(['osm:B']);
  });

  it('overlapping visits only nearby ranges', () => {
    const scene = new Scene();
    const tiles = new BackdropTiles(scene, new MeshBasicMaterial());
    // 40 x 30 buildings on a 70 m pitch (2.8 km x 2.1 km), every 4th one hidden below; tiles of 256 m as the worker makes them.
    const byTile = new Map<string, BackdropItem[]>();
    const all: BackdropItemRange[] = [];
    for (let i = 0; i < 40; i++) {
      for (let j = 0; j < 30; j++) {
        const x = i * 70, z = j * 70;
        const k = tileKey(tileOf(x, z));
        const list = byTile.get(k);
        const item = building(footprint(`${i}-${j}`, x, z, 5, 10 + ((i * j) % 7)));
        if (list) list.push(item);
        else byTile.set(k, [item]);
      }
    }
    for (const [k, items] of byTile) {
      const t = buildTile(items);
      all.push(...t.items);
      tiles.add(k.split(',').map(Number) as [number, number], t.mesh, t.items);
    }
    expect(all).toHaveLength(1200);
    tiles.hide(all.filter((_, n) => n % 4 === 0).map((r) => r.id));

    let seed = 12345;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const brute = (min: [number, number, number], max: [number, number, number]) =>
      all.filter((r) => tiles.visible(r.id) &&
        r.max[0] >= min[0] && r.min[0] <= max[0] && r.max[1] >= min[1] && r.min[1] <= max[1] && r.max[2] >= min[2] && r.min[2] <= max[2])
        .map((r) => r.id).sort();
    let hits = 0;
    for (let n = 0; n < 20; n++) {
      const x = rnd() * 2800 - 20, z = rnd() * 2100 - 20, y = rnd() * 15;
      const min: [number, number, number] = [x, y, z], max: [number, number, number] = [x + 10, y + 10, z + 10];
      const before = tiles.rangeTests;
      const got = tiles.overlapping(min, max);
      expect(tiles.rangeTests - before).toBeLessThan(50);
      expect(new Set(got).size).toBe(got.length);
      expect(got.sort()).toEqual(brute(min, max));
      hits += got.length;
    }
    expect(hits).toBeGreaterThan(0);
  });

  it('ignores unknown ids', () => {
    const { tiles } = setup();
    expect(() => tiles.hide(['osm:nope'])).not.toThrow();
    expect(tiles.visible('osm:nope')).toBe(false);
  });
});

