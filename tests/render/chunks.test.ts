import { describe, expect, it } from 'vitest';
import { BufferGeometry, Mesh, MeshBasicMaterial, Scene } from 'three';
import { ChunkMeshes, regionOfChunk } from '../../src/render/chunks';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { meshChunk } from '../../src/voxel/mesher';
import type { ChunkUpdate, MeshBuffers } from '../../src/types';

const keyer = new SparseGrid(0.5, [0, 0, 0], [1024, 1024, 1024]);
const key = (cx: number, cy: number, cz: number) => keyer.key(cx, cy, cz);

/** `n` unit quads laid out along x starting at (x0, y0, z0): the same layout the mesher emits (4 verts, 6 indices each). */
function quads(n: number, x0 = 0, y0 = 0, z0 = 0): MeshBuffers {
  const positions = new Float32Array(n * 12);
  const normals = new Int8Array(n * 12);
  const colors = new Uint8Array(n * 16).fill(200);
  const indices = new Uint32Array(n * 6);
  for (let q = 0; q < n; q++) {
    const x = x0 + q;
    positions.set([x, y0, z0, x + 1, y0, z0, x + 1, y0 + 1, z0, x, y0 + 1, z0], q * 12);
    for (let v = 0; v < 4; v++) {
      normals[q * 12 + v * 3 + 2] = 1;
      colors[q * 16 + v * 4 + 3] = M.Concrete + q % 2;
    }
    indices.set([0, 1, 2, 0, 2, 3].map((i) => i + q * 4), q * 6);
  }
  return { positions, normals, colors, indices };
}

const EMPTY: MeshBuffers = {
  positions: new Float32Array(0),
  normals: new Int8Array(0),
  colors: new Uint8Array(0),
  indices: new Uint32Array(0),
};

function setup(regionSize?: number) {
  const scene = new Scene();
  const material = new MeshBasicMaterial();
  const meshes = new ChunkMeshes(scene, material, regionSize);
  const regionMeshes = () => scene.children.filter((c): c is Mesh => (c as Mesh).isMesh === true);
  return { scene, material, meshes, regionMeshes };
}

describe('regionOfChunk', () => {
  it('maps chunk (5,1,9) to region (1,0,2) with 4x4x4-chunk regions', () => {
    expect(regionOfChunk(5, 1, 9, 4)).toEqual([1, 0, 2]);
  });

  it('puts chunks 0..3 in region 0 and chunk 4 in region 1 on every axis', () => {
    expect(regionOfChunk(3, 3, 3, 4)).toEqual([0, 0, 0]);
    expect(regionOfChunk(4, 4, 4, 4)).toEqual([1, 1, 1]);
  });

  it('honours a different region size', () => {
    expect(regionOfChunk(5, 1, 9, 2)).toEqual([2, 0, 4]);
  });
});

describe('ChunkMeshes', () => {
  it('merges chunks of one region into a single mesh and counts one draw call', () => {
    const { meshes, regionMeshes } = setup();
    meshes.apply([
      { key: key(4, 0, 0), mesh: quads(2) },
      { key: key(5, 1, 3), mesh: quads(3, 0, 0, 1) },
    ]);
    expect(meshes.drawCalls()).toBe(1);
    const [mesh] = regionMeshes();
    expect(mesh.geometry.getAttribute('position').count).toBe(20); // 5 quads x 4 verts
    expect(mesh.geometry.getIndex()!.count).toBe(30);
  });

  it('keeps chunks of different regions in different meshes', () => {
    const { meshes } = setup();
    meshes.apply([
      { key: key(0, 0, 0), mesh: quads(1) },
      { key: key(3, 3, 3), mesh: quads(1) },
      { key: key(4, 0, 0), mesh: quads(1) },
      { key: key(0, 0, 4), mesh: quads(1) },
    ]);
    expect(meshes.drawCalls()).toBe(3);
  });

  it('offsets indices so merged chunks do not share vertices', () => {
    const { meshes, regionMeshes } = setup();
    meshes.apply([
      { key: key(0, 0, 0), mesh: quads(1, 0, 0, 0) },
      { key: key(1, 0, 0), mesh: quads(1, 100, 0, 0) },
    ]);
    const geo = regionMeshes()[0].geometry;
    const idx = geo.getIndex()!;
    const pos = geo.getAttribute('position');
    expect(idx.count).toBe(12);
    // chunks are merged in apply order: the first quad's triangles use the x < 50 vertices, the second's the x >= 50 ones
    for (let t = 0; t < idx.count; t++) {
      const x = pos.getX(idx.getX(t));
      if (t < 6) expect(x).toBeLessThan(50);
      else expect(x).toBeGreaterThanOrEqual(100);
    }
  });

  it('removes a chunk contribution when its update has no mesh', () => {
    const { meshes, regionMeshes } = setup();
    meshes.apply([
      { key: key(4, 0, 0), mesh: quads(2) },
      { key: key(5, 0, 0), mesh: quads(3) },
    ]);
    meshes.apply([{ key: key(4, 0, 0) }]);
    expect(meshes.drawCalls()).toBe(1);
    expect(regionMeshes()[0].geometry.getAttribute('position').count).toBe(12);
  });

  it('removes the region mesh and disposes its geometry when the last chunk empties', () => {
    const { meshes, scene, regionMeshes } = setup();
    meshes.apply([{ key: key(4, 0, 0), mesh: quads(2) }]);
    const geo = regionMeshes()[0].geometry;
    let disposed = 0;
    geo.addEventListener('dispose', () => disposed++);
    meshes.apply([{ key: key(4, 0, 0) }]);
    expect(meshes.drawCalls()).toBe(0);
    expect(scene.children).toHaveLength(0);
    expect(disposed).toBe(1);
  });

  it('treats a mesh with zero indices as empty', () => {
    const { meshes, scene } = setup();
    meshes.apply([{ key: key(0, 0, 0), mesh: EMPTY }]);
    expect(meshes.drawCalls()).toBe(0);
    expect(scene.children).toHaveLength(0);
  });

  it('drawCalls equals the number of non-empty regions after mixed updates', () => {
    const { meshes } = setup();
    const updates: ChunkUpdate[] = [];
    for (let rx = 0; rx < 3; rx++) for (let rz = 0; rz < 2; rz++) updates.push({ key: key(rx * 4 + 1, 0, rz * 4), mesh: quads(1) });
    meshes.apply(updates);
    expect(meshes.drawCalls()).toBe(6);
    meshes.apply([{ key: key(1, 0, 0) }, { key: key(5, 0, 0), mesh: EMPTY }, { key: key(9, 0, 4), mesh: quads(2) }]);
    expect(meshes.drawCalls()).toBe(4);
  });

  it('rebuilds only the region that changed and disposes the replaced geometry', () => {
    const { meshes, regionMeshes } = setup();
    meshes.apply([
      { key: key(0, 0, 0), mesh: quads(1) },
      { key: key(4, 0, 0), mesh: quads(1) },
    ]);
    const [a, b] = regionMeshes();
    const keepGeo = (m: Mesh) => m.geometry;
    const aGeo = keepGeo(a);
    const bGeo = keepGeo(b);
    const events: string[] = [];
    aGeo.addEventListener('dispose', () => events.push('a'));
    bGeo.addEventListener('dispose', () => events.push('b'));
    meshes.apply([{ key: key(1, 0, 0), mesh: quads(1, 10, 0, 0) }]); // region (0,0,0)
    expect(events).toEqual(['a']);
    expect(regionMeshes()).toHaveLength(2);
    expect(b.geometry).toBe(bGeo);
  });

  it('computes a bounding sphere so frustum culling works', () => {
    const { meshes, regionMeshes } = setup();
    meshes.apply([{ key: key(0, 0, 0), mesh: quads(1, 100, 50, 200) }]);
    const geo: BufferGeometry = regionMeshes()[0].geometry;
    expect(geo.boundingSphere).not.toBeNull();
    expect(geo.boundingSphere!.center.x).toBeCloseTo(100.5, 5);
    expect(geo.boundingSphere!.center.y).toBeCloseTo(50.5, 5);
    expect(geo.boundingSphere!.radius).toBeGreaterThan(0.5);
    expect(regionMeshes()[0].frustumCulled).toBe(true);
  });

  it('shares the one material across all region meshes', () => {
    const { meshes, material, regionMeshes } = setup();
    meshes.apply([
      { key: key(0, 0, 0), mesh: quads(1) },
      { key: key(4, 0, 0), mesh: quads(1) },
    ]);
    for (const m of regionMeshes()) expect(m.material).toBe(material);
  });

  it('uploads colours as normalised bytes and normals as signed bytes', () => {
    const { meshes, regionMeshes } = setup();
    meshes.apply([{ key: key(0, 0, 0), mesh: quads(1) }]);
    const geo = regionMeshes()[0].geometry;
    const color = geo.getAttribute('color');
    expect(color.array).toBeInstanceOf(Uint8Array);
    expect(color.normalized).toBe(true);
    expect(color.itemSize).toBe(4);
    const normal = geo.getAttribute('normal');
    expect(normal.array).toBeInstanceOf(Int8Array);
    expect(normal.normalized).toBe(false);
    expect(normal.getZ(0)).toBe(1);
  });

  it('preserves all four colour bytes when it merges chunks', () => {
    const { meshes, regionMeshes } = setup();
    const a = quads(1), b = quads(2);
    meshes.apply([{ key: key(0, 0, 0), mesh: a }, { key: key(1, 0, 0), mesh: b }]);
    expect(regionMeshes()[0].geometry.getAttribute('color').array).toEqual(
      new Uint8Array([...a.colors, ...b.colors]),
    );
  });

  it('meshes produced by the real mesher round-trip: two voxels in adjacent chunks, one region', () => {
    const grid = new SparseGrid(0.5, [0, 0, 0], [128, 128, 128]);
    grid.set(31, 0, 0, M.Concrete);
    grid.set(32, 0, 0, M.Concrete);
    const { meshes, regionMeshes } = setup();
    meshes.apply([
      { key: grid.key(0, 0, 0), mesh: meshChunk(grid, 0, 0, 0) },
      { key: grid.key(1, 0, 0), mesh: meshChunk(grid, 1, 0, 0) },
    ]);
    expect(meshes.drawCalls()).toBe(1);
    expect(regionMeshes()[0].geometry.getAttribute('position').count).toBe(40); // 5 faces each, shared face culled
  });

  it('dispose removes every mesh and disposes every geometry but not the shared material', () => {
    const { meshes, scene, material, regionMeshes } = setup();
    meshes.apply([
      { key: key(0, 0, 0), mesh: quads(1) },
      { key: key(4, 0, 0), mesh: quads(1) },
    ]);
    let geoDisposed = 0;
    let matDisposed = 0;
    for (const m of regionMeshes()) m.geometry.addEventListener('dispose', () => geoDisposed++);
    material.addEventListener('dispose', () => matDisposed++);
    meshes.dispose();
    expect(scene.children).toHaveLength(0);
    expect(meshes.drawCalls()).toBe(0);
    expect(geoDisposed).toBe(2);
    expect(matDisposed).toBe(0);
  });

  it('applies shadow flags from options', () => {
    const scene = new Scene();
    const meshes = new ChunkMeshes(scene, new MeshBasicMaterial(), 4, { castShadow: false, receiveShadow: true });
    meshes.apply([{ key: key(0, 0, 0), mesh: quads(1) }]);
    const mesh = scene.children[0] as Mesh;
    expect(mesh.castShadow).toBe(false);
    expect(mesh.receiveShadow).toBe(true);
  });
});
