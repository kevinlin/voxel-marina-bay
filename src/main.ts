// T6 demo scene: sky, sun shadows, ground + bay water, and one MBS-sized test block.
// T7 takes this file over (world load); T16 owns it after that.
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { ChunkUpdate, GroundData, Vec3 } from './types';
import { buildGround } from './render/ground';
import { ChunkMeshes } from './render/chunks';
import { createScene } from './render/scene';
import { createVoxelMaterial } from './render/voxel-material';
import { SparseGrid } from './voxel/grid';
import { M } from './voxel/materials';
import { meshChunk } from './voxel/mesher';
import { VoxelWriter } from './voxel/writer';

const canvas = document.getElementById('game') as HTMLCanvasElement;

/** Three 55-floor towers joined by a 340 m deck at 191-200 m: the size of the real thing, not its shape. */
function buildTestBlock(): SparseGrid {
  const grid = new SparseGrid(0.5, [-200, 0, -60], [800, 420, 160]);
  const w = new VoxelWriter(grid);
  const FLOOR = 3.5;
  const tower = (t: VoxelWriter) => {
    t.box([-25, 1, -20], [25, 2, 20], M.Anchor);
    t.box([-6, 2, -6], [6, 195, 6], M.Concrete); // core
    for (let f = 0; f < 55; f++) {
      const y = 2 + f * FLOOR;
      t.box([-25, y, -20], [25, y + 0.5, 20], M.Concrete); // slab
      // glass curtain wall with a frame band at each floor line
      t.box([-25, y + 0.5, -20], [25, y + 3, -19.5], M.Glass);
      t.box([-25, y + 0.5, 19.5], [25, y + 3, 20], M.Glass);
      t.box([-25, y + 0.5, -19.5], [-24.5, y + 3, 19.5], M.Glass);
      t.box([24.5, y + 0.5, -19.5], [25, y + 3, 19.5], M.Glass);
      t.box([-25, y + 3, -20], [25, y + FLOOR, -19.5], M.Frame);
      t.box([-25, y + 3, 19.5], [25, y + FLOOR, 20], M.Frame);
    }
    for (let x = -25; x <= 24; x += 6) {
      t.box([x, 2, -20], [x + 1, 194.5, -19], M.Concrete); // perimeter columns
      t.box([x, 2, 19], [x + 1, 194.5, 20], M.Concrete);
    }
  };
  for (const x of [-110, 0, 110]) tower(w.at([x, 0, 0]));
  // SkyPark: steel underside, concrete body, white top, pool and planting
  w.box([-170, 191, -19], [170, 193, 19], M.Steel);
  w.box([-170, 193, -19], [170, 199, 19], M.Concrete);
  w.box([-170, 199, -19], [170, 199.5, 19], M.White);
  w.box([-45, 199, -6], [45, 199.5, 6], M.Glass);
  for (let x = -160; x <= 160; x += 18) w.box([x, 199.5, -17], [x + 3, 202, -14], M.Foliage);
  return grid;
}

function meshAll(grid: SparseGrid): ChunkUpdate[] {
  return grid.chunkKeys().map((key) => {
    const [cx, cy, cz] = grid.unkey(key);
    return { key, mesh: meshChunk(grid, cx, cy, cz) };
  });
}

async function main() {
  const kit = createScene(canvas);
  kit.renderer.info.autoReset = false; // count draw calls across the whole frame, including the water reflection pass

  const ground = (await (await fetch(`${import.meta.env.BASE_URL}data/ground.json`)).json()) as GroundData;
  kit.attachGround(buildGround(ground));

  const material = createVoxelMaterial(0.5);
  kit.useShadows(material);
  const t0 = performance.now();
  const grid = buildTestBlock();
  const t1 = performance.now();
  const updates = meshAll(grid);
  const t2 = performance.now();
  const chunks = new ChunkMeshes(kit.scene, material);
  chunks.apply(updates);
  const t3 = performance.now();
  console.info(
    `test block: ${grid.count().toLocaleString()} voxels, ${updates.length} chunks; build ${(t1 - t0).toFixed(0)} ms, ` +
      `mesh ${(t2 - t1).toFixed(0)} ms, upload ${(t3 - t2).toFixed(0)} ms, ${chunks.drawCalls()} region draw calls`,
  );

  // camera: ?cam=x,y,z,tx,ty,tz overrides the default view (used for screenshots)
  const q = new URLSearchParams(location.search).get('cam')?.split(',').map(Number);
  const cam: Vec3 = q && q.length >= 3 ? [q[0], q[1], q[2]] : [300, 160, -420];
  const target: Vec3 = q && q.length >= 6 ? [q[3], q[4], q[5]] : [-20, 40, -20];
  kit.camera.position.set(...cam);
  const controls = new OrbitControls(kit.camera, canvas);
  controls.target.set(...target);
  controls.enableDamping = true;
  controls.maxDistance = 3000;
  controls.update();

  const FRAMES = 600;
  const frameMs = new Float32Array(FRAMES);
  let frameCount = 0;
  let drawCalls = 0;
  let last = performance.now();
  const frame = (now: number) => {
    const dt = Math.min((now - last) / 1000, 0.1);
    frameMs[frameCount++ % FRAMES] = (now - last);
    last = now;
    controls.update();
    kit.update(dt);
    kit.renderer.info.reset();
    kit.render();
    drawCalls = kit.renderer.info.render.calls;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  // measurement hook for the screenshot/perf script
  (window as unknown as { __demo: unknown }).__demo = {
    ready: true,
    stats: () => ({
      drawCalls,
      triangles: kit.renderer.info.render.triangles,
      regionDrawCalls: chunks.drawCalls(),
      pixelRatio: kit.quality.pixelRatio,
      frames: Math.min(frameCount, FRAMES),
      frameMs: Array.from(frameMs.subarray(0, Math.min(frameCount, FRAMES))),
    }),
  };
}

void main();
