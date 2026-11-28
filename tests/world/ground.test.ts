import { describe, expect, it } from 'vitest';
import rawText from '../../data/osm/raw.json?raw';
import { project } from '../../src/geo/project';
import { WORLD_BOX } from '../../src/config';
import type { GroundData, Polygon, Vec2 } from '../../src/types';
import { computeLand, landTriangles, pointInPolygons, polygonArea, ringArea } from '../../src/world/ground';
import { buildGround, type OsmElement } from '../../src/world/osm';

const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
];
const BOX = rect(0, 0, 100, 100);
const sumArea = (ps: Polygon[]) => ps.reduce((s, p) => s + polygonArea(p), 0);
const ground = (land: Polygon[]): GroundData => ({ land, water: [], parks: [], construction: [], roads: [] });

describe('computeLand', () => {
  it('turns a lake inside the box into a hole', () => {
    const land = computeLand(BOX, [{ outer: rect(40, 40, 60, 60), holes: [] }]);
    expect(land).toHaveLength(1);
    expect(land[0].holes).toHaveLength(1);
    expect(sumArea(land)).toBeCloseTo(10000 - 400, 6);
    expect(pointInPolygons(land, 50, 50)).toBe(false);
    expect(pointInPolygons(land, 10, 10)).toBe(true);
  });

  it('cuts a notch where water touches the box edge, and splits land when water crosses it', () => {
    const notch = computeLand(BOX, [{ outer: rect(-20, 40, 30, 60), holes: [] }]); // sticks out of the west edge
    expect(notch).toHaveLength(1);
    expect(notch[0].holes).toHaveLength(0);
    expect(sumArea(notch)).toBeCloseTo(10000 - 30 * 20, 6);
    expect(pointInPolygons(notch, 10, 50)).toBe(false);

    const river = computeLand(BOX, [{ outer: rect(-5, 40, 105, 60), holes: [] }]); // all the way across
    expect(river).toHaveLength(2);
    expect(sumArea(river)).toBeCloseTo(10000 - 100 * 20, 6);
    expect(pointInPolygons(river, 50, 10)).toBe(true);
    expect(pointInPolygons(river, 50, 90)).toBe(true);
    expect(pointInPolygons(river, 50, 50)).toBe(false);
  });

  it('merges water polygons that share an edge, even with a T-junction', () => {
    const a = rect(40, 40, 60, 60);
    const b: Vec2[] = [[60, 45], [80, 45], [80, 55], [60, 55]]; // its west edge lies on the middle of a's east edge
    const land = computeLand(BOX, [
      { outer: a, holes: [] },
      { outer: b, holes: [] },
    ]);
    expect(sumArea(land)).toBeCloseTo(10000 - 400 - 200, 6);
    expect(land).toHaveLength(1);
    expect(land[0].holes).toHaveLength(1); // one merged lake, not two
  });

  it('keeps an island inside a water polygon as land', () => {
    const lake = { outer: rect(20, 20, 80, 80), holes: [rect(45, 45, 55, 55).reverse()] };
    const land = computeLand(BOX, [lake]);
    expect(sumArea(land)).toBeCloseTo(10000 - 3600 + 100, 6);
    expect(pointInPolygons(land, 50, 50)).toBe(true);
    expect(pointInPolygons(land, 30, 30)).toBe(false);
    expect(land).toHaveLength(2); // the shore, and the island with no hole
  });

  it('returns the whole box when there is no water', () => {
    const land = computeLand(BOX, []);
    expect(land).toHaveLength(1);
    expect(sumArea(land)).toBeCloseTo(10000, 6);
  });
});

describe('landTriangles', () => {
  it('has the same area as the land polygons, holes respected', () => {
    const land = computeLand(BOX, [
      { outer: rect(40, 40, 60, 60), holes: [] },
      { outer: rect(-5, 5, 20, 15), holes: [] },
    ]);
    const tris = landTriangles(ground(land));
    expect(tris.length % 6).toBe(0);
    let area = 0;
    for (let i = 0; i < tris.length; i += 6) {
      area += Math.abs(ringArea([[tris[i], tris[i + 1]], [tris[i + 2], tris[i + 3]], [tris[i + 4], tris[i + 5]]]));
    }
    expect(Math.abs(area - sumArea(land)) / sumArea(land)).toBeLessThan(0.005);
    // no triangle centre falls in the lake
    for (let i = 0; i < tris.length; i += 6) {
      const cx = (tris[i] + tris[i + 2] + tris[i + 4]) / 3;
      const cz = (tris[i + 1] + tris[i + 3] + tris[i + 5]) / 3;
      expect(cx > 40 && cx < 60 && cz > 40 && cz < 60).toBe(false);
    }
  });

  it('winds every triangle so it faces +y (x east, z south)', () => {
    const tris = landTriangles(ground(computeLand(BOX, [{ outer: rect(40, 40, 60, 60), holes: [] }])));
    for (let i = 0; i < tris.length; i += 6) {
      const ax = tris[i + 2] - tris[i], az = tris[i + 3] - tris[i + 1];
      const bx = tris[i + 4] - tris[i], bz = tris[i + 5] - tris[i + 1];
      // normal.y of (a x b) in 3D with a = (ax,0,az), b = (bx,0,bz) is az*bx - ax*bz
      expect(az * bx - ax * bz).toBeGreaterThan(0);
    }
  });
});

describe('real data (data/osm/raw.json)', () => {
  const raw = JSON.parse(rawText) as { elements: OsmElement[] };
  const g = buildGround(raw.elements);
  const [x0, z0] = project(WORLD_BOX.n, WORLD_BOX.w);
  const [x1, z1] = project(WORLD_BOX.s, WORLD_BOX.e);
  const boxArea = (x1 - x0) * (z1 - z0);
  const at = (lat: number, lon: number) => project(lat, lon);

  it('puts mid-bay in water and not in land', () => {
    const [x, z] = at(1.285, 103.858);
    expect(pointInPolygons(g.water, x, z)).toBe(true);
    expect(pointInPolygons(g.land, x, z)).toBe(false);
  });

  it('puts Raffles Place in land and not in water', () => {
    const [x, z] = at(1.2841, 103.8515);
    expect(pointInPolygons(g.land, x, z)).toBe(true);
    expect(pointInPolygons(g.water, x, z)).toBe(false);
  });

  it('puts the Merlion Park shore edge 5 m inland in land, and 5 m out in water', () => {
    // The Merlion Park quay edge south of the statue runs north-south at about lon 103.854553 (lat 1.286721).
    // Land is to the west of it, the bay to the east; the points are 5 m either side.
    const [lx, lz] = at(1.286721, 103.854508);
    const [wx, wz] = at(1.286721, 103.854598);
    expect(pointInPolygons(g.land, lx, lz)).toBe(true);
    expect(pointInPolygons(g.water, lx, lz)).toBe(false);
    expect(pointInPolygons(g.water, wx, wz)).toBe(true);
    expect(pointInPolygons(g.land, wx, wz)).toBe(false);
  });

  it('covers the world box exactly once: land and water partition it', () => {
    expect(sumArea(g.land) + sumArea(g.water)).toBeGreaterThan(boxArea * 0.9999);
    expect(sumArea(g.land) + sumArea(g.water)).toBeLessThan(boxArea * 1.0001);
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 20000; i++) {
      const x = x0 + rnd() * (x1 - x0);
      const z = z0 + rnd() * (z1 - z0);
      const l = pointInPolygons(g.land, x, z);
      const w = pointInPolygons(g.water, x, z);
      expect(l !== w, `(${x.toFixed(1)}, ${z.toFixed(1)}) land=${l} water=${w}`).toBe(true);
    }
  });

  it('triangulates land to within 0.5% of its polygon area', () => {
    const tris = landTriangles(g);
    let area = 0;
    for (let i = 0; i < tris.length; i += 6) {
      area += Math.abs(ringArea([[tris[i], tris[i + 1]], [tris[i + 2], tris[i + 3]], [tris[i + 4], tris[i + 5]]]));
    }
    expect(Math.abs(area - sumArea(g.land)) / sumArea(g.land)).toBeLessThan(0.005);
  });

  it('fills the other ground layers', () => {
    expect(g.parks.length).toBeGreaterThan(10);
    expect(g.construction.length).toBeGreaterThan(0);
    expect(g.roads.length).toBeGreaterThan(500);
    expect(g.roads.every((r) => r.width > 0 && r.pts.length >= 2)).toBe(true);
  });
});
