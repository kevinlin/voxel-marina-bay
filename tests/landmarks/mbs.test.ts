import { beforeAll, describe, expect, it } from 'vitest';
import rawText from '../../data/osm/raw.json?raw';
import { project } from '../../src/geo/project';
import { mbs } from '../../src/landmarks/mbs';
import type { Vec2 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { VoxelWriter } from '../../src/voxel/writer';

const VS = 0.5;
// Test grid origin in metres relative to ORIGIN; wide enough for the Shoppes/Expo (x to -394) and the SkyPark (z to -195).
const GRID_ORIGIN: [number, number, number] = [-460, -6, -380];
const GRID_DIMS: [number, number, number] = [1240, 472, 1280];

interface RawGeom { lat: number; lon: number }
interface RawEl {
  type: 'way' | 'relation';
  id: number;
  tags?: Record<string, string>;
  geometry?: RawGeom[];
  members?: { role: string; geometry?: RawGeom[] }[];
}
const raw = JSON.parse(rawText) as { elements: RawEl[] };
const byKey = new Map(raw.elements.map((e) => [`${e.type}/${e.id}`, e]));

const TOWER_IDS = { T1: 'way/116801004', T2: 'way/172307472', T3: 'way/172307471' } as const;

const p = mbs.placement;
const [pwx, pwz] = project(p.lat, p.lon);
const COS = Math.cos(p.rotY);
const SIN = Math.sin(p.rotY);

/** lat/lon -> landmark-local metres (x across the tower row, z along it, +z toward Tower 1). */
function toLocal(lat: number, lon: number): Vec2 {
  const [wx, wz] = project(lat, lon, { lat: p.lat, lon: p.lon });
  return [wx * COS - wz * SIN, wx * SIN + wz * COS];
}
function outerRing(e: RawEl): Vec2[] {
  const g = e.type === 'way' ? e.geometry! : e.members!.filter((m) => m.geometry).sort((a, b) => b.geometry!.length - a.geometry!.length)[0].geometry!;
  return g.map((q) => toLocal(q.lat, q.lon));
}
function bbox(ring: Vec2[]) {
  const xs = ring.map((q) => q[0]), zs = ring.map((q) => q[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
}
function inside(ring: Vec2[], x: number, z: number): boolean {
  let r = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) r = !r;
  }
  return r;
}

const towerBox = Object.fromEntries(
  Object.entries(TOWER_IDS).map(([k, id]) => [k, bbox(outerRing(byKey.get(id)!))]),
) as Record<'T1' | 'T2' | 'T3', ReturnType<typeof bbox>>;

let grid: SparseGrid;
let buildMs = 0;

/** Local-frame position of a voxel centre. */
function voxelLocal(ix: number, iz: number): Vec2 {
  const wx = GRID_ORIGIN[0] + (ix + 0.5) * VS - pwx;
  const wz = GRID_ORIGIN[2] + (iz + 0.5) * VS - pwz;
  return [wx * COS - wz * SIN, wx * SIN + wz * COS];
}
const iyOf = (y: number) => Math.floor((y - GRID_ORIGIN[1]) / VS);

interface Blob { cells: [number, number][]; x0: number; x1: number; z0: number; z1: number; cx: number; cz: number }

/** 4-connected blobs of non-air voxels in the horizontal slice at height y (metres). */
function blobs(y: number, filter?: (m: number) => boolean): Blob[] {
  const iy = iyOf(y);
  const [nx, , nz] = GRID_DIMS;
  const solid = new Uint8Array(nx * nz);
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const m = grid.get(ix, iy, iz);
      if (m !== 0 && (!filter || filter(m))) solid[ix + iz * nx] = 1;
    }
  }
  const out: Blob[] = [];
  const stack: number[] = [];
  for (let s = 0; s < solid.length; s++) {
    if (solid[s] !== 1) continue;
    const cells: [number, number][] = [];
    solid[s] = 2;
    stack.push(s);
    while (stack.length) {
      const c = stack.pop()!;
      const cx = c % nx, cz = (c - cx) / nx;
      cells.push([cx, cz]);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ax = cx + dx, az = cz + dz;
        if (ax < 0 || az < 0 || ax >= nx || az >= nz) continue;
        const a = ax + az * nx;
        if (solid[a] === 1) {
          solid[a] = 2;
          stack.push(a);
        }
      }
    }
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, sx = 0, sz = 0;
    for (const [ix, iz] of cells) {
      const [lx, lz] = voxelLocal(ix, iz);
      x0 = Math.min(x0, lx); x1 = Math.max(x1, lx); z0 = Math.min(z0, lz); z1 = Math.max(z1, lz);
      sx += lx; sz += lz;
    }
    out.push({ cells, x0, x1, z0, z1, cx: sx / cells.length, cz: sz / cells.length });
  }
  return out;
}

function towerOf(b: Blob): 'T1' | 'T2' | 'T3' | null {
  for (const k of ['T1', 'T2', 'T3'] as const) {
    const t = towerBox[k];
    if (b.cx >= t.x0 - 2 && b.cx <= t.x1 + 2 && b.cz >= t.z0 - 2 && b.cz <= t.z1 + 2) return k;
  }
  return null;
}
function towerBlobs(y: number) {
  const all = blobs(y);
  return {
    T1: all.filter((b) => towerOf(b) === 'T1'),
    T2: all.filter((b) => towerOf(b) === 'T2'),
    T3: all.filter((b) => towerOf(b) === 'T3'),
  };
}

beforeAll(() => {
  grid = new SparseGrid(VS, GRID_ORIGIN, GRID_DIMS);
  const t0 = performance.now();
  mbs.build(new VoxelWriter(grid, [pwx, 0, pwz], p.rotY));
  buildMs = performance.now() - t0;
}, 120_000);

describe('MBS landmark: placement from OSM', () => {
  it('is a zone landmark anchored on the Tower 2 footprint centre', () => {
    expect(mbs.id).toBe('mbs');
    expect(mbs.layer).toBe('zone');
    const g = byKey.get(TOWER_IDS.T2)!.geometry!;
    const lat = (Math.min(...g.map((q) => q.lat)) + Math.max(...g.map((q) => q.lat))) / 2;
    const lon = (Math.min(...g.map((q) => q.lon)) + Math.max(...g.map((q) => q.lon))) / 2;
    expect(Math.abs(p.lat - lat)).toBeLessThan(3e-5);
    expect(Math.abs(p.lon - lon)).toBeLessThan(3e-5);
  });

  it('rotY lines the local +z axis up with the Tower 3 -> Tower 1 row', () => {
    const c = (id: string) => {
      const b = bbox(byKey.get(id)!.geometry!.map((q) => project(q.lat, q.lon, { lat: p.lat, lon: p.lon })));
      return [(b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2];
    };
    const t3 = c(TOWER_IDS.T3), t1 = c(TOWER_IDS.T1);
    const expected = Math.atan2(t1[0] - t3[0], t1[1] - t3[1]);
    expect(Math.abs(p.rotY - expected)).toBeLessThan(0.03);
  });

  it('replacesOsm lists every MBS element, including parts inside the replaced outlines', () => {
    const ids = new Set(mbs.placement.replacesOsm);
    expect(ids.size).toBe(mbs.placement.replacesOsm.length);
    for (const id of ids) expect(byKey.has(id), `${id} not in raw.json`).toBe(true);
    for (const id of [...Object.values(TOWER_IDS), 'way/116800998', 'relation/2298319', 'relation/12633419']) {
      expect(ids.has(id), id).toBe(true);
    }
    // by name
    for (const e of raw.elements) {
      const n = e.tags?.name ?? '';
      if (/^Marina Bay Sands Tower|^SkyPark$|Shoppes at Marina Bay Sands|Marina Bay Sands Theatres|Apple Marina Bay Sands|Crystal Pavilion North/.test(n)) {
        expect(ids.has(`${e.type}/${e.id}`), `${e.type}/${e.id} ${n}`).toBe(true);
      }
    }
    // by containment: any building / building:part whose centroid is inside a replaced non-relation outline
    const outlines = [...ids].map((id) => byKey.get(id)!).filter((e) => e.type === 'way').map((e) => outerRing(e));
    const missing: string[] = [];
    for (const e of raw.elements) {
      const key = `${e.type}/${e.id}`;
      if (ids.has(key) || e.type !== 'way' || !e.geometry || !(e.tags?.building || e.tags?.['building:part'])) continue;
      const ring = outerRing(e);
      const cx = ring.reduce((s, q) => s + q[0], 0) / ring.length;
      const cz = ring.reduce((s, q) => s + q[1], 0) / ring.length;
      if (outlines.some((o) => inside(o, cx, cz))) missing.push(`${key} ${e.tags?.name ?? ''}`);
    }
    expect(missing).toEqual([]);
  });
});

describe('MBS landmark: towers', () => {
  it('builds in reasonable time and reports a voxel count in the expected range', () => {
    const n = grid.count();
    console.info(`MBS voxels at 0.5 m: ${n} (build ${Math.round(buildMs)} ms)`);
    expect(n).toBeGreaterThan(1_000_000);
    expect(n).toBeLessThan(3_000_000);
    expect(buildMs).toBeLessThan(60_000);
  });

  it('has three separate tower blobs at y = 100 m', () => {
    const t = towerBlobs(100);
    expect(t.T1).toHaveLength(1);
    expect(t.T2).toHaveLength(1);
    expect(t.T3).toHaveLength(1);
    // nothing else is standing up there except the three towers
    expect(blobs(100)).toHaveLength(3);
  });

  it('every tower has two separate legs at y = 20 m and one body at y = 120 m', () => {
    const low = towerBlobs(20);
    const high = towerBlobs(120);
    for (const k of ['T1', 'T2', 'T3'] as const) {
      expect(low[k], `${k} at 20 m`).toHaveLength(2);
      expect(high[k], `${k} at 120 m`).toHaveLength(1);
    }
  });

  it('west leg is straight and the east leg leans in', () => {
    const at = (y: number) => towerBlobs(y).T2.sort((a, b) => a.cx - b.cx);
    const [w20, e20] = at(20.25);
    const [w60, e60] = at(60.25);
    expect(Math.abs(w60.cx - w20.cx)).toBeLessThan(0.75);
    expect(e20.cx - e60.cx).toBeGreaterThan(8);
  });

  it('roof is 195 +/- 3 m and the SkyPark deck top stays under 200 m', () => {
    const b = grid.bounds()!;
    const top = grid.toMetres([0, b.max[1] + 1, 0])[1];
    expect(Math.abs(top - 195)).toBeLessThanOrEqual(3);
    expect(top).toBeLessThanOrEqual(200);
  });

  it('puts both legs on Anchor and nothing but Anchor below the land surface', () => {
    const nonAnchor = grid.bounds((m) => m !== M.Anchor)!;
    expect(grid.toMetres(nonAnchor.min)[1]).toBeGreaterThanOrEqual(2 - 1e-9);
    const iy0 = iyOf(2.25), iyA = iyOf(1.75);
    const [nx, , nz] = GRID_DIMS;
    for (const k of ['T1', 'T2', 'T3'] as const) {
      let solid = 0, anchored = 0;
      for (let iz = 0; iz < nz; iz++) {
        for (let ix = 0; ix < nx; ix++) {
          const [lx, lz] = voxelLocal(ix, iz);
          const t = towerBox[k];
          if (lx < t.x0 || lx > t.x1 || lz < t.z0 || lz > t.z1) continue;
          if (grid.get(ix, iy0, iz) === 0) continue;
          solid++;
          if (grid.get(ix, iyA, iz) === M.Anchor) anchored++;
        }
      }
      expect(solid, `${k} ground-contact voxels`).toBeGreaterThan(500);
      expect(anchored, `${k} anchored`).toBe(solid);
    }
    // the ground slab layer: at least the two leg footprints (a hotel podium can touch one), each fully on Anchor
    for (const k of ['T1', 'T2', 'T3'] as const) {
      const feet = towerBlobs(2.25)[k];
      expect(feet.length, `${k} feet`).toBeGreaterThanOrEqual(2);
      for (const foot of feet) {
        const under = foot.cells.filter(([ix, iz]) => grid.get(ix, iyA, iz) === M.Anchor).length;
        expect(under, `${k} leg anchors`).toBe(foot.cells.length);
      }
    }
  });

  it('legs are structural: at least 25% of the leg slice at y = 20 m is filled, core and columns included', () => {
    for (const k of ['T1', 'T2', 'T3'] as const) {
      for (const leg of towerBlobs(20.25)[k]) {
        const w = leg.x1 - leg.x0 + VS, l = leg.z1 - leg.z0 + VS;
        const fill = leg.cells.length / ((w / VS) * (l / VS));
        expect(fill, `${k} leg fill`).toBeGreaterThanOrEqual(0.25);
        // concrete core and columns exist inside the leg
        const iy = iyOf(20.25);
        const concrete = leg.cells.filter(([ix, iz]) => grid.get(ix, iy, iz) === M.Concrete).length;
        expect(concrete / leg.cells.length, `${k} concrete share`).toBeGreaterThan(0.3);
      }
    }
  });

  it('floor slabs run through every leg once per 3.5 m floor', () => {
    const leg = towerBlobs(20.25).T2[0];
    const bx0 = Math.min(...leg.cells.map((c) => c[0])) - 40, bx1 = Math.max(...leg.cells.map((c) => c[0])) + 40;
    const bz0 = Math.min(...leg.cells.map((c) => c[1])) - 40, bz1 = Math.max(...leg.cells.map((c) => c[1])) + 40;
    // cells whose centre lies inside the leg's footprint rectangle (local frame)
    const rect: [number, number][] = [];
    for (let iz = bz0; iz <= bz1; iz++) {
      for (let ix = bx0; ix <= bx1; ix++) {
        const [lx, lz] = voxelLocal(ix, iz);
        if (lx >= leg.x0 && lx <= leg.x1 && lz >= leg.z0 && lz <= leg.z1) rect.push([ix, iz]);
      }
    }
    const rows: number[] = [];
    for (let y = 2.25; y < 40; y += VS) {
      const iy = iyOf(y);
      rows.push(rect.filter(([ix, iz]) => grid.get(ix, iy, iz) !== 0).length);
    }
    const full = rows.filter((n) => n > rect.length * 0.9).length;
    // 38 m / 3.5 m = about 10-11 slabs, one 0.5 m layer each
    expect(full).toBeGreaterThanOrEqual(10);
    expect(full).toBeLessThanOrEqual(12);
  });
});

describe('MBS landmark: tower facade material', () => {
  it('glazes the tower facade with M.MbsGlass and no M.Glass (slices between podium and SkyPark)', () => {
    for (const y of [40.25, 100.25, 150.25]) {
      let facade = 0, plain = 0;
      for (const k of ['T1', 'T2', 'T3'] as const) {
        for (const t of towerBlobs(y)[k]) {
          // one 3.5 m floor of layers starting at the slab (the slab layer itself has no glazing)
          for (let iy = iyOf(y); iy < iyOf(y) + 7; iy++) {
            for (const [ix, iz] of t.cells) {
              const m = grid.get(ix, iy, iz);
              if (m === M.MbsGlass) facade++;
              else if (m === M.Glass) plain++;
            }
          }
        }
      }
      expect(facade, `MbsGlass in the floor at ${y} m`).toBeGreaterThan(500);
      expect(plain, `Glass in the floor at ${y} m`).toBe(0);
    }
  });
});

describe('MBS landmark: SkyPark', () => {
  it('skins the hull in M.SkyPark (bottom plate and outer skin), not M.White', () => {
    for (const y of [186.25, 189.25]) {
      const iy = iyOf(y);
      const [nx, , nz] = GRID_DIMS;
      let skin = 0, white = 0;
      for (let iz = 0; iz < nz; iz++) {
        for (let ix = 0; ix < nx; ix++) {
          const m = grid.get(ix, iy, iz);
          if (m === M.SkyPark) skin++;
          else if (m === M.White) white++;
        }
      }
      expect(skin, `SkyPark at ${y} m`).toBeGreaterThan(500);
      expect(white, `White at ${y} m`).toBe(0);
    }
  });

  // deck band: hull + walkway, below the pavilions and trees
  const deckVoxels = (): { x: number; z: number; iy: number }[] => {
    const out: { x: number; z: number; iy: number }[] = [];
    const [nx, , nz] = GRID_DIMS;
    for (const y of [189.25, 191.75]) {
      const iy = iyOf(y);
      for (let iz = 0; iz < nz; iz++) {
        for (let ix = 0; ix < nx; ix++) {
          if (grid.get(ix, iy, iz) === 0) continue;
          const [x, z] = voxelLocal(ix, iz);
          out.push({ x, z, iy });
        }
      }
    }
    return out;
  };

  it('is 340 +/- 4 m long along the tower axis', () => {
    const d = deckVoxels();
    const z0 = Math.min(...d.map((v) => v.z)), z1 = Math.max(...d.map((v) => v.z));
    expect(z1 - z0).toBeGreaterThan(336);
    expect(z1 - z0).toBeLessThan(344);
  });

  it('overhangs the north tower by 66.5 +/- 3 m', () => {
    const d = deckVoxels();
    const deckNorth = Math.min(...d.map((v) => v.z));
    const t3 = towerBlobs(100).T3[0];
    expect(t3.z0 - deckNorth).toBeGreaterThan(63.5);
    expect(t3.z0 - deckNorth).toBeLessThan(69.5);
  });

  it('is about 38 m wide and rests on all three towers', () => {
    const d = deckVoxels().filter((v) => v.iy === iyOf(191.75));
    const widthAt = (z: number) => {
      const xs = d.filter((v) => Math.abs(v.z - z) < 0.3).map((v) => v.x);
      return Math.max(...xs) - Math.min(...xs);
    };
    const mid = (towerBox.T2.z0 + towerBox.T2.z1) / 2;
    expect(widthAt(mid)).toBeGreaterThan(34);
    expect(widthAt(mid)).toBeLessThan(42);
    for (const k of ['T1', 'T2', 'T3'] as const) {
      const t = towerBlobs(185)[k][0];
      const iy = iyOf(189.25);
      const supported = t.cells.filter(([ix, iz]) => grid.get(ix, iy, iz) !== 0).length;
      expect(supported, `${k} supports the deck`).toBeGreaterThan(50);
    }
  });

  it('carries a pool strip at least 140 m long, gardens, and a roof pavilion at 195 m', () => {
    const iyPool = iyOf(191.75);
    const [nx, , nz] = GRID_DIMS;
    let zmin = Infinity, zmax = -Infinity, glass = 0;
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        if (grid.get(ix, iyPool, iz) === M.Glass) {
          glass++;
          const [, z] = voxelLocal(ix, iz);
          zmin = Math.min(zmin, z);
          zmax = Math.max(zmax, z);
        }
      }
    }
    expect(zmax - zmin).toBeGreaterThan(140);
    expect(glass).toBeGreaterThan(2000);
    expect(grid.count((m) => m === M.Foliage)).toBeGreaterThan(1000);
    const topSolid = grid.bounds()!;
    expect(grid.toMetres([0, topSolid.max[1] + 1, 0])[1]).toBeCloseTo(195, 5);
  });
});

describe('MBS landmark: podium and plaza', () => {
  it('stands podium blocks along Bayfront Avenue, none of them tying the legs together at 20 m', () => {
    const y = iyOf(10.25);
    let n = 0;
    const [nx, , nz] = GRID_DIMS;
    for (let iz = 0; iz < nz; iz += 2) for (let ix = 0; ix < nx; ix += 2) if (grid.get(ix, y, iz) !== 0) n++;
    expect(n).toBeGreaterThan(2000);
    const podium = grid.bounds((m) => m === M.Stone);
    expect(podium).not.toBeNull();
    expect(grid.toMetres([0, podium!.max[1] + 1, 0])[1]).toBeLessThan(45);
  });

  it('lays Event Plaza paving on Anchor', () => {
    const iy = iyOf(2.25);
    let paving = 0, anchored = 0;
    const [nx, , nz] = GRID_DIMS;
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        if (grid.get(ix, iy, iz) !== M.Paving) continue;
        paving++;
        if (grid.get(ix, iy - 1, iz) === M.Anchor) anchored++;
      }
    }
    expect(paving).toBeGreaterThan(1000);
    expect(anchored).toBe(paving);
  });
});
