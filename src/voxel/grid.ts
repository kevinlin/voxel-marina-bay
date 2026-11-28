import type { Vec3 } from '../types';

export const CHUNK = 32;
const CHUNK_VOXELS = CHUNK * CHUNK * CHUNK;
const SHIFT = 5; // log2(CHUNK)
const MASK = CHUNK - 1;
const KEY_BITS = 10; // chunk coordinates are packed 10 bits per axis (< 1024 chunks per axis)
const KEY_MASK = (1 << KEY_BITS) - 1;

/**
 * Sparse voxel grid in 32^3 chunks. Material ids are bytes (0 = Air). Chunk data is x + y*32 + z*1024.
 * Chunks are allocated on the first non-air write and stay allocated until `setChunk(.., undefined)`.
 */
export class SparseGrid {
  readonly voxelSize: number;
  readonly origin: Vec3;
  readonly dims: [number, number, number];

  private readonly chunks = new Map<number, Uint8Array>();
  private dirty = new Set<number>();

  /** origin = metres of voxel (0,0,0)'s min corner */
  constructor(voxelSize: number, origin: Vec3, dims: [number, number, number]) {
    this.voxelSize = voxelSize;
    this.origin = [origin[0], origin[1], origin[2]];
    this.dims = [dims[0], dims[1], dims[2]];
  }

  key(cx: number, cy: number, cz: number): number {
    return (cx & KEY_MASK) | ((cy & KEY_MASK) << KEY_BITS) | ((cz & KEY_MASK) << (2 * KEY_BITS));
  }

  unkey(k: number): [number, number, number] {
    return [k & KEY_MASK, (k >> KEY_BITS) & KEY_MASK, (k >> (2 * KEY_BITS)) & KEY_MASK];
  }

  private inDims(x: number, y: number, z: number): boolean {
    return x >= 0 && y >= 0 && z >= 0 && x < this.dims[0] && y < this.dims[1] && z < this.dims[2];
  }

  /** 0 outside dims or in unallocated chunks */
  get(x: number, y: number, z: number): number {
    if (!this.inDims(x, y, z)) return 0;
    const c = this.chunks.get(this.key(x >> SHIFT, y >> SHIFT, z >> SHIFT));
    if (!c) return 0;
    return c[(x & MASK) + ((y & MASK) << SHIFT) + ((z & MASK) << (2 * SHIFT))];
  }

  /** Out-of-dims writes are ignored. A chunk is marked dirty when a voxel in it actually changes. */
  set(x: number, y: number, z: number, m: number): void {
    if (!this.inDims(x, y, z)) return;
    const k = this.key(x >> SHIFT, y >> SHIFT, z >> SHIFT);
    let c = this.chunks.get(k);
    if (!c) {
      if (m === 0) return;
      c = new Uint8Array(CHUNK_VOXELS);
      this.chunks.set(k, c);
    }
    const i = (x & MASK) + ((y & MASK) << SHIFT) + ((z & MASK) << (2 * SHIFT));
    if (c[i] === m) return;
    c[i] = m;
    this.dirty.add(k);
  }

  getChunk(cx: number, cy: number, cz: number): Uint8Array | undefined {
    return this.chunks.get(this.key(cx, cy, cz));
  }

  /** Installs (or, with undefined, drops) a chunk; marks it dirty. The grid takes ownership of `data`. */
  setChunk(cx: number, cy: number, cz: number, data: Uint8Array | undefined): void {
    const k = this.key(cx, cy, cz);
    if (data === undefined) {
      this.chunks.delete(k);
    } else {
      if (data.length !== CHUNK_VOXELS) throw new Error(`chunk data must be ${CHUNK_VOXELS} bytes, got ${data.length}`);
      this.chunks.set(k, data);
    }
    this.dirty.add(k);
  }

  chunkKeys(): number[] {
    return [...this.chunks.keys()];
  }

  /** Chunk keys touched since the last call. */
  takeDirty(): number[] {
    const out = [...this.dirty];
    this.dirty = new Set();
    return out;
  }

  /** Voxel index containing metre point p (floor; may be outside dims). */
  toVoxel(p: Vec3): Vec3 {
    const s = this.voxelSize;
    return [
      Math.floor((p[0] - this.origin[0]) / s),
      Math.floor((p[1] - this.origin[1]) / s),
      Math.floor((p[2] - this.origin[2]) / s),
    ];
  }

  /** The voxel's min corner, in metres. */
  toMetres(v: Vec3): Vec3 {
    const s = this.voxelSize;
    return [this.origin[0] + v[0] * s, this.origin[1] + v[1] * s, this.origin[2] + v[2] * s];
  }

  /** Number of solid (non-air) voxels matching pred (default: all). */
  count(pred?: (m: number) => boolean): number {
    let n = 0;
    for (const c of this.chunks.values()) {
      for (let i = 0; i < CHUNK_VOXELS; i++) {
        const m = c[i];
        if (m !== 0 && (!pred || pred(m))) n++;
      }
    }
    return n;
  }

  /** Voxel-index bounds (inclusive) of solid voxels matching pred, or null if none. */
  bounds(pred?: (m: number) => boolean): { min: Vec3; max: Vec3 } | null {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity;
    let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const [k, c] of this.chunks) {
      const [cx, cy, cz] = this.unkey(k);
      const bx = cx << SHIFT, by = cy << SHIFT, bz = cz << SHIFT;
      for (let i = 0; i < CHUNK_VOXELS; i++) {
        const m = c[i];
        if (m === 0 || (pred && !pred(m))) continue;
        const x = bx + (i & MASK), y = by + ((i >> SHIFT) & MASK), z = bz + (i >> (2 * SHIFT));
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        if (z < z0) z0 = z;
        if (z > z1) z1 = z;
      }
    }
    return x0 === Infinity ? null : { min: [x0, y0, z0], max: [x1, y1, z1] };
  }
}
