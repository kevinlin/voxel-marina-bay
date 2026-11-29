import type { ZONE } from '../config';
import type { CarveResult, CarveShape, ChunkUpdate, Footprint, FromSim, Island, ToSim, Vec3 } from '../types';
import { activateItems, RemovedMask } from '../world/activate';
import { buildZone } from '../world/zone';
import { CHUNK, type SparseGrid } from '../voxel/grid';
import { meshChunk } from '../voxel/mesher';
import type { SimSetup } from './client';
import { carve, findFailures, takeCrushed, trackRemovals } from './collapse';
import { LARGE_ISLAND, meshIsland, occupiedVoxels } from './debris-mesh';
import { hashGrid, isEmptyChunk } from './hash';

export interface SimCore {
  /** Handles one request; replies go to `post`. */
  handle(msg: ToSim): void;
  /** The worker's own grid. A new object after every reset. */
  readonly grid: SparseGrid;
}

export interface SimCoreOptions {
  build: (zone: typeof ZONE) => SparseGrid;
  post: (msg: FromSim, transfer?: ArrayBuffer[]) => void;
}

type Region = CarveResult['region'];

const NEIGHBOURS: Vec3[] = [
  [-1, 0, 0],
  [1, 0, 0],
  [0, -1, 0],
  [0, 1, 0],
  [0, 0, -1],
  [0, 0, 1],
];

/** Drops chunks that hold only Air so the worker grid, the mirror and the hash agree on what exists. */
function pruneEmpty(grid: SparseGrid, keys: number[]): void {
  for (const key of keys) {
    const [cx, cy, cz] = grid.unkey(key);
    const data = grid.getChunk(cx, cy, cz);
    if (data && isEmptyChunk(data)) grid.setChunk(cx, cy, cz, undefined);
  }
  grid.takeDirty();
}

/** Full state of one chunk: data copy + fresh mesh, or `{ key }` when the chunk is empty. */
function snapshot(grid: SparseGrid, key: number): ChunkUpdate {
  const [cx, cy, cz] = grid.unkey(key);
  const data = grid.getChunk(cx, cy, cz);
  if (!data) return { key };
  return { key, data: data.slice(), mesh: meshChunk(grid, cx, cy, cz) };
}

/** True when the face layer of chunk (cx,cy,cz) that touches the neighbour in direction d holds any solid voxel. */
function faceHasSolid(data: Uint8Array, d: Vec3): boolean {
  for (let a = 0; a < CHUNK; a++) {
    for (let b = 0; b < CHUNK; b++) {
      let x: number, y: number, z: number;
      if (d[0] !== 0) [x, y, z] = [d[0] < 0 ? CHUNK - 1 : 0, a, b];
      else if (d[1] !== 0) [x, y, z] = [a, d[1] < 0 ? CHUNK - 1 : 0, b];
      else [x, y, z] = [a, b, d[2] < 0 ? CHUNK - 1 : 0];
      if (data[x + (y << 5) + (z << 10)] !== 0) return true;
    }
  }
  return false;
}

/**
 * Chunks to remesh after a carve: every chunk with a changed voxel, plus the face-adjacent chunks of those (faces and
 * ambient occlusion change across a chunk border). A neighbour is only worth remeshing when its own face layer toward
 * the changed chunk holds a solid voxel, since otherwise it has no faces on that side either way.
 */
function remeshSet(grid: SparseGrid, dirty: number[]): number[] {
  const out = new Set(dirty);
  for (const key of dirty) {
    const [cx, cy, cz] = grid.unkey(key);
    for (const d of NEIGHBOURS) {
      const nx = cx + d[0], ny = cy + d[1], nz = cz + d[2];
      if (nx < 0 || ny < 0 || nz < 0) continue;
      const nkey = grid.key(nx, ny, nz);
      if (out.has(nkey)) continue;
      const n = grid.getChunk(nx, ny, nz);
      if (n && faceHasSolid(n, [-d[0], -d[1], -d[2]])) out.add(nkey);
    }
  }
  return [...out];
}

function union(a: Region | undefined, b: Region): Region {
  if (!a) return { min: [...b.min], max: [...b.max] };
  for (let i = 0; i < 3; i++) {
    a.min[i] = Math.min(a.min[i], b.min[i]);
    a.max[i] = Math.max(a.max[i], b.max[i]);
  }
  return a;
}

function worldBounds(grid: SparseGrid, region: Region): Region {
  // The carve region includes the last removed voxel. Its outer face is one voxel farther out.
  return { min: grid.toMetres(region.min), max: grid.toMetres(region.max.map((n) => n + 1) as Vec3) };
}

function buffersOf(chunks: ChunkUpdate[], islands: Island[] = []): ArrayBuffer[] {
  const set = new Set<ArrayBuffer>();
  for (const { data, mesh } of [...chunks, ...islands]) {
    if (data) set.add(data.buffer as ArrayBuffer);
    if (mesh) for (const a of [mesh.positions, mesh.normals, mesh.colors, mesh.indices]) set.add(a.buffer as ArrayBuffer);
  }
  return [...set];
}

/**
 * The worker's whole behaviour, free of `self`, so tests run it in-process. It owns the zone grid, carves batches,
 * runs the collapse check once per batch and answers with copies of the changed chunks.
 */
export function createSimCore({ build, post }: SimCoreOptions): SimCore {
  let grid: SparseGrid | undefined;
  let gen = 0;
  let zoneOf: typeof ZONE | undefined;
  const removed = new RemovedMask();

  const fresh = (zone: typeof ZONE): SparseGrid => {
    const g = build(zone);
    pruneEmpty(g, g.chunkKeys());
    return g;
  };
  const everything = (g: SparseGrid): ChunkUpdate[] => g.chunkKeys().map((k) => snapshot(g, k));

  return {
    get grid() {
      if (!grid) throw new Error('sim worker not initialised');
      return grid;
    },
    handle(msg) {
      if (msg.t === 'init' || msg.t === 'reset') {
        // reset builds a NEW grid: collapse.ts keeps its per-grid damage state in a WeakMap keyed by the grid object.
        const zone = msg.t === 'init' ? msg.zone : zoneOf;
        if (!zone) throw new Error('sim worker: reset before init');
        zoneOf = zone;
        gen = msg.gen;
        grid = fresh(zone);
        removed.clear();
        trackRemovals(grid, removed);
        const chunks = everything(grid);
        post({ t: msg.t === 'init' ? 'ready' : 'reset-done', gen, chunks, voxels: grid.count(), hash: hashGrid(grid) }, buffersOf(chunks));
        return;
      }
      if (!grid || msg.gen !== gen) return;
      if (msg.t === 'activate') {
        activateItems(grid, msg.items, removed);
        const chunks = remeshSet(grid, grid.takeDirty()).map((k) => snapshot(grid!, k));
        post({ t: 'activated', gen, id: msg.id, ids: msg.items.map((item) => item.id), chunks }, buffersOf(chunks));
        return;
      }
      const shapes: CarveShape[] = msg.shapes;
      const resist = msg.cause === 'rocket';
      const result: CarveResult = { removed: 0, byMaterial: {}, region: { min: [0, 0, 0], max: [-1, -1, -1] }, removedBounds: null };
      let region: Region | undefined;
      grid.takeDirty();
      for (const shape of shapes) {
        const r = carve(grid, shape, resist);
        if (r.removed === 0) continue;
        result.removed += r.removed;
        for (const [m, n] of Object.entries(r.byMaterial)) result.byMaterial[+m] = (result.byMaterial[+m] ?? 0) + n;
        region = union(region, r.region);
      }
      let islands: Island[] = [];
      if (region) {
        result.region = region;
        islands = findFailures(grid, region);
        // Supports crushed under a load failure count as removed, so the HUD's destroyed/bill include them.
        const crushed = takeCrushed(grid);
        result.removed += crushed.removed;
        for (const [m, n] of Object.entries(crushed.byMaterial)) result.byMaterial[+m] = (result.byMaterial[+m] ?? 0) + n;
        const bounds = worldBounds(grid, region);
        if (crushed.region) union(bounds, worldBounds(grid, crushed.region));
        for (const island of islands) {
          union(bounds, { min: island.min, max: island.min.map((n, i) => n + island.size[i] * island.voxelSize) as Vec3 });
          island.mesh = meshIsland(island, occupiedVoxels(island.data) > LARGE_ISLAND);
        }
        result.removedBounds = bounds;
      }
      const dirty = grid.takeDirty();
      pruneEmpty(grid, dirty);
      const chunks = remeshSet(grid, dirty).map((k) => snapshot(grid!, k));
      post({ t: 'carved', gen, id: msg.id, result, chunks, islands }, buffersOf(chunks, islands));
    },
  };
}

// ---- worker entry: only when running as a real worker (tests import createSimCore and skip this) ----
declare const WorkerGlobalScope: { new (): unknown } | undefined;
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let footprints: Footprint[] | undefined;
  const scope = self as unknown as { postMessage(m: FromSim, t?: ArrayBuffer[]): void; onmessage: ((e: MessageEvent<ToSim | SimSetup>) => void) | null };
  const core = createSimCore({
    build: (zone) => {
      if (!footprints) throw new Error('sim worker: init before setup (footprints missing)');
      return buildZone(footprints, zone);
    },
    post: (msg, transfer) => scope.postMessage(msg, transfer),
  });
  scope.onmessage = (e) => {
    const msg = e.data;
    if (msg.t === 'setup') footprints = msg.footprints;
    else core.handle(msg);
  };
}
