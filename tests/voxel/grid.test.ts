import { describe, expect, it } from 'vitest';
import { CHUNK, SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';

const mk = () => new SparseGrid(0.5, [0, 0, 0], [100, 100, 100]);

describe('SparseGrid', () => {
  it('get on unallocated voxels is 0', () => {
    const g = mk();
    expect(g.get(5, 5, 5)).toBe(0);
    expect(g.chunkKeys()).toEqual([]);
  });

  it('exposes constructor fields and CHUNK = 32', () => {
    const g = new SparseGrid(1, [1, 2, 3], [10, 20, 30]);
    expect(CHUNK).toBe(32);
    expect(g.voxelSize).toBe(1);
    expect(g.origin).toEqual([1, 2, 3]);
    expect(g.dims).toEqual([10, 20, 30]);
  });

  it('set/get round-trips across a chunk border (x = 31, 32)', () => {
    const g = mk();
    g.set(31, 7, 9, M.Concrete);
    g.set(32, 7, 9, M.Steel);
    expect(g.get(31, 7, 9)).toBe(M.Concrete);
    expect(g.get(32, 7, 9)).toBe(M.Steel);
    expect(g.get(30, 7, 9)).toBe(0);
    expect(g.get(33, 7, 9)).toBe(0);
    expect(g.chunkKeys().length).toBe(2);
    expect(g.getChunk(0, 0, 0)).toBeInstanceOf(Uint8Array);
    expect(g.getChunk(1, 0, 0)).toBeInstanceOf(Uint8Array);
    expect(g.getChunk(2, 0, 0)).toBeUndefined();
  });

  it('writing air to an unallocated chunk allocates nothing and marks nothing dirty', () => {
    const g = mk();
    g.set(1, 1, 1, 0);
    expect(g.chunkKeys()).toEqual([]);
    expect(g.takeDirty()).toEqual([]);
  });

  it('count() and bounds() on three voxels', () => {
    const g = mk();
    g.set(3, 4, 5, M.Concrete);
    g.set(40, 2, 70, M.Glass);
    g.set(10, 60, 1, M.Concrete);
    expect(g.count()).toBe(3);
    expect(g.count((m) => m === M.Concrete)).toBe(2);
    expect(g.bounds()).toEqual({ min: [3, 2, 1], max: [40, 60, 70] });
    expect(g.bounds((m) => m === M.Glass)).toEqual({ min: [40, 2, 70], max: [40, 2, 70] });
    expect(g.bounds((m) => m === M.Steel)).toBeNull();
    expect(new SparseGrid(1, [0, 0, 0], [8, 8, 8]).bounds()).toBeNull();
  });

  it('takeDirty() returns touched chunk keys once, then []', () => {
    const g = mk();
    g.set(1, 1, 1, M.Concrete);
    g.set(33, 1, 1, M.Concrete);
    g.set(2, 1, 1, M.Concrete);
    const dirty = g.takeDirty();
    expect(dirty.sort()).toEqual([g.key(0, 0, 0), g.key(1, 0, 0)].sort());
    expect(g.takeDirty()).toEqual([]);
  });

  it('key/unkey round-trip', () => {
    const g = mk();
    const cases: [number, number, number][] = [
      [0, 0, 0],
      [1, 2, 3],
      [37, 14, 50],
      [1023, 1023, 1023],
    ];
    for (const c of cases) {
      expect(g.unkey(g.key(c[0], c[1], c[2]))).toEqual(c);
    }
    expect(g.key(0, 0, 0)).not.toBe(g.key(1, 0, 0));
  });

  it('setting every voxel of a chunk to air, then setChunk(undefined), drops it', () => {
    const g = mk();
    for (let x = 0; x < CHUNK; x++) for (let y = 0; y < CHUNK; y++) for (let z = 0; z < CHUNK; z++) g.set(x, y, z, M.Concrete);
    expect(g.count()).toBe(CHUNK ** 3);
    for (let x = 0; x < CHUNK; x++) for (let y = 0; y < CHUNK; y++) for (let z = 0; z < CHUNK; z++) g.set(x, y, z, 0);
    expect(g.count()).toBe(0);
    g.takeDirty();
    g.setChunk(0, 0, 0, undefined);
    expect(g.getChunk(0, 0, 0)).toBeUndefined();
    expect(g.chunkKeys()).toEqual([]);
    expect(g.takeDirty()).toEqual([g.key(0, 0, 0)]);
  });

  it('setChunk installs dense data', () => {
    const g = mk();
    const data = new Uint8Array(CHUNK ** 3);
    data[0] = M.Steel;
    g.setChunk(1, 0, 0, data);
    expect(g.get(32, 0, 0)).toBe(M.Steel);
    expect(() => g.setChunk(0, 0, 0, new Uint8Array(10))).toThrow();
  });

  it('out-of-dims set is ignored and out-of-dims get is 0', () => {
    const g = new SparseGrid(1, [0, 0, 0], [10, 10, 10]);
    g.set(10, 0, 0, M.Concrete);
    g.set(-1, 0, 0, M.Concrete);
    g.set(0, 0, 11, M.Concrete);
    expect(g.count()).toBe(0);
    expect(g.chunkKeys()).toEqual([]);
    expect(g.get(10, 0, 0)).toBe(0);
    expect(g.get(-1, 0, 0)).toBe(0);
    expect(g.get(5000, 5000, 5000)).toBe(0);
  });

  it('toVoxel / toMetres convert with origin and voxel size', () => {
    const g = new SparseGrid(0.5, [-300, -6, -560], [1200, 472, 1620]);
    expect(g.toVoxel([-300, -6, -560])).toEqual([0, 0, 0]);
    expect(g.toVoxel([-299.6, -5.4, -559.1])).toEqual([0, 1, 1]);
    expect(g.toVoxel([-300.1, -6, -560])).toEqual([-1, 0, 0]);
    expect(g.toMetres([2, 4, 6])).toEqual([-299, -4, -557]);
  });
});
