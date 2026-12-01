import { describe, expect, it } from 'vitest';
import rawText from '../../data/osm/raw.json?raw';
import { BACKDROP, LEVELS, WORLD_BOX } from '../../src/config';
import { project } from '../../src/geo/project';
import { barrage, barragePumpHouse } from '../../src/landmarks/barrage';
import { cloudForest, flowerDome } from '../../src/landmarks/domes';
import { flyer } from '../../src/landmarks/flyer';
import { NS_STAGE, nsSquare } from '../../src/landmarks/ns-square';
import { skywaters } from '../../src/landmarks/construction';
import { supertrees } from '../../src/landmarks/supertrees';
import { findFailures } from '../../src/sim/collapse';
import type { Landmark, Vec2, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M, MATERIALS, materialId } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';

// ---- OSM access -------------------------------------------------------------------------------

interface LatLon {
  lat: number;
  lon: number;
}
interface OsmElement {
  type: 'way' | 'relation';
  id: number;
  tags?: Record<string, string>;
  geometry?: LatLon[];
  members?: { geometry?: LatLon[] }[];
}
interface Member {
  type: string;
  ref: number;
  geometry?: LatLon[];
}
const osm = new Map<string, OsmElement>();
const memberGeometry = new Map<string, LatLon[]>(); // ways that only exist as relation members
for (const e of (JSON.parse(rawText) as { elements: (OsmElement & { members?: Member[] })[] }).elements) {
  if (e.type === 'way' || e.type === 'relation') osm.set(`${e.type}/${e.id}`, e);
  for (const m of (e.members ?? []) as Member[]) if (m.type === 'way' && m.geometry) memberGeometry.set(`way/${m.ref}`, m.geometry);
}

function latLons(id: string): LatLon[] {
  const e = osm.get(id);
  if (e) return e.geometry ?? (e.members ?? []).flatMap((m) => m.geometry ?? []);
  const g = memberGeometry.get(id);
  if (!g) throw new Error(`${id} not in raw.json`);
  return g;
}

/** OSM vertices of `id` in the placement frame: metres from the placement point, world axes (no rotation). */
function rel(lm: Landmark, id: string): Vec2[] {
  const o = project(lm.placement.lat, lm.placement.lon);
  return latLons(id).map((p) => {
    const [x, z] = project(p.lat, p.lon);
    return [x - o[0], z - o[1]];
  });
}

const centroid = (pts: Vec2[]): Vec2 => [
  pts.reduce((s, p) => s + p[0], 0) / pts.length,
  pts.reduce((s, p) => s + p[1], 0) / pts.length,
];

function inPolygon(poly: Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

// ---- grid helpers -----------------------------------------------------------------------------

const VS = BACKDROP.voxel;
const ALL = [flyer, supertrees, flowerDome, cloudForest, barrage, barragePumpHouse, nsSquare, skywaters];

/** Builds `lm` at 1 m into a grid spanning [min, max) metres around the placement. rotY 0 gives the local frame. */
function build(lm: Landmark, min: Vec3, max: Vec3, rotY = 0): SparseGrid {
  const g = new SparseGrid(VS, min, [max[0] - min[0], max[1] - min[1], max[2] - min[2]]);
  lm.build(new VoxelWriter(g, [0, 0, 0], rotY));
  return g;
}

const isMat = (...ms: number[]) => (m: number) => ms.includes(m);
const topY = (g: SparseGrid, pred?: (m: number) => boolean) => g.origin[1] + g.bounds(pred)!.max[1] + 1;
const spanX = (g: SparseGrid, pred?: (m: number) => boolean) => {
  const b = g.bounds(pred)!;
  return b.max[0] - b.min[0] + 1;
};
const spanZ = (g: SparseGrid, pred?: (m: number) => boolean) => {
  const b = g.bounds(pred)!;
  return b.max[2] - b.min[2] + 1;
};
const cell = (g: SparseGrid, x: number, y: number, z: number) =>
  g.get(Math.floor(x - g.origin[0]), Math.floor(y - g.origin[1]), Math.floor(z - g.origin[2]));

/** Every solid voxel as [ix, iy, iz, material]. */
function voxels(g: SparseGrid, pred?: (m: number) => boolean): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  const b = g.bounds();
  if (!b) return out;
  for (let z = b.min[2]; z <= b.max[2]; z++)
    for (let y = b.min[1]; y <= b.max[1]; y++)
      for (let x = b.min[0]; x <= b.max[0]; x++) {
        const m = g.get(x, y, z);
        if (m && (!pred || pred(m))) out.push([x, y, z, m]);
      }
  return out;
}

/** 26-connected components of the voxels matching pred. Each component is a list of voxel indices. */
function components3(g: SparseGrid, pred: (m: number) => boolean): [number, number, number][][] {
  const [dx, dy] = g.dims;
  const key = (x: number, y: number, z: number) => x + dx * (y + dy * z);
  const left = new Map<number, [number, number, number]>();
  for (const [x, y, z] of voxels(g, pred)) left.set(key(x, y, z), [x, y, z]);
  const comps: [number, number, number][][] = [];
  for (const [k, start] of left) {
    if (!left.has(k)) continue;
    left.delete(k);
    const comp: [number, number, number][] = [];
    const stack = [start];
    while (stack.length) {
      const c = stack.pop()!;
      comp.push(c);
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (let d = -1; d <= 1; d++) {
            const n = key(c[0] + a, c[1] + b, c[2] + d);
            const v = left.get(n);
            if (v) {
              left.delete(n);
              stack.push(v);
            }
          }
    }
    comps.push(comp);
  }
  return comps;
}

/** 8-connected blobs of the cells in the layer containing height y (any material matching pred). */
function layerBlobs(g: SparseGrid, y: number, pred?: (m: number) => boolean): [number, number][][] {
  const iy = Math.floor(y - g.origin[1]);
  const w = g.dims[0];
  const left = new Map<number, [number, number]>();
  const b = g.bounds();
  for (let z = b!.min[2]; z <= b!.max[2]; z++)
    for (let x = b!.min[0]; x <= b!.max[0]; x++) {
      const m = g.get(x, iy, z);
      if (m && (!pred || pred(m))) left.set(x + z * w, [x, z]);
    }
  const out: [number, number][][] = [];
  for (const [k, s] of left) {
    if (!left.has(k)) continue;
    left.delete(k);
    const blob: [number, number][] = [];
    const stack = [s];
    while (stack.length) {
      const c = stack.pop()!;
      blob.push(c);
      for (let dz = -1; dz <= 1; dz++)
        for (let dxx = -1; dxx <= 1; dxx++) {
          const n = c[0] + dxx + (c[1] + dz) * w;
          const v = left.get(n);
          if (v) {
            left.delete(n);
            stack.push(v);
          }
        }
    }
    out.push(blob);
  }
  return out;
}

const maxY = (c: [number, number, number][], g: SparseGrid) => g.origin[1] + c.reduce((m, v) => Math.max(m, v[1]), -Infinity) + 1;

// ---- all landmarks ----------------------------------------------------------------------------

describe('east backdrop: shared contract', () => {
  it('every landmark is a backdrop layer, placed inside the world box, with a unique id', () => {
    expect(new Set(ALL.map((l) => l.id)).size).toBe(ALL.length);
    for (const lm of ALL) {
      expect(lm.layer, lm.id).toBe('backdrop');
      expect(lm.placement.lat, lm.id).toBeGreaterThan(WORLD_BOX.s);
      expect(lm.placement.lat, lm.id).toBeLessThan(WORLD_BOX.n);
      expect(lm.placement.lon, lm.id).toBeGreaterThan(WORLD_BOX.w);
      expect(lm.placement.lon, lm.id).toBeLessThan(WORLD_BOX.e);
    }
  });

  it('replacesOsm lists real OSM ids, each claimed by exactly one landmark', () => {
    const seen = new Map<string, string>();
    for (const lm of ALL) {
      for (const id of lm.placement.replacesOsm) {
        expect(osm.has(id), `${lm.id} replaces ${id}, which is not in raw.json`).toBe(true);
        expect(seen.get(id), `${id} claimed by ${seen.get(id)} and ${lm.id}`).toBeUndefined();
        seen.set(id, lm.id);
      }
    }
  });

  it('every landmark that replaces OSM buildings replaces only building or building:part elements', () => {
    for (const lm of ALL)
      for (const id of lm.placement.replacesOsm) {
        const t = osm.get(id)!.tags ?? {};
        expect(Boolean(t.building || t['building:part']), `${lm.id}: ${id}`).toBe(true);
      }
  });
});

// ---- Singapore Flyer --------------------------------------------------------------------------

describe('flyer', () => {
  const MIN: Vec3 = [-90, -6, -90];
  const MAX: Vec3 = [90, 175, 90];
  const local = build(flyer, MIN, MAX, 0);
  const HUB = 90;

  it('stands 165 m tall (max y 165 +- 3)', () => {
    expect(topY(local)).toBeGreaterThanOrEqual(162);
    expect(topY(local)).toBeLessThanOrEqual(168);
  });

  it('the ring is hollow: hub-height row is clear between hub and rim, rim is solid either side', () => {
    for (let z = -4; z <= 4; z++)
      for (let x = 12; x <= 62; x++) {
        expect(cell(local, x + 0.5, HUB + 0.5, z + 0.5), `x=${x} z=${z}`).toBe(0);
        expect(cell(local, -x - 0.5, HUB + 0.5, z + 0.5), `x=-${x} z=${z}`).toBe(0);
      }
    const rimHit = (x0: number) => {
      for (let x = x0 - 4; x <= x0 + 4; x++) for (let z = -4; z <= 4; z++) if (cell(local, x + 0.5, HUB + 0.5, z + 0.5)) return true;
      return false;
    };
    expect(rimHit(70)).toBe(true);
    expect(rimHit(-70)).toBe(true);
  });

  it('has a hub and 28 separate glass capsules around the rim', () => {
    expect(cell(local, 0.5, HUB + 0.5, 0.5)).not.toBe(0);
    const capsules = components3(local, isMat(M.Glass));
    expect(capsules.length).toBe(28);
    for (const c of capsules) {
      const mean = c.reduce((s, v) => [s[0] + v[0], s[1] + v[1]], [0, 0]).map((s) => s / c.length);
      const r = Math.hypot(mean[0] + local.origin[0] + 0.5, mean[1] + local.origin[1] + 0.5 - HUB);
      expect(r).toBeGreaterThan(68);
      expect(r).toBeLessThan(76);
    }
  });

  it('has a three-storey terminal (~21 m above the 2 m ground) and support legs', () => {
    // beyond |z| = 30 only the terminal can exist: legs end at |z| 24, the ring is within |z| 4
    const far = voxels(local).filter(([, , z]) => Math.abs(z + local.origin[2] + 0.5) > 30);
    expect(far.length).toBeGreaterThan(500);
    const top = local.origin[1] + Math.max(...far.map((v) => v[1])) + 1;
    expect(top).toBeGreaterThanOrEqual(LEVELS.land + 21 - 1);
    expect(top).toBeLessThanOrEqual(LEVELS.land + 21 + 2);
    const legs = voxels(local).filter(([, y, z]) => Math.abs(z + local.origin[2] + 0.5) > 10 && y + local.origin[1] > 40 && y + local.origin[1] < 85);
    expect(legs.length).toBeGreaterThan(100);
  });

  it('is aligned to the OSM wheel: the rotated build puts the rim on the OSM big_wheel axis', () => {
    const wheel = rel(flyer, 'way/230082125');
    // the wheel outline is a thin rectangle: its long axis runs between the midpoints of the two short edges
    const a: Vec2 = [(wheel[0][0] + wheel[3][0]) / 2, (wheel[0][1] + wheel[3][1]) / 2];
    const b: Vec2 = [(wheel[1][0] + wheel[2][0]) / 2, (wheel[1][1] + wheel[2][1]) / 2];
    const c: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    expect(Math.hypot(c[0], c[1])).toBeLessThan(3); // hub sits at the OSM wheel centre
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const u: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const rotated = build(flyer, MIN, MAX, flyer.placement.rotY);
    for (const sign of [-1, 1]) {
      let hit = false;
      for (let dx = -3; dx <= 3; dx++)
        for (let dz = -3; dz <= 3; dz++) if (cell(rotated, c[0] + sign * 70 * u[0] + dx, HUB + 0.5, c[1] + sign * 70 * u[1] + dz)) hit = true;
      expect(hit, `rim at ${sign}`).toBe(true);
    }
    // ring plane thickness is across the axis: voxels 12 m off-axis at hub height are not ring
    expect(cell(rotated, c[0] - 12 * u[1], HUB + 0.5, c[1] + 12 * u[0])).toBe(0);
  });

  it('replaces the wheel, its 29 ring parts and the three terminal storeys', () => {
    const ids = flyer.placement.replacesOsm;
    expect(ids).toContain('way/230082125');
    expect(ids).toContain('way/51761904');
    for (const r of ['relation/7227092', 'relation/7227093', 'relation/7227094']) expect(ids).toContain(r);
    const ring = ids.filter((id) => osm.get(id)?.tags?.['building:part'] && Number(osm.get(id)!.tags!.height) >= 117);
    expect(ring.length).toBe(29);
  });
});

// ---- Supertree Grove --------------------------------------------------------------------------

describe('supertrees', () => {
  const MIN: Vec3 = [-150, -6, -90];
  const MAX: Vec3 = [110, 60, 120];
  const g = build(supertrees, MIN, MAX);

  it('has 18 separate trunks at y = 5 m', () => {
    expect(layerBlobs(g, 5.5).length).toBe(18);
  });

  it('tallest tree is 50 +- 2 m and every tree is at least 25 m', () => {
    expect(topY(g)).toBeGreaterThanOrEqual(48);
    expect(topY(g)).toBeLessThanOrEqual(52);
    const trees = components3(g, () => true);
    // the OCBC Skyway joins two trees, so 18 trunks make 17 components
    expect(trees.length).toBe(17);
    for (const t of trees) expect(maxY(t, g)).toBeGreaterThanOrEqual(24.9);
  });

  it('the OCBC Skyway links two trees at about 22 m', () => {
    const joined = components3(g, () => true).filter((c) => layerBlobsIn(g, c).length === 2);
    expect(joined.length).toBe(1);
    const deck = voxels(g, isMat(M.Paving)).filter(([, y]) => y + g.origin[1] === 21);
    expect(deck.length).toBeGreaterThan(300);
  });

  it('puts the 12 OSM trees where OSM has them, and all 18 on the Grove side of the bay', () => {
    const replaced = supertrees.placement.replacesOsm;
    expect(replaced.length).toBeGreaterThanOrEqual(55);
    // cluster the replaced OSM ways by centroid: each cluster is one tree
    const clusters: Vec2[] = [];
    for (const id of replaced) {
      const c = centroid(rel(supertrees, id));
      if (!clusters.some((k) => Math.hypot(k[0] - c[0], k[1] - c[1]) < 4)) clusters.push(c);
    }
    expect(clusters.length).toBe(12);
    const blobs = layerBlobs(g, 5.5).map((b) => centroid(b.map(([x, z]): Vec2 => [x + g.origin[0] + 0.5, z + g.origin[2] + 0.5])));
    for (const c of clusters) expect(Math.min(...blobs.map((b) => Math.hypot(b[0] - c[0], b[1] - c[1])))).toBeLessThan(2.5);
    // every trunk is east of the bay shore and west of the domes (loose sanity box in placement frame)
    for (const b of blobs) {
      expect(b[0]).toBeGreaterThan(-140);
      expect(b[0]).toBeLessThan(110);
    }
  });

  it('trunks are dark and canopies are green', () => {
    expect(g.count(isMat(M.Trunk))).toBeGreaterThan(500);
    expect(g.count(isMat(M.Foliage, M.Supertree))).toBeGreaterThan(3000);
  });

  it('plants the trunk skin as M.Supertree, leaving the canopy planting as M.Foliage', () => {
    expect(g.count(isMat(M.Supertree))).toBeGreaterThan(1500);
    expect(g.count(isMat(M.Foliage))).toBeGreaterThan(0);
  });

  // Each tree as measured from the built grid: trunk centre (from the y = 5 m blob), top (the mast keeps going to the
  // top), canopy radius 0.3 x top (the module's own convention) and the height where the trunk ends and the canopy starts.
  const grove = layerBlobs(g, 5.5).map((b) => {
    const [cx, cz] = centroid(b.map(([x, z]): Vec2 => [x + g.origin[0] + 0.5, z + g.origin[2] + 0.5]));
    let top = 5;
    while (cell(g, cx, top + 0.5, cz)) top++;
    return { cx, cz, top, R: 0.3 * top, yc: LEVELS.land + 0.6 * (top - LEVELS.land) };
  });
  const tallest = grove.reduce((a, b) => (b.top > a.top ? b : a));
  /** Cell centres (x, z) of the layer at height y that lie within [r0, r1) of the tree's axis. */
  const ring = (t: { cx: number; cz: number }, y: number, r0: number, r1: number) => {
    const out: [number, number][] = [];
    for (let x = Math.floor(t.cx - r1) - 1; x <= t.cx + r1 + 1; x++)
      for (let z = Math.floor(t.cz - r1) - 1; z <= t.cz + r1 + 1; z++) {
        const d = Math.hypot(x + 0.5 - t.cx, z + 0.5 - t.cz);
        if (d >= r0 && d < r1) out.push([x, z]);
      }
    return out;
  };

  it('finds all 18 trees, 25-50 m tall', () => {
    expect(grove.length).toBe(18);
    expect(tallest.top).toBeGreaterThanOrEqual(48);
    for (const t of grove) expect(t.top).toBeGreaterThanOrEqual(25);
  });

  it('canopies are open', () => {
    for (const t of grove) {
      let solid = 0, cells = 0;
      for (let y = Math.ceil(0.7 * t.top); y < 0.9 * t.top; y++)
        for (const [x, z] of ring(t, y + 0.5, 0, t.R)) {
          cells++;
          if (cell(g, x, y + 0.5, z)) solid++;
        }
      expect(solid / cells, `tree at ${t.cx},${t.cz} (${t.top} m)`).toBeLessThan(0.35);
    }
  });

  it('canopies have radial arms', () => {
    // the two layers whose top faces are 0 and 1 m below the top
    for (const y of [tallest.top - 0.5, tallest.top - 1.5]) {
      const open = ring(tallest, y, 0.6 * tallest.R, 0.9 * tallest.R).filter(([x, z]) => cell(g, x, y, z));
      const left = new Set(open.map(([x, z]) => `${x},${z}`));
      let blobs = 0;
      for (const [x0, z0] of open) {
        if (!left.delete(`${x0},${z0}`)) continue;
        blobs++;
        const stack = [[x0, z0]];
        while (stack.length) {
          const [x, z] = stack.pop()!;
          for (let dx = -1; dx <= 1; dx++)
            for (let dz = -1; dz <= 1; dz++) if (left.delete(`${x + dx},${z + dz}`)) stack.push([x + dx, z + dz]);
        }
      }
      expect(blobs, `layer at ${y} m`).toBeGreaterThanOrEqual(12);
    }
  });

  it('canopy frame is dark', () => {
    let dark = 0, all = 0;
    for (const t of grove)
      for (let y = Math.ceil(t.yc); y < t.top; y++)
        for (const [x, z] of ring(t, y + 0.5, 0, t.R + 1)) {
          const m = cell(g, x, y + 0.5, z);
          if (!m) continue;
          all++;
          if (m === M.Frame || m === M.Foliage) dark++;
        }
    expect(all).toBeGreaterThan(500);
    expect(dark / all).toBeGreaterThanOrEqual(0.8);
  });
});

/** Trunk blobs (at y = 5 m) that belong to a 3D component. */
function layerBlobsIn(g: SparseGrid, comp: [number, number, number][]): [number, number][][] {
  const iy = 5 - g.origin[1];
  const here = new Set(comp.filter((v) => v[1] === iy).map((v) => `${v[0]},${v[2]}`));
  return layerBlobs(g, 5.5).filter((b) => b.some(([x, z]) => here.has(`${x},${z}`)));
}

// ---- Flower Dome and Cloud Forest -------------------------------------------------------------

describe('domes', () => {
  // The shell uses render surfaces (DomeGlass, DomeRib), so match by gameplay base, not by id.
  const isBase = (...bases: number[]) => (m: number) => bases.includes(MATERIALS[m].base);
  const shell = isBase(M.Glass, M.Frame);

  it('Flower Dome: a long glass shell, hollow, about 35 m high (OSM roof:height)', () => {
    const g = build(flowerDome, [-100, -6, -60], [100, 45, 60]);
    expect(topY(g, shell)).toBeGreaterThanOrEqual(34);
    expect(topY(g, shell)).toBeLessThanOrEqual(36);
    expect(spanX(g, shell)).toBeGreaterThan(160);
    expect(spanX(g, shell)).toBeLessThan(180);
    expect(spanZ(g, shell)).toBeGreaterThan(88);
    expect(spanZ(g, shell)).toBeLessThan(104);
    expect(cell(g, 0.5, 12.5, 0.5)).toBe(0);
    expect(g.count(isBase(M.Glass))).toBeGreaterThan(5000);
    expect(g.count(isBase(M.Frame))).toBeGreaterThan(500);
  });

  it('Cloud Forest: shell over a 42 m mountain', () => {
    const g = build(cloudForest, [-70, -6, -55], [70, 62, 55]);
    expect(topY(g, isMat(M.Foliage, M.Stone, M.Soil, M.White))).toBeGreaterThanOrEqual(41);
    expect(topY(g, isMat(M.Foliage, M.Stone, M.Soil, M.White))).toBeLessThanOrEqual(43);
    expect(topY(g, shell)).toBeGreaterThanOrEqual(47);
    expect(g.count(isMat(M.Foliage))).toBeGreaterThan(1500);
    expect(g.count(isBase(M.Glass))).toBeGreaterThan(3000);
  });

  it('domes use their own surfaces', () => {
    const glass = materialId('DomeGlass'), rib = materialId('DomeRib');
    for (const [lm, min, max] of [[flowerDome, [-100, -6, -60], [100, 45, 60]], [cloudForest, [-70, -6, -55], [70, 62, 55]]] as [Landmark, Vec3, Vec3][]) {
      const g = build(lm, min, max);
      expect(g.count(isMat(glass)), lm.id).toBeGreaterThan(0);
      expect(g.count(isMat(rib)), lm.id).toBeGreaterThan(0);
      expect(g.count(isMat(M.Glass, M.Frame)), lm.id).toBe(0);
      expect(g.count((m) => shell(m) && m !== glass && m !== rib), lm.id).toBe(0);
    }
  });

  it('footprints sit on the OSM outlines and each replaces its own OSM building', () => {
    expect(flowerDome.placement.replacesOsm).toEqual(['way/171142595']);
    expect(cloudForest.placement.replacesOsm).toEqual(['way/171142597']);
    for (const [lm, id] of [[flowerDome, 'way/171142595'], [cloudForest, 'way/171142597']] as [Landmark, string][]) {
      const outline = rel(lm, id);
      const c = centroid(outline);
      expect(Math.hypot(c[0], c[1]), lm.id).toBeLessThan(20); // vertex-mean centroid vs the principal-axis box centre
      const g = build(lm, [-110, -6, -110], [110, 62, 110], lm.placement.rotY);
      expect(inPolygon(outline, 0, 0), lm.id).toBe(true);
      const cols = new Set<string>();
      for (const [x, , z] of voxels(g, shell)) cols.add(`${x},${z}`);
      let inside = 0;
      for (const k of cols) {
        const [x, z] = k.split(',').map(Number);
        if (inPolygon(outline, x + g.origin[0] + 0.5, z + g.origin[2] + 0.5)) inside++;
      }
      expect(inside / cols.size, lm.id).toBeGreaterThan(0.85);
    }
  });
});

// ---- Marina Barrage ---------------------------------------------------------------------------

describe('barrage', () => {
  const g = build(barrage, [-180, -8, -20], [180, 20, 20]);

  it('is 350 +- 5 m long with a continuous green roof', () => {
    expect(spanX(g)).toBeGreaterThanOrEqual(345);
    expect(spanX(g)).toBeLessThanOrEqual(355);
    expect(spanZ(g)).toBeLessThan(30);
    expect(g.count(isMat(M.Foliage))).toBeGreaterThan(350 * 6);
    // grass in every 10 m stretch of the dam
    const b = g.bounds(isMat(M.Foliage))!;
    for (let x = b.min[0]; x + 10 <= b.max[0]; x += 10) {
      let any = false;
      for (let dx = 0; dx < 10 && !any; dx++) for (let y = b.min[1]; y <= b.max[1]; y++) for (let z = 0; z < g.dims[2]; z++) if (g.get(x + dx, y, z) === M.Foliage) any = true;
      expect(any, `x=${x}`).toBe(true);
    }
  });

  it('has 9 steel crest gates between concrete piers, standing in the water', () => {
    expect(components3(g, isMat(M.Steel)).length).toBe(9);
    expect(g.bounds()!.min[1] + g.origin[1]).toBeLessThanOrEqual(LEVELS.bayFloor + 1);
  });

  it('lies on the OSM dam line: heading and position match the reservoir edge way/1314036618', () => {
    const edge = rel(barrage, 'way/1314036618');
    const a = edge[edge.length - 3]; // the straight 300 m run; the last two nodes are a short jog at the dam's end
    const b = edge[edge.length - 2];
    const heading = Math.atan2(-(b[1] - a[1]), b[0] - a[0]); // local +x -> world (cos, -sin), as VoxelWriter
    const d = (((heading - barrage.placement.rotY) % Math.PI) + Math.PI) % Math.PI;
    expect(Math.min(d, Math.PI - d)).toBeLessThan(0.05);
    const ex = b[0] - a[0], ez = b[1] - a[1];
    expect(Math.abs(ex * (0 - a[1]) - ez * (0 - a[0])) / Math.hypot(ex, ez)).toBeLessThan(20);
  });

  it('green-roofed pump house replaces the OSM pump house and stays low', () => {
    expect(barragePumpHouse.placement.replacesOsm).toContain('way/150819013');
    const p = build(barragePumpHouse, [-150, -6, -140], [110, 30, 110], 0);
    expect(p.count(isMat(M.Foliage))).toBeGreaterThan(8000);
    expect(topY(p)).toBeLessThanOrEqual(16);
    expect(topY(p)).toBeGreaterThanOrEqual(8);
    const c = centroid(rel(barragePumpHouse, 'way/150819013'));
    expect(Math.hypot(c[0], c[1])).toBeLessThan(15);
  });
});

// ---- NS Square --------------------------------------------------------------------------------

const NS_MIN: Vec3 = [-210, -6, -140];
const NS_MAX: Vec3 = [120, 60, 140];

describe('NS Square', () => {
  const g = build(nsSquare, NS_MIN, NS_MAX, 0);
  const [cx, cz] = NS_STAGE.center;
  const deckY = LEVELS.land + 0.5; // the layer just above the land
  const stand = isMat(M.Concrete, M.White, M.Stone);
  const azimuth = (x: number, z: number) => (Math.atan2(z - cz, x - cx) * 180) / Math.PI; // east 0, south 90, north -90

  it('sits on the OSM outline and replaces its construction way', () => {
    const outline = rel(nsSquare, 'way/1492514975');
    const xs = outline.map((p) => p[0]);
    const zs = outline.map((p) => p[1]);
    const deck = g.bounds(isMat(M.Concrete))!;
    expect(deck.min[0] + g.origin[0]).toBeGreaterThan(Math.min(...xs) - 3);
    expect(deck.max[0] + g.origin[0] + 1).toBeLessThan(Math.max(...xs) + 3);
    expect(deck.max[0] - deck.min[0] + 1).toBeGreaterThan(Math.max(...xs) - Math.min(...xs) - 6);
    expect(deck.max[2] - deck.min[2] + 1).toBeGreaterThan(Math.max(...zs) - Math.min(...zs) - 6);
    expect(g.count(isMat(M.Concrete))).toBeGreaterThan(20000);
    // the podium follows the outline (the outline is simplified to 3 m, so allow the odd edge cell)
    const deckCells = voxels(g, isMat(M.Concrete)).filter(([, y]) => y + g.origin[1] === 3);
    const inside = deckCells.filter(([x, , z]) => inPolygon(outline, x + g.origin[0] + 0.5, z + g.origin[2] + 0.5)).length;
    expect(inside / deckCells.length).toBeGreaterThan(0.97);
    expect(nsSquare.placement.replacesOsm).toEqual(['way/1492514975']);
  });

  it('stage is round', () => {
    // r: walk out from the centre along the south-west bearing, at land level, to the first empty cell
    let r = 0;
    while (cell(g, cx - (r + 0.5) * Math.SQRT1_2, deckY, cz + (r + 0.5) * Math.SQRT1_2)) r++;
    expect(2 * r).toBeGreaterThanOrEqual(90);
    expect(2 * r).toBeLessThanOrEqual(110);
    expect(r).toBeCloseTo(NS_STAGE.radius, -0.5);
    for (let z = -0.9 * r; z <= 0.9 * r; z++)
      for (let x = -0.9 * r; x <= 0.9 * r; x++)
        if (Math.hypot(x, z) <= 0.9 * r) expect(cell(g, cx + x, deckY, cz + z), `inside ${x},${z}`).not.toBe(0);
    // the bounding square's corners, 0.85 r along both axes, are empty (a 3 x 3 patch each)
    for (const sx of [-1, 1])
      for (const sz of [-1, 1])
        for (let dz = -1; dz <= 1; dz++)
          for (let dx = -1; dx <= 1; dx++)
            expect(cell(g, cx + sx * 0.85 * r + dx, deckY, cz + sz * 0.85 * r + dz), `corner ${sx},${sz}`).toBe(0);
  });

  it('bowl opens to the south-west', () => {
    const y = LEVELS.land + 15.5;
    const cells = (centre: number) => {
      let n = 0;
      for (let z = cz - 115; z <= cz + 115; z++)
        for (let x = cx - 115; x <= cx + 115; x++) {
          const d = ((azimuth(x, z) - centre + 540) % 360) - 180;
          if (Math.abs(d) <= 30 && Math.hypot(x - cx, z - cz) <= 115 && cell(g, x, y, z)) n++;
        }
      return n;
    };
    expect(cells(-90), 'north').toBeGreaterThan(500);
    expect(cells(0), 'east').toBeGreaterThan(500);
    expect(cells(45), 'south-east').toBeGreaterThan(500);
    expect(cells(135), 'south-west').toBe(0);
  });

  it('top of bowl 28-38 m', () => {
    expect(topY(g, stand)).toBeGreaterThanOrEqual(28);
    expect(topY(g, stand)).toBeLessThanOrEqual(38);
  });

  it('no crane: no frame or steel component taller than 45 m, and nothing at all above 45 m', () => {
    expect(components3(g, isMat(M.Frame, M.Steel)).filter((c) => maxY(c, g) > 45)).toEqual([]);
    expect(topY(g)).toBeLessThanOrEqual(45);
  });

  it('has the ring roof over the upper tier, glass atrium roofs, roof gardens and a glass pool on columns', () => {
    const roof = g.bounds(isMat(M.SkyPark))!; // the ring roof is white painted metal (WOHA renders)
    expect(roof.max[1] + g.origin[1]).toBeGreaterThan(30);
    expect(g.count(isMat(M.SkyPark))).toBeGreaterThan(8000);
    expect(g.count(isMat(M.Glass))).toBeGreaterThan(3000);
    expect(g.count(isMat(M.Foliage))).toBeGreaterThan(2000);
    // the pool: a block of glass well above the water, with columns under it
    const pool = voxels(g, isMat(M.Glass)).filter(([x, y, z]) => y + g.origin[1] >= 11 && y + g.origin[1] <= 13 && x + g.origin[0] > 60 && z + g.origin[2] > 90);
    expect(pool.length).toBeGreaterThan(300);
    expect(cell(g, 67.5, 5.5, 97.5)).toBe(M.Concrete);
  });

  it('is one connected structure: nothing floats free once its footing is anchored (0.5 m)', () => {
    const fine = new SparseGrid(0.5, NS_MIN, [(NS_MAX[0] - NS_MIN[0]) * 2, (NS_MAX[1] - NS_MIN[1]) * 2, (NS_MAX[2] - NS_MIN[2]) * 2]);
    nsSquare.build(new VoxelWriter(fine, [0, 0, 0], 0));
    const b = fine.bounds()!;
    // the activation footing: the lowest voxel of each column that starts at or below land + 1 becomes Anchor
    for (let z = b.min[2]; z <= b.max[2]; z++)
      for (let x = b.min[0]; x <= b.max[0]; x++)
        for (let y = b.min[1]; y <= b.max[1]; y++) {
          if (!fine.get(x, y, z)) continue;
          if (fine.origin[1] + y * 0.5 <= LEVELS.land + 1) fine.set(x, y, z, M.Anchor);
          break;
        }
    expect(findFailures(fine, b)).toEqual([]);
  });
});

// ---- construction sites -----------------------------------------------------------------------

describe('construction', () => {
  it('Skywaters: part-built concrete core near 150 m (a guess) with a tower crane above it', () => {
    const g = build(skywaters, [-90, -6, -70], [90, 205, 90], 0);
    expect(topY(g, isMat(M.Concrete))).toBeGreaterThanOrEqual(148);
    expect(topY(g, isMat(M.Concrete))).toBeLessThanOrEqual(152);
    const crane = components3(g, isMat(M.Steel, M.Frame)).filter((c) => maxY(c, g) > 160);
    expect(crane.length).toBeGreaterThanOrEqual(1);
    expect(topY(g, isMat(M.Steel, M.Frame))).toBeGreaterThan(topY(g, isMat(M.Concrete)) + 10);
    // the OSM model has the finished 305 m tower; the landmark replaces it with the part-built one
    const ids = skywaters.placement.replacesOsm;
    expect(ids).toContain('way/1455780800');
    expect(Number(osm.get('way/1455780800')!.tags!.height)).toBe(305);
    const c = centroid(rel(skywaters, 'way/1455780796'));
    expect(Math.hypot(c[0], c[1])).toBeLessThan(5);
  });
});

describe('east backdrop: cost', () => {
  it('builds every landmark at 1 m in well under 5 s in total', () => {
    const t0 = performance.now();
    build(flyer, [-90, -6, -90], [90, 175, 90]);
    build(supertrees, [-150, -6, -90], [110, 60, 120]);
    build(flowerDome, [-100, -6, -60], [100, 45, 60]);
    build(cloudForest, [-70, -6, -55], [70, 62, 55]);
    build(barrage, [-180, -8, -20], [180, 20, 20]);
    build(barragePumpHouse, [-150, -6, -140], [110, 30, 110]);
    build(nsSquare, NS_MIN, NS_MAX);
    build(skywaters, [-90, -6, -70], [90, 205, 90]);
    expect(performance.now() - t0).toBeLessThan(5000);
  });
});
