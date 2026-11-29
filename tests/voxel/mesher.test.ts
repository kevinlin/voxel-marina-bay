import { describe, expect, it } from 'vitest';
import type { MeshBuffers } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M, MATERIALS } from '../../src/voxel/materials';
import { meshChunk, meshGrid } from '../../src/voxel/mesher';

const mk = (voxel = 0.5, origin: [number, number, number] = [0, 0, 0]) =>
  new SparseGrid(voxel, origin, [128, 128, 128]);

const quads = (m: MeshBuffers) => m.indices.length / 6;
const verts = (m: MeshBuffers) => m.positions.length / 3;

function vertex(m: MeshBuffers, i: number) {
  return {
    p: [m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]],
    n: [m.normals[i * 3], m.normals[i * 3 + 1], m.normals[i * 3 + 2]],
    c: Array.from(m.colors.subarray(i * 4, i * 4 + 3)),
  };
}

const lum = (c: number[]) => c[0] + c[1] + c[2];

describe('meshChunk', () => {
  it('returns empty buffers for a missing chunk', () => {
    const g = mk();
    const m = meshChunk(g, 0, 0, 0);
    expect(m.positions.length).toBe(0);
    expect(m.indices.length).toBe(0);
  });

  it('single voxel -> 6 quads, 24 verts, 36 indices, buffer lengths consistent', () => {
    const g = mk();
    g.set(3, 3, 3, M.Concrete);
    const m = meshChunk(g, 0, 0, 0);
    expect(quads(m)).toBe(6);
    expect(verts(m)).toBe(24);
    expect(m.indices.length).toBe(36);
    expect(m.normals.length).toBe(72);
    expect(m.colors.length).toBe(96);
    expect(Math.max(...m.indices)).toBe(23);
    // one quad per direction
    const dirs = new Set<string>();
    for (let i = 0; i < 24; i++) dirs.add(vertex(m, i).n.join(','));
    expect(dirs).toEqual(new Set(['1,0,0', '-1,0,0', '0,1,0', '0,-1,0', '0,0,1', '0,0,-1']));
  });

  it('triangles wind counter-clockwise seen from outside (match the normal)', () => {
    const g = mk();
    g.set(3, 3, 3, M.Concrete);
    g.set(4, 3, 3, M.Concrete);
    g.set(4, 4, 3, M.Concrete);
    const m = meshChunk(g, 0, 0, 0);
    for (let t = 0; t < m.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => vertex(m, m.indices[t + k]));
      const e1 = b.p.map((v, i) => v - a.p[i]);
      const e2 = c.p.map((v, i) => v - a.p[i]);
      const cross = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
      ];
      const dot = cross[0] * a.n[0] + cross[1] * a.n[1] + cross[2] * a.n[2];
      expect(dot).toBeGreaterThan(0);
    }
  });

  it('4x1x1 bar of one material -> 6 quads', () => {
    const g = mk();
    for (let x = 0; x < 4; x++) g.set(x + 2, 5, 5, M.Steel);
    expect(quads(meshChunk(g, 0, 0, 0))).toBe(6);
  });

  it('4x1x1 bar with alternating materials -> more than 6 quads, each material keeps its colour', () => {
    const g = mk();
    for (let x = 0; x < 4; x++) g.set(x + 2, 5, 5, x % 2 === 0 ? M.Steel : M.Glass);
    const m = meshChunk(g, 0, 0, 0);
    expect(quads(m)).toBeGreaterThan(6);
    // an isolated bar has no occluders, so AO is full and colours equal the material colours
    const seen = new Set<string>();
    for (let i = 0; i < verts(m); i++) seen.add(vertex(m, i).c.join(','));
    expect(seen).toEqual(new Set([MATERIALS[M.Steel].rgb.join(','), MATERIALS[M.Glass].rgb.join(',')]));
  });

  it('stores the face material id in the fourth colour byte of every vertex', () => {
    const g = mk();
    g.set(1, 1, 1, M.Steel);
    g.set(5, 1, 1, M.Glass);
    const m = meshChunk(g, 0, 0, 0);
    expect(m.colors.length).toBe(verts(m) * 4);
    for (let i = 0; i < verts(m); i++) {
      expect(m.colors[i * 4 + 3]).toBe(m.positions[i * 3] < 2 ? M.Steel : M.Glass);
    }
  });

  it('two voxels in adjacent chunks share no internal face (5 + 5 quads)', () => {
    const g = mk();
    g.set(31, 0, 0, M.Concrete);
    g.set(32, 0, 0, M.Concrete);
    const a = meshChunk(g, 0, 0, 0);
    const b = meshChunk(g, 1, 0, 0);
    expect(quads(a)).toBe(5);
    expect(quads(b)).toBe(5);
    expect(quads(a) + quads(b)).toBe(10);
  });

  it('an enclosed voxel contributes no faces', () => {
    const g = mk();
    for (let x = 0; x < 3; x++)
      for (let y = 0; y < 3; y++)
        for (let z = 0; z < 3; z++) g.set(x + 4, y + 4, z + 4, M.Concrete);
    g.set(5, 5, 5, M.Steel);
    const m = meshChunk(g, 0, 0, 0);
    expect(quads(m)).toBe(6);
    for (let i = 0; i < verts(m); i++) expect(vertex(m, i).c).toEqual(MATERIALS[M.Concrete].rgb);
  });

  it('AO: floor vertex touching a wall is darker than an open one', () => {
    const g = mk();
    for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) g.set(x, 0, z, M.Concrete);
    g.set(3, 1, 2, M.Concrete); // wall voxel standing on the floor
    const m = meshChunk(g, 0, 0, 0);
    const vs = 0.5;
    const top: { p: number[]; c: number[] }[] = [];
    for (let i = 0; i < verts(m); i++) {
      const v = vertex(m, i);
      if (v.n[1] === 1 && Math.abs(v.p[1] - vs) < 1e-6) top.push(v);
    }
    const at = (x: number, z: number) => top.filter((v) => Math.abs(v.p[0] - x * vs) < 1e-6 && Math.abs(v.p[2] - z * vs) < 1e-6);
    const wallSide = at(3, 2); // corner shared with the wall's footprint
    const open = at(0, 0);
    expect(wallSide.length).toBeGreaterThan(0);
    expect(open.length).toBeGreaterThan(0);
    for (const w of wallSide) for (const o of open) expect(lum(w.c)).toBeLessThan(lum(o.c));
  });

  it('AO: faces whose corners differ in AO are not merged across the difference', () => {
    const g = mk();
    for (let x = 0; x < 6; x++) g.set(x, 0, 0, M.Concrete);
    g.set(5, 1, 0, M.Concrete); // occludes only the end of the strip
    const m = meshChunk(g, 0, 0, 0);
    const colours = new Set<number>();
    for (let i = 0; i < verts(m); i++) {
      const v = vertex(m, i);
      if (v.n[1] === 1 && Math.abs(v.p[1] - 0.5) < 1e-6) colours.add(lum(v.c));
    }
    expect(colours.size).toBeGreaterThan(1); // both dark and lit vertices exist
    // lit far end must stay full brightness: the darkening does not leak over the strip
    const full = lum(MATERIALS[M.Concrete].rgb);
    expect(colours.has(full)).toBe(true);
  });

  it('positions are in metres: origin + index * voxelSize', () => {
    const g = mk(0.5, [10, -6, 20]);
    g.set(3, 4, 5, M.Concrete);
    const m = meshChunk(g, 0, 0, 0);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < verts(m); i++)
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], m.positions[i * 3 + k]);
        max[k] = Math.max(max[k], m.positions[i * 3 + k]);
      }
    expect(min).toEqual([11.5, -4, 22.5]);
    expect(max).toEqual([12, -3.5, 23]);
  });

  it('positions of a voxel in a non-origin chunk include the chunk offset', () => {
    const g = mk(1, [100, 0, 0]);
    g.set(33, 40, 70, M.Concrete); // chunk (1, 1, 2)
    const m = meshChunk(g, 1, 1, 2);
    expect(quads(m)).toBe(6);
    expect(Math.min(...Array.from(m.positions.filter((_, i) => i % 3 === 0)))).toBe(133);
    expect(Math.min(...Array.from(m.positions.filter((_, i) => i % 3 === 1)))).toBe(40);
    expect(Math.min(...Array.from(m.positions.filter((_, i) => i % 3 === 2)))).toBe(70);
  });

  it('AO and culling see across chunk borders (no wall/floor face, occluded floor vertices darkened)', () => {
    const shape = (g: SparseGrid, dx: number) => {
      for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) g.set(dx + x, 0, z, M.Concrete);
      g.set(dx + 3, 1, 2, M.Concrete);
    };
    const a = mk(1);
    shape(a, 4); // x 4..9, inside chunk 0
    const b = mk(1);
    shape(b, 29); // x 29..34, straddles chunks 0 and 1
    const ma = meshChunk(a, 0, 0, 0);
    const mb0 = meshChunk(b, 0, 0, 0);
    const mb1 = meshChunk(b, 1, 0, 0);
    const sumColours = (...ms: MeshBuffers[]) => ms.reduce((s, m) =>
      s + m.colors.reduce((x, y, i) => i % 4 === 3 ? x : x + y, 0), 0);
    // the split shape has extra quads along the chunk seam, but every shared-face cell must be culled
    expect(quads(mb0) + quads(mb1)).toBeGreaterThanOrEqual(quads(ma));
    const wallBottom = (m: MeshBuffers) => {
      let n = 0;
      for (let i = 0; i < verts(m); i++) if (m.normals[i * 3 + 1] === -1 && m.positions[i * 3 + 1] === 1) n++;
      return n;
    };
    expect(wallBottom(mb0) + wallBottom(mb1)).toBe(0); // no face between wall and floor
    expect(sumColours(mb0, mb1)).toBeGreaterThan(0);
    // dark (occluded) vertices exist in the straddling shape on the floor next to the wall
    const full = MATERIALS[M.Concrete].rgb.reduce((x, y) => x + y, 0);
    let dark = 0;
    for (const m of [mb0, mb1])
      for (let i = 0; i < verts(m); i++)
        if (m.normals[i * 3 + 1] === 1 && m.positions[i * 3 + 1] === 1 && lum(vertex(m, i).c) < full) dark++;
    expect(dark).toBeGreaterThan(0);
  });

  it('faces on the edge of the grid dims are emitted', () => {
    const g = new SparseGrid(1, [0, 0, 0], [4, 4, 4]);
    g.set(3, 3, 3, M.Concrete);
    expect(quads(meshChunk(g, 0, 0, 0))).toBe(6);
  });

  it('hollow 30^3 box in one chunk meshes in < 15 ms', () => {
    const g = new SparseGrid(0.5, [0, 0, 0], [32, 32, 32]);
    for (let x = 1; x <= 30; x++)
      for (let y = 1; y <= 30; y++)
        for (let z = 1; z <= 30; z++) {
          const shell = x === 1 || x === 30 || y === 1 || y === 30 || z === 1 || z === 30;
          if (shell) g.set(x, y, z, M.Concrete);
        }
    for (let i = 0; i < 5; i++) meshChunk(g, 0, 0, 0); // warm-up (JIT)
    const times: number[] = [];
    let m!: MeshBuffers;
    for (let i = 0; i < 7; i++) {
      const t0 = performance.now();
      m = meshChunk(g, 0, 0, 0);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const median = times[3];
    console.info(`hollow 30^3 chunk: median ${median.toFixed(2)} ms, worst ${times[6].toFixed(2)} ms, ${quads(m)} quads`);
    expect(quads(m)).toBeGreaterThanOrEqual(12);
    expect(median).toBeLessThan(15);
  });
});

describe('meshGrid', () => {
  it('empty grid -> empty buffers', () => {
    const m = meshGrid(mk());
    expect(m.positions.length).toBe(0);
    expect(m.indices.length).toBe(0);
  });

  it('concatenates all chunks with valid, offset indices', () => {
    const g = mk();
    g.set(31, 0, 0, M.Concrete);
    g.set(32, 0, 0, M.Concrete);
    g.set(70, 40, 3, M.Steel);
    const m = meshGrid(g);
    expect(quads(m)).toBe(5 + 5 + 6);
    expect(verts(m)).toBe(16 * 4);
    expect(Math.max(...m.indices)).toBe(verts(m) - 1);
    // chunk contributions are sums of meshChunk outputs
    let total = 0;
    for (const k of g.chunkKeys()) {
      const [cx, cy, cz] = g.unkey(k);
      total += quads(meshChunk(g, cx, cy, cz));
    }
    expect(quads(m)).toBe(total);
  });
});
