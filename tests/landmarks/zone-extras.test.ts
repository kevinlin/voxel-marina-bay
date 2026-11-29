import fs from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { LEVELS } from '../../src/config';
import { project } from '../../src/geo/project';
import { ARTSCIENCE_PETALS, artscience } from '../../src/landmarks/artscience';
import { helix } from '../../src/landmarks/helix';
import { IR2_LAYOUT, ir2Site } from '../../src/landmarks/ir2-site';
import { lvMaison } from '../../src/landmarks/lv-maison';
import { findFailures } from '../../src/sim/collapse';
import type { Landmark, Vec2, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';

// ---------------------------------------------------------------- OSM access (read-only, from the committed raw data)

interface OsmEl {
  type: 'way' | 'relation' | 'node';
  id: number;
  tags?: Record<string, string>;
  geometry?: { lat: number; lon: number }[];
  members?: { type: string; ref: number; role: string; geometry?: { lat: number; lon: number }[] }[];
}
let osm: Map<string, OsmEl>;
beforeAll(() => {
  const raw = JSON.parse(fs.readFileSync('data/osm/raw.json', 'utf8')) as { elements: OsmEl[] };
  osm = new Map(raw.elements.map((e) => [`${e.type}/${e.id}`, e]));
});

/** world metres (project()) -> the landmark's local frame (inverse of the writer's rotation) */
function toLocal(lm: Landmark, lat: number, lon: number): Vec2 {
  const [ox, oz] = project(lm.placement.lat, lm.placement.lon);
  const [wx, wz] = project(lat, lon);
  const dx = wx - ox, dz = wz - oz;
  const c = Math.cos(lm.placement.rotY), s = Math.sin(lm.placement.rotY);
  return [dx * c - dz * s, dx * s + dz * c];
}
function localOutline(lm: Landmark, id: string): Vec2[] {
  return osm.get(id)!.geometry!.map((p) => toLocal(lm, p.lat, p.lon));
}

/** Marina Reservoir (the bay) as one ring in project() metres. */
let bay: Vec2[] | undefined;
function bayRing(): Vec2[] {
  if (bay) return bay;
  const rel = osm.get('relation/9542146')!;
  const key = (p: { lat: number; lon: number }) => `${p.lat},${p.lon}`;
  const segs = rel.members!.filter((m) => m.role === 'outer').map((m) => m.geometry!.slice());
  let ring = segs.shift()!;
  while (key(ring[0]) !== key(ring[ring.length - 1]) && segs.length) {
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const end = ring[ring.length - 1];
      if (key(s[0]) === key(end)) ring = ring.concat(s.slice(1));
      else if (key(s[s.length - 1]) === key(end)) ring = ring.concat(s.slice().reverse().slice(1));
      else if (key(s[s.length - 1]) === key(ring[0])) ring = s.concat(ring.slice(1));
      else if (key(s[0]) === key(ring[0])) ring = s.slice().reverse().concat(ring.slice(1));
      else continue;
      segs.splice(i, 1);
      break;
    }
  }
  bay = ring.map((p) => project(p.lat, p.lon));
  return bay;
}
function pointInPoly(poly: Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function distToSegment(a: Vec2, b: Vec2, x: number, z: number): number {
  const ex = b[0] - a[0], ez = b[1] - a[1];
  const l2 = ex * ex + ez * ez;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[1]) * ez) / l2));
  return Math.hypot(x - a[0] - t * ex, z - a[1] - t * ez);
}
/** is the local point (x,z) over the bay? */
function overWater(lm: Landmark, x: number, z: number): boolean {
  const [ox, oz] = project(lm.placement.lat, lm.placement.lon);
  const c = Math.cos(lm.placement.rotY), s = Math.sin(lm.placement.rotY);
  return pointInPoly(bayRing(), x * c + z * s + ox, -x * s + z * c + oz);
}

// ---------------------------------------------------------------- grid helpers

const VS = 0.5;
function buildAt(lm: Landmark, min: Vec3, max: Vec3): SparseGrid {
  const dims = [0, 1, 2].map((i) => Math.ceil((max[i] - min[i]) / VS)) as [number, number, number];
  const g = new SparseGrid(VS, min, dims);
  lm.build(new VoxelWriter(g));
  return g;
}

interface Vox { x: number; y: number; z: number; m: number }
/** all solid voxels as local metres of their centres plus voxel indices */
function eachVoxel(g: SparseGrid, fn: (ix: number, iy: number, iz: number, m: number) => void): void {
  for (const k of g.chunkKeys()) {
    const [cx, cy, cz] = g.unkey(k);
    const c = g.getChunk(cx, cy, cz)!;
    for (let i = 0; i < c.length; i++) {
      const m = c[i];
      if (m !== 0) fn((cx << 5) + (i & 31), (cy << 5) + ((i >> 5) & 31), (cz << 5) + (i >> 10), m);
    }
  }
}
const yOf = (g: SparseGrid, iy: number) => g.origin[1] + (iy + 0.5) * g.voxelSize;
const xOf = (g: SparseGrid, ix: number) => g.origin[0] + (ix + 0.5) * g.voxelSize;
const zOf = (g: SparseGrid, iz: number) => g.origin[2] + (iz + 0.5) * g.voxelSize;
const topY = (g: SparseGrid) => g.origin[1] + (g.bounds()!.max[1] + 1) * g.voxelSize;

const D6: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const D4XZ: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];

/** connected components (flood fill) of the voxels `include` accepts */
function components(g: SparseGrid, include: (ix: number, iy: number, iz: number, m: number) => boolean, dirs: Vec3[] = D6): Vox[][] {
  const [dx, dy] = g.dims;
  const id = (x: number, y: number, z: number) => x + dx * (y + dy * z);
  const members = new Map<number, number>();
  eachVoxel(g, (x, y, z, m) => {
    if (include(x, y, z, m)) members.set(id(x, y, z), m);
  });
  const seen = new Set<number>();
  const out: Vox[][] = [];
  for (const start of members.keys()) {
    if (seen.has(start)) continue;
    const comp: Vox[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const cur = stack.pop()!;
      const x = cur % dx, y = Math.floor(cur / dx) % dy, z = Math.floor(cur / (dx * dy));
      comp.push({ x, y, z, m: members.get(cur)! });
      for (const [ax, ay, az] of dirs) {
        const n = id(x + ax, y + ay, z + az);
        if (x + ax < 0 || y + ay < 0 || z + az < 0 || x + ax >= dx || y + ay >= dy || !members.has(n) || seen.has(n)) continue;
        seen.add(n);
        stack.push(n);
      }
    }
    out.push(comp);
  }
  return out;
}

/** every solid voxel must be 6-connected to an Anchor voxel (nothing floats free) */
function floating(g: SparseGrid): Vox[][] {
  return components(g, () => true).filter((c) => !c.some((v) => v.m === M.Anchor));
}

// ---------------------------------------------------------------- ArtScience Museum

describe('ArtScience Museum', () => {
  let g: SparseGrid;
  beforeAll(() => {
    g = buildAt(artscience, [-60, -8, -60], [60, 72, 60]);
  });

  it('each petal reaches its tip', () => {
    expect(ARTSCIENCE_PETALS).toHaveLength(10);
    for (const { tip } of ARTSCIENCE_PETALS) {
      const min = g.toVoxel([tip[0] - 2, tip[1] - 2, tip[2] - 2]);
      const max = g.toVoxel([tip[0] + 2, tip[1] + 2, tip[2] + 2]);
      let distance = Infinity;
      for (let iz = min[2]; iz <= max[2]; iz++) {
        for (let iy = min[1]; iy <= max[1]; iy++) {
          for (let ix = min[0]; ix <= max[0]; ix++) {
            if (g.get(ix, iy, iz) !== M.ArtSkin) continue;
            distance = Math.min(distance, Math.hypot(xOf(g, ix) - tip[0], yOf(g, iy) - tip[1], zOf(g, iz) - tip[2]));
          }
        }
      }
      expect(distance, `petal tip at ${tip.join(', ')}`).toBeLessThanOrEqual(2);
    }
  });

  it('top 60 ± 2 m', () => {
    expect(Math.abs(topY(g) - 60)).toBeLessThanOrEqual(2);
  });

  it('lotus silhouette', () => {
    const extent = (height: number) => {
      const row = g.toVoxel([0, height, 0])[1];
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      eachVoxel(g, (ix, iy, iz, m) => {
        if (iy !== row || m !== M.ArtSkin) return;
        minX = Math.min(minX, ix);
        minZ = Math.min(minZ, iz);
        maxX = Math.max(maxX, ix);
        maxZ = Math.max(maxZ, iz);
      });
      return [(maxX - minX + 1) * VS, (maxZ - minZ + 1) * VS];
    };
    const root = extent(17);
    const crown = extent(30);
    const height = topY(g) - LEVELS.land;
    for (const axis of [0, 1]) {
      expect(root[axis]).toBeGreaterThan(0);
      expect(crown[axis]).toBeGreaterThan(1.3 * root[axis]);
      expect(crown[axis]).toBeGreaterThanOrEqual(1.4 * height);
    }
  });

  it('base inside OSM outline', () => {
    const outline = localOutline(artscience, 'way/261191086');
    let outside = 0;
    eachVoxel(g, (ix, iy, iz, m) => {
      if (m === M.ArtSkin || (m === M.Glass && yOf(g, iy) >= 22)) return;
      if (!pointInPoly(outline, xOf(g, ix), zOf(g, iz))) outside++;
    });
    expect(outside).toBe(0);
  });

  it('no island', () => {
    expect(g.count((m) => m === M.Anchor)).toBeGreaterThan(0);
    expect(findFailures(g, g.bounds()!)).toEqual([]);
  });
});

// ---------------------------------------------------------------- Louis Vuitton Island Maison

describe('Louis Vuitton Island Maison', () => {
  const lm = lvMaison;
  let g: SparseGrid;
  beforeAll(() => {
    g = buildAt(lm, [-60, -8, -60], [80, 24, 40]);
  });

  it('is a zone landmark that replaces the OSM building it stands in (Crystal Pavilion North)', () => {
    expect(lm.id).toBe('lv-maison');
    expect(lm.layer).toBe('zone');
    expect(lm.placement.replacesOsm).toEqual(['way/172013197']);
    const pts = localOutline(lm, 'way/172013197').slice(0, -1);
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
    const cz = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    expect(Math.hypot(cx, cz)).toBeLessThan(5);
  });

  it('is glass and steel, standing above the water on its OSM footprint', () => {
    expect(g.count((m) => m === M.Glass)).toBeGreaterThan(500);
    expect(g.count((m) => m === M.Steel)).toBeGreaterThan(200);
    const poly = localOutline(lm, 'way/172013197');
    let minGlassY = Infinity, off = 0, n = 0;
    eachVoxel(g, (ix, iy, iz, m) => {
      if (m !== M.Glass) return;
      n++;
      minGlassY = Math.min(minGlassY, yOf(g, iy));
      const x = xOf(g, ix), z = zOf(g, iz);
      let d = Infinity;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) d = Math.min(d, distToSegment(poly[j], poly[i], x, z));
      // the glazing may only leave the outline by 1 m
      if (!pointInPoly(poly, x, z) && d > 1) off++;
    });
    expect(n).toBeGreaterThan(0);
    expect(minGlassY).toBeGreaterThanOrEqual(1.5);
    expect(off).toBe(0);
  });

  it('is piled into the bay floor: anchors at y = -6 under water, none elsewhere under water', () => {
    const feet = components(g, (_x, iy, _z, m) => m === M.Anchor && yOf(g, iy) < -5);
    expect(feet.length).toBeGreaterThanOrEqual(4);
    for (const f of feet) {
      for (const v of f) {
        expect(yOf(g, v.y)).toBeLessThan(-5);
        expect(overWater(lm, xOf(g, v.x), zOf(g, v.z))).toBe(true);
      }
    }
  });

  it('links to the promenade: a walkable path from the pavilion to an anchored landing on dry land', () => {
    // ignore the pile feet so only the link can carry the connection
    const comps = components(g, (_x, iy, _z, m) => !(m === M.Anchor && yOf(g, iy) < 0));
    const withGlass = comps.filter((c) => c.some((v) => v.m === M.Glass));
    expect(withGlass).toHaveLength(1);
    const landing = withGlass[0].filter((v) => v.m === M.Anchor);
    expect(landing.length).toBeGreaterThan(0);
    for (const v of landing) expect(overWater(lm, xOf(g, v.x), zOf(g, v.z))).toBe(false);
  });

  it('has no floating parts', () => {
    expect(floating(g)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- Helix Bridge

describe('Helix Bridge', () => {
  const lm = helix;
  let g: SparseGrid;
  beforeAll(() => {
    g = buildAt(lm, [-150, -8, -12], [150, 16, 12]);
  });

  it('is a zone landmark replacing the Helix bridge ways', () => {
    expect(lm.id).toBe('helix');
    expect(lm.layer).toBe('zone');
    expect(lm.placement.replacesOsm).toContain('way/164881537');
    const bridgeWays = [...osm.values()].filter((e) => e.type === 'way' && e.tags?.name === 'The Helix' && e.tags.bridge === 'yes');
    expect(bridgeWays.length).toBeGreaterThan(3);
    for (const e of bridgeWays) expect(lm.placement.replacesOsm).toContain(`way/${e.id}`);
    for (const id of lm.placement.replacesOsm) expect(osm.has(id), id).toBe(true);
  });

  it('lies along the OSM bridge: axis ends within 15 m of the OSM bridge ends', () => {
    const nodes: Vec2[] = [...osm.values()]
      .filter((e) => e.type === 'way' && e.tags?.name === 'The Helix' && e.tags.bridge === 'yes')
      .flatMap((e) => e.geometry!)
      .map((p) => project(p.lat, p.lon));
    let a = nodes[0], b = nodes[1], best = 0;
    for (const p of nodes) for (const q of nodes) {
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (d > best) { best = d; a = p; b = q; }
    }
    const [ox, oz] = project(lm.placement.lat, lm.placement.lon);
    const c = Math.cos(lm.placement.rotY), s = Math.sin(lm.placement.rotY);
    const ends: Vec2[] = [-140, 140].map((x) => [x * c + ox, -x * s + oz]);
    const dist = (p: Vec2, q: Vec2) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    const matched = Math.min(dist(ends[0], a) + dist(ends[1], b), dist(ends[0], b) + dist(ends[1], a)) / 2;
    expect(matched).toBeLessThan(15);
  });

  it('is 280 m +- 5 long along its axis', () => {
    const b = g.bounds()!;
    const len = (b.max[0] - b.min[0] + 1) * VS;
    expect(Math.abs(len - 280)).toBeLessThanOrEqual(5);
  });

  it('has a walkway deck that is continuous end to end', () => {
    const comps = components(g, (_ix, iy, iz, m) => {
      const y = yOf(g, iy);
      return m !== M.Anchor && y > 2 && y < 3 && Math.abs(zOf(g, iz)) <= 4;
    });
    const b = g.bounds()!;
    const spans = comps.filter((c) => c.some((v) => v.x === b.min[0]) && c.some((v) => v.x === b.max[0]));
    expect(spans).toHaveLength(1);
    // and every x slice has deck
    const slices = new Set(spans[0].map((v) => v.x));
    expect(slices.size).toBe(b.max[0] - b.min[0] + 1);
  });

  it('leaves walking headroom above the deck', () => {
    let blocked = 0;
    eachVoxel(g, (_ix, iy, iz) => {
      const y = yOf(g, iy);
      if (y >= 3.5 && y < 5 && Math.abs(zOf(g, iz)) < 3) blocked++;
    });
    expect(blocked).toBe(0);
  });

  it('is anchored at both ends on land and on piers standing on the bay floor under water', () => {
    const ends = components(g, (_x, iy, _z, m) => m === M.Anchor && yOf(g, iy) > 1);
    expect(ends.length).toBe(2);
    const xs = ends.map((c) => c.reduce((a, v) => a + xOf(g, v.x), 0) / c.length).sort((p, q) => p - q);
    expect(xs[0]).toBeLessThan(-115);
    expect(xs[1]).toBeGreaterThan(110);
    for (const e of ends) for (const v of e) expect(overWater(lm, xOf(g, v.x), zOf(g, v.z))).toBe(false);

    const piers = components(g, (_x, iy, _z, m) => m === M.Anchor && yOf(g, iy) < -5);
    expect(piers.length).toBeGreaterThanOrEqual(6);
    for (const p of piers) for (const v of p) expect(overWater(lm, xOf(g, v.x), zOf(g, v.z))).toBe(true);
  });

  it('is a double helix of steel: the upper strand changes side at least 8 times', () => {
    const sum = new Map<number, { z: number; n: number }>();
    eachVoxel(g, (ix, iy, iz, m) => {
      if (m !== M.HelixSteel || yOf(g, iy) < 6.5) return;
      const e = sum.get(ix) ?? { z: 0, n: 0 };
      e.z += zOf(g, iz);
      e.n++;
      sum.set(ix, e);
    });
    let changes = 0, prev = 0;
    for (let ix = 0; ix < g.dims[0]; ix++) {
      const e = sum.get(ix);
      if (!e) continue;
      const side = Math.sign(e.z / e.n);
      if (Math.abs(e.z / e.n) < 1 || side === 0) continue;
      if (prev !== 0 && side !== prev) changes++;
      prev = side;
    }
    expect(changes).toBeGreaterThanOrEqual(8);
  });

  it('has no floating parts', () => {
    expect(floating(g)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- MBS expansion site (IR2)

describe('IR2 expansion site', () => {
  const lm = ir2Site;
  let g: SparseGrid;
  beforeAll(() => {
    g = buildAt(lm, [-200, -8, -130], [200, 110, 130]);
  }, 60_000);

  it('is a zone landmark centred on the OSM IR2 site, which it replaces', () => {
    expect(lm.id).toBe('ir2-site');
    expect(lm.layer).toBe('zone');
    expect(lm.placement.replacesOsm).toEqual(['way/1229470019']);
    const pts = localOutline(lm, 'way/1229470019').slice(0, -1);
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
    const cz = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    expect(Math.hypot(cx, cz)).toBeLessThan(25);
  });

  it('is fenced all round the OSM outline (hoarding 2.5 m+ high)', () => {
    const poly = localOutline(lm, 'way/1229470019');
    const iy = g.toVoxel([0, 3.5, 0])[1];
    const near = (x: number, z: number) => {
      const [ix, , iz] = g.toVoxel([x, 0, z]);
      for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) if (g.get(ix + dx, iy, iz + dz) !== 0) return true;
      return false;
    };
    for (let i = 0; i < poly.length - 1; i++) {
      const [a, b] = [poly[i], poly[i + 1]];
      for (const t of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        const x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t;
        expect(near(x, z), `edge ${i} t=${t}`).toBe(true);
      }
    }
  });

  it('has an excavation: a closed concrete retaining wall around a raft with starter bars', () => {
    const { basin } = IR2_LAYOUT;
    const iy = g.toVoxel([0, 4.25, 0])[1];
    // flood the air in the basin's bounding box (+3 m) from its corner: it must not reach the middle
    const [x0, , z0] = g.toVoxel([basin.min[0] - 3, 0, basin.min[1] - 3]);
    const [x1, , z1] = g.toVoxel([basin.max[0] + 3, 0, basin.max[1] + 3]);
    const seen = new Set<number>();
    const stack: [number, number][] = [[x0, z0]];
    const key = (x: number, z: number) => x * 100000 + z;
    seen.add(key(x0, z0));
    while (stack.length) {
      const [x, z] = stack.pop()!;
      for (const [dx, , dz] of D4XZ) {
        const nx = x + dx, nz = z + dz;
        if (nx < x0 || nx > x1 || nz < z0 || nz > z1 || seen.has(key(nx, nz)) || g.get(nx, iy, nz) !== 0) continue;
        seen.add(key(nx, nz));
        stack.push([nx, nz]);
      }
    }
    const [mx, , mz] = g.toVoxel([(basin.min[0] + basin.max[0]) / 2, 0, (basin.min[1] + basin.max[1]) / 2]);
    expect(seen.has(key(mx, mz))).toBe(false);
    expect(g.get(x0 + 1, iy, z0 + 1)).toBe(0);
    // raft and starter bars inside
    expect(g.get(mx, g.toVoxel([0, 2.25, 0])[1], mz)).toBe(M.Concrete);
    let bars = 0;
    eachVoxel(g, (ix, iy2, iz, m) => {
      const x = xOf(g, ix), z = zOf(g, iz), y = yOf(g, iy2);
      if (m === M.Steel && y > 5.5 && y < 9.5 && x > basin.min[0] && x < basin.max[0] && z > basin.min[1] && z < basin.max[1]) bars++;
    });
    expect(bars).toBeGreaterThan(50);
  });

  it('has 2 steel lattice tower cranes, each anchored', () => {
    const tall = components(g, () => true).filter((c) => c.some((v) => yOf(g, v.y) > 60));
    expect(tall).toHaveLength(2);
    expect(IR2_LAYOUT.cranes).toHaveLength(2);
    for (const c of tall) {
      const top = Math.max(...c.map((v) => yOf(g, v.y)));
      expect(top).toBeGreaterThan(70);
      expect(top).toBeLessThan(110);
      expect(c.some((v) => v.m === M.Anchor)).toBe(true);
      const steel = c.filter((v) => v.m === M.Steel && yOf(g, v.y) > 10).length;
      const other = c.filter((v) => v.m !== M.Steel && v.m !== M.Anchor && yOf(g, v.y) > 10).length;
      expect(steel).toBeGreaterThan(other);
    }
  });

  it('is anchored everywhere and nothing floats free', () => {
    expect(g.count((m) => m === M.Anchor)).toBeGreaterThan(0);
    expect(floating(g)).toHaveLength(0);
  });
});
