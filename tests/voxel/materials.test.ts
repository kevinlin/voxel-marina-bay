import { describe, expect, it } from 'vitest';
import { M, MATERIALS, materialId } from '../../src/voxel/materials';

// The base rows (ids 0-18). Surfaces from src/voxel/surfaces/ are appended after them (v4 C0).
const BASE_ROWS = MATERIALS.slice(0, Object.keys(M).length);

const NEW_IDS = { MbsGlass: 13, SkyPark: 14, ArtSkin: 15, EspFin: 16, HelixSteel: 17, Supertree: 18 } as const;
const SOURCE: Record<keyof typeof NEW_IDS, number> = {
  MbsGlass: M.Glass,
  SkyPark: M.White,
  ArtSkin: M.White,
  EspFin: M.Stone,
  HelixSteel: M.Steel,
  Supertree: M.Foliage,
};

describe('material ids', () => {
  it.each(Object.entries(NEW_IDS))('M.%s is id %i', (name, id) => {
    expect((M as Record<string, number>)[name]).toBe(id);
  });

  it('has one base MATERIALS entry per id, in id order', () => {
    expect(BASE_ROWS).toHaveLength(Math.max(...Object.values(M)) + 1);
    expect(Object.entries(M).every(([name, id]) => MATERIALS[id].name === name)).toBe(true);
    expect(MATERIALS[M.MbsGlass].name).toBe('MbsGlass');
    expect(MATERIALS[M.Supertree].name).toBe('Supertree');
  });
});

describe('PBR table fields', () => {
  it.each(MATERIALS.map((m, i) => [i, m.name, m] as const))('%i %s has a usable tile, roughness and metalness', (_i, _name, m) => {
    expect(Number.isFinite(m.tile)).toBe(true);
    expect(m.tile).toBeGreaterThan(0);
    expect(m.roughness).toBeGreaterThanOrEqual(0);
    expect(m.roughness).toBeLessThanOrEqual(1);
    expect(m.metalness).toBeGreaterThanOrEqual(0);
    expect(m.metalness).toBeLessThanOrEqual(1);
  });

  it('holds the tuned per-material values (T5)', () => {
    const tile: Record<string, number> = {
      Concrete: 4, Steel: 2, Glass: 3, Frame: 2, Stone: 2, White: 3, Foliage: 2, Paving: 2, Roof: 4, Trunk: 2, Soil: 4, Anchor: 4,
      MbsGlass: 6.4, SkyPark: 6, ArtSkin: 6, EspFin: 3, HelixSteel: 2, Supertree: 4, Air: 1,
    };
    const rough: Record<string, number> = {
      Glass: 0.08, MbsGlass: 0.08, Steel: 0.5, HelixSteel: 0.35, Frame: 0.5, EspFin: 0.4, SkyPark: 0.5, ArtSkin: 0.55,
    };
    const metal: Record<string, number> = { Steel: 0.25, HelixSteel: 0.9, Frame: 0.3, EspFin: 0.8, SkyPark: 0.3 };
    for (const m of BASE_ROWS) {
      expect(m.tile, `${m.name} tile`).toBe(tile[m.name]);
      expect(m.roughness, `${m.name} roughness`).toBe(rough[m.name] ?? 0.88);
      expect(m.metalness, `${m.name} metalness`).toBe(metal[m.name] ?? 0);
    }
  });
});

describe('new landmark materials copy their source for gameplay', () => {
  it.each(Object.entries(SOURCE))('%s', (name, src) => {
    const a = MATERIALS[NEW_IDS[name as keyof typeof NEW_IDS]];
    const b = MATERIALS[src];
    expect(a.name).toBe(name);
    expect(a.rgb).toEqual(b.rgb);
    expect(a.strength).toBe(b.strength);
    expect(a.rocketResist).toBe(b.rocketResist);
    expect(a.shatters).toBe(b.shatters);
    expect(a.density).toBe(b.density);
    expect(a.price).toBe(b.price);
  });
});

describe('materials contract (v4 C0)', () => {
  it('ids under 256 (one byte per vertex)', () => {
    expect(MATERIALS.length).toBeLessThan(256);
  });

  it('names are unique', () => {
    expect(new Set(MATERIALS.map((m) => m.name)).size).toBe(MATERIALS.length);
  });

  it('every row keeps the gameplay numbers of its base row', () => {
    for (const m of MATERIALS) {
      const base = MATERIALS[m.base];
      expect(MATERIALS[base.base], `${m.name}: base must be a base row`).toBe(base);
      for (const k of ['strength', 'rocketResist', 'shatters', 'density', 'price'] as const) {
        expect(m[k], `${m.name}.${k}`).toBe(base[k]);
      }
    }
  });

  it('materialId finds by name and throws on an unknown name', () => {
    expect(materialId('Glass')).toBe(M.Glass);
    expect(() => materialId('nope')).toThrow(/unknown material: nope/);
  });
});
