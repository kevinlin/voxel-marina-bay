import { describe, expect, it } from 'vitest';
import { LEVELS } from '../../src/config';
import { carve, findFailures } from '../../src/sim/collapse';
import type { Footprint } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { facadeMaterial, roofMaterial } from '../../src/world/registry';
import { buildStructure } from '../../src/world/structure';

const tower: Footprint = {
  osm: 'way/1', outer: [[0, 0], [20, 0], [20, 20], [0, 20]], holes: [], height: 40, minHeight: 0, kind: 'building', seed: 2,
};

function build(): SparseGrid {
  const grid = new SparseGrid(0.5, [0, 0, 0], [40, 88, 40]);
  buildStructure(grid, tower);
  return grid;
}

describe('structural OSM buildings', () => {
  it('structure has facade, slabs and core', () => {
    const grid = build();
    const slab = grid.toVoxel([0, LEVELS.land + 4, 0])[1];
    const wall = facadeMaterial(tower);
    for (let z = 0; z < 40; z++) {
      for (let x = 0; x < 40; x++) {
        expect(grid.get(x, slab, z)).toBe(M.Concrete);
        expect(grid.get(x, 83, z)).toBe(roofMaterial(tower, wall));
        const facade = x === 0 || z === 0 || x === 39 || z === 39;
        const core = Math.hypot((x + 0.5) * 0.5 - 10, (z + 0.5) * 0.5 - 10) <= 3.6;
        expect(grid.get(x, slab + 1, z)).toBe(facade ? wall : core ? M.Concrete : M.Air);
        expect(grid.get(x, 3, z)).toBe(M.Anchor);
      }
    }
  });

  it('cutting the ground storey drops the top', () => {
    const grid = build();
    const result = carve(grid, { kind: 'slot', c: [20, 4, 10], normal: [1, 0, 0], width: 20, height: 3, depth: 20 });
    expect(result.removed).toBeGreaterThan(0);
    const islands = findFailures(grid, result.region);
    expect(islands).toHaveLength(1);
    expect(islands[0].data).toContain(roofMaterial(tower, facadeMaterial(tower)));
    expect(grid.get(0, 3, 0)).toBe(M.Anchor);
    expect(grid.get(20, 83, 20)).toBe(M.Air);
  });
});
