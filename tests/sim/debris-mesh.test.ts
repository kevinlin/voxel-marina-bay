import { expect, it } from 'vitest';
import { columnHullPoints } from '../../src/sim/debris-mesh';
import type { Vec3 } from '../../src/types';

it('preserves the support of a mesh after discarding interior column vertices', () => {
  const vertices = [
    [0, 0, 0], [0, 2, 0], [0, 4, 0],
    [1, 1, 0], [1, 3, 0], [1, 5, 0],
    [2, 1, 1], [2, 2, 1], [2, 5, 1],
    [1, 8, 1], [1, 8, 1],
  ];
  const positions = Float32Array.from(vertices.flat());
  const points = columnHullPoints(positions, [2, 8, 1], 1);
  expect(points.length / 3).toBe(7);
  const support = (coords: Float32Array, direction: Vec3) => {
    let max = -Infinity;
    for (let i = 0; i < coords.length; i += 3) {
      max = Math.max(max, coords[i] * direction[0] + coords[i + 1] * direction[1] + coords[i + 2] * direction[2]);
    }
    return max;
  };
  for (const x of [-2, 0, 1]) for (const y of [-2, 0, 1]) for (const z of [-2, 0, 1]) {
    expect(support(points, [x, y, z])).toBe(support(positions, [x, y, z]));
  }
});
