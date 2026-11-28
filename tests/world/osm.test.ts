import { describe, expect, it } from 'vitest';
import rawText from '../../data/osm/raw.json?raw';
import overridesText from '../../data/height-overrides.json?raw';
import { project, unproject } from '../../src/geo/project';
import { WORLD_BOX } from '../../src/config';
import { buildFootprints, resolveHeight, type OsmElement } from '../../src/world/osm';

const ll = (x: number, z: number) => {
  const [lat, lon] = unproject(x, z);
  return { lat, lon };
};
const sq = (x0: number, z0: number, x1: number, z1: number) => [
  ll(x0, z0),
  ll(x1, z0),
  ll(x1, z1),
  ll(x0, z1),
  ll(x0, z0), // OSM rings repeat the first node
];
const way = (id: number, tags: Record<string, string>, geometry = sq(0, 0, 20, 20)): OsmElement => ({
  type: 'way',
  id,
  tags,
  geometry,
});

describe('resolveHeight', () => {
  it('uses the height tag', () => {
    expect(resolveHeight({ height: '50' }, {}, 'way/1')).toBe(50);
  });
  it('treats height=0 as unset and falls back to building:levels * 3.5', () => {
    expect(resolveHeight({ height: '0', 'building:levels': '10' }, {}, 'way/1')).toBe(35);
  });
  it('uses building:levels alone', () => {
    expect(resolveHeight({ 'building:levels': '4' }, {}, 'way/1')).toBe(14);
  });
  it('defaults to 12 m with no usable tags', () => {
    expect(resolveHeight({}, {}, 'way/1')).toBe(12);
    expect(resolveHeight({ height: '0' }, {}, 'way/1')).toBe(12);
    expect(resolveHeight({ height: 'tall' }, {}, 'way/1')).toBe(12);
  });
  it('parses a unit suffix', () => {
    expect(resolveHeight({ height: '45 m' }, {}, 'way/1')).toBe(45);
    expect(resolveHeight({ height: '45.5m' }, {}, 'way/1')).toBe(45.5);
  });
  it('lets an override by OSM id win over the tags', () => {
    const tags = { height: '30', 'building:levels': '6' };
    expect(resolveHeight(tags, { 'way/123': 284 }, 'way/123')).toBe(284);
    expect(resolveHeight(tags, { 'way/123': 284 }, 'way/124')).toBe(30);
  });
});

describe('buildFootprints', () => {
  it('carries min_height and projects with project()', () => {
    const { footprints } = buildFootprints(
      [way(7, { 'building:part': 'yes', height: '60', min_height: '30' }, sq(0, 0, 20, 10))],
      {},
    );
    expect(footprints).toHaveLength(1);
    const f = footprints[0];
    expect(f.osm).toBe('way/7');
    expect(f.height).toBe(60);
    expect(f.minHeight).toBe(30);
    expect(f.kind).toBe('part');
    expect(f.outer).toHaveLength(4); // closing node dropped
    const [x, z] = project(ll(20, 10).lat, ll(20, 10).lon);
    expect(f.outer.some(([px, pz]) => Math.abs(px - x) < 1e-6 && Math.abs(pz - z) < 1e-6)).toBe(true);
  });

  it('keeps the hole of a relation multipolygon with an inner ring', () => {
    const outerA = [ll(0, 0), ll(40, 0), ll(40, 40)];
    const outerB = [ll(40, 40), ll(0, 40), ll(0, 0)]; // second half of the outer ring
    const inner = sq(10, 10, 20, 20);
    const rel: OsmElement = {
      type: 'relation',
      id: 99,
      tags: { building: 'yes', type: 'multipolygon', height: '20' },
      members: [
        { type: 'way', ref: 1, role: 'outer', geometry: outerA },
        { type: 'way', ref: 2, role: 'outer', geometry: outerB },
        { type: 'way', ref: 3, role: 'inner', geometry: inner },
      ],
    };
    const { footprints } = buildFootprints([rel], {});
    expect(footprints).toHaveLength(1);
    expect(footprints[0].osm).toBe('relation/99');
    expect(footprints[0].outer).toHaveLength(4);
    expect(footprints[0].holes).toHaveLength(1);
    expect(footprints[0].holes[0]).toHaveLength(4);
  });

  it('drops footprints whose centroid is outside WORLD_BOX', () => {
    const [x, z] = project(WORLD_BOX.n + 0.01, WORLD_BOX.w - 0.01);
    const far = way(5, { building: 'yes', height: '30' }, sq(x, z, x + 20, z + 20));
    const near = way(6, { building: 'yes', height: '30' });
    const { footprints, stats } = buildFootprints([far, near], {});
    expect(footprints.map((f) => f.osm)).toEqual(['way/6']);
    expect(stats.raw).toBe(2);
    expect(stats.kept).toBe(1);
  });

  it('applies overrides by way and relation id', () => {
    const rel: OsmElement = {
      type: 'relation',
      id: 456,
      tags: { 'building:part': 'yes', height: '10' },
      members: [{ type: 'way', ref: 1, role: 'outer', geometry: sq(0, 0, 20, 20) }],
    };
    const { footprints } = buildFootprints([way(123, { building: 'yes', height: '30' }), rel], {
      'way/123': 284,
      'relation/456': 100,
    });
    expect(footprints.map((f) => f.height)).toEqual([284, 100]);
  });

  it('skips non-building elements, open rings and parts whose min_height is not below the height', () => {
    const els = [
      way(1, { highway: 'service' }),
      way(2, { building: 'yes' }, sq(0, 0, 20, 20).slice(0, 3)), // open: three nodes, not closed
      way(3, { 'building:part': 'yes', height: '280', min_height: '282' }),
      way(4, { building: 'yes', height: '9' }),
    ];
    const { footprints, stats } = buildFootprints(els, {});
    expect(footprints.map((f) => f.osm)).toEqual(['way/4']);
    expect(stats.raw).toBe(3); // building and building:part elements only
  });

  it('gives the same seed for the same element and different seeds for different ones', () => {
    const a = buildFootprints([way(10, { building: 'yes' })], {}).footprints[0];
    const a2 = buildFootprints([way(10, { building: 'yes' })], {}).footprints[0];
    const b = buildFootprints([way(11, { building: 'yes' })], {}).footprints[0];
    expect(a.seed).toBe(a2.seed);
    expect(a.seed).not.toBe(b.seed);
    expect(Number.isInteger(a.seed) && a.seed >= 0).toBe(true);
  });
});

describe('real data (data/osm/raw.json)', () => {
  const raw = JSON.parse(rawText) as { elements: OsmElement[] };
  const overrides = JSON.parse(overridesText) as Record<string, number>;
  const { footprints, stats } = buildFootprints(raw.elements, overrides);

  it('keeps at least 90% of the raw building elements and every height is above zero', () => {
    expect(stats.kept / stats.raw).toBeGreaterThanOrEqual(0.9);
    expect(footprints.every((f) => f.height > 0 && f.minHeight >= 0 && f.minHeight < f.height)).toBe(true);
  });

  it('applies every override to an element that exists in the data', () => {
    const byId = new Map(footprints.map((f) => [f.osm, f]));
    for (const [id, h] of Object.entries(overrides)) {
      expect(byId.get(id)?.height, id).toBe(h);
    }
  });

  it('puts the big towers at the heights in the research doc', () => {
    const h = (id: string) => footprints.find((f) => f.osm === id)?.height;
    expect(h('way/393100848')).toBe(284); // Guoco Tower, tall part
    expect(h('way/325793773')).toBe(280); // One Raffles Place Tower 1
    expect(h('way/1157548672')).toBe(280); // CapitaSpring
    expect(h('way/172915346')).toBe(245); // Ocean Financial Centre
  });

  it('keeps the Marina Bay Sands towers', () => {
    const names = ['Marina Bay Sands Tower 1', 'Marina Bay Sands Tower 2', 'Marina Bay Sands Tower 3'];
    for (const n of names) expect(footprints.some((f) => f.name === n), n).toBe(true);
  });
});
