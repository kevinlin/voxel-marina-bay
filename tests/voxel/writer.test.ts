import { describe, expect, it } from 'vitest';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';

describe('VoxelWriter', () => {
  it('box([0,0,0],[2,1,1]) at 0.5 m sets exactly 4x2x2 = 16 voxels', () => {
    const g = new SparseGrid(0.5, [0, 0, 0], [20, 20, 20]);
    new VoxelWriter(g).box([0, 0, 0], [2, 1, 1], M.Concrete);
    expect(g.count()).toBe(16);
    expect(g.bounds()).toEqual({ min: [0, 0, 0], max: [3, 1, 1] });
  });

  it('the same box at 1 m sets 2 voxels', () => {
    const g = new SparseGrid(1, [0, 0, 0], [10, 10, 10]);
    new VoxelWriter(g).box([0, 0, 0], [2, 1, 1], M.Concrete);
    expect(g.count()).toBe(2);
  });

  it('prism: square 10x10 with shell 1 at 1 m, 3 tall -> 36 per layer x 3', () => {
    const g = new SparseGrid(1, [0, 0, 0], [20, 20, 20]);
    new VoxelWriter(g).prism(
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
      0,
      3,
      M.Concrete,
      { shell: 1 },
    );
    expect(g.count()).toBe(36 * 3);
    // solid prism fills the whole 10x10
    const s = new SparseGrid(1, [0, 0, 0], [20, 20, 20]);
    new VoxelWriter(s).prism([[0, 0], [10, 0], [10, 10], [0, 10]], 0, 3, M.Concrete);
    expect(s.count()).toBe(100 * 3);
  });

  it('rotY = pi/2 maps local +x to world -z and keeps the voxel count', () => {
    const plain = new SparseGrid(0.5, [-20, -5, -20], [80, 20, 80]);
    new VoxelWriter(plain, [0, 0, 0], 0).box([0, 0, 0], [4, 1, 1], M.Concrete);
    expect(plain.count()).toBe(8 * 2 * 2);

    const rot = new SparseGrid(0.5, [-20, -5, -20], [80, 20, 80]);
    new VoxelWriter(rot, [0, 0, 0], Math.PI / 2).box([0, 0, 0], [4, 1, 1], M.Concrete);
    expect(rot.count()).toBe(plain.count());
    // world extent: x in [0,1), z in (-4, 0], y in [0,1)
    const b = rot.bounds()!;
    expect(rot.toMetres(b.min)).toEqual([0, 0, -4]);
    expect(rot.toMetres([b.max[0] + 1, b.max[1] + 1, b.max[2] + 1])).toEqual([1, 1, 0]);
  });

  it('at() nests a local frame (offset then rotation compose)', () => {
    const g = new SparseGrid(1, [-20, 0, -20], [40, 10, 40]);
    const w = new VoxelWriter(g, [10, 0, 0]).at([0, 0, 5], Math.PI / 2);
    // child origin at world (10,0,5); local +x -> world -z; local +z -> world +x
    w.box([0, 0, 0], [3, 1, 1], M.Steel);
    // world x in [10,11) is index 30; world z in [2,5) is indices 22..24
    expect(g.get(30, 0, 24)).toBe(M.Steel);
    expect(g.get(30, 0, 23)).toBe(M.Steel);
    expect(g.get(30, 0, 22)).toBe(M.Steel);
    expect(g.get(30, 0, 21)).toBe(0);
    expect(g.count()).toBe(3);
  });

  it('tube from [0,0,0] to [10,0,0] r 0.5 at 0.5 m sets 20..120 voxels, y index 0 or -1 off the axis', () => {
    // axis at y = 0 lies on the voxel boundary between index 3 and 4 (origin y = -2)
    const g = new SparseGrid(0.5, [-1, -2, -2], [40, 8, 8]);
    new VoxelWriter(g).tube([0, 0, 0], [10, 0, 0], 0.5, M.Steel);
    const n = g.count();
    expect(n).toBeGreaterThanOrEqual(20);
    expect(n).toBeLessThanOrEqual(120);
    const b = g.bounds()!;
    expect(b.min[1]).toBe(3);
    expect(b.max[1]).toBe(4);
  });

  it('cylinder, sphere and fill rasterise sensible voxel counts', () => {
    const g = new SparseGrid(0.5, [-10, -10, -10], [40, 40, 40]);
    new VoxelWriter(g).cylinder([0, -5, 0], 3, 4, M.Concrete);
    const vol = Math.PI * 9 * 4 / 0.125;
    expect(Math.abs(g.count() - vol)).toBeLessThan(vol * 0.05);

    const s = new SparseGrid(0.5, [-10, -10, -10], [40, 40, 40]);
    new VoxelWriter(s).sphere([0, 0, 0], 4, M.Glass);
    const sv = ((4 / 3) * Math.PI * 64) / 0.125;
    expect(Math.abs(s.count() - sv)).toBeLessThan(sv * 0.05);

    const f = new SparseGrid(1, [0, 0, 0], [10, 10, 10]);
    new VoxelWriter(f).fill([0, 0, 0], [4, 4, 4], ([x]) => (x < 2 ? M.Foliage : 0));
    expect(f.count()).toBe(2 * 4 * 4);
    expect(f.get(0, 0, 0)).toBe(M.Foliage);
    expect(f.get(2, 0, 0)).toBe(0);
  });

  it('writing Air carves a hole', () => {
    const g = new SparseGrid(1, [0, 0, 0], [10, 10, 10]);
    const w = new VoxelWriter(g);
    w.box([0, 0, 0], [6, 6, 6], M.Concrete);
    w.box([2, 2, 2], [4, 4, 4], M.Air);
    expect(g.count()).toBe(216 - 8);
  });

  it('ignores geometry outside the grid', () => {
    const g = new SparseGrid(1, [0, 0, 0], [4, 4, 4]);
    new VoxelWriter(g).box([-10, -10, -10], [100, 100, 100], M.Concrete);
    expect(g.count()).toBe(64);
  });
});

describe('VoxelWriter paint', () => {
  it.each([1, 0.5])('writer paint sees the current material at %s m', (size) => {
    const g = new SparseGrid(size, [-4, 0, -4], [16, 8, 16]);
    const w = new VoxelWriter(g).at([0, 0, 0], Math.PI / 2);
    expect(w.voxelSize).toBe(size);
    w.box([0, 0, 0], [size, size, size], M.Concrete);
    w.box([size, 0, 0], [2 * size, size, size], M.Stone);
    w.box([2 * size, 0, 0], [3 * size, size, size], M.Steel);
    w.paint([0, 0, 0], [4 * size, size, size], (_, current) => {
      if (current === M.Concrete) return M.Glass;
      if (current === M.Stone) return M.Air;
      return -1;
    });
    const at = (x: number) => g.get(...g.toVoxel([size / 2, size / 2, -(x + 0.5) * size]));
    expect([at(0), at(1), at(2), at(3)]).toEqual([M.Glass, M.Air, M.Steel, M.Air]);
    expect(g.count()).toBe(2);
  });
});
