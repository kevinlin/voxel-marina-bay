import { describe, expect, it } from 'vitest';
import buildings from '../../public/data/buildings.json';
import type { Footprint } from '../../src/types';
import { M, MATERIALS } from '../../src/voxel/materials';
import { FACADES } from '../../src/voxel/surfaces/facades';
import { extrudable, facadeMaterial, roofMaterial } from '../../src/world/registry';

const all = buildings as unknown as Footprint[];

/** The pick every extruded building had before the facades (frozen copy: the base must never change). */
function legacyPick(f: Footprint): number {
  const pick = f.seed % 5;
  if (f.height >= 40) return pick === 0 ? M.White : pick === 1 ? M.Stone : M.Glass;
  return pick < 2 ? M.Concrete : pick < 4 ? M.White : M.Stone;
}

const fp = (height: number, seed: number): Footprint => ({
  osm: 'way/1', outer: [[0, 0], [10, 0], [10, 10], [0, 10]], holes: [], height, minHeight: 0, kind: 'building', seed,
});

describe('generic facades', () => {
  it('gameplay unchanged per building', () => {
    for (const f of all) expect(MATERIALS[facadeMaterial(f)].base).toBe(legacyPick(f));
  });

  it('deterministic', () => {
    for (const f of all) expect(facadeMaterial(f)).toBe(facadeMaterial({ ...f }));
  });

  it('every facade is used', () => {
    const used = new Set(extrudable(all).map((f) => MATERIALS[facadeMaterial(f)].name));
    for (const s of FACADES) expect(used, s.name).toContain(s.name);
    expect(FACADES).toHaveLength(8);
  });

  it('rules by height and seed', () => {
    const name = (h: number, seed: number) => MATERIALS[facadeMaterial(fp(h, seed))].name;
    expect([2, 7, 12].map((s) => name(60, s))).toEqual(['CurtainSilver', 'CurtainGrey', 'CurtainBlue']);
    expect(name(11, 3)).toBe('Shophouse');
    expect(name(12, 3)).toBe('Residential');
    expect(name(39, 4)).toBe('Masonry');
    expect(name(40, 1)).toBe('StoneClad');
    expect(name(20, 0)).toBe('Precast');
  });

  it('tall curtain walls keep their wall on the roof', () => {
    const wall = facadeMaterial(fp(80, 2));
    expect(MATERIALS[wall].base).toBe(M.Glass);
    expect(roofMaterial(fp(80, 2), wall)).toBe(wall);
    expect(roofMaterial(fp(59, 2), facadeMaterial(fp(59, 2)))).toBe(M.Roof);
    expect(roofMaterial(fp(80, 1), facadeMaterial(fp(80, 1)))).toBe(M.Roof);
    expect(roofMaterial(fp(80, 3), M.Glass)).toBe(M.Roof);
  });
});
