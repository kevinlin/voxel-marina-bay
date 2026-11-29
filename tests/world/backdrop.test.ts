import { expect, it } from 'vitest';
import type { MeshBuffers } from '../../src/types';
import { M } from '../../src/voxel/materials';
import { mergeMeshes } from '../../src/world/backdrop';

it('preserves RGBA and offsets indices when merging backdrop tile components', () => {
  const quad = (id: number): MeshBuffers => ({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    normals: new Int8Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    colors: new Uint8Array([12, 34, 56, id, 12, 34, 56, id, 12, 34, 56, id, 12, 34, 56, id]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  });
  const a = quad(M.Concrete), b = quad(M.Glass);
  const merged = mergeMeshes([a, b]);
  expect(merged.colors).toEqual(new Uint8Array([...a.colors, ...b.colors]));
  expect([...merged.indices]).toEqual([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
});
