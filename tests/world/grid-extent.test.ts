import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GRID, LEVELS } from '../../src/config';
import type { Footprint, Vec3 } from '../../src/types';
import { buildItem, planBackdrop } from '../../src/world/backdrop';

const footprints = JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[];
const plan = planBackdrop(footprints);

const inside = (min: Vec3, max: Vec3) =>
  [0, 1, 2].every((a) => min[a] >= GRID.min[a] && max[a] <= GRID.max[a]);

describe('GRID fits the backdrop', () => {
  it('every backdrop item fits GRID', () => {
    const outside: string[] = [];
    for (const f of plan.footprints) {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const [x, z] of f.outer) {
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        z0 = Math.min(z0, z); z1 = Math.max(z1, z);
      }
      if (!inside([x0, LEVELS.land + f.minHeight, z0], [x1, LEVELS.land + f.height, z1])) outside.push(f.osm);
    }
    expect(plan.footprints.length).toBeGreaterThan(1000);
    expect(outside).toEqual([]);

    for (const l of plan.landmarks) {
      // The mesh of the landmark's 1 m grid spans exactly its solid voxels.
      const p = buildItem({ kind: 'landmark', l }).positions;
      expect(p.length, l.id).toBeGreaterThan(0);
      const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < p.length; i += 3) {
        for (let a = 0; a < 3; a++) {
          min[a] = Math.min(min[a], p[i + a]);
          max[a] = Math.max(max[a], p[i + a]);
        }
      }
      if (!inside(min, max)) outside.push(`${l.id} ${min} .. ${max}`);
    }
    expect(outside).toEqual([]);
  }, 120_000); // builds every backdrop landmark at 1 m, heroes included: well over the 5 s default under load
});
