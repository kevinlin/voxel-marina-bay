import { readFileSync } from 'node:fs';
import { ClipType, Clipper, EndType, FillRule, JoinType, type Paths64 } from 'clipper2-ts';
import { beforeAll, describe, expect, it } from 'vitest';
import { LEVELS } from '../../src/config';
import { project } from '../../src/geo/project';
import type { Footprint, GroundData, StreetsData, StreetSurface, Vec2 } from '../../src/types';
import { pointInPolygons, polygonArea, ringArea } from '../../src/world/ground';
import type { OsmElement } from '../../src/world/osm';
import { buildStreets, junctions, roadWidth, type OsmNode } from '../../src/world/streets';
import { buildings, ground, nodes, ways } from './streets-fixture';

const surfaceNames: StreetSurface[] = ['carriageway', 'kerb', 'pavement', 'parks', 'construction'];
const SCALE = 1000;
const path = (points: Vec2[]) => points.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) }));
const area = (paths: Paths64) => Clipper.areaPaths(paths) / SCALE ** 2;
const landArea = ground.land.reduce((sum, p) => sum + polygonArea(p), 0);
const near = (a: Vec2, b: Vec2, distance = 0.001) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= distance;

function triangles(data: StreetsData, bin: Float32Array, name: StreetSurface): Vec2[][] {
  const { offset, count } = data.surfaces[name];
  const result: Vec2[][] = [];
  for (let i = offset * 2; i < (offset + count) * 2; i += 6) {
    result.push([[bin[i], bin[i + 1]], [bin[i + 2], bin[i + 3]], [bin[i + 4], bin[i + 5]]]);
  }
  return result;
}

const cross = (a: Vec2, b: Vec2, p: Vec2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const inTriangles = (p: Vec2, ts: Vec2[][]) =>
  ts.some(([a, b, c]) => cross(a, b, p) <= 0.00001 && cross(b, c, p) <= 0.00001 && cross(c, a, p) <= 0.00001);

function unionTriangles(ts: Vec2[][]): Paths64 {
  return Clipper.union(ts.map(t => path([...t].reverse())), FillRule.NonZero);
}

function* edges(ring: Vec2[]) {
  for (let i = 0; i < ring.length; i++) yield [ring[i], ring[(i + 1) % ring.length]] as const;
}

function shoreEdge(p: Vec2) {
  return [ground.land[0].outer, ...ground.land[0].holes].flatMap(r => [...edges(r)])
    .find(([a, b]) => {
      const length = Math.hypot(a[0] - b[0], a[1] - b[1]);
      return Math.abs(cross(a, b, p)) / length <= 0.015
        && (p[0] - a[0]) * (p[0] - b[0]) + (p[1] - a[1]) * (p[1] - b[1]) <= 0.0001;
    });
}

const mid = (a: Vec2, b: Vec2): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

describe('street fixture', () => {
  let built: ReturnType<typeof buildStreets>;
  let groups: Record<StreetSurface, Vec2[][]>;
  let roads: Paths64;
  beforeAll(() => {
    built = buildStreets(ways, nodes, ground, buildings);
    groups = Object.fromEntries(surfaceNames.map(name => [name, triangles(built.data, built.bin, name)])) as typeof groups;
    roads = unionTriangles(groups.carriageway);
  });

  it('roadWidth', () => {
    expect(roadWidth({ highway: 'primary', lanes: '4' }).width).toBe(14);
    expect(roadWidth({ highway: 'primary', lanes: '4', width: '9' }).width).toBe(9);
    expect(roadWidth({ highway: 'primary', 'lanes:forward': '2', 'lanes:backward': '1' }))
      .toEqual({ width: 10.5, lanes: 3, lanesForward: 2, lanesBackward: 1 });
    expect(roadWidth({ highway: 'primary', lanes: '2', oneway: '-1' }))
      .toEqual({ width: 7, lanes: 2, lanesForward: 0, lanesBackward: 2 });
  });

  it('car centrelines lie in the carriageway, footways do not', () => {
    for (const way of ways) {
      const pts = way.geometry!.map(p => project(p.lat, p.lon));
      for (let i = 1; i < pts.length; i++) {
        const [a, b] = [pts[i - 1], pts[i]];
        const distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
        for (let d = 1; d < distance; d += 2) {
          const p: Vec2 = [a[0] + (b[0] - a[0]) * d / distance, a[1] + (b[1] - a[1]) * d / distance];
          if (pointInPolygons(ground.land, ...p)) expect(inTriangles(p, groups.carriageway), `way ${way.id} at ${p}`).toBe(way.tags!.highway !== 'footway');
        }
      }
    }
  });

  it('carriageway width matches the way', () => {
    for (const [x, z, width] of [[61, 0, 14], [49, 65, 7], [49, 77, 7], [265, 65, 7]]) {
      for (const direction of [-1, 1]) {
        expect(inTriangles([x, z + direction * (width / 2 - 0.24)], groups.carriageway)).toBe(true);
        expect(inTriangles([x, z + direction * (width / 2 + 0.24)], groups.carriageway)).toBe(false);
      }
    }
  });

  it('surfaces tile the land', () => {
    const regions = surfaceNames.map(name => unionTriangles(groups[name]));
    const all = Object.values(groups).flat();
    expect(all.every(t => ringArea(t) < 0)).toBe(true);
    expect(Math.abs(all.reduce((sum, t) => sum - ringArea(t), 0) - landArea)).toBeLessThan(landArea * 0.001);
    for (let i = 0; i < regions.length; i++) {
      for (let j = i + 1; j < regions.length; j++) expect(area(Clipper.intersect(regions[i], regions[j], FillRule.NonZero))).toBeLessThan(1);
    }
  });

  it('no gaps along surface boundaries', () => {
    const all = Object.values(groups).flat();
    for (const name of surfaceNames) {
      for (const ring of unionTriangles(groups[name])) {
        for (const [a, b] of edges(ring.map(({ x, y }) => [x / SCALE, y / SCALE]))) {
          const [x, z] = mid(a, b);
          const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
          for (const side of [-0.01, 0.01]) {
            const p: Vec2 = [x + (b[1] - a[1]) * side / length, z - (b[0] - a[0]) * side / length];
            if (pointInPolygons(ground.land, ...p)) expect(inTriangles(p, all), `${name} at ${p}`).toBe(true);
          }
        }
      }
    }
  });

  it('shore segments meet the surfaces', () => {
    const coast = [ground.land[0].outer, ...ground.land[0].holes].flatMap(r => [...edges(r)]);
    const intervals = new Map<string, [number, number][]>();
    const land = pointInPolygons.bind(null, ground.land);
    for (const { pts, top } of built.data.shore) {
      for (let i = 1; i < pts.length; i++) {
        const [a, b] = [pts[i - 1], pts[i]];
        const [x, z] = mid(a, b);
        const source = shoreEdge([x, z]);
        expect(source, `shore at ${x},${z}`).toBeDefined();
        const [s, t] = source!;
        const length = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const p: Vec2 = [x + (b[1] - a[1]) * 0.04 / length, z - (b[0] - a[0]) * 0.04 / length];
        expect(land(...p)).toBe(true);
        expect(inTriangles(p, top === LEVELS.land ? groups.carriageway : surfaceNames.slice(1).flatMap(n => groups[n]))).toBe(true);
        const along = (q: Vec2) => ((q[0] - s[0]) * (t[0] - s[0]) + (q[1] - s[1]) * (t[1] - s[1])) / Math.hypot(s[0] - t[0], s[1] - t[1]);
        const key = source!.join('|');
        if (!intervals.has(key)) intervals.set(key, []);
        intervals.get(key)!.push([Math.min(along(a), along(b)), Math.max(along(a), along(b))]);
      }
    }
    for (const [a, b] of coast) {
      let end = 0;
      const segments = intervals.get([a, b].join('|')) ?? [];
      for (const [from, to] of segments.sort(([a], [b]) => a - b)) {
        expect(Math.abs(from - end)).toBeLessThan(0.008);
        end = to;
      }
      expect(Math.abs(end - Math.hypot(b[0] - a[0], b[1] - a[1]))).toBeLessThan(0.008);
    }
    const coastEnd = (p: Vec2) => p[0] > 370 && shoreEdge(p) !== undefined;
    const carriagewayEnds = built.data.shore.filter(s => s.top === LEVELS.land).flatMap(s => [s.pts[0], s.pts.at(-1)!]).filter(coastEnd);
    expect(carriagewayEnds).toHaveLength(2);
    for (const p of carriagewayEnds) {
      expect(built.data.shore.some(s => s.top === LEVELS.pavement && s.pts.some(q => near(p, q)))).toBe(true);
      expect(built.data.kerbs.some(kerb => [kerb[0], kerb.at(-1)!].some(q => near(p, q)))).toBe(true);
      for (const name of ['carriageway', 'kerb'] as const) expect(groups[name].some(t => t.some(q => near(p, q)))).toBe(true);
    }
  });

  it('park paths are pavement', () => {
    expect(inTriangles([210, 156], groups.pavement)).toBe(true);
    expect(inTriangles([210, 156], groups.parks)).toBe(false);
    expect(inTriangles([210, 160], groups.parks)).toBe(true);
  });

  it('kerbs cover every carriageway edge on land, none on the coast', () => {
    const kerbEdges = built.data.kerbs.flatMap(line => line.slice(1).map((b, i) => [line[i], b] as const));
    const roadBoundaries = roads.flatMap(r => [...edges(r.map(({ x, y }) => [x / SCALE, y / SCALE]))]);
    for (const [a, b] of roadBoundaries) {
      const p = mid(a, b);
      const hasKerb = kerbEdges.some(([c, d]) => Math.abs(cross(c, d, p)) / Math.hypot(c[0] - d[0], c[1] - d[1]) < 0.002
        && (p[0] - c[0]) * (p[0] - d[0]) + (p[1] - c[1]) * (p[1] - d[1]) < 0.00001);
      expect(hasKerb, `kerb at ${p}`).toBe(!shoreEdge(p));
    }
    for (const [a, b] of kerbEdges) {
      const [x, z] = mid(a, b);
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      expect(shoreEdge([x, z])).toBeUndefined();
      expect(inTriangles([x + (b[1] - a[1]) * 0.02 / length, z - (b[0] - a[0]) * 0.02 / length], groups.carriageway)).toBe(true);
    }
  });

  it('separators number lanes − 1', () => {
    const lines = built.data.markings.filter(m => m.pts.slice(1).some(([x, z], i) =>
      Math.abs(z) < 7 && Math.min(x, m.pts[i][0]) < 64 && Math.max(x, m.pts[i][0]) > 64));
    expect(lines.filter(m => m.role === 'lane')).toHaveLength(2);
    expect(lines.filter(m => m.role === 'centre')).toHaveLength(1);
    expect(lines.filter(m => m.role === 'edge' && m.colour === 'yellow')).toHaveLength(2);
  });

  it('dual carriageway has no centre line', () => {
    const lines = built.data.markings.filter(m => m.pts.some(([x, z]) => x <= 100 && z >= 61 && z <= 81));
    expect(lines.filter(m => m.role === 'centre')).toHaveLength(0);
    expect(lines.filter(m => m.role === 'lane')).toHaveLength(2);
  });

  it('controlled approaches have a stop line', () => {
    for (const id of [2, 4, 41]) {
      const stops = built.data.markings.filter(m => m.role === 'stop' && m.junction === id);
      const signs = built.data.signs.filter(s => s.junction === id && s.kind !== 'no-entry');
      expect(stops).toHaveLength(signs.length);
      expect(stops).not.toHaveLength(0);
      const lengths = stops.map(m => Math.hypot(m.pts[0][0] - m.pts.at(-1)![0], m.pts[0][1] - m.pts.at(-1)![1])).sort((a, b) => a - b);
      const inboundWidths = id === 4 ? [3.5, 3.5, 7, 7] : signs.map(() => 3.5);
      lengths.forEach((len, i) => expect(len).toBeGreaterThan(inboundWidths[i] - 0.4));
    }
  });

  it('crossings at crossing nodes', () => {
    const crossing = (id: number) => built.data.markings.filter(m => m.role === 'crossing' && m.junction === id);
    const zebra = crossing(3);
    expect(zebra.length).toBeGreaterThan(8);
    expect(zebra.every(m => m.dash === null && Math.abs(mid(m.pts[0], m.pts.at(-1)!)[0] - 90) < 0.01)).toBe(true);
    const signal = crossing(552);
    expect(signal).toHaveLength(2);
    expect(signal.every(m => m.dash !== null && Math.abs(m.pts[0][0] - m.pts.at(-1)![0]) < 0.01)).toBe(true);
    for (const lines of [zebra, signal]) {
      const zs = lines.flatMap(m => m.pts.map(([, z]) => z));
      expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(13);
    }
  });

  it('no lane line inside a junction area', () => {
    const separators = built.data.markings.filter(m => m.role === 'lane' || m.role === 'centre');
    const junction = [[116.51, -6.99], [123.49, -6.99], [123.49, 6.99], [116.51, 6.99]] as Vec2[];
    for (const m of separators) {
      const stroke = Clipper.inflatePaths([path(m.pts)], m.width * SCALE / 2, JoinType.Round, EndType.Butt);
      expect(area(Clipper.intersect(stroke, [path(junction)], FillRule.NonZero))).toBeLessThan(0.001);
    }
  });

  it('every junction has a sign or signal within 20 m', () => {
    expect(junctions(ways, ground.land).map(j => j.id).sort((a, b) => a - b)).toEqual([2, 4, 30, 33, 34, 41]);
    for (const j of junctions(ways, ground.land)) {
      expect(built.data.signs.some(s => s.junction === j.id && near(s.p, j.p, 20))).toBe(true);
    }
  });

  it('equal through-roads get a fallback control', () => {
    const signs = built.data.signs.filter(s => s.junction === 41);
    expect(signs.map(s => s.kind)).toEqual(['give-way', 'give-way']);
    expect(signs.map(s => s.face[0]).sort()).toEqual([-1, 1]);
  });

  it('signal junctions get signal poles', () => {
    const signals = built.data.signs.filter(s => s.kind === 'signal' && s.junction === 4);
    expect(signals).toHaveLength(4);
    expect(signals.every(s => near(s.p, [120, 0], 20) && inTriangles(s.p, groups.pavement))).toBe(true);
    expect(built.data.markings.some(m => m.role === 'lane' && m.dash === null && m.pts.some(p => near(p, [120, 0], 12)))).toBe(true);
  });

  it('roundabout entries give way', () => {
    for (const id of [30, 33, 34]) {
      expect(built.data.signs.filter(s => s.junction === id).map(s => s.kind)).toEqual(['give-way']);
    }
  });

  it('service roads have no markings, signs or junctions', () => {
    expect(junctions(ways, ground.land).some(j => j.id === 10 || j.id === 11)).toBe(false);
    expect(built.data.signs.some(s => near(s.p, [25, 20], 12))).toBe(false);
    expect(built.data.markings.some(m => m.pts.some(p => near(p, [25, 20], 12)))).toBe(false);
    expect(inTriangles([25, 17], groups.carriageway)).toBe(true);
  });

  it('signs stand on pavement', () => {
    expect(built.data.signs.length).toBeGreaterThan(0);
    for (const sign of built.data.signs) {
      expect(inTriangles(sign.p, groups.pavement)).toBe(true);
      expect(pointInPolygons(buildings, ...sign.p)).toBe(false);
      expect(Math.hypot(...sign.face)).toBeCloseTo(1, 8);
    }
  });

  it('output is deterministic', () => {
    const again = buildStreets(ways, nodes, ground, buildings);
    expect(JSON.stringify(again.data)).toEqual(JSON.stringify(built.data));
    expect(Buffer.from(again.bin.buffer).equals(Buffer.from(built.bin.buffer))).toBe(true);
  });
});

const readJson = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8'));

describe('real streets', () => {
  let actual: ReturnType<typeof buildStreets>;
  let raw: OsmElement[];
  let tags: OsmNode[];
  let actualGround: GroundData;
  let footprints: Footprint[];

  beforeAll(() => {
    raw = readJson<{ elements: OsmElement[] }>('data/osm/raw.json').elements;
    tags = readJson<{ elements: OsmNode[] }>('data/osm/nodes.json').elements;
    actualGround = readJson<GroundData>('public/data/ground.json');
    footprints = readJson<Footprint[]>('public/data/buildings.json');
    actual = buildStreets(raw, tags, actualGround, footprints);
  }, 30000);

  it('real data stays under budget', () => {
    const json = readFileSync(new URL('../../public/data/streets.json', import.meta.url));
    const bin = readFileSync(new URL('../../public/data/streets.bin', import.meta.url));
    expect(json.byteLength + bin.byteLength).toBeLessThanOrEqual(8_000_000);
    expect(json.equals(Buffer.from(JSON.stringify(actual.data)))).toBe(true);
    expect(bin.equals(Buffer.from(actual.bin.buffer))).toBe(true);
  });

  it('every shipped junction is controlled', () => {
    const pavement = triangles(actual.data, actual.bin, 'pavement');
    const intersections = junctions(raw, actualGround.land);
    expect(intersections.length).toBeGreaterThan(250);
    for (const j of intersections) {
      expect(actual.data.signs.some(s => s.junction === j.id && near(s.p, j.p, 20)), `junction ${j.id} at ${j.p}`).toBe(true);
    }
    for (const sign of actual.data.signs) {
      expect(inTriangles(sign.p, pavement), `sign at ${sign.p}`).toBe(true);
      expect(pointInPolygons(footprints, ...sign.p)).toBe(false);
    }
  });

  it('markings stay on the carriageway', () => {
    const surface = unionTriangles(triangles(actual.data, actual.bin, 'carriageway'));
    const tolerance = Clipper.inflatePaths(surface, 20, JoinType.Round, EndType.Polygon);
    const obstacles = Clipper.union(footprints.flatMap(p => [
      path(ringArea(p.outer) > 0 ? p.outer : [...p.outer].reverse()),
      ...p.holes.map(h => path(ringArea(h) < 0 ? h : [...h].reverse())),
    ]), FillRule.NonZero);
    const widths = new Set(actual.data.markings.map(m => m.width));
    for (const width of widths) {
      const centreLines = actual.data.markings.filter(m => m.width === width).map(m => path(m.pts));
      const paint = Clipper.inflatePaths(centreLines, width * SCALE / 2, JoinType.Round, EndType.Butt);
      expect(area(Clipper.booleanOp(ClipType.Difference, paint, tolerance, FillRule.NonZero))).toBeLessThan(0.001);
      expect(area(Clipper.intersect(paint, obstacles, FillRule.NonZero))).toBeLessThan(0.001);
    }
  }, 30000);

  it('real shore and kerb endpoints share surface vertices', () => {
    const key = ([x, z]: Vec2) => `${Math.fround(x)},${Math.fround(z)}`;
    const vertices = (names: StreetSurface[]) => new Set(names.flatMap(name => triangles(actual.data, actual.bin, name).flatMap(t => t.map(key))));
    const carriageway = vertices(['carriageway']);
    const band = vertices(['kerb']);
    const raised = vertices(surfaceNames.slice(1));
    for (const shore of actual.data.shore) {
      const surface = shore.top === LEVELS.land ? carriageway : raised;
      for (const p of shore.pts) expect(surface.has(key(p)), `shore at ${p}`).toBe(true);
    }
    for (const kerb of actual.data.kerbs) {
      for (const p of [kerb[0], kerb.at(-1)!]) {
        expect(carriageway.has(key(p)) && band.has(key(p)), `kerb end at ${p}`).toBe(true);
      }
    }
  });

  it('controls are matched', () => {
    const count = actual.stats.droppedControls;
    console.log(`Dropped controls ${count}/${tags.length}`);
    expect(count / tags.length).toBeLessThan(0.05);
  });
});
