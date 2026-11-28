import type { Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';

const voxel = 0.5;

function box(writer: VoxelWriter, min: Vec3, max: Vec3, material: number): void {
  writer.box(min.map((n) => n * voxel) as Vec3, max.map((n) => n * voxel) as Vec3, material);
}

export function neckBlock(): SparseGrid {
  const grid = new SparseGrid(voxel, [-4, 2, 8], [12, 12, 8]);
  const writer = new VoxelWriter(grid, grid.origin);
  box(writer, [2, 0, 2], [4, 1, 4], M.Anchor);
  box(writer, [2, 1, 2], [4, 10, 4], M.Concrete);
  box(writer, [4, 7, 2], [5, 8, 3], M.Concrete);
  box(writer, [5, 5, 1], [9, 9, 5], M.Concrete);
  box(writer, [8, 5, 1], [9, 9, 5], M.Steel);
  return grid;
}

export function span(): SparseGrid {
  const grid = new SparseGrid(voxel, [0, 0, 0], [24, 16, 8]);
  const writer = new VoxelWriter(grid);
  for (const x of [2, 19]) {
    box(writer, [x, 0, 2], [x + 3, 1, 5], M.Anchor);
    box(writer, [x, 1, 2], [x + 3, 12, 5], M.Concrete);
  }
  box(writer, [2, 12, 2], [22, 14, 5], M.Steel);
  return grid;
}

export const joinY = 41;
export const deckY = 61;
export const towerPitch = 32;

export function towerLegX(y: number, leg: 'straight' | 'leaning', lean = 16): number {
  return leg === 'straight' ? 2 : 8 + lean - Math.floor(Math.max(0, y - 1) * lean / 39);
}

function tower(writer: VoxelWriter, lean?: number): void {
  for (const leg of ['straight', 'leaning'] as const) {
    const x = towerLegX(1, leg, lean);
    box(writer, [x, 0, 3], [x + 6, 1, 9], M.Anchor);
    for (let y = 1; y < joinY; y++) {
      const x = towerLegX(y, leg, lean);
      box(writer, [x, y, 3], [x + 6, y + 1, 9], M.Concrete);
    }
  }
  box(writer, [2, joinY, 3], [14, deckY, 9], M.Concrete);
}

export function aFrameTower(): SparseGrid {
  const grid = new SparseGrid(voxel, [0, 0, 0], [32, 64, 14]);
  tower(new VoxelWriter(grid));
  return grid;
}

export function threeTowers(): SparseGrid {
  const grid = new SparseGrid(voxel, [0, 0, 0], [100, 65, 14]);
  const writer = new VoxelWriter(grid);
  for (let i = 0; i < 3; i++) tower(writer.at([i * towerPitch * voxel, 0, 0]), 6);
  box(writer, [2, deckY, 2], [2 * towerPitch + 14 + 20, deckY + 3, 10], M.Steel);
  return grid;
}

export function largeTower(): SparseGrid {
  const grid = new SparseGrid(voxel, [0, 0, 0], [100, 400, 80]);
  const writer = new VoxelWriter(grid);
  box(writer, [0, 0, 0], [100, 1, 80], M.Anchor);
  box(writer, [0, 1, 0], [100, 400, 80], M.Concrete);
  return grid;
}
