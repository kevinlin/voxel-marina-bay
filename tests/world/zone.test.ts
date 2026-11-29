import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { GRID, ZONE } from '../../src/config';
import { project } from '../../src/geo/project';
import { mbs } from '../../src/landmarks/mbs';
import { findFailures } from '../../src/sim/collapse';
import type { Footprint } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';
import { ALL_LANDMARKS, BACKDROP_LANDMARKS, ZONE_LANDMARKS, backdropFootprints, centroidOf, replacedOsm, zoneFootprints } from '../../src/world/registry';
import { planBackdrop } from '../../src/world/backdrop';
import { buildZone } from '../../src/world/zone';

const footprints = JSON.parse(readFileSync('public/data/buildings.json', 'utf8')) as Footprint[];

let grid: SparseGrid;
let buildMs = 0;

beforeAll(() => {
  const t = performance.now();
  grid = buildZone(footprints);
  buildMs = performance.now() - t;
  console.info(
    `zone: ${grid.count().toLocaleString()} voxels, ${grid.chunkKeys().length} chunks, built in ${buildMs.toFixed(0)} ms; ` +
      `dims ${grid.dims.join('x')}`,
  );
}, 120_000);

describe('registry', () => {
  it('lists every zone and backdrop landmark once, by layer', () => {
    expect(ZONE_LANDMARKS.map((l) => l.id).sort()).toEqual(['artscience', 'helix', 'ir2-site', 'lv-maison', 'mbs'].sort());
    expect(ZONE_LANDMARKS.every((l) => l.layer === 'zone')).toBe(true);
    expect(BACKDROP_LANDMARKS.every((l) => l.layer === 'backdrop')).toBe(true);
    const ids = ALL_LANDMARKS.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(BACKDROP_LANDMARKS.length).toBe(ALL_LANDMARKS.length - ZONE_LANDMARKS.length);
  });

  it('ZONE contains the extent of every zone landmark', () => {
    for (const l of ZONE_LANDMARKS) {
      const [x, z] = project(l.placement.lat, l.placement.lon);
      expect(x, l.id).toBeGreaterThan(ZONE.min[0]);
      expect(x, l.id).toBeLessThan(ZONE.max[0]);
      expect(z, l.id).toBeGreaterThan(ZONE.min[2]);
      expect(z, l.id).toBeLessThan(ZONE.max[2]);
    }
    expect(ZONE.min[1]).toBe(-6);
    expect(ZONE.max[1]).toBe(230);
  });
});

describe('zone grid', () => {
  it('is a 0.5 m grid covering GRID', () => {
    expect(grid.voxelSize).toBe(0.5);
    expect(grid.origin).toEqual(GRID.min);
    for (let i = 0; i < 3; i++) expect(grid.dims[i] * 0.5).toBe(GRID.max[i] - GRID.min[i]);
  });

  it('zone ownership unchanged', () => {
    expect(zoneFootprints(footprints).map((f) => f.osm)).toEqual([
      'way/172471575', 'way/172471576', 'way/172482919', 'way/173108758', 'way/173224132', 'way/395907258',
      'way/620580651', 'way/660609806', 'way/679034072', 'way/679034073', 'way/679034074', 'way/687928339',
      'way/724651783', 'way/748904033', 'way/862677194', 'way/1039374422', 'way/1039374423', 'way/1467038016',
    ]);
    const bounds = grid.bounds()!;
    const lo = grid.toMetres(bounds.min);
    const hi = grid.toMetres(bounds.max.map((v) => v + 1) as typeof bounds.max);
    for (let i = 0; i < 3; i++) {
      expect(lo[i]).toBeGreaterThanOrEqual(ZONE.min[i]);
      expect(hi[i]).toBeLessThanOrEqual(ZONE.max[i]);
    }
  });

  it('does not clip any zone landmark against the ZONE edge', () => {
    const b = grid.bounds()!;
    const lo = grid.toMetres(b.min);
    const hi = grid.toMetres([b.max[0] + 1, b.max[1] + 1, b.max[2] + 1]);
    for (let i = 0; i < 3; i++) {
      expect(lo[i], `axis ${i} min`).toBeGreaterThan(ZONE.min[i] + (i === 1 ? -0.01 : 5));
      expect(hi[i], `axis ${i} max`).toBeLessThan(ZONE.max[i] - (i === 1 ? 0 : 5));
    }
  });

  it('contains Marina Bay Sands', () => {
    // Build MBS alone in GRID's frame; the zone must hold (nearly) every one of its voxels, same material.
    const alone = new SparseGrid(0.5, GRID.min, grid.dims);
    const [x, z] = project(mbs.placement.lat, mbs.placement.lon);
    mbs.build(new VoxelWriter(alone, [x, 0, z], mbs.placement.rotY));
    let total = 0;
    let same = 0;
    for (const key of alone.chunkKeys()) {
      const [cx, cy, cz] = alone.unkey(key);
      const a = alone.getChunk(cx, cy, cz)!;
      const z = grid.getChunk(cx, cy, cz);
      for (let i = 0; i < a.length; i++) {
        if (a[i] === 0) continue;
        total++;
        if (z && z[i] === a[i]) same++;
      }
    }
    expect(total).toBeGreaterThan(2_000_000);
    expect(same / total).toBeGreaterThan(0.999);
    // The roof of the towers is there: something solid between 190 and 200 m
    let roof = 0;
    const [rx, , rz] = grid.toVoxel([x, 0, z]);
    for (let dy = 190; dy < 200; dy += 0.5) {
      const [, vy] = grid.toVoxel([0, dy, 0]);
      for (let dx = -60; dx <= 60; dx++) for (let dz = -400; dz <= 400; dz++) if (grid.get(rx + dx, vy, rz + dz) > M.Anchor) roof++;
    }
    expect(roof).toBeGreaterThan(1000);
  });

  it('holds no OSM element that a landmark replaces', () => {
    const owned = zoneFootprints(footprints);
    expect(owned.length).toBeGreaterThan(5);
    for (const f of owned) expect(replacedOsm.has(f.osm), f.osm).toBe(false);
    // MBS replaces 60 elements; none of its original footprints may stand as a solid prism: tower 1's outline would
    // be filled at 100 m if its extrusion were drawn, the real legs leave most of it open.
    const t1 = footprints.find((f) => f.osm === 'way/116801004')!;
    expect(t1).toBeDefined();
    const [x0, x1] = [Math.min(...t1.outer.map((p) => p[0])), Math.max(...t1.outer.map((p) => p[0]))];
    const [z0, z1] = [Math.min(...t1.outer.map((p) => p[1])), Math.max(...t1.outer.map((p) => p[1]))];
    const [, vy] = grid.toVoxel([0, 100, 0]);
    let cells = 0;
    let solid = 0;
    for (let x = x0; x < x1; x += 0.5) {
      for (let z = z0; z < z1; z += 0.5) {
        const [vx, , vz] = grid.toVoxel([x, 0, z]);
        cells++;
        if (grid.get(vx, vy, vz) > M.Anchor) solid++;
      }
    }
    expect(solid / cells).toBeLessThan(0.8);
  });

  it('puts an Anchor layer under every OSM building it extrudes', () => {
    for (const f of zoneFootprints(footprints).filter((q) => q.minHeight === 0 && q.kind !== 'roof')) {
      const [cx, cz] = centroidOf(f.outer);
      const [vx, vy, vz] = grid.toVoxel([cx, 1.75, cz]);
      // somewhere inside the footprint's bounding box the anchor layer exists
      let found = false;
      const xs = f.outer.map((p) => p[0]);
      const zs = f.outer.map((p) => p[1]);
      for (let x = Math.min(...xs); x <= Math.max(...xs) && !found; x += 0.5)
        for (let z = Math.min(...zs); z <= Math.max(...zs) && !found; z += 0.5) {
          const [ax, ay, az] = grid.toVoxel([x, 1.75, z]);
          if (grid.get(ax, ay, az) === M.Anchor) found = true;
        }
      expect(found, f.osm + ` (${vx},${vy},${vz})`).toBe(true);
    }
  });

  it('is entirely stable: findFailures over the whole intact zone returns no islands', () => {
    const t = performance.now();
    const islands = findFailures(grid, { min: [0, 0, 0], max: [grid.dims[0] - 1, grid.dims[1] - 1, grid.dims[2] - 1] });
    console.info(`zone findFailures (whole grid): ${(performance.now() - t).toFixed(0)} ms, ${islands.length} islands`);
    expect(islands.map((i) => ({ min: i.min, size: i.size, mass: i.mass }))).toEqual([]);
  }, 120_000);
});

describe('backdrop selection', () => {
  const plan = planBackdrop(footprints);

  it('excludes every zone-owned building and every landmark-replaced element', () => {
    const zoneIds = new Set(zoneFootprints(footprints).map((f) => f.osm));
    expect(zoneIds.size).toBeGreaterThan(5);
    const chosen = backdropFootprints(footprints);
    expect(chosen.length).toBeGreaterThan(1000);
    for (const f of chosen) {
      expect(zoneIds.has(f.osm), f.osm).toBe(false);
      expect(replacedOsm.has(f.osm), f.osm).toBe(false);
    }
    expect(plan.footprints.map((f) => f.osm).sort()).toEqual(chosen.map((f) => f.osm).sort());
  });

  it('plans every backdrop landmark and no zone landmark', () => {
    expect(plan.landmarks.map((l) => l.id).sort()).toEqual(BACKDROP_LANDMARKS.map((l) => l.id).sort());
  });

  it('assigns every item to exactly one 256 m tile', () => {
    let n = 0;
    for (const items of plan.tiles.values()) n += items.length;
    expect(n).toBe(plan.footprints.length + plan.landmarks.length);
    expect(plan.tiles.size).toBeGreaterThan(10);
  });

  it('a building is owned by exactly one layer', () => {
    const zone = new Set(zoneFootprints(footprints).map((f) => f.osm + '#' + f.outer[0].join(',')));
    const back = new Set(plan.footprints.map((f) => f.osm + '#' + f.outer[0].join(',')));
    for (const k of zone) expect(back.has(k), k).toBe(false);
  });
});
