import { Box3, BufferAttribute, BufferGeometry, Mesh, Sphere, Vector3, type Material } from 'three';
import type { Island, MeshBuffers, Vec3 } from '../types';
import { CHUNK, SparseGrid } from '../voxel/grid';
import { MATERIALS } from '../voxel/materials';
import { meshChunk, meshGrid } from '../voxel/mesher';

export const LARGE_ISLAND = 20_000; // occupied voxels, including glass

export function occupiedVoxels(data: Uint8Array): number {
  let count = 0;
  let i = 0;
  if (data.byteOffset % 4 === 0) {
    const words = new Uint32Array(data.buffer, data.byteOffset, Math.floor(data.length / 4));
    // A detached structure may span millions of empty cells in its bounding box.
    for (let w = 0; w < words.length; w++) {
      const m = words[w];
      if (!m) continue;
      if (m & 0x000000ff) count++;
      if (m & 0x0000ff00) count++;
      if (m & 0x00ff0000) count++;
      if (m & 0xff000000) count++;
    }
    i = words.length * 4;
  }
  for (; i < data.length; i++) if (data[i]) count++;
  return count;
}

type IslandCells = Pick<Island, 'data' | 'size' | 'voxelSize'>;

/** A line segment between a column's extreme vertices contains all the other vertices in it. */
export function columnHullPoints(positions: Float32Array, size: Vec3, voxelSize: number): Float32Array {
  const axis = size.indexOf(Math.max(...size));
  const u = (axis + 1) % 3, v = (axis + 2) % 3;
  const width = size[u] + 1, columns = width * (size[v] + 1);
  const low = new Int32Array(columns).fill(-1), high = new Int32Array(columns).fill(-1);
  let count = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const column = Math.round(positions[i + u] / voxelSize) + width * Math.round(positions[i + v] / voxelSize);
    if (low[column] === -1) {
      low[column] = high[column] = i;
      count++;
      continue;
    }
    if (positions[i + axis] < positions[low[column] + axis]) low[column] = i;
    if (positions[i + axis] > positions[high[column] + axis]) high[column] = i;
  }
  const points = new Float32Array(count * 6);
  let out = 0;
  for (let column = 0; column < columns; column++) {
    const first = low[column], last = high[column];
    if (first === -1) continue;
    points[out++] = positions[first];
    points[out++] = positions[first + 1];
    points[out++] = positions[first + 2];
    if (first === last) continue;
    points[out++] = positions[last];
    points[out++] = positions[last + 1];
    points[out++] = positions[last + 2];
  }
  return points.subarray(0, out);
}

function* fillIslandGrid(grid: SparseGrid, { data, size }: IslandCells, keepGlass: boolean): Generator<void> {
  const [width, height, depth] = size;
  let filled = 0;
  for (let cz = 0; cz < depth; cz += CHUNK) for (let cy = 0; cy < height; cy += CHUNK) for (let cx = 0; cx < width; cx += CHUNK) {
    const chunk = new Uint8Array(CHUNK ** 3);
    const run = Math.min(CHUNK, width - cx);
    for (let z = cz; z < Math.min(cz + CHUNK, depth); z++) for (let y = cy; y < Math.min(cy + CHUNK, height); y++) {
      const i = cx + width * (y + height * z);
      chunk.set(data.subarray(i, i + run), CHUNK * (y - cy + CHUNK * (z - cz)));
    }
    if (!keepGlass) {
      for (let i = 0; i < chunk.length; i++) if (MATERIALS[chunk[i]].shatters) chunk[i] = 0;
    }
    if (chunk.some((m) => m !== 0)) grid.setChunk(cx / CHUNK, cy / CHUNK, cz / CHUNK, chunk);
    if (++filled % 32 === 0) yield;
  }
}

export function meshIsland(island: IslandCells, keepGlass = true): MeshBuffers {
  const grid = new SparseGrid(island.voxelSize, [0, 0, 0], island.size);
  const filling = fillIslandGrid(grid, island, keepGlass);
  while (!filling.next().done) { /* the worker can finish the whole island before replying */ }
  const mesh = meshGrid(grid);
  const normals = new Int8Array(mesh.positions.length / 3 * 4);
  packNormals(mesh.normals, normals, 0);
  return { ...mesh, normals };
}

function packNormals(source: Int8Array, normals: Int8Array, vertex: number): void {
  // Four-byte vertex strides avoid conversion in ANGLE's Metal backend.
  for (let read = 0, write = vertex * 4; read < source.length; read += 3, write += 4) {
    normals[write] = source[read];
    normals[write + 1] = source[read + 1];
    normals[write + 2] = source[read + 2];
  }
}

/** Fractures originate on the main thread. Yield after each chunk so they can span physics steps. */
export function* meshFracture(island: IslandCells): Generator<void, MeshBuffers> {
  const grid = new SparseGrid(island.voxelSize, [0, 0, 0], island.size);
  yield* fillIslandGrid(grid, island, true);
  const chunks: MeshBuffers[] = [];
  let components = 0, indexCount = 0;
  for (const key of grid.chunkKeys()) {
    const chunk = meshChunk(grid, ...grid.unkey(key));
    chunks.push(chunk);
    components += chunk.positions.length;
    indexCount += chunk.indices.length;
    yield;
  }
  const positions = new Float32Array(components), normals = new Int8Array(components / 3 * 4);
  const colors = new Uint8Array(normals.length), indices = new Uint32Array(indexCount);
  let vertex = 0, index = 0;
  for (const chunk of chunks) {
    positions.set(chunk.positions, vertex * 3);
    packNormals(chunk.normals, normals, vertex);
    colors.set(chunk.colors, vertex * 4);
    for (const i of chunk.indices) indices[index++] = i + vertex;
    vertex += chunk.positions.length / 3;
    yield;
  }
  return { positions, normals, colors, indices };
}

export function debrisMesh(
  { positions, normals, colors, indices }: MeshBuffers, material: Material, texOrigin: Vec3, extent?: Vec3,
): Mesh {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  const texPos = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    texPos[i] = positions[i] + texOrigin[0];
    texPos[i + 1] = positions[i + 1] + texOrigin[1];
    texPos[i + 2] = positions[i + 2] + texOrigin[2];
  }
  geometry.setAttribute('texPos', new BufferAttribute(texPos, 3));
  geometry.setAttribute('normal', new BufferAttribute(normals, 4));
  geometry.setAttribute('color', new BufferAttribute(colors, 4, true));
  geometry.setIndex(new BufferAttribute(indices, 1));
  if (extent) geometry.boundingBox = new Box3(new Vector3(), new Vector3(...extent));
  else geometry.computeBoundingBox();
  geometry.boundingSphere = geometry.boundingBox!.getBoundingSphere(new Sphere());
  const mesh = new Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** A bounded compound for large debris. Start at 2 m and coarsen further for complex silhouettes. */
export function coarseBoxes({ data, size: [width, height, depth], voxelSize }: IslandCells, limit = 96) {
  let counts: Uint32Array | undefined;
  for (let stride = Math.ceil(2 / voxelSize); ; stride *= 2) {
    const nx = Math.ceil(width / stride), ny = Math.ceil(height / stride), nz = Math.ceil(depth / stride);
    if (nx * ny * nz > 65_536) continue;
    const next = new Uint32Array(nx * ny * nz);
    if (counts) {
      const px = Math.ceil(width / (stride / 2)), py = Math.ceil(height / (stride / 2)), pz = Math.ceil(depth / (stride / 2));
      let i = 0;
      for (let z = 0; z < pz; z++) for (let y = 0; y < py; y++) for (let x = 0; x < px; x++) {
        next[(x >> 1) + nx * ((y >> 1) + ny * (z >> 1))] += counts[i++];
      }
    } else {
      const column = Uint32Array.from({ length: width }, (_, x) => Math.floor(x / stride));
      const words = data.byteOffset % 4 === 0
        ? new Uint32Array(data.buffer, data.byteOffset, Math.floor(data.length / 4)) : null;
      for (let z = 0; z < depth; z++) for (let y = 0; y < height; y++) {
        const row = width * (y + height * z);
        const cellRow = nx * (Math.floor(y / stride) + ny * Math.floor(z / stride));
        let x = 0;
        if (words) {
          for (; x < width && (row + x) % 4 !== 0; x++) if (data[row + x]) next[cellRow + column[x]]++;
          for (; x + 4 <= width; x += 4) {
            if (!words[(row + x) >>> 2]) continue;
            for (let k = x; k < x + 4; k++) if (data[row + k]) next[cellRow + column[k]]++;
          }
        }
        for (; x < width; x++) if (data[row + x]) next[cellRow + column[x]]++;
      }
    }
    counts = next;
    const occupied = new Uint8Array(counts.length);
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const i = x + nx * (y + ny * z);
      const volume = Math.min(stride, width - x * stride) * Math.min(stride, height - y * stride) * Math.min(stride, depth - z * stride);
      if (counts[i] * 4 >= volume) occupied[i] = 1;
    }
    // Very thin debris can fall below 25% everywhere. Keep its occupied cells in that case.
    if (!occupied.includes(1)) for (let i = 0; i < counts.length; i++) if (counts[i]) occupied[i] = 1;
    const boxes = [];
    for (const box of debrisBoxes(occupied, [nx, ny, nz], stride * voxelSize)) {
      boxes.push(box);
      if (boxes.length > limit) break;
    }
    if (boxes.length > limit) continue;
    const extent = [width * voxelSize, height * voxelSize, depth * voxelSize];
    for (const { center, half } of boxes) for (let axis = 0; axis < 3; axis++) {
      const excess = Math.max(0, center[axis] + half[axis] - extent[axis]);
      center[axis] -= excess / 2;
      half[axis] -= excess / 2;
    }
    return boxes;
  }
}

/** Pack equal-density solid cells into disjoint cuboids. Their masses add up to the voxel mass. */
export function* debrisBoxes(data: Uint8Array, [width, height, depth]: Vec3, voxelSize: number) {
  const cells = data.slice();
  const plane = width * height;
  for (let z = 0; z < depth; z++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const start = x + width * y + plane * z;
    const m = cells[start];
    if (!m) continue;

    let x1 = x + 1;
    while (x1 < width && cells[start + x1 - x] === m) x1++;
    const run = x1 - x;
    const sameRow = (i: number) => {
      for (let k = 0; k < run; k++) if (cells[i + k] !== m) return false;
      return true;
    };
    let y1 = y + 1;
    while (y1 < height && sameRow(start + (y1 - y) * width)) y1++;
    let z1 = z + 1;
    expand: while (z1 < depth) {
      for (let row = y; row < y1; row++) {
        if (!sameRow(start + (row - y) * width + (z1 - z) * plane)) break expand;
      }
      z1++;
    }
    for (let slice = z; slice < z1; slice++) for (let row = y; row < y1; row++) {
      const i = x + row * width + slice * plane;
      cells.fill(0, i, i + run);
    }
    const center: Vec3 = [(x + x1) * voxelSize / 2, (y + y1) * voxelSize / 2, (z + z1) * voxelSize / 2];
    const half: Vec3 = [run * voxelSize / 2, (y1 - y) * voxelSize / 2, (z1 - z) * voxelSize / 2];
    yield { center, half, mass: MATERIALS[m].density * run * (y1 - y) * (z1 - z) };
  }
}
