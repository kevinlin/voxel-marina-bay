import { DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping } from 'three';
import type { Vec3 } from '../types';
import { MATERIALS } from '../voxel/materials';
import type { DecodedLayers } from './texture-decode.worker';

export interface VoxelTextures {
  albedo: DataArrayTexture;
  normal: DataArrayTexture;
  layers: string[];
  neutralLayers?: readonly boolean[];
  dispose(): void;
}

// Keep in sync with the face frame in voxel-material.ts.
export function faceFrame(axis: 0 | 1 | 2, sign: 1 | -1): { t: Vec3; b: Vec3 } {
  if (axis === 0) return { t: [0, 0, -sign], b: [0, 1, 0] };
  if (axis === 1) return { t: [sign, 0, 0], b: [0, 0, -1] };
  return { t: [sign, 0, 0], b: [0, 1, 0] };
}

function makeArray(data: Uint8Array, size: number, depth: number): DataArrayTexture {
  const texture = new DataArrayTexture(data, size, size, depth);
  texture.colorSpace = NoColorSpace;
  texture.flipY = false;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

function debugLayers(probe: boolean, size: number, depth: number): DecodedLayers {
  const layerBytes = size * size * 4;
  const albedo = new Uint8Array(layerBytes * depth);
  const normal = new Uint8Array(albedo.length);
  const neutral = [128, 128, 128, 255];
  const highlight = [240, 222, 176, 255];
  const background = [68, 78, 88, 255];
  const ramp = [92, 73, 128, 255];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    const arrow = (y >= 8 && y <= 26 && Math.abs(x - 32) <= y - 8)
      || (y > 26 && y <= 54 && x >= 23 && x <= 40 && !(x >= 33 && y >= 36 && y <= 43));
    albedo.set(!probe ? neutral : arrow ? highlight : background, i);
    normal.set(probe && arrow ? ramp : neutral, i);
  }
  for (let id = 1; id < depth; id++) {
    albedo.copyWithin(id * layerBytes, 0, layerBytes);
    normal.copyWithin(id * layerBytes, 0, layerBytes);
  }
  return { albedo, normal, neutralLayers: Array<boolean>(depth).fill(!probe) };
}

async function fetchLayers(base: string, size: number, depth: number): Promise<DecodedLayers> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./texture-decode.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<DecodedLayers | { error: string }>) => {
      worker.terminate();
      if ('error' in data) reject(new Error(data.error));
      else resolve(data);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      worker.terminate();
      reject(new Error(event.message || 'Voxel texture worker failed'));
    };
    worker.postMessage({ base, size, depth });
  });
}

export async function loadVoxelTextures(base: string, mode: 'on' | 'flat' | 'probe'): Promise<VoxelTextures> {
  const layers = MATERIALS.map((m) => m.name);
  const depth = layers.length;
  const size = mode === 'on' ? 1024 : mode === 'probe' ? 64 : 1;
  let decoded: DecodedLayers;
  if (mode === 'on') {
    const directory = new URL('tex/', new URL(base, document.baseURI));
    const response = await fetch(new URL('voxel-textures.json', directory));
    if (!response.ok) throw new Error(`voxel-textures.json returned HTTP ${response.status}`);
    const manifest = await response.json();
    if (manifest?.size !== size || !Array.isArray(manifest.layers)
      || manifest.layers.length !== depth || layers.some((name, id) => manifest.layers[id] !== name)) {
      throw new Error('voxel-textures.json must list 1024 px layers in material id order');
    }
    decoded = await fetchLayers(new URL('voxel/', directory).href, size, depth);
  } else {
    decoded = debugLayers(mode === 'probe', size, depth);
  }
  const albedo = makeArray(decoded.albedo, size, depth);
  const normal = makeArray(decoded.normal, size, depth);
  return { albedo, normal, layers, neutralLayers: decoded.neutralLayers, dispose() { albedo.dispose(); normal.dispose(); } };
}
