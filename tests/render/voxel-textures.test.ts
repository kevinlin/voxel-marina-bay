import { readFileSync } from 'node:fs';
import { ClampToEdgeWrapping, DataArrayTexture, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { createVoxelMaterial, setVoxelTextures } from '../../src/render/voxel-material';
import { faceFrame, loadVoxelTextures, surfaceTable, type Manifest } from '../../src/render/voxel-textures';
import type { Vec3 } from '../../src/types';
import { M, MATERIALS } from '../../src/voxel/materials';

const faces: [0 | 1 | 2, 1 | -1, Vec3, Vec3][] = [
  [0, 1, [0, 0, -1], [0, 1, 0]],
  [0, -1, [0, 0, 1], [0, 1, 0]],
  [2, 1, [1, 0, 0], [0, 1, 0]],
  [2, -1, [-1, 0, 0], [0, 1, 0]],
  [1, 1, [1, 0, 0], [0, 0, -1]],
  [1, -1, [-1, 0, 0], [0, 0, -1]],
];

it.each(faces)('uses the upright, right-handed face frame for axis %i sign %i', (axis, sign, t, b) => {
  const frame = faceFrame(axis, sign);
  expect(frame).toEqual({ t, b });
  const normal = new Vector3().setComponent(axis, sign);
  expect(new Vector3(...frame.t).cross(new Vector3(...frame.b)).equals(normal)).toBe(true);
});

const baseNames = Object.keys(M);
const manifest = JSON.parse(readFileSync(new URL('../../public/tex/voxel-textures.json', import.meta.url), 'utf8')) as Manifest;

it('keeps the existing v2 layers in WebP file index order', () => {
  expect(manifest.size).toBe(1024);
  expect(manifest.layers.slice(0, baseNames.length).map((layer) => layer.name)).toEqual(baseNames);
  expect(new Set(manifest.layers.map((layer) => layer.name)).size).toBe(manifest.layers.length);
  expect(manifest.logos.pad).toBeGreaterThanOrEqual(8);
});

it('every material resolves to a layer or to neutral', () => {
  const reversed = { ...manifest, layers: [...manifest.layers].reverse() };
  const table = surfaceTable(MATERIALS, reversed, []);
  const stride = table.length / MATERIALS.length;
  for (const [id, def] of MATERIALS.entries()) {
    const substrate = def.logo ? MATERIALS.find((m) => m.name === def.logo!.wall)! : def;
    expect(table[id * stride]).toBe(reversed.layers.findIndex((layer) => layer.name === (substrate.layer ?? substrate.name)));
  }
});

it('resolves shared and missing layers in v2 manifest order', () => {
  const glass = MATERIALS[M.Glass];
  const materials = [glass, { ...glass, name: 'SecondWall', layer: glass.name }, { ...glass, name: 'Unbuilt' }];
  const layers = [manifest.layers[M.Air], manifest.layers[M.Glass]];
  const data = surfaceTable(materials, { ...manifest, layers }, []);
  const stride = data.length / materials.length;
  expect([data[0], data[stride], data[2 * stride]]).toEqual([1, 1, -1]);
  const reordered = surfaceTable(materials, { ...manifest, layers: [...layers].reverse() }, []);
  expect([reordered[0], reordered[stride], reordered[2 * stride]]).toEqual([0, 0, -1]);
});

it('colour modes and means agree', () => {
  for (const def of MATERIALS.filter((m) => !m.logo)) {
    const layer = manifest.layers.find((layer) => layer.name === (def.layer ?? def.name));
    if (!layer) continue;
    expect(def.colour ?? 'detail', def.name).toBe(layer.colour);
    expect(layer.mean).toHaveLength(3);
    for (const [channel, mean] of layer.mean.entries()) {
      expect(mean).toBeGreaterThanOrEqual(0);
      expect(mean).toBeLessThanOrEqual(255);
      if (def.colour === 'absolute') expect(Math.abs(def.rgb[channel] - mean), def.name).toBeLessThanOrEqual(12);
    }
  }
});

it('logo rows carry their substrate\'s colour', () => {
  for (const def of MATERIALS) {
    if (def.logo) expect(def.rgb, def.name).toEqual(MATERIALS.find((m) => m.name === def.logo!.wall)?.rgb);
  }
});

it('logo rows match their artwork', () => {
  for (const def of MATERIALS) {
    if (!def.logo) continue;
    const art = manifest.logos.layers.find((layer) => layer.name === (def.layer ?? def.name));
    if (art) expect(Math.abs(def.logo.width / def.logo.height / art.aspect - 1), def.name).toBeLessThanOrEqual(0.02);
  }
});

it('creates neutral linear RGBA array textures with wrapping and mipmaps', async () => {
  const tex = await loadVoxelTextures('./', 'flat');
  expect(tex.layers).toEqual([...new Set(MATERIALS.filter((m) => !m.logo).map((m) => m.layer ?? m.name))]);
  expect(tex.logos.colorSpace).toBe(NoColorSpace);
  expect(tex.logos.wrapS).toBe(ClampToEdgeWrapping);
  expect(tex.logos.wrapT).toBe(ClampToEdgeWrapping);
  for (const array of [tex.albedo, tex.normal]) {
    expect(array).toBeInstanceOf(DataArrayTexture);
    expect(array.image.depth).toBe(new Set(MATERIALS.filter((m) => !m.logo).map((m) => m.layer ?? m.name)).size);
    expect(array.colorSpace).toBe(NoColorSpace);
    expect(array.flipY).toBe(false);
    expect(array.generateMipmaps).toBe(true);
    expect(array.minFilter).toBe(LinearMipmapLinearFilter);
    expect([array.wrapS, array.wrapT]).toEqual([RepeatWrapping, RepeatWrapping]);
    expect(array.anisotropy).toBeLessThanOrEqual(8);
    const pixels = array.image.data!;
    for (let i = 0; i < pixels.length; i += 4) {
      expect([...pixels.subarray(i, i + 4)]).toEqual([128, 128, 128, 255]);
    }
  }
  tex.dispose();
});

it('binds surface and logo rows as shared uniform blocks and clears them on fallback', async () => {
  const tex = await loadVoxelTextures('./', 'probe');
  const material = createVoxelMaterial(0.5);
  const debris = createVoxelMaterial(0.5, { texPos: true });
  setVoxelTextures(material, tex);
  setVoxelTextures(debris, tex);
  expect(material).toHaveProperty('uniformsGroups', tex.surface);
  expect(debris).toHaveProperty('uniformsGroups', tex.surface);
  expect(tex.surface[0]).toHaveProperty('name', 'VoxelSurfaces');
  expect(tex.surface[1]).toHaveProperty('name', 'VoxelArtwork');

  const [surfaces, logos] = tex.surface.map((group) => (group.uniforms[0] as { value: Float32Array }).value);
  expect(surfaces).toHaveLength(MATERIALS.length * 12);
  expect(logos).toHaveLength(MATERIALS.length * 12);
  expect([...surfaces.subarray(M.Glass * 12 + 1, M.Glass * 12 + 4)]).toEqual(
    [MATERIALS[M.Glass].tile, MATERIALS[M.Glass].roughness, MATERIALS[M.Glass].metalness].map(Math.fround),
  );
  const glassBrightness = Math.fround(Math.max(...MATERIALS[M.Glass].rgb) / 255);
  expect(surfaces[M.Glass * 12 + 8]).toBe(Math.fround(1 / glassBrightness ** 2.2));
  const logo = MATERIALS.findIndex((def) => def.logo);
  expect(surfaces[logo * 12 + 7]).toBeGreaterThanOrEqual(0);
  expect([...logos.subarray(logo * 12, logo * 12 + 4)]).toEqual(
    [...MATERIALS[logo].logo!.origin, 1 / MATERIALS[logo].logo!.width].map(Math.fround),
  );
  setVoxelTextures(material, null);
  expect(material).toHaveProperty('uniformsGroups', []);
  tex.dispose();
  material.dispose();
  debris.dispose();
});

it('returns a voxel material to fallback roughness, metalness and environment', async () => {
  const material = createVoxelMaterial(0.5);
  const tex = await loadVoxelTextures('./', 'flat');
  setVoxelTextures(material, tex);
  material.roughness = 0.5;
  material.metalness = 0.5;
  material.envMap = tex.albedo;
  setVoxelTextures(material, null);
  expect(material.roughness).toBe(0.88);
  expect(material.metalness).toBe(0);
  expect(material.envMap).toBeNull();
  tex.dispose();
  material.dispose();
});
