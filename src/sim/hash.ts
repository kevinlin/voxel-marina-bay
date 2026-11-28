import { CHUNK, type SparseGrid } from '../voxel/grid';

const CHUNK_BYTES = CHUNK * CHUNK * CHUNK;
const PRIME = 0x01000193;

/** True when every voxel of a chunk is Air. Reads 4 bytes at a time when the buffer is aligned. */
export function isEmptyChunk(data: Uint8Array): boolean {
  if (data.byteOffset % 4 === 0 && data.length === CHUNK_BYTES) {
    const w = new Uint32Array(data.buffer, data.byteOffset, CHUNK_BYTES / 4);
    for (let i = 0; i < w.length; i++) if (w[i] !== 0) return false;
    return true;
  }
  for (let i = 0; i < data.length; i++) if (data[i] !== 0) return false;
  return true;
}

/**
 * FNV-1a (32 bit) over every chunk key and its data, chunks sorted by key. Chunks that hold only Air are skipped, so a
 * grid hashes the same whether or not it still has an allocated-but-empty chunk. The worker grid and the main-thread
 * mirror are compared with this one function.
 */
export function hashGrid(grid: SparseGrid): number {
  let h = 0x811c9dc5;
  const keys = grid.chunkKeys().sort((a, b) => a - b);
  for (const key of keys) {
    const [cx, cy, cz] = grid.unkey(key);
    const data = grid.getChunk(cx, cy, cz)!;
    if (isEmptyChunk(data)) continue;
    for (let s = 0; s < 32; s += 8) {
      h ^= (key >>> s) & 0xff;
      h = Math.imul(h, PRIME);
    }
    for (let i = 0; i < data.length; i++) {
      h ^= data[i];
      h = Math.imul(h, PRIME);
    }
  }
  return h >>> 0;
}
