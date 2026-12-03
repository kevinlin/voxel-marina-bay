import { readFileSync } from 'node:fs';
import RAPIER from '@dimforge/rapier3d-compat';
import { Mesh, MeshBasicMaterial, Scene } from 'three';
import { expect, it } from 'vitest';
import { ZONE } from '../../src/config';
import { CHARGE, outlineRing, throughDepth } from '../../src/game/tools';
import { project } from '../../src/geo/project';
import { IR2, ir2 } from '../../src/landmarks/ir2';
import { gridDims } from '../../src/sim/client';
import { carve } from '../../src/sim/collapse';
import { Debris } from '../../src/sim/debris';
import { createSimCore } from '../../src/sim/sim.worker';
import { StaticColliders } from '../../src/sim/static-colliders';
import type { CarveShape, Footprint, GroundData } from '../../src/types';
import { CHUNK, SparseGrid } from '../../src/voxel/grid';
import { VoxelWriter } from '../../src/voxel/writer';
import { inFootprint } from '../../src/world/registry';

const LOWER_HULL = 222;
const CHARGES = 24;

function buildIr2(): SparseGrid {
  const grid = new SparseGrid(ZONE.voxel, ZONE.min, gridDims(ZONE, ZONE.voxel));
  const { lat, lon, rotY } = ir2.placement;
  const [x, z] = project(lat, lon);
  ir2.build(new VoxelWriter(grid, [x, 0, z], rotY));
  return grid;
}

function standingTop(grid: SparseGrid, outline?: Footprint, threshold = -Infinity): number {
  const [ox, oy, oz] = grid.origin, s = grid.voxelSize;
  let top = -Infinity;
  for (const key of grid.chunkKeys()) {
    const [cx, cy, cz] = grid.unkey(key);
    if (oy + (cy + 1) * CHUNK * s <= Math.max(top, threshold)) continue;
    const data = grid.getChunk(cx, cy, cz)!;
    for (let i = 0; i < data.length; i++) {
      if (!data[i]) continue;
      const y = oy + (cy * CHUNK + (i >> 5 & 31) + 1) * s;
      if (y <= top || y <= threshold) continue;
      const x = ox + (cx * CHUNK + (i & 31) + 0.5) * s;
      const z = oz + (cz * CHUNK + (i >> 10) + 0.5) * s;
      if (!outline || inFootprint(outline, x, z)) top = y;
    }
  }
  return top;
}

// texPos preserves each fragment's original coordinates through debris fracture, including after it leaves the plot.
function crownTracker(scene: Scene): () => number {
  const points = new WeakMap<Mesh, number[]>();
  return () => {
    let top = -Infinity;
    for (const mesh of scene.children) {
      if (!(mesh instanceof Mesh)) continue;
      let crown = points.get(mesh);
      if (!crown) {
        crown = [];
        const p = mesh.geometry.getAttribute('position');
        const original = mesh.geometry.getAttribute('texPos');
        for (let i = 0; i < p.count; i++) {
          if (original.getY(i) >= LOWER_HULL) crown.push(p.getX(i), p.getY(i), p.getZ(i));
        }
        // A face spanning the cut plane also contributes the edge where it enters the crown.
        const indices = mesh.geometry.getIndex()!;
        for (let i = 0; i < indices.count; i += 3) for (let edge = 0; edge < 3; edge++) {
          const a = indices.getX(i + edge), b = indices.getX(i + (edge + 1) % 3);
          const ay = original.getY(a), by = original.getY(b);
          if ((ay < LOWER_HULL) === (by < LOWER_HULL)) continue;
          const t = (LOWER_HULL - ay) / (by - ay);
          crown.push(p.getX(a) + t * (p.getX(b) - p.getX(a)), p.getY(a) + t * (p.getY(b) - p.getY(a)),
            p.getZ(a) + t * (p.getZ(b) - p.getZ(a)));
        }
        points.set(mesh, crown);
      }
      mesh.updateMatrix();
      const m = mesh.matrix.elements;
      for (let i = 0; i < crown.length; i += 3) {
        top = Math.max(top, m[1] * crown[i] + m[5] * crown[i + 1] + m[9] * crown[i + 2] + m[13]);
      }
    }
    return top;
  };
}

it('a base ring of 24 charges brings the tower down', async () => {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const scene = new Scene(), material = new MeshBasicMaterial();
  const debris = new Debris(RAPIER, world, scene, material);
  const ground = JSON.parse(readFileSync('public/data/ground.json', 'utf8')) as GroundData;
  const statics = new StaticColliders(RAPIER, world, ground);
  const mirror = new SparseGrid(ZONE.voxel, ZONE.min, gridDims(ZONE, ZONE.voxel));
  const crownTop = crownTracker(scene);
  const tower: Footprint = {
    osm: 'way/1229470019', outer: IR2.towerOutline, holes: [], height: IR2.top, minHeight: 0, kind: 'part', seed: 0,
  };
  const core = createSimCore({ build: buildIr2, post(reply) {
    for (const { key, data } of reply.chunks) mirror.setChunk(...mirror.unkey(key), data);
    statics.applyChunks(mirror, mirror.takeDirty());
    if (reply.t !== 'carved') return;
    const b = reply.result.removedBounds;
    if (b) debris.wakeInBox(b.min, b.max);
    for (const island of reply.islands) debris.spawn(island);
  } });

  try {
    core.handle({ t: 'init', gen: 0, zone: ZONE });
    debris.step(1 / 60);
    const initialTop = standingTop(mirror, undefined, LOWER_HULL);
    expect(initialTop).toBe(IR2.top);

    const ring = outlineRing(core.grid, IR2.towerOutline, CHARGES);
    expect(ring).toHaveLength(CHARGES);
    const cuts = ring.map(({ p, n }): CarveShape => ({
      kind: 'slot', c: p, normal: n, width: CHARGE.width, height: CHARGE.height,
      depth: throughDepth(core.grid, p, n, CHARGE.width, CHARGE.maxDepth),
    }));
    const trial = new SparseGrid(mirror.voxelSize, mirror.origin, mirror.dims);
    for (const key of mirror.chunkKeys()) {
      const chunk = mirror.unkey(key);
      trial.setChunk(...chunk, mirror.getChunk(...chunk)!.slice());
    }
    for (const [i, shape] of cuts.entries()) {
      expect(carve(trial, shape).removed, `charge ${i + 1}`).toBeGreaterThan(0);
    }

    core.handle({ t: 'carve', gen: 0, id: 1, shapes: cuts, cause: 'charge' });
    let id = 1, dropAt: number | undefined;
    let highest = initialTop;
    for (let step = 1; step <= 20 * 60; step++) {
      const shapes = debris.step(1 / 60);
      if (shapes.length) core.handle({ t: 'carve', gen: 0, id: ++id, shapes, cause: 'impact' });
      if (step % 30 !== 0) continue;
      highest = Math.max(crownTop(), standingTop(mirror, undefined, LOWER_HULL));
      if (Number.isFinite(highest) && initialTop - highest >= 30) dropAt ??= step / 60;
    }
    const standing = standingTop(mirror, tower);
    console.info('IR2 fall', { charges: CHARGES, dropAt, crownAt20s: highest, standingAt20s: standing });
    expect(dropAt ?? Infinity).toBeLessThanOrEqual(10);
    expect(Number.isFinite(highest)).toBe(true);
    expect(highest).toBeLessThanOrEqual(60);
    expect(standing).toBeLessThanOrEqual(100);
  } finally {
    debris.clear();
    statics.clear();
    world.free();
    material.dispose();
  }
}, 150_000);
