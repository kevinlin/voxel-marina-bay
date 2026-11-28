import { BufferAttribute, BufferGeometry, Mesh, type Material } from 'three';
import type { Vec3 } from '../types';
import { CHUNK, SparseGrid } from '../voxel/grid';
import { MATERIALS } from '../voxel/materials';
import { meshGrid } from '../voxel/mesher';

export function debrisMesh(data: Uint8Array, size: Vec3, voxelSize: number, material: Material): Mesh {
  const grid = new SparseGrid(voxelSize, [0, 0, 0], size);
  const [width, height, depth] = size;
  for (let cz = 0; cz < depth; cz += CHUNK) for (let cy = 0; cy < height; cy += CHUNK) for (let cx = 0; cx < width; cx += CHUNK) {
    const chunk = new Uint8Array(CHUNK ** 3);
    const run = Math.min(CHUNK, width - cx);
    for (let z = cz; z < Math.min(cz + CHUNK, depth); z++) for (let y = cy; y < Math.min(cy + CHUNK, height); y++) {
      const i = cx + width * (y + height * z);
      chunk.set(data.subarray(i, i + run), CHUNK * (y - cy + CHUNK * (z - cz)));
    }
    if (chunk.some((m) => m !== 0)) grid.setChunk(cx / CHUNK, cy / CHUNK, cz / CHUNK, chunk);
  }

  const { positions, normals, colors, indices } = meshGrid(grid);
  const geometry = new BufferGeometry();
  // Four-byte vertex strides match the static voxel renderer's WebGL attributes.
  const normal = new Int8Array(positions.length / 3 * 4);
  const color = new Uint8Array(normal.length);
  for (let v = 0; v < normal.length / 4; v++) {
    const from = v * 3, to = v * 4;
    for (let i = 0; i < 3; i++) {
      normal[to + i] = normals[from + i];
      color[to + i] = colors[from + i];
    }
    color[to + 3] = 255;
  }
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 4));
  geometry.setAttribute('color', new BufferAttribute(color, 4, true));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const mesh = new Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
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
