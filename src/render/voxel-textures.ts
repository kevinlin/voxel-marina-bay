import {
  ClampToEdgeWrapping, DataArrayTexture, LinearFilter, LinearMipmapLinearFilter,
  NoColorSpace, RepeatWrapping, Uniform, UniformsGroup,
} from 'three';
import type { Vec3 } from '../types';
import { MATERIALS, type MaterialDef } from '../voxel/materials';
import type { DecodedLayers } from './texture-decode.worker';

type Mean = [number, number, number];

export interface Manifest {
  size: number;
  layers: { name: string; colour: 'detail' | 'absolute'; mean: Mean }[];
  logos: { width: number; height: number; pad: number; layers: { name: string; aspect: number; mean: Mean }[] };
}

export interface VoxelTextures {
  albedo: DataArrayTexture;
  normal: DataArrayTexture;
  logos: DataArrayTexture;
  surface: UniformsGroup[];
  layers: string[];
  dispose(): void;
}

// Keep in sync with voxFaceFrame in voxel-material.ts.
export function faceFrame(axis: 0 | 1 | 2, sign: 1 | -1): { t: Vec3; b: Vec3 } {
  if (axis === 0) return { t: [0, 0, -sign], b: [0, 1, 0] };
  if (axis === 1) return { t: [sign, 0, 0], b: [0, 0, -1] };
  return { t: [sign, 0, 0], b: [0, 1, 0] };
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function wallUv(p: Vec3, n: Vec3, def: MaterialDef): [number, number] {
  if (def.wallAngle !== undefined && Math.abs(n[1]) <= 0.5) {
    return [p[0] * Math.cos(def.wallAngle) + p[2] * Math.sin(def.wallAngle), p[1]];
  }
  const axis = Math.abs(n[0]) > 0.5 ? 0 : Math.abs(n[1]) > 0.5 ? 1 : 2;
  const { t, b } = faceFrame(axis, n[axis] > 0 ? 1 : -1);
  return [dot(p, t), dot(p, b)];
}

export function logoUv(p: Vec3, n: Vec3, def: MaterialDef): [number, number] | null {
  const logo = def.logo;
  if (!logo) return null;
  const [nx, nz] = logo.outward;
  if (n[0] * nx + n[2] * nz <= 0.2) return null;
  const [x, y, z] = logo.origin;
  const u = ((p[0] - x) * nz - (p[2] - z) * nx) / logo.width;
  const v = (p[1] - y) / logo.height;
  const epsilon = 1e-12; // Roundoff when a corner was constructed along the wall tangent.
  if (u < -epsilon || u > 1 + epsilon || v < 0 || v > 1) return null;
  return [Math.max(0, Math.min(1, u)), v];
}

export function logoContentBox({ width, height, pad }: Manifest['logos'], aspect: number) {
  const maxWidth = width - 2 * pad, maxHeight = height - 2 * pad;
  const w = Math.max(1, Math.round(Math.min(maxWidth, maxHeight * aspect)));
  const h = Math.max(1, Math.round(Math.min(maxHeight, maxWidth / aspect)));
  return { x: Math.floor((width - w) / 2), y: Math.floor((height - h) / 2), w, h };
}

const SURFACE_TEXELS = 6;

/** Six vec4s per material in surface, projection, substrate, logo rect, facing, content box order. */
export function surfaceTable(materials: MaterialDef[], manifest: Manifest, neutral: readonly boolean[]): Float32Array<ArrayBuffer> {
  const rows = new Map(materials.map((def) => [def.name, def]));
  const layers = new Map(manifest.layers.map(({ name }, index) => [name, index]));
  const logos = new Map(manifest.logos.layers.map(({ name }, index) => [name, index]));
  const data = new Float32Array(materials.length * SURFACE_TEXELS * 4);

  for (const [id, def] of materials.entries()) {
    const substrate = def.logo ? rows.get(def.logo.wall) : def;
    if (!substrate) throw new Error(`Unknown logo substrate: ${def.logo?.wall}`);
    const index = layers.get(substrate.layer ?? substrate.name);
    const layer = index !== undefined && !neutral[index] ? index : -1;
    const absolute = layer >= 0 && manifest.layers[layer].colour === 'absolute';
    const angle = substrate.wallAngle;
    const art = def.logo ? logos.get(def.layer ?? def.name) ?? -1 : -1;
    const start = id * SURFACE_TEXELS * 4;
    data.set([layer, substrate.tile, substrate.roughness, substrate.metalness], start);
    data.set([angle === undefined ? 0 : Math.cos(angle), angle === undefined ? 0 : Math.sin(angle), +absolute, art], start + 4);
    data.set([...substrate.rgb.map((byte) => byte / 255), def.metalness], start + 8);
    if (def.logo && art >= 0) {
      const { width, height } = manifest.logos;
      const { x, y, w, h } = logoContentBox(manifest.logos, manifest.logos.layers[art].aspect);
      data.set([...def.logo.origin, 1 / def.logo.width], start + 12);
      data.set([...def.logo.outward, 1 / def.logo.height, def.roughness], start + 16);
      data.set([x / width, y / height, w / width, h / height], start + 20);
    }
  }
  return data;
}

function surfaceBlocks(table: Float32Array): UniformsGroup[] {
  // Each std140 block uses at most 12 KiB for the 256 possible material ids.
  const rowSize = SURFACE_TEXELS * 4, blockRowSize = rowSize / 2;
  const surfaces = new Float32Array(table.length / 2);
  const logos = new Float32Array(surfaces.length);
  for (let src = 0, dst = 0; src < table.length; src += rowSize, dst += blockRowSize) {
    surfaces.set(table.subarray(src, src + blockRowSize), dst);
    logos.set(table.subarray(src + blockRowSize, src + rowSize), dst);
    const brightness = Math.max(table[src + 8], table[src + 9], table[src + 10]);
    surfaces[dst + 8] = brightness > 0 ? 1 / brightness ** 2.2 : 0;
  }
  return [
    new UniformsGroup().setName('VoxelSurfaces').add(new Uniform(surfaces)),
    new UniformsGroup().setName('VoxelArtwork').add(new Uniform(logos)),
  ];
}

function makeArray(data: Uint8Array, width: number, height: number, depth: number, repeat: boolean): DataArrayTexture {
  const texture = depth
    ? new DataArrayTexture(data, width, height, depth)
    : new DataArrayTexture(new Uint8Array(4), 1, 1, 1);
  texture.colorSpace = NoColorSpace;
  texture.flipY = false;
  texture.wrapS = texture.wrapT = repeat ? RepeatWrapping : ClampToEdgeWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

function debugLayers(probe: boolean): { manifest: Manifest; decoded: DecodedLayers } {
  const size = probe ? 64 : 1;
  const layers = new Map<string, Manifest['layers'][number]>();
  const art = new Map<string, Manifest['logos']['layers'][number]>();
  for (const def of MATERIALS) {
    const name = def.layer ?? def.name;
    if (def.logo && probe) art.set(name, { name, aspect: def.logo.width / def.logo.height, mean: [240, 222, 176] });
    if (!def.logo) layers.set(name, { name, colour: 'detail', mean: def.rgb });
  }
  const manifest = {
    size, layers: [...layers.values()], logos: { width: size, height: size, pad: probe ? 8 : 0, layers: [...art.values()] },
  };
  const layerBytes = size * size * 4;
  const albedo = new Uint8Array(layerBytes * layers.size);
  const normal = new Uint8Array(albedo.length);
  const logos = new Uint8Array(layerBytes * art.size);
  const neutral = [128, 128, 128, 255];
  const highlight = [240, 222, 176, 255];
  const background = [68, 78, 88, 255];
  const ramp = [92, 73, 128, 255];
  const arrow = (x: number, y: number) => (y >= 8 && y <= 26 && Math.abs(x - 32) <= y - 8)
    || (y > 26 && y <= 54 && x >= 23 && x <= 40 && !(x >= 33 && y >= 36 && y <= 43));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    const ink = probe && arrow(x, y);
    albedo.set(probe ? (ink ? highlight : background) : neutral, i);
    normal.set(ink ? ramp : neutral, i);
  }
  for (let id = 1; id < layers.size; id++) {
    albedo.copyWithin(id * layerBytes, 0, layerBytes);
    normal.copyWithin(id * layerBytes, 0, layerBytes);
  }
  for (const [id, logo] of manifest.logos.layers.entries()) {
    const { x, y, w, h } = logoContentBox(manifest.logos, logo.aspect);
    for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
      if (arrow(u * 64 / w, v * 64 / h)) logos.set(highlight, id * layerBytes + ((y + v) * size + x + u) * 4);
    }
  }
  return { manifest, decoded: { albedo, normal, logos, neutralLayers: Array<boolean>(layers.size).fill(!probe), missingLogos: [] } };
}

async function fetchLayers(base: string, manifest: Manifest): Promise<DecodedLayers> {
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
    worker.postMessage({ base, manifest });
  });
}

function checkManifest(manifest: Manifest): void {
  const { size, layers, logos } = manifest;
  const validLayer = (layer: Manifest['layers'][number] | Manifest['logos']['layers'][number]) =>
    layer && typeof layer.name === 'string' && layer.name.length > 0 && Array.isArray(layer.mean)
    && layer.mean.length === 3 && layer.mean.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255);
  if (size !== 1024 || !Array.isArray(layers) || !layers.every((layer) =>
    validLayer(layer) && (layer.colour === 'detail' || layer.colour === 'absolute'))
    || !logos || ![logos.width, logos.height, logos.pad].every(Number.isSafeInteger)
    || logos.pad < 8 || 2 * logos.pad >= Math.min(logos.width, logos.height) || !Array.isArray(logos.layers)
    || !logos.layers.every((layer) => validLayer(layer) && Number.isFinite(layer.aspect) && layer.aspect > 0)) {
    throw new Error('Invalid voxel texture manifest v2');
  }
  const names = [...layers, ...logos.layers].map(({ name }) => name);
  if (new Set(names).size !== names.length) throw new Error('Duplicate layer in voxel texture manifest');
}

export async function loadVoxelTextures(base: string, mode: 'on' | 'flat' | 'probe'): Promise<VoxelTextures> {
  let manifest: Manifest;
  let decoded: DecodedLayers;
  if (mode === 'on') {
    const directory = new URL('tex/', new URL(base, document.baseURI));
    const response = await fetch(new URL('voxel-textures.json', directory));
    if (!response.ok) throw new Error(`voxel-textures.json returned HTTP ${response.status}`);
    manifest = await response.json();
    checkManifest(manifest);
    decoded = await fetchLayers(new URL('voxel/', directory).href, manifest);
  } else {
    ({ manifest, decoded } = debugLayers(mode === 'probe'));
  }
  const { size, layers, logos: art } = manifest;
  const albedo = makeArray(decoded.albedo, size, size, layers.length, true);
  const normal = makeArray(decoded.normal, size, size, layers.length, true);
  const logos = makeArray(decoded.logos, art.width, art.height, art.layers.length, false);
  // Keep array indices stable when an artwork file is missing.
  const usable = { ...manifest, logos: { ...art, layers: art.layers.map((layer, i) =>
    decoded.missingLogos[i] ? { ...layer, name: '' } : layer) } };
  const surface = surfaceBlocks(surfaceTable(MATERIALS, usable, decoded.neutralLayers));
  return {
    albedo, normal, logos, surface, layers: [...layers, ...art.layers].map(({ name }) => name),
    dispose() {
      albedo.dispose();
      normal.dispose();
      logos.dispose();
      for (const block of surface) block.dispose();
    },
  };
}
