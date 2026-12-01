import { BACKDROP, GRID, LEVELS, ZONE } from '../config';
import { project } from '../geo/project';
import { findFailures } from '../sim/collapse';
import { isEmptyChunk } from '../sim/hash';
import type { ActivateItem, BackdropItemId, Footprint, Landmark, Vec3 } from '../types';
import { CHUNK, SparseGrid } from '../voxel/grid';
import { M } from '../voxel/materials';
import { VoxelWriter } from '../voxel/writer';
import { BACKDROP_LANDMARKS, backdropFootprints } from './registry';
import { buildStructure, extrusionShape, footprintBounds, footprintColumns, heightIndex, touchesBelow, type FootprintShape } from './structure';

/** One bit per removed cell, allocated only for chunks that have lost voxels this generation. */
export class RemovedMask {
  private readonly chunks = new Map<number, Uint32Array>();
  private readonly keys = new SparseGrid(1, [0, 0, 0], [0, 0, 0]);

  mark(x: number, y: number, z: number): void {
    this.markRun(x, x, y, z);
  }

  /** A collapse run fits in a single chunk row. */
  markRun(x: number, endX: number, y: number, z: number): void {
    const key = this.key(x, y, z);
    let rows = this.chunks.get(key);
    if (!rows) this.chunks.set(key, rows = new Uint32Array(CHUNK * CHUNK));
    rows[y % CHUNK + CHUNK * (z % CHUNK)] |= (-1 << (x % CHUNK)) & (0xffffffff >>> (CHUNK - 1 - endX % CHUNK));
  }

  has(x: number, y: number, z: number): boolean {
    const row = this.chunks.get(this.key(x, y, z))?.[y % CHUNK + CHUNK * (z % CHUNK)] ?? 0;
    return (row & (1 << (x % CHUNK))) !== 0;
  }

  hasChunk(key: number): boolean {
    return this.chunks.has(key);
  }

  clear(): void {
    this.chunks.clear();
  }

  private key(x: number, y: number, z: number): number {
    return this.keys.key(Math.floor(x / CHUNK), Math.floor(y / CHUNK), Math.floor(z / CHUNK));
  }
}

function buildLandmark(grid: SparseGrid, l: Landmark): void {
  const [x, z] = project(l.placement.lat, l.placement.lon);
  l.build(new VoxelWriter(grid, [x, 0, z], l.placement.rotY));
}

type LandmarkBounds = { min: Vec3; max: Vec3 };
const landmarkBoundsCache = new WeakMap<Landmark, LandmarkBounds | null>();

function cachedLandmarkBounds(landmark: Landmark): LandmarkBounds | null {
  const cached = landmarkBoundsCache.get(landmark);
  if (cached !== undefined) return cached;
  const voxel = BACKDROP.voxel;
  const dims = GRID.max.map((n, i) => Math.ceil((n - GRID.min[i]) / voxel)) as Vec3;
  const grid = new SparseGrid(voxel, GRID.min, dims);
  buildLandmark(grid, landmark);
  const solid = grid.bounds();
  const bounds = solid && {
    min: grid.toMetres(solid.min),
    max: grid.toMetres(solid.max.map((n) => n + 1) as Vec3),
  };
  landmarkBoundsCache.set(landmark, bounds);
  return bounds;
}

function itemBase(item: ActivateItem): number {
  return item.kind === 'building' ? Math.min(...item.footprints.map((f) => f.minHeight)) : -Infinity;
}

/** Finds the transitive supports in the backdrop catalog, grouped by item ID. */
export function closure(items: ActivateItem[], all: {
  footprints: Footprint[];
  landmarks: Landmark[];
  /** World-space bounds of a backdrop item, queried with `landmark:<Landmark.id>`. */
  landmarkBounds?: (id: BackdropItemId) => LandmarkBounds | undefined;
}): ActivateItem[] {
  const picked = new Map(items.map((item) => [item.id, item]));
  const elevated = items.flatMap((item) => item.kind === 'building' ? item.footprints.filter((f) => f.minHeight > 0) : []);
  if (!elevated.length) return [...picked.values()];

  const groups = new Map<string, Footprint[]>();
  const candidates = backdropFootprints(all.footprints).map((f) => {
    const group = groups.get(f.osm);
    if (group) group.push(f);
    else groups.set(f.osm, [f]);
    return { f, ...footprintBounds(f) };
  });

  for (const part of elevated) {
    const s = ZONE.voxel;
    const shape = extrusionShape(part);
    const { min, max } = shape;
    const bottom = Math.round((LEVELS.land + part.minHeight) / s) * s;
    const origin: Vec3 = [Math.floor(min[0] / s) * s, bottom - 1, Math.floor(min[1] / s) * s];
    const probe = new SparseGrid(s, origin, [Math.ceil((max[0] - origin[0]) / s), 1 / s, Math.ceil((max[1] - origin[2]) / s)]);
    const columns = [...footprintColumns(probe, shape)];
    if (!columns.length) continue;
    for (const { f, min: lo, max: hi } of candidates) {
      const id = `osm:${f.osm}`;
      if (picked.has(id) || f.minHeight >= part.minHeight || f.height < part.minHeight - 1
        || lo[0] >= max[0] || hi[0] <= min[0] || lo[1] >= max[1] || hi[1] <= min[1]) continue;
      const { contains } = extrusionShape(f);
      if (!columns.some(([x, z]) => contains(origin[0] + (x + 0.5) * s, origin[2] + (z + 0.5) * s))) continue;
      const footprints = groups.get(f.osm)!;
      picked.set(id, { id, kind: 'building', footprints });
      elevated.push(...footprints.filter((p) => p.minHeight > 0));
    }
    for (const l of all.landmarks) {
      const id = `landmark:${l.id}`;
      if (l.layer !== 'backdrop' || picked.has(id)) continue;
      const bounds = all.landmarkBounds ? all.landmarkBounds(id) : cachedLandmarkBounds(l);
      if (!bounds || bounds.min[0] >= max[0] || bounds.max[0] <= min[0]
        || bounds.min[2] >= max[1] || bounds.max[2] <= min[1]
        || bounds.min[1] >= bottom || bounds.max[1] <= origin[1]) continue;
      // Rasterise just the band under the footprint to test the landmark's actual geometry.
      const support = new SparseGrid(s, origin, probe.dims);
      buildLandmark(support, l);
      if (!columns.some(([x, z]) => {
        for (let y = 0; y < support.dims[1]; y++) if (support.get(x, y, z) !== M.Air) return true;
        return false;
      })) continue;
      picked.set(id, { id, kind: 'landmark', landmark: l.id });
    }
  }
  return [...picked.values()].sort((a, b) => itemBase(a) - itemBase(b));
}

function removedBelow(grid: SparseGrid, shape: FootprintShape, base: number, removed: RemovedMask): boolean {
  const layer = heightIndex(grid, base);
  for (const [x, z] of footprintColumns(grid, shape)) {
    for (let y = layer - 1; y >= 0 && layer - y <= 1 / grid.voxelSize; y--) {
      if (removed.has(x, y, z)) return true;
    }
  }
  return false;
}

function groundLandmark(source: SparseGrid): void {
  const footing = Math.floor((LEVELS.land + 1 - source.origin[1]) / source.voxelSize);
  const columns = new Map<number, Uint32Array>();
  const keys = source.chunkKeys().sort((a, b) => source.unkey(a)[1] - source.unkey(b)[1]);
  for (const key of keys) {
    const [cx, cy, cz] = source.unkey(key);
    if (cy * CHUNK > footing) break;
    const data = source.getChunk(cx, cy, cz)!;
    const horizontalKey = source.key(cx, 0, cz);
    let seen = columns.get(horizontalKey);
    if (!seen) columns.set(horizontalKey, seen = new Uint32Array(CHUNK));
    const layers = Math.min(CHUNK, footing - cy * CHUNK + 1);
    for (let z = 0; z < CHUNK; z++) for (let y = 0; y < layers; y++) for (let x = 0; x < CHUNK; x++) {
      const i = x + CHUNK * (y + CHUNK * z);
      if (data[i] !== M.Air && !(seen[z] & (1 << x))) {
        data[i] = M.Anchor;
        seen[z] |= 1 << x;
      }
    }
  }
}

function merge(grid: SparseGrid, source: SparseGrid, removed: RemovedMask): void {
  const keys = source.chunkKeys();
  for (const key of keys) {
    const [cx, cy, cz] = source.unkey(key);
    const data = source.getChunk(cx, cy, cz)!;
    // A chunk pruned after a carve can still have removals recorded.
    if (!grid.getChunk(cx, cy, cz) && !removed.hasChunk(key)) {
      if (!isEmptyChunk(data)) grid.setChunk(cx, cy, cz, data);
      continue;
    }
    for (let i = 0; i < data.length; i++) {
      const m = data[i];
      if (m === M.Air) continue;
      const x = cx * CHUNK + i % CHUNK;
      const y = cy * CHUNK + Math.floor(i / CHUNK) % CHUNK;
      const z = cz * CHUNK + Math.floor(i / (CHUNK * CHUNK));
      if (grid.get(x, y, z) === M.Air && !removed.has(x, y, z)) grid.set(x, y, z, m);
    }
  }
}

function hasBackdropColumns(f: Footprint): boolean {
  const shape = extrusionShape(f);
  const { min, max } = shape;
  const s = BACKDROP.voxel;
  const origin: Vec3 = [Math.floor(min[0]), 0, Math.floor(min[1])];
  const probe = new SparseGrid(s, origin, [Math.ceil((max[0] - origin[0]) / s), 1, Math.ceil((max[1] - origin[2]) / s)]);
  return !footprintColumns(probe, shape)[Symbol.iterator]().next().done;
}

/** Builds precisely this batch, with existing solids and removed cells taking precedence over every item. */
export function activateItems(grid: SparseGrid, items: ActivateItem[], removed: RemovedMask): void {
  const scratch = () => new SparseGrid(grid.voxelSize, grid.origin, grid.dims);
  const floors: Footprint[] = [];
  for (const item of items) {
    if (item.kind === 'building') {
      // A multi-polygon proxy can omit a whole tiny polygon at 1 m. Keep the visible item's shape on the swap.
      const visible = item.footprints.length > 1 ? item.footprints.filter(hasBackdropColumns) : item.footprints;
      floors.push(...(visible.length ? visible : item.footprints));
    } else {
      const landmark = BACKDROP_LANDMARKS.find((l) => l.id === item.landmark);
      if (!landmark) throw new Error(`unknown backdrop landmark: ${item.landmark}`);
      const source = scratch();
      buildLandmark(source, landmark);
      groundLandmark(source);
      if (!landmark.selfSupporting) {
        // Discard disconnected raster fragments, such as loose Esplanade sunshade voxels.
        findFailures(source, { min: [0, 0, 0], max: source.dims.map((n) => n - 1) as Vec3 });
      }
      merge(grid, source, removed);
    }
  }
  for (const f of floors.sort((a, b) => a.minHeight - b.minHeight)) {
    const source = scratch();
    const drawn = LEVELS.land + f.minHeight;
    const shape = extrusionShape(f);
    const base = f.minHeight > 0 && (touchesBelow(grid, shape, drawn) || removedBelow(grid, shape, drawn, removed)) ? drawn : LEVELS.land;
    buildStructure(source, f, base, shape);
    merge(grid, source, removed);
  }
}
