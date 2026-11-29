import { existsSync, readFileSync } from 'node:fs';
import { DataArrayTexture, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { createVoxelMaterial, setVoxelTextures } from '../../src/render/voxel-material';
import { faceFrame, loadVoxelTextures } from '../../src/render/voxel-textures';
import type { Vec3 } from '../../src/types';
import { MATERIALS } from '../../src/voxel/materials';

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

const manifest = new URL('../../public/tex/voxel-textures.json', import.meta.url);
it.skipIf(!existsSync(manifest))('lists texture layers in material id order', () => {
  expect(JSON.parse(readFileSync(manifest, 'utf8'))).toEqual({
    size: 1024,
    layers: MATERIALS.map((m) => m.name),
  });
});

it('creates neutral linear RGBA array textures with wrapping and mipmaps', async () => {
  const tex = await loadVoxelTextures('./', 'flat');
  expect(tex.layers).toEqual(MATERIALS.map((m) => m.name));
  for (const array of [tex.albedo, tex.normal]) {
    expect(array).toBeInstanceOf(DataArrayTexture);
    expect(array.image.depth).toBe(MATERIALS.length);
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
