// Pure OSM parsing: raw Overpass elements (`out geom`) -> Footprint[] and GroundData in local metres.
// No file or network access here; scripts/build-osm.ts does the I/O.
import { WORLD_BOX } from '../config';
import { project, unproject } from '../geo/project';
import type { Footprint, GroundData, Polygon, Vec2 } from '../types';
import {
  clipPolygonToRect,
  computeLand,
  pointInRing,
  polygonArea,
  rectRing,
  ringArea,
  seaFromCoastline,
  unionPolygons,
} from './ground';

export interface LatLon {
  lat: number;
  lon: number;
}
export interface OsmMember {
  type: string;
  ref: number;
  role: string;
  geometry?: LatLon[];
}
export interface OsmElement {
  type: 'way' | 'relation' | 'node';
  id: number;
  tags?: Record<string, string>;
  geometry?: LatLon[];
  members?: OsmMember[];
  /** node ids along a way (raw.json ways carry them; streets use them for junctions) */
  nodes?: number[];
}

type Tags = Record<string, string>;

export const DEFAULT_HEIGHT = 12;
export const LEVEL_HEIGHT = 3.5;

// ---------------------------------------------------------------- heights

/** Leading number of a tag value: "45", "45 m", "45.5m", "12;15" -> 45, 45, 45.5, 12. NaN if there is none. */
function leadingNumber(v: string | undefined): number {
  if (v === undefined) return NaN;
  const m = /^\s*(-?\d+(?:[.,]\d+)?)/.exec(v);
  return m ? parseFloat(m[1].replace(',', '.')) : NaN;
}

/** Override by OSM id, else `height`, else `building:levels` * 3.5, else 12 m. A height of 0 counts as unset. */
export function resolveHeight(tags: Tags, overrides: Record<string, number>, osm: string): number {
  const o = overrides[osm];
  if (o !== undefined) return o;
  const h = leadingNumber(tags.height);
  if (h > 0) return h;
  const levels = leadingNumber(tags['building:levels']);
  if (levels > 0) return levels * LEVEL_HEIGHT;
  return DEFAULT_HEIGHT;
}

// ---------------------------------------------------------------- rings

const llKey = (p: LatLon) => `${p.lat},${p.lon}`;

/**
 * Join way pieces end to end into rings (pieces may be reversed). Returns closed rings (first node repeated)
 * and whatever could not be closed.
 */
export function assembleRings(pieces: LatLon[][]): { closed: LatLon[][]; open: LatLon[][] } {
  const left = pieces.filter((p) => p.length >= 2).map((p) => p.slice());
  const closed: LatLon[][] = [];
  const open: LatLon[][] = [];
  while (left.length) {
    let chain = left.pop()!;
    for (;;) {
      if (chain.length > 3 && llKey(chain[0]) === llKey(chain[chain.length - 1])) {
        closed.push(chain);
        break;
      }
      const end = llKey(chain[chain.length - 1]);
      let idx = left.findIndex((p) => llKey(p[0]) === end || llKey(p[p.length - 1]) === end);
      if (idx >= 0) {
        const next = left.splice(idx, 1)[0];
        if (llKey(next[0]) !== end) next.reverse();
        chain = chain.concat(next.slice(1));
        continue;
      }
      // nothing continues the end; try the start once by flipping the chain
      const start = llKey(chain[0]);
      idx = left.findIndex((p) => llKey(p[0]) === start || llKey(p[p.length - 1]) === start);
      if (idx >= 0) {
        chain.reverse();
        continue;
      }
      open.push(chain);
      break;
    }
  }
  return { closed, open };
}

function toRing(ll: LatLon[]): Vec2[] {
  const pts = ll.map((p) => project(p.lat, p.lon));
  const a = pts[0];
  const b = pts[pts.length - 1];
  if (pts.length > 1 && a[0] === b[0] && a[1] === b[1]) pts.pop();
  return pts;
}

function orient(ring: Vec2[], sign: 1 | -1): Vec2[] {
  return Math.sign(ringArea(ring)) === sign ? ring : ring.slice().reverse();
}

/**
 * Closed polygons of a way (one ring) or multipolygon / building relation (outer or outline rings plus inner
 * rings, joined from pieces). Outer rings have positive area, holes negative. Open rings are dropped.
 */
export function polygonsOf(e: OsmElement): Polygon[] {
  const outers: Vec2[][] = [];
  const inners: Vec2[][] = [];
  if (e.type === 'way') {
    const g = e.geometry;
    if (g && g.length >= 4 && llKey(g[0]) === llKey(g[g.length - 1])) outers.push(toRing(g));
  } else if (e.type === 'relation') {
    const pick = (roles: string[]) =>
      (e.members ?? []).filter((m) => m.type === 'way' && roles.includes(m.role) && m.geometry).map((m) => m.geometry!);
    for (const r of assembleRings(pick(['outer', 'outline'])).closed) outers.push(toRing(r));
    for (const r of assembleRings(pick(['inner'])).closed) inners.push(toRing(r));
  }
  const polys = outers
    .filter((r) => r.length >= 3 && Math.abs(ringArea(r)) > 1e-6)
    .map((r) => ({ outer: orient(r, 1), holes: [] as Vec2[][] }));
  for (const h of inners) {
    if (h.length < 3 || Math.abs(ringArea(h)) < 1e-6) continue;
    let best: Polygon | undefined;
    let bestArea = Infinity;
    for (const p of polys) {
      const a = ringArea(p.outer);
      if (a >= bestArea) continue;
      let inside = 0;
      for (const v of h) if (pointInRing(p.outer, v[0], v[1])) inside++;
      if (inside * 2 > h.length) {
        best = p;
        bestArea = a;
      }
    }
    best?.holes.push(orient(h, -1));
  }
  return polys;
}

function centroid(ring: Vec2[]): Vec2 {
  let a = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f;
    cx += (ring[j][0] + ring[i][0]) * f;
    cz += (ring[j][1] + ring[i][1]) * f;
  }
  if (Math.abs(a) < 1e-9) return ring[0];
  return [cx / (3 * a), cz / (3 * a)];
}

function inWorldBox(p: Vec2): boolean {
  const [lat, lon] = unproject(p[0], p[1]);
  return lat >= WORLD_BOX.s && lat <= WORLD_BOX.n && lon >= WORLD_BOX.w && lon <= WORLD_BOX.e;
}

// ---------------------------------------------------------------- buildings

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export interface BuildingStats {
  raw: number; // building and building:part elements in the data
  kept: number; // of those, elements that produced at least one footprint
  footprints: number; // footprints produced (a multipolygon with several outer rings gives several)
  dropped: { notClosed: number; outsideBox: number; badMinHeight: number };
}

/**
 * Footprints for every `building` / `building:part` way and relation whose centroid is inside WORLD_BOX.
 * `kind` is the building tag value ('yes' becomes 'building'), or 'part' for building:part only.
 * Outer rings have positive area, holes negative, no repeated closing vertex.
 */
export function buildFootprints(
  elements: OsmElement[],
  overrides: Record<string, number>,
): { footprints: Footprint[]; stats: BuildingStats } {
  const footprints: Footprint[] = [];
  const stats: BuildingStats = { raw: 0, kept: 0, footprints: 0, dropped: { notClosed: 0, outsideBox: 0, badMinHeight: 0 } };
  for (const e of elements) {
    const tags = e.tags;
    if (!tags || (e.type !== 'way' && e.type !== 'relation')) continue;
    if (!tags.building && !tags['building:part']) continue;
    stats.raw++;
    const osm = `${e.type}/${e.id}`;
    const polys = polygonsOf(e);
    if (polys.length === 0) {
      stats.dropped.notClosed++;
      continue;
    }
    const height = resolveHeight(tags, overrides, osm);
    const mh = leadingNumber(tags.min_height);
    const minHeight = mh > 0 ? mh : 0;
    if (minHeight >= height) {
      stats.dropped.badMinHeight++;
      continue;
    }
    const kind = tags.building ? (tags.building === 'yes' ? 'building' : tags.building) : 'part';
    const before = footprints.length;
    for (const p of polys) {
      if (!inWorldBox(centroid(p.outer))) continue;
      const f: Footprint = { osm, outer: p.outer, holes: p.holes, height, minHeight, kind, seed: fnv1a(osm) };
      if (tags.name) f.name = tags.name;
      footprints.push(f);
    }
    if (footprints.length > before) {
      stats.kept++;
      stats.footprints += footprints.length - before;
    } else stats.dropped.outsideBox++;
  }
  return { footprints, stats };
}

// ---------------------------------------------------------------- ground

export const ROAD_WIDTH: Record<string, number> = {
  motorway: 14,
  motorway_link: 7,
  trunk: 12,
  trunk_link: 7,
  primary: 10,
  primary_link: 6,
  secondary: 8,
  secondary_link: 6,
  tertiary: 7,
  tertiary_link: 6,
  unclassified: 6,
  residential: 6,
  living_street: 5,
  service: 4,
  pedestrian: 5,
  raceway: 10,
  track: 3,
  road: 6,
  cycleway: 2.5,
  footway: 2,
  steps: 2,
  path: 1.5,
};

export const MIN_WATER_AREA = 50; // m2; smaller ponds and basins are not worth a hole in the ground
export const MIN_LAND_AREA = 4; // m2; thinner slivers between two water polygons are numerical noise

export interface GroundStats {
  waterPolygons: number;
  smallWaterDropped: number;
  seaRings: number;
  coastlineChains: number;
  openCoastlineChains: number;
}

/** Land / water / parks / construction / roads from raw OSM elements, clipped to WORLD_BOX. */
export function buildGroundWithStats(elements: OsmElement[]): { ground: GroundData; stats: GroundStats } {
  const [x0, z0] = project(WORLD_BOX.n, WORLD_BOX.w);
  const [x1, z1] = project(WORLD_BOX.s, WORLD_BOX.e);
  const rect = { x0, z0, x1, z1 };
  const box = rectRing(rect);
  const stats: GroundStats = { waterPolygons: 0, smallWaterDropped: 0, seaRings: 0, coastlineChains: 0, openCoastlineChains: 0 };
  const clip = (ps: Polygon[]) => ps.map((p) => clipPolygonToRect(p, rect)).filter((p): p is Polygon => p !== null);

  const water: Polygon[] = [];
  const parks: Polygon[] = [];
  const construction: Polygon[] = [];
  const roads: GroundData['roads'] = [];
  const coast: LatLon[][] = [];

  for (const e of elements) {
    const t = e.tags;
    if (!t || (e.type !== 'way' && e.type !== 'relation')) continue;
    if (t.natural === 'coastline' && e.type === 'way' && e.geometry) {
      coast.push(e.geometry);
    } else if ((t.natural === 'water' || t.water) && t.amenity !== 'fountain' && t.waterway !== 'waterfall') {
      for (const p of polygonsOf(e)) {
        if (polygonArea(p) < MIN_WATER_AREA) stats.smallWaterDropped++;
        else water.push(p);
      }
    } else if (!t.building && (t.leisure === 'park' || t.leisure === 'garden' || t.landuse === 'grass')) {
      parks.push(...polygonsOf(e));
    } else if (!t.building && t.landuse === 'construction') {
      construction.push(...polygonsOf(e));
    } else if (e.type === 'way' && t.highway && e.geometry && e.geometry.length >= 2) {
      const w = ROAD_WIDTH[t.highway];
      if (w === undefined || t.area === 'yes' || t.tunnel || t.indoor) continue;
      const declared = leadingNumber(t.width);
      roads.push({ pts: e.geometry.map((p) => project(p.lat, p.lon)), width: declared > 0 && declared < 40 ? declared : w });
    }
  }

  // Coastline: direction matters (water on the right), so chains are joined end to start without flipping.
  const chains: LatLon[][] = [];
  for (const g of coast) {
    const head = chains.find((c) => llKey(c[c.length - 1]) === llKey(g[0]));
    if (head) head.push(...g.slice(1));
    else chains.push(g.slice());
  }
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < chains.length && !merged; i++) {
      const j = chains.findIndex((c, k) => k !== i && llKey(c[0]) === llKey(chains[i][chains[i].length - 1]));
      if (j >= 0) {
        chains[i].push(...chains[j].slice(1));
        chains.splice(j, 1);
        merged = true;
      }
    }
  }
  stats.coastlineChains = chains.length;
  const open = chains.map((c) => c.map((p) => project(p.lat, p.lon)));
  const sea = seaFromCoastline(open, box);
  stats.seaRings = sea.length;
  for (const ring of sea) water.push({ outer: ring, holes: [] });

  const clippedWater = unionPolygons(water, box); // disjoint, inside the box
  stats.waterPolygons = clippedWater.length;
  const land = computeLand(box, clippedWater).filter((p) => polygonArea(p) >= MIN_LAND_AREA);

  return {
    ground: { land, water: clippedWater, parks: clip(parks), construction: clip(construction), roads },
    stats,
  };
}

export function buildGround(elements: OsmElement[]): GroundData {
  return buildGroundWithStats(elements).ground;
}
