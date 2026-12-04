import { describe, expect, it } from 'vitest';
import { ZONE } from '../../src/config';
import { project } from '../../src/geo/project';
import type { Landmark } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M, MATERIALS } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';
import { ZONE_LANDMARKS } from '../../src/world/registry';

// Baseline recorded at efa24ae (v3 merged). The zone landmarks' shapes and gameplay numbers are frozen for v4
// (design_bay-frontage-realism.md): only a render variant with equal gameplay numbers may replace a material.
// Never edit these numbers to make a change pass.
// ArtScience is a zone landmark too and is frozen with the four the design names: it is the approved bar for v4.
const BASELINE: Record<string, { cells: number; hash: number }> = {
  'lv-maison': { cells: 43212, hash: 2210364141 },
  helix: { cells: 30068, hash: 1596732283 },
  ir2: { cells: 1246873, hash: 4040043383 }, // Frozen 2026-12-03 after the user signed off IR2 (tower, Skyloop, arena, podium).
  artscience: { cells: 376117, hash: 1131086154 },
  mbs: { cells: 2936487, hash: 3204409841 },
};

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
function fnv(h: number, n: number): number {
  for (let i = 0; i < 4; i++) {
    h ^= (n >>> (8 * i)) & 0xff;
    h = Math.imul(h, FNV_PRIME) >>> 0;
  }
  return h;
}
function fnvString(s: string): number {
  let h = FNV_OFFSET;
  for (let i = 0; i < s.length; i++) h = fnv(h, s.charCodeAt(i));
  return h;
}
// Code compares these ids by exact value (collapse and support: Anchor; charge plinth test in tools.ts: Stone, Paving,
// Soil, Anchor; e2e Esplanade helper: Glass), so for them the exact id is frozen, not only the gameplay numbers.
const EXACT = new Set<number>([M.Anchor, M.Stone, M.Paving, M.Soil, M.Glass]);
const gameplay = MATERIALS.map((m, id) =>
  fnvString(EXACT.has(id) ? `id ${id}` : `${m.strength}|${m.rocketResist}|${m.shatters}|${m.density}|${m.price}`));

function frozenSignature(l: Landmark): { cells: number; hash: number } {
  const dims = ZONE.max.map((n, i) => Math.ceil((n - ZONE.min[i]) / ZONE.voxel)) as [number, number, number];
  const grid = new SparseGrid(ZONE.voxel, ZONE.min, dims);
  const [x, z] = project(l.placement.lat, l.placement.lon);
  l.build(new VoxelWriter(grid, [x, 0, z], l.placement.rotY));
  let h = FNV_OFFSET;
  let cells = 0;
  for (const key of grid.chunkKeys().sort((a, b) => a - b)) {
    const data = grid.getChunk(...grid.unkey(key))!;
    for (let i = 0; i < data.length; i++) {
      if (data[i] === 0) continue;
      cells++;
      h = fnv(fnv(fnv(h, key), i), gameplay[data[i]]);
    }
  }
  return { cells, hash: h };
}

describe('zone landmarks are frozen', () => {
  it('covers every zone landmark', () => {
    expect(ZONE_LANDMARKS.map((l) => l.id).sort()).toEqual(Object.keys(BASELINE).sort());
  });

  it.each(ZONE_LANDMARKS)('$id keeps its solid cells and gameplay numbers', (l) => {
    expect(frozenSignature(l)).toEqual(BASELINE[l.id]);
  }, 120_000);
});
