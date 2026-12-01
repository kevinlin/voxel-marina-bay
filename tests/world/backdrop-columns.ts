import type { MeshBuffers, Vec2 } from '../../src/types';

/** Each drawn column has at least one upward face, even when the greedy mesher joins their quads. */
export function* backdropColumns({ positions, normals }: MeshBuffers): Iterable<Vec2> {
  for (let i = 0; i < positions.length; i += 12) {
    if (normals[i + 1] !== 1) continue;
    let x0 = positions[i], x1 = x0, z0 = positions[i + 2], z1 = z0;
    for (let j = i + 3; j < i + 12; j += 3) {
      x0 = Math.min(x0, positions[j]);
      x1 = Math.max(x1, positions[j]);
      z0 = Math.min(z0, positions[j + 2]);
      z1 = Math.max(z1, positions[j + 2]);
    }
    for (let z = z0; z < z1; z++) {
      for (let x = x0; x < x1; x++) yield [x, z];
    }
  }
}
