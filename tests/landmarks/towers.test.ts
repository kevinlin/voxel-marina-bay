import { readFileSync } from 'node:fs';
import { parseSync } from 'rolldown/utils';
import { describe, expect, it } from 'vitest';
import { GRID, LEVELS } from '../../src/config';
import { project } from '../../src/geo/project';
import * as collyerQuay from '../../src/landmarks/towers/collyer-quay';
import { nearestEdge, outlineEdges, towerSurfaces } from '../../src/landmarks/towers/geometry';
import { HERO_LANDMARKS } from '../../src/landmarks/towers/index';
import { tower } from '../../src/landmarks/towers/kit';
import * as marinaCentre from '../../src/landmarks/towers/marina-centre';
import * as marinaSouth from '../../src/landmarks/towers/marina-south';
import * as rafflesCity from '../../src/landmarks/towers/raffles-city';
import * as rafflesPlace from '../../src/landmarks/towers/raffles-place';
import { findFailures } from '../../src/sim/collapse';
import type { Footprint, Landmark, Vec2, Vec3 } from '../../src/types';
import { CHUNK, SparseGrid } from '../../src/voxel/grid';
import { M, MATERIALS } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';
import { activateItems, RemovedMask } from '../../src/world/activate';
import { pointInPolygon, rectOf } from '../../src/world/ground';
import { extrudable } from '../../src/world/registry';

const groups = [
  { file: 'marina-south', allowance: 40, ...marinaSouth },
  { file: 'collyer-quay', allowance: 30, ...collyerQuay },
  { file: 'raffles-place', allowance: 30, ...rafflesPlace },
  { file: 'marina-centre', allowance: 30, ...marinaCentre },
  { file: 'raffles-city', allowance: 20, ...rafflesCity },
];
const configs = new Map(groups.flatMap(({ TOWERS }) => TOWERS).map((c) => [c.id, c]));
const footprints = JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[];
const extruded = extrudable(footprints);
const allowedRuntime = new Set(['./geometry', '../../config', '../../geo/project']);

function empty(voxel: number): SparseGrid {
  return new SparseGrid(voxel, GRID.min, GRID.max.map((v, i) => (v - GRID.min[i]) / voxel) as Vec3);
}

function build(l: Landmark, grid = empty(1)): SparseGrid {
  const [x, z] = project(l.placement.lat, l.placement.lon);
  l.build(new VoxelWriter(grid, [x, 0, z], l.placement.rotY));
  return grid;
}

function* solids(grid: SparseGrid): Iterable<[Vec3, number]> {
  for (const key of grid.chunkKeys()) {
    const [cx, cy, cz] = grid.unkey(key);
    const data = grid.getChunk(cx, cy, cz)!;
    for (let i = 0; i < data.length; i++) {
      if (data[i]) yield [[cx * CHUNK + (i & 31), cy * CHUNK + ((i >> 5) & 31), cz * CHUNK + (i >> 10)], data[i]];
    }
  }
}

describe('hero towers', () => {
  it('activation keeps the geometry', { timeout: 120_000 }, () => {
    for (const l of HERO_LANDMARKS) {
      const backdrop = build(l);
      const raw = build(l, empty(0.5));
      const active = empty(0.5);
      activateItems(active, [{ id: `landmark:${l.id}`, kind: 'landmark', landmark: l.id }], new RemovedMask());
      expect(active.count(), l.id).toBe(raw.count());
      const a = active.bounds()!;
      const b = backdrop.bounds()!;
      expect(a, l.id).not.toBeNull();
      expect(b, l.id).not.toBeNull();
      expect(findFailures(active, a), l.id).toEqual([]);
      for (const end of ['min', 'max'] as const) {
        const actual = active.toMetres(a[end]);
        const expected = backdrop.toMetres(b[end]);
        const edgeCorrection = end === 'max' ? 0.5 : 0;
        for (let i = 0; i < 3; i++) {
          expect(Math.abs(actual[i] - expected[i] - edgeCorrection), `${l.id} ${end} axis ${i}`).toBeLessThanOrEqual(1.5);
        }
      }
      expect(Math.abs(active.count() / 8 / backdrop.count() - 1), l.id).toBeLessThanOrEqual(0.1);
    }
  });

  it('inside the OSM union', { timeout: 120_000 }, () => {
    for (const l of HERO_LANDMARKS) {
      const config = configs.get(l.id)!;
      const owned = footprints.filter((f) => l.placement.replacesOsm.includes(f.osm));
      expect(owned.length, l.id).toBeGreaterThan(0);
      const edges = owned.map(outlineEdges);
      const overhangs = config.custom?.filter((p) => p.overhang) ?? [];
      for (const size of [1, 0.5]) {
        const grid = build(l, empty(size));
        const exempt = overhangs.length
          ? build(tower({ ...config, sections: [], logos: [], custom: overhangs }), empty(size))
          : undefined;
        const [ox, , oz] = grid.origin;
        const columns = new Map<number, boolean>();
        for (const [p] of solids(grid)) {
          const [ix, , iz] = p;
          const k = ix + grid.dims[0] * iz;
          let inside = columns.get(k);
          if (inside === undefined) {
            const x = ox + (ix + 0.5) * size, z = oz + (iz + 0.5) * size;
            inside = owned.some((f, i) => pointInPolygon(f, x, z) || nearestEdge(edges[i], x, z).distance2 <= 1);
            columns.set(k, inside);
          }
          if (!inside && !exempt?.get(...p)) throw new Error(`${l.id} has a voxel outside its OSM union at ${grid.toMetres(p)}`);
        }
      }
    }
  });

  it('replacesOsm not extruded', () => {
    const ids = new Set(extruded.map((f) => f.osm));
    for (const l of HERO_LANDMARKS) {
      for (const id of l.placement.replacesOsm) expect(ids.has(id), l.id + ' ' + id).toBe(false);
    }
  });

  it('no extruded footprint overlaps a hero', () => {
    const candidates = extruded.map((f) => ({ f, rect: rectOf(f.outer) }));
    for (const l of HERO_LANDMARKS) {
      const owned = footprints.filter((f) => l.placement.replacesOsm.includes(f.osm));
      if (!owned.length) continue;
      const rect = rectOf(owned.flatMap((p) => p.outer));
      // Rasterise the owned polygons into 1 m cells (cell centres), so overlapping duplicate parts need no polygon union.
      const x0 = Math.floor(rect.x0) - 1, z0 = Math.floor(rect.z0) - 1;
      const w = Math.ceil(rect.x1) + 1 - x0, h = Math.ceil(rect.z1) + 1 - z0;
      const marked = new Uint8Array(w * h);
      for (let iz = 0; iz < h; iz++) {
        for (let ix = 0; ix < w; ix++) {
          if (owned.some((f) => pointInPolygon(f, x0 + ix + 0.5, z0 + iz + 0.5))) marked[iz * w + ix] = 1;
        }
      }
      for (const { f, rect: other } of candidates) {
        if (rect.x0 >= other.x1 || rect.x1 <= other.x0 || rect.z0 >= other.z1 || rect.z1 <= other.z0) continue;
        let shared = 0;
        for (let iz = Math.max(0, Math.floor(other.z0) - z0); iz < Math.min(h, Math.ceil(other.z1) - z0); iz++) {
          for (let ix = Math.max(0, Math.floor(other.x0) - x0); ix < Math.min(w, Math.ceil(other.x1) - x0); ix++) {
            if (marked[iz * w + ix] && pointInPolygon(f, x0 + ix + 0.5, z0 + iz + 0.5)) shared++;
          }
        }
        expect(shared, `${l.id} and ${f.osm} share ${shared} m²`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('heroes do not overlap', { timeout: 120_000 }, () => {
    const ids = new Map<string, string>();
    const occupied = empty(1);
    for (const l of HERO_LANDMARKS) {
      for (const id of new Set(l.placement.replacesOsm)) {
        expect(ids.get(id), `${id} belongs to both ${ids.get(id)} and ${l.id}`).toBeUndefined();
        ids.set(id, l.id);
      }
      for (const [p, m] of solids(build(l))) {
        if (occupied.get(...p)) throw new Error(`${l.id} overlaps a previous hero at ${occupied.toMetres(p)}`);
        occupied.set(...p, m);
      }
    }
  });

  it('logo on its face', { timeout: 120_000 }, () => {
    for (const l of HERO_LANDMARKS) {
      const logos = configs.get(l.id)!.logos ?? [];
      if (!logos.length) continue;
      for (const size of [1, 0.5]) {
        const grid = build(l, empty(size));
        const counts = logos.map(() => ({ n: 0, sumY: 0 }));
        const rows = new Map<number, number>();
        for (let i = 0; i < logos.length; i++) {
          const prefix = `logo:${l.id}:${i}@`;
          MATERIALS.forEach((m, id) => { if (m.name.startsWith(prefix)) rows.set(id, i); });
        }
        for (const [p, m] of solids(grid)) {
          const i = rows.get(m);
          if (i === undefined) continue;
          const a = logos[i].facing * Math.PI / 180;
          const [nx, nz]: Vec2 = [Math.sin(a), -Math.cos(a)];
          const [x, y, z] = p;
          const cutoff = Math.cos(75 * Math.PI / 180);
          const pointsOut = (nx > cutoff && grid.get(x + 1, y, z) === M.Air)
            || (-nx > cutoff && grid.get(x - 1, y, z) === M.Air)
            || (nz > cutoff && grid.get(x, y, z + 1) === M.Air)
            || (-nz > cutoff && grid.get(x, y, z - 1) === M.Air);
          if (!pointsOut) throw new Error(`${l.id} logo ${i} faces the wrong way at ${grid.toMetres(p)}`);
          counts[i].n++;
          counts[i].sumY += grid.toMetres(p)[1] + size / 2;
        }
        counts.forEach(({ n, sumY }, i) => {
          expect(n, `${l.id} logo ${i}`).toBeGreaterThan(0);
          expect(Math.abs(sumY / n - (LEVELS.land + logos[i].centre)), `${l.id} logo ${i}`).toBeLessThanOrEqual(2);
        });
      }
    }
  });

  it('group files stay pure', () => {
    for (const { file } of groups) {
      const path = `src/landmarks/towers/${file}.ts`;
      const source = readFileSync(path, 'utf8');
      const { errors, module } = parseSync(path, source);
      expect(errors, path).toEqual([]);
      expect(module.dynamicImports, path).toEqual([]);
      expect(source, path).not.toMatch(/\brequire\s*\(/);
      const imports = module.staticImports
        .filter((entry) => !entry.entries.length || entry.entries.some((e) => !e.isType))
        .map((entry) => entry.moduleRequest.value);
      const reexports = module.staticExports.flatMap(({ entries }) =>
        entries.flatMap((e) => !e.isType && e.moduleRequest ? [e.moduleRequest.value] : []));
      for (const specifier of [...imports, ...reexports]) {
        const stem = specifier.replace(/\.ts$/, '');
        expect(allowedRuntime.has(stem) || stem === `./${file}.outlines`, path + ': ' + specifier).toBe(true);
      }
    }
  });

  it('allowance', () => {
    for (const { file, allowance, FAMILIES, TOWERS } of groups) {
      expect(towerSurfaces(FAMILIES, TOWERS).length, file).toBeLessThanOrEqual(allowance);
    }
  });
});
