// Offline street geometry. Coordinates are x east, z south, in world metres.
import {
  ClipType, Clipper, Clipper64, EndType, FillRule, JoinType, PolyTree64,
  type Path64, type Paths64, type PolyPath64,
} from 'clipper2-ts';
import { LEVELS } from '../config';
import { project } from '../geo/project';
import type { Footprint, GroundData, MarkingLine, Polygon, StreetSign, StreetsData, StreetSurface, Vec2 } from '../types';
import { landTriangles, pointInPolygons, ringArea } from './ground';
import { ROAD_WIDTH, type OsmElement } from './osm';

export interface OsmNode {
  id: number;
  lat: number;
  lon: number;
  tags: Record<string, string>;
}

export interface Junction {
  id: number;
  p: Vec2;
  legs: Leg[];
}

export interface StreetStats {
  junctions: number;
  droppedControls: number;
  pavedPolePads: number;
  signs: Record<StreetSign['kind'], number>;
  markings: Record<MarkingLine['role'], number>;
  areas: Record<StreetSurface, number>;
}

// LTA SDRE Chapter 8 (May 2019). Dimensions in metres.
export const LTA = {
  laneWidth: 3.5,                 // RMS9: desirable lane width
  lane: { width: 0.1, dash: [2, 4] as [number, number] },         // RMS1 B
  expressway: { width: 0.1, dash: [2, 10] as [number, number] },  // RMS1 B1
  solidApproach: 4,               // RMS1 C: final 4 m painted segment
  centre: { width: 0.15, dash: [2.75, 2.75] as [number, number] }, // RMS2 E
  edge: { width: 0.15, dash: null }, // RMS2 G
  stop: { width: 0.3, dash: null },  // RMS2 J
  stopSetback: 1,                 // RMS9: stop line at junction mouth
  poleSetback: 1.2,               // RMS9 inset B: traffic-light pole from kerb
  zebra: { width: 0.6, gap: 0.6, length: 3 }, // RMS9 inset B
  crossing: { width: 0.2, dash: [0.2, 0.3] as [number, number], separation: 3 }, // RMS1 A4, RMS9 layout
} as const;

const CAR_CLASSES = [
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary',
  'unclassified', 'residential', 'living_street', 'service',
];
const LANE_DEFAULTS: Record<string, number> = {
  motorway: 4, motorway_link: 2, trunk: 4, trunk_link: 2, primary: 3, primary_link: 2,
  secondary: 2, secondary_link: 2, tertiary: 2, tertiary_link: 2, unclassified: 2,
  residential: 2, living_street: 2, service: 1,
};
const PARK_PATHS = new Set(['footway', 'path', 'cycleway']);
const cm = (n: number) => Math.round(n * 100) / 100;
const snap = ([x, z]: Vec2): Vec2 => [cm(x), cm(z)];
const same = (a: Vec2, b: Vec2) => a[0] === b[0] && a[1] === b[1];
const distance = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const move = (a: Vec2, direction: Vec2, metres: number): Vec2 => [a[0] + direction[0] * metres, a[1] + direction[1] * metres];
const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const unit = (a: Vec2, b: Vec2): Vec2 => {
  const d = distance(a, b);
  return d ? [(b[0] - a[0]) / d, (b[1] - a[1]) / d] : [0, 0];
};
const left = ([x, z]: Vec2): Vec2 => [z, -x];
const middle = (a: Vec2, b: Vec2): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

type Tags = Record<string, string>;
type Flow = -1 | 0 | 1;

function flow(tags: Tags): Flow {
  if (tags.oneway === '-1') return -1;
  if (tags.oneway === 'yes' || tags.oneway === '1' || tags.oneway === 'true') return 1;
  return tags.oneway === 'no' || tags.oneway === '0' || tags.oneway === 'false'
    ? 0 : tags.junction === 'roundabout' || tags.highway === 'motorway' ? 1 : 0;
}

function positive(tag: string | undefined): number {
  const value = Number.parseFloat(tag ?? '');
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function laneCount(tag: string | undefined): number {
  const count = Number(tag);
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

export function roadWidth(tags: Tags): { width: number; lanes: number; lanesForward: number; lanesBackward: number } {
  const forward = laneCount(tags['lanes:forward']);
  const backward = laneCount(tags['lanes:backward']);
  const declared = laneCount(tags.lanes) || forward + backward;
  const direction = flow(tags);
  const defaultLanes = LANE_DEFAULTS[tags.highway] ?? 2;
  const lanes = declared || (direction ? Math.ceil(defaultLanes / 2) : defaultLanes);
  const lanesForward = direction === 1 ? lanes : direction === -1 ? 0
    : Math.max(1, Math.min(lanes - 1, forward || (backward ? lanes - backward : Math.ceil(lanes / 2))));
  return {
    width: positive(tags.width) || (declared ? declared * LTA.laneWidth : ROAD_WIDTH[tags.highway] ?? lanes * LTA.laneWidth),
    lanes,
    lanesForward,
    lanesBackward: lanes - lanesForward,
  };
}

const toPath = (points: Vec2[]): Path64 => points.map(([x, z]) => ({ x: Math.round(x * 100), y: Math.round(z * 100) }));
const toRing = (path: Path64): Vec2[] => path.map(({ x, y }) => [x / 100, y / 100]);

function polygonPaths(polygons: Polygon[]): Paths64 {
  return polygons.flatMap(({ outer, holes }) => [
    toPath(ringArea(outer) > 0 ? outer : [...outer].reverse()),
    ...holes.map(h => toPath(ringArea(h) < 0 ? h : [...h].reverse())),
  ]);
}

function buffered(points: Vec2[], width: number): Paths64 {
  return Clipper.inflatePaths([toPath(points)], width * 50, JoinType.Round, EndType.Butt, 2, 2);
}

const union = (paths: Paths64) => Clipper.union(paths, FillRule.NonZero);
const intersect = (a: Paths64, b: Paths64) => Clipper.intersect(a, b, FillRule.NonZero);
const difference = (a: Paths64, b: Paths64) => Clipper.difference(a, b, FillRule.NonZero);
const grow = (paths: Paths64, metres: number) =>
  Clipper.inflatePaths(paths, metres * 100, JoinType.Round, EndType.Polygon, 2, 1);

function polygonsOf(paths: Paths64): Polygon[] {
  const tree = new PolyTree64();
  const clipper = new Clipper64();
  clipper.preserveCollinear = true;
  clipper.addSubject(paths);
  if (!clipper.execute(ClipType.Union, FillRule.NonZero, tree)) throw new Error('Street polygon union failed');
  const polygons: Polygon[] = [];
  function visit(node: PolyPath64): void {
    if (node.poly && !node.isHole) {
      const holes = Array.from({ length: node.count }, (_, i) => toRing(node.child(i).poly!));
      polygons.push({ outer: toRing(node.poly), holes });
    }
    for (let i = 0; i < node.count; i++) visit(node.child(i));
  }
  visit(tree);
  return polygons;
}

interface Road {
  id: number;
  ids: number[];
  pts: Vec2[];
  stations: number[];
  length: number;
  width: number;
  lanes: number;
  lanesForward: number;
  lanesBackward: number;
  rank: number;
  highway: string;
  flow: Flow;
  roundabout: boolean;
  service: boolean;
}

interface Leg {
  road: Road;
  index: number;
  step: -1 | 1;
  end: boolean;
  inbound: number;
}

interface RoadNode {
  id: number;
  p: Vec2;
  members: { road: Road; index: number }[];
}

function wayPoints(way: OsmElement): Vec2[] | undefined {
  const t = way.tags;
  if (way.type !== 'way' || !t || !way.geometry || way.geometry.length < 2 || t.area === 'yes' || t.tunnel || t.indoor) return;
  return way.geometry.map(p => snap(project(p.lat, p.lon)));
}

function roadsOf(ways: OsmElement[]): Road[] {
  const roads: Road[] = [];
  for (const way of ways) {
    const highway = way.tags?.highway ?? '';
    const base = highway.replace(/_link$/, '');
    const rank = CAR_CLASSES.indexOf(base);
    if (rank < 0) continue;
    const pts = wayPoints(way);
    if (!pts) continue;
    const stations = [0];
    for (let i = 1; i < pts.length; i++) stations.push(stations[i - 1] + distance(pts[i - 1], pts[i]));
    const length = stations.at(-1)!;
    if (!length) continue;
    roads.push({
      id: way.id, ids: way.nodes ?? [], pts, stations, length, highway,
      rank: rank * 2 + Number(highway !== base), ...roadWidth(way.tags!),
      flow: flow(way.tags!), roundabout: way.tags?.junction === 'roundabout', service: base === 'service',
    });
  }
  return roads;
}

function roadNodes(roads: Road[]): Map<number, RoadNode> {
  const result = new Map<number, RoadNode>();
  for (const road of roads) {
    road.ids.forEach((id, index) => {
      const p = road.pts[index];
      if (!p) return;
      if (!result.has(id)) result.set(id, { id, p, members: [] });
      result.get(id)!.members.push({ road, index });
    });
  }
  return result;
}

function collectJunctions(nodes: Map<number, RoadNode>, land: Polygon[]): Junction[] {
  const result: Junction[] = [];
  for (const { id, p, members } of nodes.values()) {
    if (members.length < 2) continue;
    const legs: Leg[] = [];
    for (const { road, index } of members) {
      if (road.service) continue;
      const end = road.ids[0] !== road.ids.at(-1) && (index === 0 || index === road.pts.length - 1);
      for (const step of [-1, 1] as const) {
        let next = index + step;
        while (road.pts[next] && same(road.pts[index], road.pts[next])) next += step;
        if (!road.pts[next]) continue;
        if (legs.some(leg => leg.road === road && leg.step === step && road.stations[leg.index] === road.stations[index])) continue;
        legs.push({ road, index, step, end, inbound: !road.flow && road.lanes === 1 ? 1 : step === -1 ? road.lanesForward : road.lanesBackward });
      }
    }
    if (legs.length >= 3 && pointInPolygons(land, ...p)) result.push({ id, p, legs });
  }
  return result;
}

export function junctions(ways: OsmElement[], land: Polygon[]): Junction[] {
  return collectJunctions(roadNodes(roadsOf(ways)), land);
}

interface Edge {
  a: Vec2;
  b: Vec2;
  d: Vec2;
}

// Each z band indexes just the edges needed for ray casting or clipping an open line.
class Boundary {
  readonly edges: Edge[] = [];
  private readonly bands = new Map<number, Edge[]>();
  private band(z: number): number { return Math.floor(z / 16); }

  constructor(paths: Paths64) {
    for (const path of paths) {
      const ring = toRing(path);
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length];
        if (same(a, b)) return;
        const edge = { a, b, d: sub(b, a) };
        this.edges.push(edge);
        for (let z = this.band(Math.min(a[1], b[1])); z <= this.band(Math.max(a[1], b[1])); z++) {
          if (!this.bands.has(z)) this.bands.set(z, []);
          this.bands.get(z)!.push(edge);
        }
      });
    }
  }

  nearby(z0: number, z1: number): Iterable<Edge> {
    const first = this.band(z0);
    const last = this.band(z1);
    if (first === last) return this.bands.get(first) ?? [];
    const result = new Set<Edge>();
    for (let z = first; z <= last; z++) for (const edge of this.bands.get(z) ?? []) result.add(edge);
    return result;
  }

  contains([x, z]: Vec2): boolean {
    let inside = false;
    for (const { a, b, d } of this.bands.get(this.band(z)) ?? []) {
      if ((a[1] > z) !== (b[1] > z) && x < a[0] + d[0] * (z - a[1]) / d[1]) inside = !inside;
    }
    return inside;
  }

  clip(points: Vec2[]): Vec2[][] {
    const runs: Vec2[][] = [];
    let run: Vec2[] = [];
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      if (same(a, b)) continue;
      const d = sub(b, a);
      const cuts = [0, 1];
      const xmin = Math.min(a[0], b[0]);
      const xmax = Math.max(a[0], b[0]);
      for (const edge of this.nearby(Math.min(a[1], b[1]), Math.max(a[1], b[1]))) {
        if (Math.max(edge.a[0], edge.b[0]) < xmin || Math.min(edge.a[0], edge.b[0]) > xmax) continue;
        const den = cross(d, edge.d);
        if (Math.abs(den) < 1e-8) continue;
        const delta = sub(edge.a, a);
        const t = cross(delta, edge.d) / den;
        const u = cross(delta, d) / den;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
      }
      cuts.sort((a, b) => a - b);
      for (let j = 1; j < cuts.length; j++) {
        const [from, to] = [cuts[j - 1], cuts[j]];
        if (to - from < 1e-8) continue;
        if (!this.contains(move(a, d, (from + to) / 2))) {
          run = [];
          continue;
        }
        const start = snap(move(a, d, from));
        const end = snap(move(a, d, to));
        if (same(start, end)) continue;
        if (!run.length || !same(run.at(-1)!, start)) {
          run = [start];
          runs.push(run);
        }
        run.push(end);
      }
    }
    return runs;
  }
}

function closestOnEdge(p: Vec2, { a, d }: Edge): Vec2 {
  const fraction = Math.max(0, Math.min(1, dot(sub(p, a), d) / dot(d, d)));
  return move(a, d, fraction);
}

function wayPoint(road: Road, station: number): { p: Vec2; direction: Vec2 } {
  let i = 1;
  while (i < road.stations.length - 1 && road.stations[i] <= station) i++;
  while (i > 1 && road.stations[i] === road.stations[i - 1]) i--;
  const direction = unit(road.pts[i - 1], road.pts[i]);
  return { p: move(road.pts[i - 1], direction, station - road.stations[i - 1]), direction };
}

function section(road: Road, from: number, to: number): Vec2[] {
  const points = [wayPoint(road, from).p];
  road.stations.forEach((station, i) => {
    if (station > from && station < to && !same(points.at(-1)!, road.pts[i])) points.push(road.pts[i]);
  });
  points.push(wayPoint(road, to).p);
  return points;
}

function shift(points: Vec2[], offset: number): Vec2[] {
  if (!offset) return points;
  const clean = points.filter((p, i) => !i || distance(p, points[i - 1]) > 1e-7);
  return clean.flatMap((p, i) => {
    const before = i > 0 ? left(unit(clean[i - 1], p)) : null;
    const after = i + 1 < clean.length ? left(unit(p, clean[i + 1])) : null;
    if (!before || !after) return [move(p, (before ?? after)!, offset)];
    const factor = 1 + dot(before, after);
    return factor > 0.5 ? [move(move(p, before, offset / factor), after, offset / factor)]
      : [move(p, before, offset), move(p, after, offset)];
  });
}

function legSection(leg: Leg, reach: number): Vec2[] {
  const { road, index, step } = leg;
  const station = road.stations[index];
  const end = Math.max(0, Math.min(road.length, station + reach * step));
  return step === 1 ? section(road, station, end) : section(road, end, station).reverse();
}

function along(points: Vec2[], p: Vec2): number {
  let best = Infinity;
  let station = 0;
  let result = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const length = distance(a, b);
    if (!length) continue;
    const nearest = closestOnEdge(p, { a, b, d: sub(b, a) });
    const gap = distance(p, nearest);
    if (gap < best) {
      best = gap;
      result = station + distance(a, nearest);
    }
    station += length;
  }
  return result;
}

function junctionCuts(junction: Junction): Map<Leg, number> {
  const reach = 36;
  const arms = junction.legs.map(leg => {
    const pts = legSection(leg, reach);
    return { leg, pts, path: buffered(pts, leg.road.width) };
  });
  return new Map(arms.map(arm => {
    const others = arms.filter(other => other !== arm && other.leg.road !== arm.leg.road);
    const overlap = intersect(arm.path, union(others.flatMap(other => other.path)));
    const cut = Math.max(0, ...overlap.flatMap(toRing).map(p => along(arm.pts, p)));
    return [arm.leg, cut + 0.04];
  }));
}

interface Controls {
  node: OsmNode;
  matched: RoadNode;
  p: Vec2;
}

function matchControls(nodes: OsmNode[], candidates: Map<number, RoadNode>): { matches: Controls[]; droppedControls: number } {
  const matches: Controls[] = [];
  for (const node of nodes) {
    const p = snap(project(node.lat, node.lon));
    let matched = candidates.get(node.id);
    if (!matched) {
      let nearest = 5;
      for (const candidate of candidates.values()) {
        const d = distance(p, candidate.p);
        if (d <= nearest) {
          nearest = d;
          matched = candidate;
        }
      }
    }
    if (matched) matches.push({ node, matched, p });
  }
  return { matches, droppedControls: nodes.length - matches.length };
}

function explicitControl(leg: Leg, matches: Controls[]): 'stop' | 'give-way' | undefined {
  const { road, index, step } = leg;
  let kind: 'stop' | 'give-way' | undefined;
  for (const { node, matched } of matches) {
    if (node.tags.highway !== 'stop' && node.tags.highway !== 'give_way') continue;
    if (!matched.members.some(m => m.road === road && (m.index - index) * step >= 0
      && Math.abs(road.stations[m.index] - road.stations[index]) <= 30)) continue;
    if (node.tags.direction === 'forward' && step === 1 || node.tags.direction === 'backward' && step === -1) continue;
    kind = node.tags.highway === 'stop' ? 'stop' : kind ?? 'give-way';
  }
  return kind;
}

function approachControls(junction: Junction, matches: Controls[]): Map<Leg, StreetSign['kind']> {
  const incoming = junction.legs.filter(leg => leg.inbound > 0);
  const roundabout = junction.legs.some(leg => leg.road.roundabout);
  const signal = matches.some(c => c.node.tags.highway?.split(';').includes('traffic_signals') && distance(c.p, junction.p) <= 30);
  const controls = new Map<Leg, StreetSign['kind']>();
  const major = Math.min(...junction.legs.map(leg => leg.road.rank));
  const through = junction.legs.some(leg => leg.road.rank === major && !leg.end);
  for (const leg of incoming) {
    const explicit = explicitControl(leg, matches);
    if (roundabout) {
      if (!leg.road.roundabout) controls.set(leg, 'give-way');
    } else if (signal) controls.set(leg, 'signal');
    else if (explicit) controls.set(leg, explicit);
    else if (leg.road.rank > major || through && leg.end) controls.set(leg, 'give-way');
  }

  if (!controls.size) {
    const candidates = incoming.length ? incoming : junction.legs;
    const minor = [...candidates].sort((a, b) => a.road.lanes - b.road.lanes || a.road.id - b.road.id)[0].road;
    for (const leg of candidates) {
      if (leg.road === minor) controls.set(leg, leg.inbound ? 'give-way' : 'no-entry');
    }
  }

  return controls;
}

function legPoint(leg: Leg, metres: number): { p: Vec2; face: Vec2 } {
  const { road, index, step } = leg;
  const station = Math.max(0, Math.min(road.length, road.stations[index] + step * metres));
  const { p, direction } = wayPoint(road, station);
  return { p, face: [direction[0] * step, direction[1] * step] };
}

function poleFoot(leg: Leg, junction: Junction, setback: number, pavement: Boundary, noEntry = false): { p: Vec2; face: Vec2 } | undefined {
  const legAtPole = legPoint(leg, setback);
  const centre = legAtPole.p;
  const face: Vec2 = noEntry ? [-legAtPole.face[0], -legAtPole.face[1]] : legAtPole.face;
  const side = left([-face[0], -face[1]]);
  const target = move(centre, side, leg.road.width / 2 + LTA.poleSetback);
  const valid = (p: Vec2) => distance(p, junction.p) <= 20 && pavement.contains(p);
  const first = snap(target);
  if (valid(first)) return { p: first, face };

  let best: Vec2 | undefined;
  let score = Infinity;
  // Search actual pavement boundaries as well, including narrow traffic islands.
  for (const edge of pavement.nearby(junction.p[1] - 20, junction.p[1] + 20)) {
    if (Math.min(edge.a[0], edge.b[0]) > junction.p[0] + 20 || Math.max(edge.a[0], edge.b[0]) < junction.p[0] - 20) continue;
    const along = unit(edge.a, edge.b);
    const inward = left([-along[0], -along[1]]);
    const length = Math.hypot(...edge.d);
    for (const inset of [0.05, 0.2]) {
      const a = move(edge.a, inward, inset);
      const delta = sub(junction.p, a);
      const reachSquared = 19.98 ** 2 - cross(delta, along) ** 2;
      if (reachSquared < 0) continue;
      const reach = Math.sqrt(reachSquared);
      const centre = dot(delta, along);
      const lo = Math.max(0, centre - reach);
      const hi = Math.min(length, centre + reach);
      if (lo > hi) continue;
      const t = Math.max(lo, Math.min(hi, dot(sub(target, a), along)));
      const p = snap(move(a, along, t));
      const cost = distance(target, p) + Math.max(0, -dot(sub(p, legAtPole.p), side)) * 2;
      if (cost < score && valid(p)) {
        best = p;
        score = cost;
      }
    }
  }
  return best && { p: best, face };
}

type GroundSurfaces = Pick<GroundData, 'land' | 'parks' | 'construction'>;
const SURFACES = ['carriageway', 'kerb', 'pavement', 'parks', 'construction'] as const;

function makeSurfaces(ways: OsmElement[], roads: Road[], ground: GroundSurfaces) {
  const sourceLand = polygonPaths(ground.land);
  const clipped = intersect(union(roads.flatMap(r => buffered(r.pts, r.width))), sourceLand);
  const { land, carriageway } = alignCoast(sourceLand, clipped);
  const raised = difference(land, carriageway);
  const kerb = intersect(raised, grow(carriageway, 0.3));
  const rest = difference(raised, kerb);
  const construction = intersect(rest, union(polygonPaths(ground.construction)));
  const finished = difference(rest, construction);
  const paths = ways.flatMap(way => {
    const highway = way.tags?.highway ?? '';
    if (!PARK_PATHS.has(highway)) return [];
    const pts = wayPoints(way);
    return pts ? buffered(pts, positive(way.tags?.width) || ROAD_WIDTH[highway]) : [];
  });
  const grass = difference(union(polygonPaths(ground.parks)), union(paths));
  const parks = intersect(finished, grass);
  const pavement = difference(finished, parks);
  return { land, surfaces: { carriageway, kerb, pavement, parks, construction } };
}

// Clipper's integer intersections can move a diagonal shoreline by one grid unit per axis.
const SHORE_TOLERANCE = 0.015;

function coastEdge(a: Vec2, b: Vec2, coast: Boundary): Edge | undefined {
  const p = middle(a, b);
  for (const edge of coast.nearby(p[1] - SHORE_TOLERANCE, p[1] + SHORE_TOLERANCE)) {
    if (distance(p, closestOnEdge(p, edge)) > SHORE_TOLERANCE) continue;
    const limit = SHORE_TOLERANCE * Math.hypot(...edge.d);
    if (Math.abs(cross(edge.d, sub(a, edge.a))) <= limit && Math.abs(cross(edge.d, sub(b, edge.a))) <= limit) return edge;
  }
}

function alignCoast(sourceLand: Paths64, clippedRoad: Paths64): { land: Paths64; carriageway: Paths64 } {
  // Insert the rounded road/coast intersections before subtracting the road from
  // land. Otherwise two booleans can choose adjacent centimetres for the same cut.
  const coast = new Boundary(sourceLand);
  const inserts = new Map<string, Vec2[]>();
  const rounded = new Map<string, Vec2>();
  const key = (a: Vec2, b: Vec2) => a.join(',') + '/' + b.join(',');
  for (const { a, b } of new Boundary(clippedRoad).edges) {
    const edge = coastEdge(a, b, coast);
    if (!edge) continue;
    const id = key(edge.a, edge.b);
    if (!inserts.has(id)) inserts.set(id, []);
    for (const p of [a, b]) {
      const station = dot(sub(p, edge.a), edge.d);
      if (station <= 0 || station >= dot(edge.d, edge.d)) continue;
      let q = rounded.get(p.join(',')) ?? p;
      const inward = cross(edge.d, sub(q, edge.a));
      if (inward > 1e-7) {
        // Round toward water so the shared edge cannot cut a slit out of the land.
        const normal = left(edge.d);
        const axis = Math.abs(normal[0]) >= Math.abs(normal[1]) ? 0 : 1;
        const shift = Math.ceil(inward * 100 / Math.abs(normal[axis])) * Math.sign(normal[axis]) / 100;
        q = [...q];
        q[axis] = cm(q[axis] + shift);
        rounded.set(p.join(','), q);
      }
      if (!inserts.get(id)!.some(other => same(q, other))) inserts.get(id)!.push(q);
    }
  }
  const land = sourceLand.map(path => {
    const points = toRing(path);
    return toPath(points.flatMap((a, i) => {
      const b = points[(i + 1) % points.length];
      const d = sub(b, a);
      return [a, ...(inserts.get(key(a, b)) ?? []).sort((p, q) => dot(sub(p, q), d))];
    }));
  });
  const carriageway = clippedRoad.map(path => toPath(toRing(path).map(p => rounded.get(p.join(',')) ?? p)));
  return { land, carriageway };
}

function kerbLines(roads: Paths64, coast: Boundary): Vec2[][] {
  const lines: Vec2[][] = [];
  for (const path of roads) {
    const pts = toRing(path).reverse();
    const isCoast = pts.map((a, i) => coastEdge(a, pts[(i + 1) % pts.length], coast) !== undefined);
    const cut = isCoast.indexOf(true);
    let chain: Vec2[] = [];
    for (let j = 1; j <= pts.length; j++) {
      const i = (cut + j) % pts.length;
      if (isCoast[i]) {
        chain = [];
      } else {
        if (!chain.length) {
          chain = [pts[i]];
          lines.push(chain);
        }
        chain.push(pts[(i + 1) % pts.length]);
      }
    }
  }
  return lines;
}

function shoreLines(land: Paths64, surfaces: Record<StreetSurface, Paths64>): StreetsData['shore'] {
  const layers = SURFACES.map(name => new Boundary(surfaces[name]));
  const shore: StreetsData['shore'] = [];
  for (const ring of land) {
    const pts = toRing(ring).reverse();
    pts.forEach((a, i) => {
      const b = pts[(i + 1) % pts.length];
      const d = sub(b, a);
      const length = Math.hypot(...d);
      if (!length) return;
      const knots = new Map<number, Vec2>([[0, a], [1, b]]);
      const z0 = Math.min(a[1], b[1]) - SHORE_TOLERANCE;
      const z1 = Math.max(a[1], b[1]) + SHORE_TOLERANCE;
      for (const layer of layers) {
        for (const { a: p } of layer.nearby(z0, z1)) {
          if (p[1] < z0 || p[1] > z1) continue;
          const delta = sub(p, a);
          const t = dot(delta, d) / (length * length);
          if (t > 0 && t < 1 && Math.abs(cross(d, delta)) <= SHORE_TOLERANCE * length) {
            if (distance(a, p) > 0.005 && distance(b, p) > 0.005 && !knots.has(t)) knots.set(t, p);
          }
        }
      }
      const points = [...knots.entries()].sort(([a], [b]) => a - b).map(([, p]) => p);
      const normal = left(unit(a, b));
      let current: StreetsData['shore'][number] | undefined;
      let previous = -2;
      for (let j = 1; j < points.length; j++) {
        const [a, b] = [points[j - 1], points[j]];
        const mid = middle(a, b);
        // Very thin triangles can touch the shore without reaching the inland probe.
        const boundary = layers.findIndex(mask => {
          for (const edge of mask.nearby(Math.min(a[1], b[1]), Math.max(a[1], b[1]))) {
            if (distance(a, closestOnEdge(a, edge)) < 0.002 && distance(b, closestOnEdge(b, edge)) < 0.002) return true;
          }
          return false;
        });
        const layer = boundary >= 0 ? boundary : layers.findIndex(mask => mask.contains(move(mid, normal, 0.011)));
        if (layer === previous && current) {
          current.pts.push(points[j]);
        } else {
          current = { pts: [points[j - 1], points[j]], top: layer === 0 ? LEVELS.land : LEVELS.pavement };
          shore.push(current);
        }
        previous = layer;
      }
    });
  }
  return shore;
}

interface Cut {
  from: number;
  to: number;
}

interface SignalEnd {
  station: number;
  step: -1 | 1;
}

type Paint = (style: Omit<MarkingLine, 'pts'>, pts: Vec2[]) => void;
type LineStyle = Pick<MarkingLine, 'width' | 'dash'>;

function roadMarkings(road: Road, cuts: Cut[], signals: SignalEnd[], paint: Paint): void {
  const spans: Cut[] = [];
  let from = 0;
  for (const cut of cuts.sort((a, b) => a.from - b.from)) {
    if (cut.from > from) spans.push({ from, to: cut.from });
    from = Math.max(from, cut.to);
  }
  if (from < road.length) spans.push({ from, to: road.length });
  const laneStyle = road.highway === 'motorway' ? LTA.expressway : LTA.lane;
  const laneWidth = road.width / road.lanes;

  function draw(offset: number, role: 'lane' | 'centre' | 'edge', style: LineStyle): void {
    for (const span of spans) {
      const solids = role === 'lane' ? signals.filter(s => s.step === -1
        ? offset > road.width / 2 - road.lanesForward * laneWidth
        : offset < road.width / 2 - road.lanesForward * laneWidth) : [];
      const boundaries = [span.from, span.to];
      for (const s of solids) {
        for (const station of [s.station, s.station + s.step * LTA.solidApproach]) {
          if (station > span.from && station < span.to) boundaries.push(station);
        }
      }
      boundaries.sort((a, b) => a - b);
      for (let i = 1; i < boundaries.length; i++) {
        const a = boundaries[i - 1];
        const b = boundaries[i];
        if (b - a < 0.02) continue;
        const middle = (a + b) / 2;
        const solid = solids.some(s => (middle - s.station) * s.step >= 0 && Math.abs(middle - s.station) <= LTA.solidApproach);
        paint({ role, colour: role === 'edge' ? 'yellow' : 'white', ...style, dash: solid ? null : style.dash },
          shift(section(road, a, b), offset));
      }
    }
  }

  for (let lane = 1; lane < road.lanes; lane++) {
    const centre = !road.flow && lane === road.lanesForward;
    draw(road.width / 2 - lane * laneWidth, centre ? 'centre' : 'lane', centre ? LTA.centre : laneStyle);
  }
  for (const side of [-1, 1]) draw(side * (road.width / 2 - LTA.edge.width / 2 - 0.11), 'edge', LTA.edge);
}

function crossingMarkings(matches: Controls[], paint: Paint): void {
  for (const { node, matched } of matches) {
    const crossing = node.tags.crossing;
    const signal = crossing === 'traffic_signals';
    if (!signal && crossing !== 'zebra' && crossing !== 'uncontrolled' && crossing !== 'marked') continue;
    const members = matched.members.filter(({ road }) => !road.service);
    // At a way split, use the through road if available, otherwise the widest matching way.
    members.sort((a, b) => {
      const interior = ({ road, index }: typeof a) => index > 0 && index < road.pts.length - 1 ? 1 : 0;
      return interior(b) - interior(a) || b.road.width - a.road.width || a.road.id - b.road.id;
    });
    const chosen = members[0];
    if (!chosen) continue;
    const { road, index } = chosen;
    const { p, direction } = wayPoint(road, road.stations[index]);
    const crossRoad = left(direction);
    const base = { role: 'crossing', colour: 'white', junction: node.id } as const;
    if (signal) {
      for (const sign of [-1, 1]) {
        const centre = move(p, direction, sign * LTA.crossing.separation / 2);
        paint({ ...base, width: LTA.crossing.width, dash: LTA.crossing.dash },
          [move(centre, crossRoad, -road.width / 2), move(centre, crossRoad, road.width / 2)]);
      }
    } else {
      const count = Math.max(1, Math.floor((road.width + LTA.zebra.gap) / (LTA.zebra.width + LTA.zebra.gap)));
      for (let i = 0; i < count; i++) {
        const lateral = (i - (count - 1) / 2) * (LTA.zebra.width + LTA.zebra.gap);
        const centre = move(p, crossRoad, lateral);
        paint({ ...base, width: LTA.zebra.width, dash: null },
          [move(centre, direction, -LTA.zebra.length / 2), move(centre, direction, LTA.zebra.length / 2)]);
      }
    }
  }
}

export function buildStreets(
  ways: OsmElement[], nodes: OsmNode[], ground: GroundSurfaces, buildings: Footprint[],
): { data: StreetsData; bin: Float32Array; stats: StreetStats } {
  const roads = roadsOf(ways);
  const indexed = roadNodes(roads);
  const intersections = collectJunctions(indexed, ground.land);
  const { matches, droppedControls } = matchControls(nodes, indexed);
  const { land, surfaces } = makeSurfaces(ways, roads, ground);
  const obstacles = union(polygonPaths(buildings));
  const clearBuildings = grow(obstacles, 0.025);
  const pavement = new Boundary(difference(surfaces.pavement, clearBuildings));
  const pads: Paths64 = [];
  let parkSites: Boundary | undefined;
  const masks = new Map<number, Boundary>();
  const markings: MarkingLine[] = [];
  const signs: StreetSign[] = [];
  const cuts = new Map<Road, Cut[]>();
  const signals = new Map<Road, SignalEnd[]>();

  const paint: Paint = (style, pts) => {
    let mask = masks.get(style.width);
    if (!mask) {
      // Round joins and centimetre snapping can extend the stroke beyond the centre line.
      const setback = style.width / 2 + 0.025;
      mask = new Boundary(difference(grow(surfaces.carriageway, -setback), grow(obstacles, setback)));
      masks.set(style.width, mask);
    }
    for (const run of mask.clip(pts)) {
      if (run.slice(1).reduce((length, p, i) => length + distance(p, run[i]), 0) >= 0.05) markings.push({ ...style, pts: run });
    }
  };

  function addPole(leg: Leg, junction: Junction, setback: number, kind: StreetSign['kind']): void {
    let pole = poleFoot(leg, junction, setback, pavement, kind === 'no-entry');
    if (!pole) {
      // Some park roads have grass to the kerb. Pave a pole base within the park.
      const half = 0.3;
      parkSites ??= new Boundary(grow(difference(surfaces.parks, clearBuildings), -0.45));
      pole = poleFoot(leg, junction, setback, parkSites, kind === 'no-entry');
      if (pole) {
        const [x, z] = pole.p;
        pads.push(toPath([[x - half, z - half], [x + half, z - half], [x + half, z + half], [x - half, z + half]]));
      }
    }
    if (pole) signs.push({ ...pole, kind, junction: junction.id });
  }

  for (const junction of intersections) {
    const setbacks = junctionCuts(junction);
    const controls = approachControls(junction, matches);
    for (const [leg, cut] of setbacks) {
      const { road, index, step } = leg;
      const station = road.stations[index];
      const end = station + step * cut;
      if (!cuts.has(road)) cuts.set(road, []);
      cuts.get(road)!.push({ from: Math.max(0, Math.min(station, end)), to: Math.min(road.length, Math.max(station, end)) });

      const kind = controls.get(leg);
      const stopSetback = cut + LTA.stopSetback;
      if (kind) {
        addPole(leg, junction, stopSetback, kind);
        if (kind !== 'no-entry') {
          const { p, face } = legPoint(leg, stopSetback);
          const driverLeft = left([-face[0], -face[1]]);
          const width = leg.inbound * road.width / road.lanes;
          const outer = road.width / 2;
          paint({ role: 'stop', colour: 'white', ...LTA.stop, junction: junction.id },
            [move(p, driverLeft, outer), move(p, driverLeft, outer - width)]);
          if (kind === 'signal') {
            if (!signals.has(road)) signals.set(road, []);
            signals.get(road)!.push({ station: station + step * stopSetback, step });
          }
        }
      }

      if (leg.end && leg.inbound && road.flow && !road.roundabout && !junction.legs.some(l => l.road.roundabout)) {
        addPole(leg, junction, stopSetback, 'no-entry');
      }
    }
  }
  for (const road of roads) {
    if (!road.service) roadMarkings(road, cuts.get(road) ?? [], signals.get(road) ?? [], paint);
  }
  crossingMarkings(matches, paint);

  if (pads.length) {
    const bases = union(pads);
    surfaces.parks = difference(surfaces.parks, bases);
    surfaces.pavement = union([...surfaces.pavement, ...bases]);
  }

  let offset = 0;
  const data: StreetsData = {
    version: 1,
    surfaces: { carriageway: { offset: 0, count: 0 }, kerb: { offset: 0, count: 0 }, pavement: { offset: 0, count: 0 }, parks: { offset: 0, count: 0 }, construction: { offset: 0, count: 0 } },
    kerbs: kerbLines(surfaces.carriageway, new Boundary(land)),
    shore: shoreLines(land, surfaces),
    markings,
    signs,
  };
  const stats: StreetStats = {
    junctions: intersections.length, droppedControls, pavedPolePads: pads.length,
    signs: { signal: 0, stop: 0, 'give-way': 0, 'no-entry': 0 },
    markings: { lane: 0, centre: 0, edge: 0, stop: 0, crossing: 0 },
    areas: { carriageway: 0, kerb: 0, pavement: 0, parks: 0, construction: 0 },
  };
  const parts: Float32Array[] = [];
  for (const name of SURFACES) {
    const triangles = landTriangles({ land: polygonsOf(surfaces[name]), water: [], roads: [], parks: [], construction: [] });
    let written = 0;
    for (let i = 0; i < triangles.length; i += 6) {
      const [ax, az, bx, bz, cx, cz] = triangles.subarray(i, i + 6);
      const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      if (!area) continue;
      triangles.set(area < 0 ? [ax, az, bx, bz, cx, cz] : [ax, az, cx, cz, bx, bz], written);
      written += 6;
    }
    const part = triangles.subarray(0, written);
    parts.push(part);
    const count = part.length / 2;
    data.surfaces[name] = { offset, count };
    offset += count;
    stats.areas[name] = Clipper.areaPaths(surfaces[name]) / 10_000;
  }
  const bin = new Float32Array(offset * 2);
  let start = 0;
  for (const part of parts) {
    bin.set(part, start);
    start += part.length;
  }
  for (const sign of signs) stats.signs[sign.kind]++;
  for (const marking of markings) stats.markings[marking.role]++;
  return { data, bin, stats };
}
