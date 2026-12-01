import { project } from '../../geo/project';
import type { Vec2 } from '../../types';
import { toLocal } from './geometry';
import { OUTLINES } from './raffles-city.outlines';
import type { CustomPart, FacadeFamily, Polygon, TowerConfig } from './types';

type Origin = TowerConfig['origin'];

const swissotelWay = 'way/172364975';
const fairmontWay = 'way/172364973';
const towerWay = 'way/172364974';
const podiumWay = 'way/39487263';
const southBeachNorthWay = 'way/1078526002';
const southBeachSouthWay = 'way/1078526001';
// The link between the two towers is mapped twice (two identical building parts); both belong to the southern config.
const linkWays = ['way/1078526000', 'way/1078526003'];
// The 17.5 m block south of the southern tower stays an OSM building. While one part stays inside the residential and
// "roof" outlines (w427064883, w380512075), they are not extruded either, so the roof box does not cover the towers.
// The block's corner only anchors the canopy line.
const baseWay = 'way/1078525994';

// Each origin is the centre of its tower, so toLocal() gives small numbers and the kit places each tower on its own.
const swissotelOrigin: Origin = { lat: 1.2932906, lon: 103.8534031 };
const fairmontOrigin: Origin = { lat: 1.2941131, lon: 103.8537845 };
const towerOrigin: Origin = { lat: 1.294171, lon: 103.8529821 };
const podiumOrigin: Origin = { lat: 1.2939141, lon: 103.8533388 };
const northOrigin: Origin = { lat: 1.2944757, lon: 103.8560938 };
const southOrigin: Origin = { lat: 1.2942216, lon: 103.8559518 };

export const FAMILIES: FacadeFamily[] = [
  // Off-white concrete with recessed window bays, the Swissôtel and Fairmont skin (OSM colour #c8ccd4).
  { name: 'raffles-city-hotel', base: 'Concrete', layer: 'raffles-city-hotel', rgb: [136, 147, 153], tile: 12, roughness: 0.85, metalness: 0 },
  { name: 'raffles-city-tower-glass', base: 'Glass', layer: 'raffles-city-tower-glass', rgb: [63, 85, 105], tile: 12, roughness: 0.25, metalness: 0.1 },
  // Dark grey-blue glass behind silver diagonal sun-shading, the South Beach zebra stripes.
  { name: 'south-beach-glass', base: 'Glass', layer: 'south-beach-glass', rgb: [68, 85, 100], tile: 12, roughness: 0.2, metalness: 0.15 },
];

/** Distance from the origin to the ring along `angle`; the ring must be star-shaped about the origin. */
function rayRadius(ring: Vec2[], angle: number): number {
  const dx = Math.cos(angle), dz = Math.sin(angle);
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length];
    const ex = bx - ax, ez = bz - az;
    const denominator = dx * ez - dz * ex;
    if (Math.abs(denominator) < 1e-9) continue;
    const t = (ax * ez - az * ex) / denominator;
    const s = (ax * dz - az * dx) / denominator;
    if (t > 0 && s >= 0 && s <= 1 && t < best) best = t;
  }
  return best;
}

/** The OSM ring pulled in a little and capped at `cap`, sampled every 360 / n degrees: the near-cylinder the photos show. */
function rounded(ring: Vec2[], cap: number, n: number): Polygon {
  const outer: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const angle = 2 * Math.PI * i / n;
    const r = Math.min(rayRadius(ring, angle) - 0.3, cap);
    outer.push([Math.cos(angle) * r, Math.sin(angle) * r]);
  }
  return { outer, holes: [] };
}

function shifted(ring: Vec2[], from: Origin, to: Origin): Vec2[] {
  const [fx, fz] = project(from.lat, from.lon), [tx, tz] = project(to.lat, to.lon);
  return ring.map(([x, z]) => [x + fx - tx, z + fz - tz]);
}

const swissotelOutline = rounded(toLocal(OUTLINES[swissotelWay].polygons[0], swissotelOrigin).outer, 24.5, 36);
const fairmontOutline = toLocal(OUTLINES[fairmontWay].polygons[0], fairmontOrigin);
const towerOutline = toLocal(OUTLINES[towerWay].polygons[0], towerOrigin);

// The podium has a hole where each tower stands, so it never shares a cell with a tower and carries its own columns.
const podiumOutline: Polygon = {
  outer: toLocal(OUTLINES[podiumWay].polygons[0], podiumOrigin).outer,
  holes: [
    shifted(swissotelOutline.outer, swissotelOrigin, podiumOrigin),
    shifted(fairmontOutline.outer, fairmontOrigin, podiumOrigin),
    shifted(towerOutline.outer, towerOrigin, podiumOrigin),
  ],
};

const northOutline = toLocal(OUTLINES[southBeachNorthWay].polygons[0], northOrigin);
const southOutline = toLocal(OUTLINES[southBeachSouthWay].polygons[0], southOrigin);
const linkOutline = toLocal(OUTLINES[linkWays[0]].polygons[0], southOrigin);
const baseOutline = toLocal(OUTLINES[baseWay].polygons[0], southOrigin);

// Each South Beach tower leans in with height (the facades are slanted), approximated by four setbacks.
const southBeachSetbacks = [
  { from: 50, inset: 0.5 }, { from: 100, inset: 1 }, { from: 145, inset: 1.5 }, { from: 185, inset: 2 },
];
const crownRise = 12;
const crownDepth = 1.5;
const crownInset = 2;

/** Two diagonal braces on each side of the open crown, between its corner posts (they stand where the kit puts them). */
function lattice(outline: Polygon, top: number): CustomPart {
  return {
    name: 'crown lattice',
    build(p) {
      const ring = outline.outer;
      const cx = ring.reduce((sum, v) => sum + v[0], 0) / ring.length;
      const cz = ring.reduce((sum, v) => sum + v[1], 0) / ring.length;
      // A corner post sits (inset + depth / 2) from both walls, which is that times sqrt(2) along the diagonal.
      const pull = (crownInset + crownDepth / 2) * Math.SQRT2;
      const posts = ring.map(([x, z]) => {
        const length = Math.hypot(x - cx, z - cz);
        const f = 1 - pull / length;
        return [cx + (x - cx) * f, cz + (z - cz) * f] as Vec2;
      });
      const low = top + crownDepth, high = top + crownRise - crownDepth;
      for (let i = 0; i < posts.length; i++) {
        const [ax, az] = posts[i], [bx, bz] = posts[(i + 1) % posts.length];
        p.tube([ax, low, az], [bx, high, bz], 0.75, 'Steel');
        p.tube([ax, high, az], [bx, low, bz], 0.75, 'Steel');
      }
    },
  };
}

/**
 * The wave-shaped steel canopy runs along the west side of the two South Beach towers, between them and the conserved
 * buildings. It stands on its own steel columns, so it belongs to the southern tower's config and needs no tower to carry it.
 */
function canopy(): CustomPart {
  // The west walls of the base block and of both towers are one straight line, from the base's south-west corner
  // to the northern tower's north-west corner.
  const start = baseOutline.outer[2];
  const end = toLocal(OUTLINES[southBeachNorthWay].polygons[0], southOrigin).outer[1];
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const u: Vec2 = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
  const west: Vec2 = [u[1], -u[0]];
  const inner = 4, outer = 17, margin = 6, period = 42;
  const level = (s: number, t: number) => 9 + 2.5 * Math.sin(2 * Math.PI * s / period) - 0.1 * (t - inner);
  const point = (s: number, t: number): Vec2 => [start[0] + u[0] * s + west[0] * t, start[1] + u[1] * s + west[1] * t];
  return {
    name: 'south beach canopy',
    overhang: true,
    build(p) {
      const corners = [point(-margin, inner), point(length + margin, inner), point(length + margin, outer), point(-margin, outer)];
      const xs = corners.map((c) => c[0]), zs = corners.map((c) => c[1]);
      p.fill([Math.min(...xs), 2, Math.min(...zs)], [Math.max(...xs), 14, Math.max(...zs)], ([x, y, z]) => {
        const s = (x - start[0]) * u[0] + (z - start[1]) * u[1];
        const t = (x - start[0]) * west[0] + (z - start[1]) * west[1];
        if (s < -margin || s > length + margin || t < inner || t > outer) return 0;
        const top = level(s, t);
        return y < top && y >= top - 1.2 ? 'Steel' : 0;
      });
      const mid = (inner + outer) / 2;
      for (let s = 0; s <= length; s += 14) {
        const [x, z] = point(s, mid);
        const top = level(s, mid);
        p.box([x - 0.6, -0.5, z - 0.6], [x + 0.6, 0, z + 0.6], 'Anchor');
        p.box([x - 0.6, 0, z - 0.6], [x + 0.6, top - 0.5, z + 0.6], 'Steel');
      }
    },
  };
}

export const TOWERS: TowerConfig[] = [
  {
    id: 'swissotel-stamford',
    osm: [swissotelWay],
    origin: swissotelOrigin,
    sections: [{ outline: swissotelOutline, base: 0, top: 226, facade: 'raffles-city-hotel' }],
    crown: { kind: 'flat' },
  },
  {
    id: 'fairmont-singapore',
    osm: [fairmontWay],
    origin: fairmontOrigin,
    sections: [{ outline: fairmontOutline, base: 0, top: 88, facade: 'raffles-city-hotel' }],
    crown: { kind: 'flat' },
  },
  {
    id: 'raffles-city-tower',
    osm: [towerWay],
    origin: towerOrigin,
    sections: [{ outline: towerOutline, base: 0, top: 154, facade: 'raffles-city-tower-glass' }],
    crown: { kind: 'stepped', steps: [{ inset: 3, rise: 4 }] },
  },
  {
    id: 'raffles-city-podium',
    osm: [podiumWay],
    origin: podiumOrigin,
    sections: [{ outline: podiumOutline, base: 0, top: 30, facade: 'Stone' }],
    crown: { kind: 'flat' },
  },
  {
    id: 'south-beach-north',
    osm: [southBeachNorthWay],
    origin: northOrigin,
    sections: [{
      outline: northOutline, base: 0, top: 218 - crownRise, facade: 'south-beach-glass',
      setbacks: southBeachSetbacks,
    }],
    crown: { kind: 'frame', rise: crownRise, depth: crownDepth },
    custom: [lattice(northOutline, 218 - crownRise)],
  },
  {
    id: 'south-beach-south',
    osm: [southBeachSouthWay, ...linkWays],
    origin: southOrigin,
    sections: [
      {
        outline: southOutline, base: 0, top: 218 - crownRise, facade: 'south-beach-glass',
        setbacks: southBeachSetbacks,
      },
      { outline: linkOutline, base: 0, top: 13, facade: 'south-beach-glass' },
    ],
    crown: { kind: 'frame', rise: crownRise, depth: crownDepth, section: 0 },
    custom: [lattice(southOutline, 218 - crownRise), canopy()],
  },
];
