import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { GRID, LEVELS, ZONE } from '../../src/config';
import { project } from '../../src/geo/project';
import { HERO_LANDMARKS } from '../../src/landmarks/towers/index';
import type { TowerConfig } from '../../src/landmarks/towers/types';
import { findFailures } from '../../src/sim/collapse';
import type { Footprint, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { meshGrid } from '../../src/voxel/mesher';
import { VoxelWriter } from '../../src/voxel/writer';
import { activateItems, RemovedMask } from '../../src/world/activate';
import { buildItem } from '../../src/world/backdrop';
import { pointInPolygon, rectOf } from '../../src/world/ground';
import { backdropFootprints, centroidOf, facadeMaterial, roofMaterial } from '../../src/world/registry';
import { buildZone } from '../../src/world/zone';
import { backdropColumns } from './backdrop-columns';

const footprints = JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[];

vi.mock('../../src/landmarks/towers/marina-centre', async () => {
  const { readFileSync } = await import('node:fs');
  const { unproject } = await import('../../src/geo/project');
  const { toLocal } = await import('../../src/landmarks/towers/geometry');
  const [lat, lon] = unproject(100, 200);
  // The actual Parkroyal hero is authored in a separate job. Use the hotel's recorded outline here.
  const all = JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[];
  const hotel = all.find((f) => f.osm === 'way/742205653')!;
  const [hotelLat, hotelLon] = unproject(-430, -890);
  const hotelOrigin = { lat: hotelLat, lon: hotelLon };
  const towers: TowerConfig[] = [
    {
      id: 'fixture-hero-cut', osm: ['way/fixture-hero'], origin: { lat, lon }, crown: { kind: 'flat' },
      sections: [
        {
          outline: { outer: [[0, 0], [8, 0], [8, 8], [0, 8]], holes: [[[2, 2], [6, 2], [6, 6], [2, 6]]] },
          base: 0, top: 8, facade: 'Stone', solid: true,
        },
        {
          outline: { outer: [[8, 3], [12, 3], [12, 6], [8, 6]], holes: [] },
          base: 0, top: 6, facade: 'Stone', solid: true,
        },
      ],
    },
    {
      id: 'fixture-parkroyal', osm: [hotel.osm], origin: hotelOrigin, crown: { kind: 'flat' },
      sections: [{ outline: toLocal(hotel, hotelOrigin), base: 0, top: 24, facade: 'Stone' }],
    },
  ];
  return { FAMILIES: [], TOWERS: towers };
});

function emptyGrid(voxel: number, bounds: typeof GRID): SparseGrid {
  return new SparseGrid(voxel, bounds.min, bounds.max.map((n, i) => (n - bounds.min[i]) / voxel) as Vec3);
}

function activate(grid: SparseGrid, f: Footprint): void {
  activateItems(grid, [{ id: `osm:${f.osm}`, kind: 'building', footprints: [f] }], new RemovedMask());
}

it('an OSM footprint under a hero leaves the hero\'s cells empty', () => {
  const f: Footprint = {
    osm: 'way/fixture-building', outer: [[96, 196], [116, 196], [116, 212], [96, 212]],
    holes: [], height: 12, minHeight: 0, kind: 'building', seed: 1,
  };
  const hero = HERO_LANDMARKS.find((l) => l.id === 'fixture-hero-cut')!;
  const [hx, hz] = project(hero.placement.lat, hero.placement.lon);
  const area: typeof ZONE = { voxel: 0.5, min: [96, 0, 196], max: [116, 16, 212] };
  const zone = buildZone([f], area, area);
  const active = emptyGrid(0.5, area);
  activate(active, f);
  const backdrop = new Set(Array.from(backdropColumns(buildItem({ kind: 'building', f })), ([x, z]) => `${x},${z}`));

  for (const size of [1, 0.5]) {
    const reference = emptyGrid(size, area);
    hero.build(new VoxelWriter(reference, [hx, 0, hz], hero.placement.rotY));
    const slab = LEVELS.land / size;
    expect(reference.count()).toBeGreaterThan(0);
    for (let z = 0; z < reference.dims[2]; z++) {
      for (let x = 0; x < reference.dims[0]; x++) {
        const [wx, , wz] = reference.toMetres([x, 0, z]);
        const cut = reference.get(x, slab, z) !== M.Air;
        const label = `${wx},${wz} at ${size} m`;
        if (size === 1) {
          expect(backdrop.has(`${wx},${wz}`), label).toBe(!cut);
        } else {
          for (const grid of [zone, active]) {
            expect(grid.get(x, slab - 1, z), label).toBe(cut ? M.Air : M.Anchor);
            if (cut) {
              for (let y = slab; y < grid.dims[1]; y++) expect(grid.get(x, y, z), label).toBe(M.Air);
            } else {
              expect(grid.get(x, slab, z), label).toBeGreaterThan(M.Air);
            }
          }
        }
      }
    }
  }
});

it('footprints away from heroes are unchanged', () => {
  const ids = ['way/44414591', 'way/172915373', 'way/75435748']; // way/335167786 became part of the uob-plaza heroes (H3)
  const samples = backdropFootprints(footprints).filter((f) => ids.includes(f.osm));
  expect(samples).toHaveLength(ids.length);
  for (const f of samples) {
    const { x0, x1, z0, z1 } = rectOf(f.outer);
    const bottom = Math.round(LEVELS.land + f.minHeight);
    const top = Math.max(bottom + 1, Math.round(LEVELS.land + f.height));
    const grid = emptyGrid(1, {
      min: [Math.floor(x0) - 1, bottom, Math.floor(z0) - 1], max: [Math.ceil(x1) + 2, top, Math.ceil(z1) + 2],
    });
    const wall = facadeMaterial(f);
    const roof = roofMaterial(f, wall);
    for (let z = 0; z < grid.dims[2]; z++) {
      for (let x = 0; x < grid.dims[0]; x++) {
        const [wx, , wz] = grid.toMetres([x, 0, z]);
        if (!pointInPolygon(f, wx + 0.5, wz + 0.5)) continue;
        for (let y = 0; y < grid.dims[1]; y++) grid.set(x, y, z, y > 0 && y === top - bottom - 1 ? roof : wall);
      }
    }
    expect(grid.count(), f.osm).toBeGreaterThan(0);
    expect(buildItem({ kind: 'building', f }), f.osm).toEqual(meshGrid(grid));
  }
});

it('activating a cut footprint releases no island', () => {
  const mall = backdropFootprints(footprints).find((f) => f.osm === 'way/742205655')!;
  const hotel = footprints.find((f) => f.osm === 'way/742205653')!;
  const [x, z] = centroidOf(hotel.outer);
  expect(pointInPolygon(mall, x, z)).toBe(true);
  expect(pointInPolygon(hotel, x, z)).toBe(true);
  const grid = emptyGrid(0.5, GRID);
  activate(grid, mall);
  expect(grid.get(...grid.toVoxel([x, LEVELS.land, z]))).toBe(M.Air);
  expect(grid.count()).toBeGreaterThan(0);
  expect(findFailures(grid, grid.bounds()!)).toEqual([]);
}, 120_000);
