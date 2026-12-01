import { MeshBasicMaterial } from 'three';
import { expect, it, vi } from 'vitest';
import { logoUv, surfaceTable, wallUv, type Manifest } from '../../src/render/voxel-textures';
import { debrisMesh, meshIsland } from '../../src/sim/debris-mesh';
import type { Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { materialId, MATERIALS } from '../../src/voxel/materials';
import { meshGrid } from '../../src/voxel/mesher';

vi.mock('../../src/voxel/surfaces/index', async (importOriginal) => {
  const { SURFACES } = await importOriginal<typeof import('../../src/voxel/surfaces/index')>();
  return { SURFACES: [...SURFACES,
    { name: 'TestWall', base: 'Concrete', layer: 'swatch', colour: 'absolute', rgb: [9, 24, 42],
      tile: 6, roughness: 0.2, metalness: 0.4, wallAngle: Math.PI / 6 },
    { name: 'TestLogo', base: 'Concrete', layer: 'logo-fixture', colour: 'absolute', rgb: [9, 24, 42],
      tile: 2, roughness: 0.7, metalness: 0, wallAngle: Math.PI / 6,
      logo: { wall: 'TestWall', origin: [10, 20, 30], width: 4, height: 2, outward: [-0.5, Math.sqrt(3) / 2] } },
  ] };
});

const wallId = materialId('TestWall');
const wall = MATERIALS[wallId];
const logoId = materialId('TestLogo');
const logo = MATERIALS[logoId];
const { origin, outward } = logo.logo!;
const right: Vec3 = [outward[1], 0, -outward[0]];
const point = (u: number, v: number): Vec3 => [origin[0] + u * right[0], origin[1] + v, origin[2] + u * right[2]];
const xFace: Vec3 = [-1, 0, 0];
const zFace: Vec3 = [0, 0, 1];

it('wall projection off-bucket', () => {
  const wallDirection = 37 * Math.PI / 180;
  const grid = new SparseGrid(1, [0, 0, 0], [24, 2, 24]);
  for (let x = 0; x < 24; x++) {
    const top = Math.floor(x * Math.tan(wallDirection));
    for (let z = 0; z <= top; z++) grid.set(x, 1, z, wallId);
  }
  const mesh = meshGrid(grid);
  let steps = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const p = Array.from(mesh.positions.subarray(i, i + 3)) as Vec3;
    const n = Array.from(mesh.normals.subarray(i, i + 3)) as Vec3;
    if (n[0] !== -1 && n[2] !== 1) continue;
    expect(wallUv(p, xFace, wall)).toEqual(wallUv(p, zFace, wall));
    expect(wallUv(p, n, wall)[1]).toBe(p[1]);
    const next: Vec3 = [p[0] + Math.cos(wallDirection), p[1], p[2] + Math.sin(wallDirection)];
    const du = wallUv(next, n, wall)[0] - wallUv(p, n, wall)[0];
    expect(Math.abs(du - Math.cos(7 * Math.PI / 180))).toBeLessThan(0.01);
    steps++;
  }
  expect(steps).toBeGreaterThan(8);
});

it('opposite walls', () => {
  const back: Vec3 = [0, 0, -1];
  expect(wallUv(point(1, 1), zFace, wall)).toEqual(wallUv(point(1, 1), back, wall));
  expect(logoUv(point(1, 1), back, logo)).toBeNull();
});

it('logo maps once and reads left to right from outside', () => {
  const uv = (p: Vec3) => logoUv(p, zFace, logo);
  for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
    const corner = uv(point(u * 4, v * 2))!;
    expect(corner[0]).toBeCloseTo(u, 2);
    expect(corner[1]).toBeCloseTo(v, 2);
  }
  for (const voxelSize of [1, 0.5]) {
    for (let u = voxelSize / 2; u < 4 - voxelSize; u += voxelSize) {
      expect(uv(point(u + voxelSize, 1))![0]).toBeGreaterThan(uv(point(u, 1))![0]);
    }
    for (const p of [point(-voxelSize, 1), point(4 + voxelSize, 1), point(2, -voxelSize), point(2, 2 + voxelSize)]) {
      expect(uv(p)).toBeNull();
    }
  }
});

it('ink only on exterior faces', () => {
  for (const n of [[1, 0, 0], [0, 0, -1], [0, 1, 0], [0, -1, 0]] as Vec3[]) {
    expect(logoUv(point(2, 1), n, logo)).toBeNull();
  }
  expect(logoUv(point(2, 1), [1, 0, 0], { ...logo, logo: { ...logo.logo!, outward: [0.2, Math.sqrt(0.96)] } })).toBeNull();
  for (const n of [xFace, zFace]) {
    expect(logoUv(point(2, 1), n, logo)).toEqual([expect.closeTo(0.5), 0.5]);
  }
});

it('a missing or neutral layer falls back to the material colour', () => {
  const manifest: Manifest = {
    size: 1024,
    layers: [{ name: 'swatch', colour: 'absolute', mean: wall.rgb }],
    logos: { width: 2048, height: 512, pad: 8, layers: [{ name: 'logo-fixture', aspect: 2, mean: [255, 255, 255] }] },
  };
  const rows = [wall, logo];
  const available = surfaceTable(rows, manifest, [false]);
  const stride = available.length / rows.length;
  expect(Array.from(available.slice(0, 4))).toEqual([0, 6, expect.closeTo(0.2), expect.closeTo(0.4)]);
  expect(Array.from(available.slice(stride, stride + 4))).toEqual(Array.from(available.slice(0, 4)));
  expect(available[6]).toBe(1);
  expect(available[stride + 7]).toBe(0);
  for (const table of [surfaceTable(rows, manifest, [true]), surfaceTable(rows, { ...manifest, layers: [] }, [])]) {
    expect(table[0]).toBe(-1);
    expect(table[6]).toBe(0);
    expect(table[stride]).toBe(-1);
    expect(table[stride + 6]).toBe(0);
    expect(Array.from(table.slice(8, 11))).toEqual(wall.rgb.map((channel) => expect.closeTo(channel / 255)));
  }
  const unbuilt = surfaceTable(rows, { ...manifest, logos: { ...manifest.logos, layers: [] } }, []);
  expect(unbuilt[stride + 7]).toBe(-1);
});

it('debris keeps the logo mapping', () => {
  const origin: Vec3 = [11, 20.5, 30];
  const size: Vec3 = [2, 1, 1];
  const standing = new SparseGrid(0.5, origin, size);
  standing.set(0, 0, 0, logoId);
  standing.set(1, 0, 0, logoId);
  const world = meshGrid(standing);
  const island = meshIsland({ size, voxelSize: 0.5, data: Uint8Array.of(logoId, logoId) });
  const material = new MeshBasicMaterial();
  const mesh = debrisMesh(island, material, origin);
  mesh.rotation.set(0.6, 0.8, 0.2);
  mesh.position.set(1, 2, 3);
  const texPos = mesh.geometry.getAttribute('texPos');
  let ink = 0;
  for (let i = 0; i < texPos.count; i++) {
    expect(mesh.geometry.getAttribute('color').getW(i) * 255).toBe(logoId);
    const n = Array.from(world.normals.subarray(i * 3, i * 3 + 3)) as Vec3;
    const p = Array.from(world.positions.subarray(i * 3, i * 3 + 3)) as Vec3;
    const uv = logoUv(p, n, logo);
    expect(logoUv([texPos.getX(i), texPos.getY(i), texPos.getZ(i)], n, logo)).toEqual(uv);
    if (uv) ink++;
  }
  expect(ink).toBeGreaterThan(0);
  mesh.geometry.dispose();
  material.dispose();
});
