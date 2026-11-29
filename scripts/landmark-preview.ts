// Orthographic previews of one landmark without a browser: builds it into a voxel grid and writes depth-shaded
// silhouettes seen from the north, east, south, west and above.
// Usage: npx tsx scripts/landmark-preview.ts <landmarkId> [voxelSize=0.5]  ->  .handoff/preview/<id>-<view>.png
import { mkdirSync } from 'node:fs';
import sharp from 'sharp';
import { project } from '../src/geo/project';
import { SparseGrid } from '../src/voxel/grid';
import { MATERIALS } from '../src/voxel/materials';
import { VoxelWriter } from '../src/voxel/writer';
import { ALL_LANDMARKS } from '../src/world/registry';

const [id, vsArg] = process.argv.slice(2);
const landmark = ALL_LANDMARKS.find((l) => l.id === id);
if (!landmark) {
  console.error(`unknown landmark "${id}". Known: ${ALL_LANDMARKS.map((l) => l.id).join(', ')}`);
  process.exit(1);
}
const vs = Number(vsArg ?? 0.5);
const HALF = 700; // metres around the placement; the grid only allocates chunks the landmark touches
const Y: [number, number] = [-8, 300];
const [px, pz] = project(landmark.placement.lat, landmark.placement.lon);
const origin: [number, number, number] = [Math.floor(px) - HALF, Y[0], Math.floor(pz) - HALF];
const grid = new SparseGrid(vs, origin, [(2 * HALF) / vs, (Y[1] - Y[0]) / vs, (2 * HALF) / vs]);
landmark.build(new VoxelWriter(grid, [px, 0, pz], landmark.placement.rotY));

// Collect solid voxels once: index triples and material.
const cells: number[] = [];
let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
for (const key of grid.chunkKeys()) {
  const [cx, cy, cz] = grid.unkey(key);
  const data = grid.getChunk(cx, cy, cz)!;
  for (let i = 0; i < data.length; i++) {
    const m = data[i];
    if (!m) continue;
    const x = cx * 32 + (i & 31), y = cy * 32 + ((i >> 5) & 31), z = cz * 32 + (i >> 10);
    cells.push(x, y, z, m);
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
}
if (!cells.length) {
  console.error(`${id}: no voxels`);
  process.exit(1);
}

// A view maps a voxel to (u right, v down, depth from the viewer).
type View = { name: string; w: number; h: number; map: (x: number, y: number, z: number) => [number, number, number] };
const X = x1 - x0 + 1, H = y1 - y0 + 1, Z = z1 - z0 + 1;
const views: View[] = [
  { name: 'north', w: X, h: H, map: (x, y, z) => [x1 - x, y1 - y, z - z0] }, // viewer north (-z) looking south
  { name: 'south', w: X, h: H, map: (x, y, z) => [x - x0, y1 - y, z1 - z] },
  { name: 'east', w: Z, h: H, map: (x, y, z) => [z1 - z, y1 - y, x1 - x] }, // viewer east (+x) looking west
  { name: 'west', w: Z, h: H, map: (x, y, z) => [z - z0, y1 - y, x - x0] },
  { name: 'top', w: X, h: Z, map: (x, y, z) => [x - x0, z - z0, y1 - y] }, // north up
];

const outDir = '.handoff/preview';
mkdirSync(outDir, { recursive: true });
const MAX = 2048;
for (const v of views) {
  const depth = new Float32Array(v.w * v.h).fill(Infinity);
  const mat = new Uint8Array(v.w * v.h);
  for (let i = 0; i < cells.length; i += 4) {
    const [u, w, d] = v.map(cells[i], cells[i + 1], cells[i + 2]);
    const k = w * v.w + u;
    if (d < depth[k]) { depth[k] = d; mat[k] = cells[i + 3]; }
  }
  let dMax = 1;
  for (const d of depth) if (d !== Infinity && d > dMax) dMax = d;
  const rgb = Buffer.alloc(v.w * v.h * 3, 235); // light background
  for (let k = 0; k < depth.length; k++) {
    if (depth[k] === Infinity) continue;
    const shade = 1 - 0.6 * (depth[k] / dMax);
    const c = MATERIALS[mat[k]]?.rgb ?? [255, 0, 255];
    for (let ch = 0; ch < 3; ch++) rgb[k * 3 + ch] = Math.round(c[ch] * shade);
  }
  const scale = Math.min(4, MAX / Math.max(v.w, v.h)); // 4 px per voxel, longest side at most MAX
  const file = `${outDir}/${id}-${v.name}.png`;
  await sharp(rgb, { raw: { width: v.w, height: v.h, channels: 3 } })
    .resize(Math.max(1, Math.round(v.w * scale)), Math.max(1, Math.round(v.h * scale)), { kernel: 'nearest', fit: 'fill' })
    .png()
    .toFile(file);
  console.log(file);
}
console.log(`${id}: ${(cells.length / 4).toLocaleString()} voxels at ${vs} m, extent ${(X * vs).toFixed(1)} x ${(H * vs).toFixed(1)} x ${(Z * vs).toFixed(1)} m (x, y, z)`);
