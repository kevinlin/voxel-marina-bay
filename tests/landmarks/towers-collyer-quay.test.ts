import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GRID, LEVELS } from '../../src/config';
import { raycastGrid } from '../../src/game/raycast';
import { project } from '../../src/geo/project';
import { TOWERS } from '../../src/landmarks/towers/collyer-quay';
import { HERO_LANDMARKS } from '../../src/landmarks/towers/index';
import type { Footprint, Polygon, Vec2, Vec3 } from '../../src/types';
import { CHUNK, SparseGrid } from '../../src/voxel/grid';
import { VoxelWriter } from '../../src/voxel/writer';
import { pointInPolygon } from '../../src/world/ground';

const ids = [
  'oue-bayfront', 'oue-tower', 'ocean-financial-centre', 'fullerton-bay-hotel',
  'clifford-pier', 'customs-house', '16-collyer-quay', 'maybank-tower',
] as const;
const footprints = JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[];
const footprint = (osm: string) => footprints.find((f) => f.osm === osm)!;
const config = (id: string) => TOWERS.find((c) => c.id === id)!;

function emptyGrid(size: number): SparseGrid {
  return new SparseGrid(size, GRID.min, GRID.max.map((v, i) => (v - GRID.min[i]) / size) as Vec3);
}

const cache = new Map<string, SparseGrid>();
function build(id: string, size: number): SparseGrid {
  const key = `${id}@${size}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const landmark = HERO_LANDMARKS.find((l) => l.id === id);
  expect(landmark, id).toBeDefined();
  const { lat, lon, rotY } = landmark!.placement;
  const [x, z] = project(lat, lon);
  const grid = emptyGrid(size);
  landmark!.build(new VoxelWriter(grid, [x, 0, z], rotY));
  cache.set(key, grid);
  return grid;
}

function* solids(grid: SparseGrid): Iterable<Vec3> {
  for (const key of grid.chunkKeys()) {
    const [cx, cy, cz] = grid.unkey(key);
    const data = grid.getChunk(cx, cy, cz)!;
    for (let i = 0; i < data.length; i++) {
      if (data[i]) yield [cx * CHUNK + (i & 31), cy * CHUNK + ((i >> 5) & 31), cz * CHUNK + (i >> 10)];
    }
  }
}

/** Top of the highest layer holding at least `minCells` solid cells, in metres above land. Thin masts stay below the threshold. */
function top(grid: SparseGrid, minCells = 1): number {
  const layers = new Map<number, number>();
  for (const [, y] of solids(grid)) layers.set(y, (layers.get(y) ?? 0) + 1);
  const wide = [...layers].filter(([, n]) => n >= minCells).map(([y]) => y);
  return grid.toMetres([0, Math.max(...wide), 0])[1] + grid.voxelSize - LEVELS.land;
}

const solidAt = (grid: SparseGrid, x: number, h: number, z: number) =>
  grid.get(...grid.toVoxel([x, LEVELS.land + h, z])) !== 0;

/** Solid cells over cells whose centres lie inside `outline`, for the layers whose centres lie in [h0, h1) above land. */
function solidFraction(grid: SparseGrid, outline: Polygon, h0: number, h1: number): number {
  const s = grid.voxelSize;
  const xs = outline.outer.map((p) => p[0]), zs = outline.outer.map((p) => p[1]);
  let solid = 0, total = 0;
  for (let y = h0 + s / 2; y < h1; y += s) {
    for (let x = Math.floor(Math.min(...xs)) + s / 2; x < Math.max(...xs); x += s) {
      for (let z = Math.floor(Math.min(...zs)) + s / 2; z < Math.max(...zs); z += s) {
        if (!pointInPolygon(outline, x, z)) continue;
        total++;
        if (solidAt(grid, x, y, z)) solid++;
      }
    }
  }
  return solid / total;
}

function world(c: { origin: { lat: number; lon: number } }, p: Polygon): Polygon {
  const [ox, oz] = project(c.origin.lat, c.origin.lon);
  const shift = (ring: Vec2[]): Vec2[] => ring.map(([x, z]) => [x + ox, z + oz]);
  return { outer: shift(p.outer), holes: p.holes.map(shift) };
}

function roofY(grid: SparseGrid, [x, z]: Vec2): number {
  const hit = raycastGrid(grid, [x, 400, z], [0, -1, 0], 400);
  expect(hit, `downward ray at ${x}, ${z}`).not.toBeNull();
  return hit!.point[1] - LEVELS.land;
}

/** Distance of the farthest solid cell centre in layer `h` from its centroid, in metres. */
function layerRadius(grid: SparseGrid, h: number, near: Vec2, within: number): number {
  const y = grid.toVoxel([0, LEVELS.land + h, 0])[1];
  const cells: Vec2[] = [];
  for (const [x, cy, z] of solids(grid)) {
    if (cy !== y) continue;
    const [wx, , wz] = grid.toMetres([x, 0, z]);
    if (Math.hypot(wx - near[0], wz - near[1]) <= within) cells.push([wx, wz]);
  }
  const cx = cells.reduce((s, c) => s + c[0], 0) / cells.length, cz = cells.reduce((s, c) => s + c[1], 0) / cells.length;
  return Math.max(...cells.map(([x, z]) => Math.hypot(x - cx, z - cz)));
}

describe('Collyer Quay hero towers', () => {
  it('every tower in the task is registered in HERO_LANDMARKS', () => {
    expect(HERO_LANDMARKS.map((l) => l.id)).toEqual(expect.arrayContaining([...ids]));
    expect(TOWERS.map((c) => c.id).sort()).toEqual([...ids].sort());
  });

  it.each([['ocean-financial-centre', 245, 1], ['customs-house', 23, 1], ['16-collyer-quay', 166, 20], ['maybank-tower', 175, 1]] as const)(
    '%s reaches %d m above land, masts excluded', (id, height, minCells) => {
      const grid = build(id, 1);
      expect(Math.abs(top(grid, minCells) - height)).toBeLessThanOrEqual(2);
    },
  );

  it('OUE Bayfront is open on its top loggia storey and on its columns', { timeout: 120_000 }, () => {
    const c = config('oue-bayfront');
    const grid = build(c.id, 0.5);
    const outline = world(c, c.sections[0].outline);
    const roof = top(grid);
    expect(solidFraction(grid, outline, roof - 4, roof)).toBeLessThan(0.6);
    expect(solidFraction(grid, outline, 1, 3)).toBeLessThan(0.3);
    // The columns are what carry it: the block still stands over them.
    expect(solidFraction(grid, outline, 1, 3)).toBeGreaterThan(0);
  });

  it('OUE Tower drum is wider than its shaft', () => {
    const c = config('oue-tower');
    const [x, z] = project(c.origin.lat, c.origin.lon);
    const grid = build(c.id, 0.5);
    const shaft = layerRadius(grid, 10, [x, z], 30);
    const drum = layerRadius(grid, 25, [x, z], 30);
    expect(drum).toBeGreaterThan(1.3 * shaft);
  });

  it('OFC curved face shrinks with each 5 m over the top 20 m', () => {
    for (const size of [1, 0.5]) {
      const grid = build('ocean-financial-centre', size);
      // Outline area of the horizontal slice at the middle of each 5 m band: each row's span from its first to its last
      // solid cell, so the 4 m slab courses and the hollow shell read the same.
      const columns = (h0: number, h1: number) => {
        const y = grid.toVoxel([0, LEVELS.land + (h0 + h1) / 2, 0])[1];
        const rows = new Map<number, [number, number]>();
        for (const [x, cy, z] of solids(grid)) {
          if (cy !== y) continue;
          const span = rows.get(z);
          if (!span) rows.set(z, [x, x]);
          else { span[0] = Math.min(span[0], x); span[1] = Math.max(span[1], x); }
        }
        let cells = 0;
        for (const [a, b] of rows.values()) cells += b - a + 1;
        return cells * size * size;
      };
      const areas = [225, 230, 235, 240].map((h) => columns(h, h + 5));
      for (let i = 1; i < areas.length; i++) expect(areas[i], `${size} m band ${i}: ${areas}`).toBeLessThan(areas[i - 1]);
    }
  });

  it('Clifford Pier ridge is at least 3 m above the eaves', () => {
    const hall = footprint('way/407926383').outer;
    const xs = hall.map((p) => p[0]), zs = hall.map((p) => p[1]);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2, z = (Math.min(...zs) + Math.max(...zs)) / 2;
    const eave = Math.min(...zs) + 1.5;
    for (const size of [1, 0.5]) {
      const grid = build('clifford-pier', size);
      expect(roofY(grid, [x, z]) - roofY(grid, [x, eave]), `${size} m`).toBeGreaterThanOrEqual(3);
    }
  });

  it('16 Collyer Quay has a half-cylinder prow and a mast at least 10 m above the roof', () => {
    // Kåsa circle fit of the prow tower's arc vertices.
    const ring = footprint('way/172915353').outer.slice(0, 9);
    const n = ring.length;
    const mx = ring.reduce((s, p) => s + p[0], 0) / n, mz = ring.reduce((s, p) => s + p[1], 0) / n;
    let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
    for (const [x, z] of ring) {
      const u = x - mx, v = z - mz;
      suu += u * u; svv += v * v; suv += u * v; suuu += u ** 3; svvv += v ** 3; suvv += u * v * v; svuu += v * u * u;
    }
    const det = suu * svv - suv * suv;
    const uc = ((suuu + suvv) * svv - (svvv + svuu) * suv) / (2 * det);
    const vc = ((svvv + svuu) * suu - (suuu + suvv) * suv) / (2 * det);
    const centre: Vec2 = [mx + uc, mz + vc];
    const radius = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n);
    expect(radius).toBeGreaterThan(8);

    for (const size of [1, 0.5]) {
      const grid = build('16-collyer-quay', size);
      // Over the arc nearest the bay (south to east), a solid cell lies on the circle in every 15 degree bin.
      for (let a = 0; a < 180; a += 15) {
        const bearing = (a + 7.5) * Math.PI / 180;
        const dx = Math.sin(bearing + Math.PI / 2), dz = -Math.cos(bearing + Math.PI / 2);
        let hit = false;
        for (let r = radius - 1.5; r <= radius + 0.5 && !hit; r += size / 2) {
          hit = solidAt(grid, centre[0] + dx * r, 80, centre[1] + dz * r);
        }
        expect(hit, `${size} m, bin ${a}`).toBe(true);
        // and nothing sticks out past the cylinder
        expect(solidAt(grid, centre[0] + dx * (radius + 2.5), 80, centre[1] + dz * (radius + 2.5)), `${size} m outside bin ${a}`).toBe(false);
      }
    }

    const grid = build('16-collyer-quay', 1);
    expect(top(grid, 1) - top(grid, 20)).toBeGreaterThanOrEqual(10);
  });

  it('Maybank Tower has empty bounding-box corners at mid-height', () => {
    for (const size of [1, 0.5]) {
      const grid = build('maybank-tower', size);
      const y = grid.toVoxel([0, LEVELS.land + 87, 0])[1];
      const cells = [...solids(grid)].filter(([, cy]) => cy === y);
      expect(cells.length).toBeGreaterThan(0);
      const xs = cells.map((c) => c[0]), zs = cells.map((c) => c[2]);
      const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
      const reach = Math.round(2 / size);
      for (const [cx, cz] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) {
        const near = cells.filter(([x, , z]) => Math.abs(x - cx) < reach && Math.abs(z - cz) < reach);
        expect(near, `${size} m corner ${cx},${cz}`).toEqual([]);
      }
    }
  });

  it('logos use the T5 layers, aspects and widths', () => {
    const expected: Record<string, [string, number, number]> = {
      'oue-bayfront': ['logo-oue', 2.221, 12],
      'ocean-financial-centre': ['logo-keppel', 2.988, 9],
      '16-collyer-quay': ['logo-revolut', 4.541, 20],
      'maybank-tower': ['logo-maybank', 4.239, 22],
    };
    for (const [id, [layer, aspect, width]] of Object.entries(expected)) {
      const logos = config(id).logos ?? [];
      const main = logos.find((l) => l.layer === layer);
      expect(main, id).toBeDefined();
      expect(main!.aspect, id).toBeCloseTo(aspect, 3);
      expect(Math.abs(main!.width - width), id).toBeLessThanOrEqual(1.5);
      for (const logo of logos) expect(logo.layer, id).toBe(layer);
    }
    expect(TOWERS.filter((c) => c.logos?.length).map((c) => c.id).sort()).toEqual(Object.keys(expected).sort());
  });
});
