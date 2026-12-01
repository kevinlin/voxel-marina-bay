import { describe, expect, it } from 'vitest';
import rawText from '../../data/osm/raw.json?raw';
import { BACKDROP, GRID, LEVELS } from '../../src/config';
import { project } from '../../src/geo/project';
import { esplanade } from '../../src/landmarks/esplanade';
import { fullerton } from '../../src/landmarks/fullerton';
import { FULLERTON_LETTERING } from '../../src/landmarks/fullerton-lettering';
import { lauPaSat } from '../../src/landmarks/lau-pa-sat';
import { merlion } from '../../src/landmarks/merlion';
import { benjaminSheares, bridges, esplanadeBridge, jubileeBridge } from '../../src/landmarks/bridges';
import type { Landmark, Vec2 } from '../../src/types';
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
const osm = new Map<string, OsmElement>();
for (const e of (JSON.parse(rawText) as { elements: OsmElement[] }).elements) osm.set(`${e.type}/${e.id}`, e);

function latLons(id: string): LatLon[] {
  const e = osm.get(id);
  if (!e) throw new Error(`${id} not in raw.json`);
  return e.geometry ?? (e.members ?? []).flatMap((m) => m.geometry ?? []);
}

/** OSM vertices of `ids` in the placement frame (metres from the placement point): the grid frame of `build`. */
function rel(lm: Landmark, id: string): Vec2[] {
  const o = project(lm.placement.lat, lm.placement.lon);
  return latLons(id).map((p) => {
    const [x, z] = project(p.lat, p.lon);
    return [x - o[0], z - o[1]];
  });
}

function wayLength(id: string): number {
  const pts = latLons(id).map((p) => project(p.lat, p.lon));
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return len;
}

// ---- grid helpers -----------------------------------------------------------------------------

const VS = BACKDROP.voxel;
const LAND = LEVELS.land;

/**
 * Builds `lm` into a 1 m grid covering +-half metres around the placement. The writer frame is the placement frame
 * rotated by `rotY` (default: the landmark's own), so with the default OSM vertices relative to the placement land
 * exactly where the voxels are.
 */
function build(lm: Landmark, half: [number, number], rotY = lm.placement.rotY): SparseGrid {
  const g = new SparseGrid(VS, [-half[0], LEVELS.bayFloor - 2, -half[1]], [2 * half[0], 80, 2 * half[1]]);
  lm.build(new VoxelWriter(g, [0, 0, 0], rotY));
  return g;
}

const yOf = (g: SparseGrid, iy: number) => g.origin[1] + iy * VS;
const topY = (g: SparseGrid) => yOf(g, g.bounds()!.max[1] + 1);
const bottomY = (g: SparseGrid) => yOf(g, g.bounds()!.min[1]);
const cell = (g: SparseGrid, x: number, y: number, z: number) =>
  g.get(Math.floor((x - g.origin[0]) / VS), Math.floor((y - g.origin[1]) / VS), Math.floor((z - g.origin[2]) / VS));

/** Occupied (ix, iz) cells of the layer containing height y. */
function layer(g: SparseGrid, y: number): Set<number> {
  const iy = Math.floor((y - g.origin[1]) / VS);
  const out = new Set<number>();
  const b = g.bounds();
  if (!b) return out;
  for (let z = b.min[2]; z <= b.max[2]; z++) for (let x = b.min[0]; x <= b.max[0]; x++) if (g.get(x, iy, z)) out.add(x + z * g.dims[0]);
  return out;
}

/** 8-connected blobs of at least `minCells` cells in the layer at height y. */
function blobs(g: SparseGrid, y: number, minCells = 30): number {
  const cells = layer(g, y);
  const w = g.dims[0];
  let n = 0;
  for (const start of cells) {
    if (!cells.has(start)) continue;
    let size = 0;
    const stack = [start];
    cells.delete(start);
    while (stack.length) {
      const c = stack.pop()!;
      size++;
      const cx = c % w, cz = (c - cx) / w;
      for (let dz = -1; dz <= 1; dz++)
        for (let dx = -1; dx <= 1; dx++) {
          const k = cx + dx + (cz + dz) * w;
          if (cells.delete(k)) stack.push(k);
        }
    }
    if (size >= minCells) n++;
  }
  return n;
}

/** Is any voxel (any height) within r metres of (x, z)? */
function columnNear(g: SparseGrid, x: number, z: number, r: number): boolean {
  const ix = Math.floor((x - g.origin[0]) / VS), iz = Math.floor((z - g.origin[2]) / VS);
  const n = Math.ceil(r / VS);
  for (let dz = -n; dz <= n; dz++)
    for (let dx = -n; dx <= n; dx++) {
      if (Math.hypot(dx, dz) * VS > r) continue;
      for (let iy = 0; iy < g.dims[1]; iy++) if (g.get(ix + dx, iy, iz + dz)) return true;
    }
  return false;
}

/** Number of separate runs of occupied cells along z at fixed x and height. */
function runsAlongZ(g: SparseGrid, x: number, y: number): number {
  let runs = 0, prev = false;
  for (let z = g.origin[2] + 0.5; z < g.origin[2] + g.dims[2]; z += VS) {
    const on = cell(g, x, y, z) !== 0;
    if (on && !prev) runs++;
    prev = on;
  }
  return runs;
}

function countMaterial(g: SparseGrid, m: number, pred: (x: number, y: number, z: number) => boolean = () => true): number {
  let n = 0;
  for (const k of g.chunkKeys()) {
    const [cx, cy, cz] = g.unkey(k);
    const data = g.getChunk(cx, cy, cz)!;
    for (let i = 0; i < data.length; i++) {
      if (data[i] !== m) continue;
      const x = g.origin[0] + (cx * 32 + (i & 31) + 0.5) * VS;
      const y = g.origin[1] + (cy * 32 + ((i >> 5) & 31) + 0.5) * VS;
      const z = g.origin[2] + (cz * 32 + (i >> 10) + 0.5) * VS;
      if (pred(x, y, z)) n++;
    }
  }
  return n;
}

/** Position (metres) of the highest voxel. */
function highest(g: SparseGrid): [number, number, number] {
  const b = g.bounds()!;
  for (let iy = b.max[1]; iy >= b.min[1]; iy--)
    for (let z = b.min[2]; z <= b.max[2]; z++)
      for (let x = b.min[0]; x <= b.max[0]; x++)
        if (g.get(x, iy, z)) return [g.origin[0] + (x + 0.5) * VS, g.origin[1] + (iy + 0.5) * VS, g.origin[2] + (z + 0.5) * VS];
  throw new Error('empty grid');
}

// ---- every landmark ---------------------------------------------------------------------------

const all: { name: string; lm: Landmark }[] = [
  { name: 'esplanade', lm: esplanade },
  { name: 'merlion', lm: merlion },
  { name: 'fullerton', lm: fullerton },
  { name: 'lau-pa-sat', lm: lauPaSat },
  { name: 'esplanade-bridge', lm: esplanadeBridge },
  { name: 'jubilee-bridge', lm: jubileeBridge },
  { name: 'benjamin-sheares-bridge', lm: benjaminSheares },
];

describe('west backdrop landmarks: placement', () => {
  it('bridges exports the three bridges', () => {
    expect(bridges.map((b) => b.id).sort()).toEqual([esplanadeBridge.id, jubileeBridge.id, benjaminSheares.id].sort());
  });

  it.each(all)('$name is a backdrop landmark with unique id', ({ lm }) => {
    expect(lm.layer).toBe('backdrop');
    expect(new Set(all.map((a) => a.lm.id)).size).toBe(all.length);
    expect(Number.isFinite(lm.placement.rotY)).toBe(true);
  });

  it.each(all)('$name replaces existing OSM elements, placed inside them', ({ lm }) => {
    expect(lm.placement.replacesOsm.length).toBeGreaterThan(0);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const id of lm.placement.replacesOsm) {
      expect(osm.has(id), `${id} exists in raw.json`).toBe(true);
      for (const [x, z] of rel(lm, id)) {
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        z0 = Math.min(z0, z); z1 = Math.max(z1, z);
      }
    }
    // placement is (0, 0) in its own frame: it must sit inside the bounding box of what it replaces
    expect(x0).toBeLessThanOrEqual(1);
    expect(x1).toBeGreaterThanOrEqual(-1);
    expect(z0).toBeLessThanOrEqual(1);
    expect(z1).toBeGreaterThanOrEqual(-1);
  });
});

// ---- Esplanade --------------------------------------------------------------------------------

describe('Esplanade', () => {
  const g = build(esplanade, [160, 160]);

  it('has two dome blobs above the foyer roof', () => {
    expect(blobs(g, LAND + 18)).toBe(2);
    expect(blobs(g, LAND + 28)).toBe(2);
  });

  it('crests at about the 35 m OSM height', () => {
    expect(topY(g) - LAND).toBeGreaterThan(30);
    expect(topY(g) - LAND).toBeLessThan(38);
  });

  it('is a glass shell with a lot of sunshade spikes on it', () => {
    expect(countMaterial(g, M.Glass)).toBeGreaterThan(2000);
    expect(countMaterial(g, M.EspFin, (_x, y) => y > LAND + 14)).toBeGreaterThan(600);
  });

  it('covers every vertex of the OSM outlines it replaces', () => {
    for (const id of esplanade.placement.replacesOsm)
      for (const [x, z] of rel(esplanade, id)) expect(columnNear(g, x, z, 3), `${id} @ ${x.toFixed(0)},${z.toFixed(0)}`).toBe(true);
  });
});

// ---- Merlion ----------------------------------------------------------------------------------

describe('Merlion', () => {
  // writer frame = local frame: +x is the way the statue faces, origin at the statue's centre
  const g = build(merlion, [30, 30], 0);

  it('statue is 8.6 m on a plinth of about 2 m', () => {
    const plinth = 2;
    expect(Math.abs(topY(g) - LAND - (8.6 + plinth))).toBeLessThanOrEqual(1.5);
  });

  it('is white and stands on a stone plinth', () => {
    expect(countMaterial(g, M.White, (_x, y) => y > LAND + 2)).toBeGreaterThan(150);
    expect(countMaterial(g, M.Stone)).toBeGreaterThan(20);
  });

  it('spouts water forward from the mouth down to the bay', () => {
    // a white arc in front of the statue, from mouth height (~8 m up) falling to the pavement
    const jetTop = (x: number) => {
      for (let y = LAND + 14; y >= LEVELS.water; y -= VS) if (cell(g, x, y + 0.5, 0) === M.White) return y + 0.5 - LAND;
      return -Infinity;
    };
    expect(jetTop(7.5)).toBeGreaterThan(4);
    expect(jetTop(7.5)).toBeLessThan(9);
    expect(jetTop(10.5)).toBeGreaterThan(0);
    expect(jetTop(10.5)).toBeLessThan(jetTop(7.5) - 1.5);
    expect(jetTop(14.5)).toBe(-Infinity);
  });

  it('has a lion head up top and a tail curling up behind', () => {
    const [hx, hy] = highest(g);
    expect(hy).toBeGreaterThan(LAND + 8);
    expect(Math.abs(hx)).toBeLessThan(3); // head over the body
    expect(countMaterial(g, M.White, (x, y) => x < -2.5 && y > LAND + 5)).toBeGreaterThan(8); // tail
  });

  it('has a small cub statue beside it', () => {
    const cub = countMaterial(g, M.White, (_x, y, z) => z > 5 && y > LAND + 1);
    expect(cub).toBeGreaterThan(10);
    expect(cub).toBeLessThan(150);
    let cubTop = 0;
    for (let y = LAND; y < LAND + 12; y += VS) if (countMaterial(g, M.White, (_x, yy, z) => z > 5 && yy > y && yy < y + 1) > 0) cubTop = y + 1;
    expect(cubTop - LAND).toBeLessThan(5);
  });

  it('keeps its pier under the statue', () => {
    expect(bottomY(g)).toBeLessThanOrEqual(LEVELS.bayFloor + 1);
  });
});

// ---- Fullerton --------------------------------------------------------------------------------

describe('Fullerton Hotel', () => {
  const g = build(fullerton, [90, 90], 0); // local frame: +x is the front, facing the bay

  it('is 37 m tall', () => {
    expect(Math.abs(topY(g) - LAND - 37)).toBeLessThanOrEqual(2);
  });

  it('footprint matches the OSM block (83 x 119 m) plus the portico', () => {
    const b = g.bounds()!;
    const wx = (b.max[0] - b.min[0] + 1) * VS, wz = (b.max[2] - b.min[2] + 1) * VS;
    expect(wz).toBeGreaterThan(116);
    expect(wz).toBeLessThan(122);
    expect(wx).toBeGreaterThan(83);
    expect(wx).toBeLessThan(93);
  });

  // Fullerton surfaces are render variants: the gameplay base (Stone, Frame) is what this test keeps meaning.
  const countBase = (base: number) => {
    let n = 0;
    for (const k of g.chunkKeys()) {
      const [cx, cy, cz] = g.unkey(k);
      for (const m of g.getChunk(cx, cy, cz)!) if (m && MATERIALS[m].base === base) n++;
    }
    return n;
  };

  it('is granite (base Stone) with dark window bands (base Frame)', () => {
    const stone = countBase(M.Stone), frame = countBase(M.Frame);
    expect(stone).toBeGreaterThan(frame);
    expect(frame).toBeGreaterThan(500);
  });

  it('walls are Fullerton granite', () => {
    const granite = materialId('FullertonGranite'), window = materialId('FullertonWindow');
    // the outer front wall and the side wall above the colonnade: only granite and window bands
    let granites = 0, windows = 0;
    for (let y = LAND + 14.5; y < LAND + 34; y += VS) {
      for (const [x, z] of [[40, 0], [40, 31], [0, 58], [-41, -20]]) {
        const m = cell(g, x + 0.5, y, z + 0.5);
        expect([granite, window]).toContain(m);
        if (m === granite) granites++; else windows++;
      }
    }
    expect(granites).toBeGreaterThan(windows);
    expect(windows).toBeGreaterThan(0);
    expect(cell(g, 46.5, LAND + 11.5, 13)).toBe(granite); // portico entablature, outside the lettered span
    expect(cell(g, 40.5, LAND + 4.5, 0.5)).toBe(window); // the front recess below the colonnade entablature
    expect(countMaterial(g, M.White)).toBe(0);
  });

  it.each([1, 0.5])('lettering on the portico frieze at %s m', (voxel) => {
    const { lat, lon, rotY } = fullerton.placement;
    const [px, pz] = project(lat, lon);
    const grid = new SparseGrid(voxel, GRID.min, GRID.max.map((n, i) => (n - GRID.min[i]) / voxel) as [number, number, number]);
    fullerton.build(new VoxelWriter(grid, [px, 0, pz], rotY));
    const cos = Math.cos(rotY), sin = Math.sin(rotY);
    let n = 0, sumY = 0, minZ = Infinity, maxZ = -Infinity;
    for (const k of grid.chunkKeys()) {
      const [cx, cy, cz] = grid.unkey(k);
      const data = grid.getChunk(cx, cy, cz)!;
      for (let i = 0; i < data.length; i++) {
        if (!data[i] || !MATERIALS[data[i]].name.startsWith('fullerton-lettering@')) continue;
        const [x, y, z] = grid.toMetres([cx * 32 + (i & 31), cy * 32 + ((i >> 5) & 31), cz * 32 + (i >> 10)]);
        const dx = x + voxel / 2 - px, dz = z + voxel / 2 - pz;
        const lx = dx * cos - dz * sin, lz = dx * sin + dz * cos; // back to the local frame (+x faces the bay)
        expect(Math.abs(lx - (41.5 + 6.5))).toBeLessThanOrEqual(1.5); // the bay-facing face of the portico entablature
        expect(Math.abs(lz)).toBeLessThanOrEqual(14); // within the entablature
        n++;
        sumY += y + voxel / 2;
        minZ = Math.min(minZ, lz - voxel / 2);
        maxZ = Math.max(maxZ, lz + voxel / 2);
      }
    }
    expect(n).toBeGreaterThan(0);
    const [row] = FULLERTON_LETTERING;
    expect(row.logo!.wall).toBe('FullertonGranite');
    expect(row.rgb).toEqual(MATERIALS[materialId('FullertonGranite')].rgb);
    expect(row.base).toBe('Stone');
    expect(Math.abs(sumY / n - (LAND + 11.5))).toBeLessThanOrEqual(1); // frieze centre
    expect(Math.abs(maxZ - minZ - 20)).toBeLessThanOrEqual(2); // lettered span
  });

  it('has a two-storey colonnade of separate columns across the front', () => {
    expect(runsAlongZ(g, 43.5, LAND + 4.5)).toBeGreaterThanOrEqual(20);
    expect(cell(g, 43.5, LAND + 12, 0)).not.toBe(M.Air); // entablature above
  });

  it('has a portico with taller columns and a triangular pediment', () => {
    const portico = runsAlongZ(g, 46.5, LAND + 4.5);
    expect(portico).toBeGreaterThanOrEqual(5);
    expect(portico).toBeLessThanOrEqual(9);
    expect(cell(g, 46.5, LAND + 16.5, 0)).not.toBe(M.Air);
    expect(cell(g, 46.5, LAND + 16.5, 12)).toBe(M.Air);
    expect(cell(g, 46.5, LAND + 16.5, -12)).toBe(M.Air);
  });

  it('covers the OSM outline when placed with its rotation', () => {
    const placed = build(fullerton, [120, 120]);
    for (const [x, z] of rel(fullerton, 'way/46595395')) expect(columnNear(placed, x, z, 4)).toBe(true);
  });
});

// ---- Lau Pa Sat -------------------------------------------------------------------------------

describe('Lau Pa Sat', () => {
  const g = build(lauPaSat, [60, 60], 0);
  const eaves = LAND + 8.5;

  it('has an octagonal hall: roof footprint is 0.83 of its bounding square', () => {
    const cells = layer(g, eaves);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    const w = g.dims[0];
    for (const c of cells) {
      const x = c % w, z = (c - x) / w;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      z0 = Math.min(z0, z); z1 = Math.max(z1, z);
    }
    const box = (x1 - x0 + 1) * (z1 - z0 + 1);
    expect(box * VS * VS).toBeGreaterThan(64 * 64);
    expect(box * VS * VS).toBeLessThan(72 * 72);
    expect(Math.abs(cells.size / box - 0.83)).toBeLessThanOrEqual(0.05);
  });

  it('cuts the corners of the square', () => {
    expect(cell(g, -33, eaves, -33)).toBe(M.Air);
    expect(cell(g, 33, eaves, -33)).toBe(M.Air);
    expect(cell(g, -33, eaves, 0)).not.toBe(M.Air);
    expect(cell(g, 0, eaves, 33)).not.toBe(M.Air);
  });

  it('has an open colonnade of cast-iron columns under the eaves', () => {
    expect(countMaterial(g, M.Frame, (_x, y) => y < LAND + 7)).toBeGreaterThan(80);
    expect(cell(g, 0, LAND + 4, 0)).toBe(M.Air); // open hall, no solid core
  });

  it('has a glazed lantern above the main roof', () => {
    expect(countMaterial(g, M.Glass, (x, y, z) => y > LAND + 14 && Math.hypot(x, z) < 12)).toBeGreaterThan(20);
  });

  it('has a clock tower at a corner that is taller than the lantern', () => {
    const [x, y, z] = highest(g);
    expect(Math.abs(x)).toBeGreaterThan(24);
    expect(Math.abs(z)).toBeGreaterThan(24);
    expect(y).toBeGreaterThan(LAND + 24);
    expect(countMaterial(g, M.White, (xx, yy) => Math.abs(xx) > 24 && yy > LAND + 16)).toBeGreaterThan(8); // clock faces
  });

  it('covers every vertex of the OSM outline when placed with its rotation', () => {
    const placed = build(lauPaSat, [60, 60]);
    for (const [x, z] of rel(lauPaSat, 'way/45098520')) expect(columnNear(placed, x, z, 4)).toBe(true);
  });
});

// ---- Bridges ----------------------------------------------------------------------------------

const SHEARES_CHAIN = ['way/121906570', 'way/763521361', 'way/765912211', 'way/763521360', 'way/39961203', 'way/122067630', 'way/122067627', 'way/74722812'];
const JUBILEE_CHAIN = ['way/315739150', 'way/688879268', 'way/688879267'];
const ESPLANADE_CHAIN = ['way/1313321640', 'way/35037536', 'way/763010995'];
const chainLength = (ids: string[]) => ids.reduce((s, id) => s + wayLength(id), 0);

describe('Benjamin Sheares Bridge', () => {
  const g = build(benjaminSheares, [700, 760]);

  it('is 1.8 km long, following the OSM carriageway', () => {
    expect(chainLength(SHEARES_CHAIN)).toBeGreaterThan(1750);
    expect(chainLength(SHEARES_CHAIN)).toBeLessThan(1900);
    for (const id of SHEARES_CHAIN) expect(benjaminSheares.placement.replacesOsm).toContain(id);
    for (const id of SHEARES_CHAIN)
      for (const [x, z] of rel(benjaminSheares, id)) expect(columnNear(g, x, z, 3), `${id} @ ${x.toFixed(0)},${z.toFixed(0)}`).toBe(true);
  });

  it('peaks at 29 m', () => {
    expect(Math.abs(topY(g) - 29)).toBeLessThanOrEqual(3);
  });

  it('peaks over the raised (layer 2) navigation span', () => {
    const [px, , pz] = highest(g);
    const mid = rel(benjaminSheares, 'way/122067630');
    const c = mid[Math.floor(mid.length / 2)];
    expect(Math.hypot(px - c[0], pz - c[1])).toBeLessThan(120);
  });

  it('stands on piers down to the bay floor', () => {
    expect(bottomY(g)).toBeLessThanOrEqual(LEVELS.bayFloor + 1);
    expect(blobs(g, -3, 4)).toBeGreaterThan(20);
  });

  it('is a deck on piers, not a solid wall: clear below the deck between piers', () => {
    const mid = rel(benjaminSheares, 'way/122067630');
    const c = mid[Math.floor(mid.length / 2)];
    expect(columnNear(g, c[0], c[1], 3)).toBe(true);
    // under the peak span the deck is high and open
    let low = 0;
    for (let y = LAND; y < 15; y += VS) low += cell(g, c[0], y, c[1]) ? 1 : 0;
    expect(low).toBe(0);
  });
});

describe('Jubilee Bridge', () => {
  const g = build(jubileeBridge, [120, 160]);

  it('is 220 m long, following the OSM bridge ways', () => {
    expect(Math.abs(chainLength(JUBILEE_CHAIN) - 220)).toBeLessThan(10);
    for (const id of JUBILEE_CHAIN) {
      expect(jubileeBridge.placement.replacesOsm).toContain(id);
      for (const [x, z] of rel(jubileeBridge, id)) expect(columnNear(g, x, z, 2)).toBe(true);
    }
  });

  it('is a narrow footbridge raised above the water', () => {
    expect(topY(g)).toBeGreaterThan(4);
    expect(topY(g)).toBeLessThan(10);
  });

  it('has two river piers 95 m apart (its longest span)', () => {
    const cells = layer(g, -3);
    // two separate pier groups; centroid separation = longest span
    expect(blobs(g, -3, 4)).toBe(2);
    const w = g.dims[0];
    const pts = [...cells].map((c) => {
      const x = c % w;
      return [g.origin[0] + (x + 0.5) * VS, g.origin[2] + ((c - x) / w + 0.5) * VS] as Vec2;
    });
    let best = 0;
    for (const a of pts) for (const b of pts) best = Math.max(best, Math.hypot(a[0] - b[0], a[1] - b[1]));
    expect(Math.abs(best - 95)).toBeLessThanOrEqual(8);
  });
});

describe('Esplanade Bridge', () => {
  const g = build(esplanadeBridge, [100, 200]);

  it('follows the OSM Esplanade Drive bridge ways', () => {
    expect(Math.abs(chainLength(ESPLANADE_CHAIN) - 290)).toBeLessThan(15);
    for (const id of ESPLANADE_CHAIN) {
      expect(esplanadeBridge.placement.replacesOsm).toContain(id);
      for (const [x, z] of rel(esplanadeBridge, id)) expect(columnNear(g, x, z, 3)).toBe(true);
    }
  });

  it('is a road deck on piers above the river mouth', () => {
    expect(topY(g)).toBeGreaterThan(5);
    expect(topY(g)).toBeLessThan(12);
    expect(bottomY(g)).toBeLessThanOrEqual(LEVELS.bayFloor + 1);
    expect(blobs(g, -3, 4)).toBeGreaterThanOrEqual(3);
  });
});
