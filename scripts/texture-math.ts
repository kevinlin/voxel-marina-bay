// Shared helpers for the voxel texture build and swatch generation.
// Layout: images are row-major, top row first, rgb interleaved (3 floats per texel) unless stated.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface TextureSources {
  scanned: Record<string, string>;
  generated: Record<string, {
    surface: string;
    normalStrength: number;
    description: string;
    refs?: string;
    span?: number;
    colour?: 'absolute' | 'detail';
  }>;
  logos: Record<string, { src: string }>;
}

export function readTextureSources(root: string): TextureSources {
  const fragments = resolve(root, 'scripts/texture-sources.d');
  const files = [resolve(root, 'scripts/texture-sources.json')];
  if (existsSync(fragments)) {
    files.push(...readdirSync(fragments).filter((name) => name.endsWith('.json')).sort().map((name) => resolve(fragments, name)));
  }
  const sources: TextureSources = { scanned: Object.create(null), generated: Object.create(null), logos: Object.create(null) };
  const seen = new Set<string>();
  function merge<T>(target: Record<string, T>, entries: Record<string, T> = {}, file: string): void {
    for (const [key, entry] of Object.entries(entries)) {
      if (seen.has(key)) throw new Error(`Duplicate texture source "${key}" in ${file}`);
      seen.add(key);
      target[key] = entry;
    }
  }
  for (const file of files) {
    const fragment: Partial<TextureSources> = JSON.parse(readFileSync(file, 'utf8'));
    merge(sources.scanned, fragment.scanned, file);
    merge(sources.generated, fragment.generated, file);
    merge(sources.logos, fragment.logos, file);
  }
  return sources;
}

/** Rounded mean in sRGB bytes. For RGBA artwork, transparent padding contributes no colour. */
export function meanColour(rgb: Uint8Array, channels: 3 | 4): [number, number, number] {
  let r = 0, g = 0, b = 0, weight = 0;
  for (let i = 0; i < rgb.length; i += channels) {
    const alpha = channels === 4 ? rgb[i + 3] : 1;
    r += rgb[i] * alpha;
    g += rgb[i + 1] * alpha;
    b += rgb[i + 2] * alpha;
    weight += alpha;
  }
  return weight > 0 ? [Math.round(r / weight), Math.round(g / weight), Math.round(b / weight)] : [0, 0, 0];
}

/**
 * Tangent-space normal XY per texel from a height map. Returns 2 floats per texel, in the order
 * x then y, of the normalised normal (so |xy| < 1 and flat = exactly 0, 0).
 *
 * Convention is OpenGL: +x = image right, +y = image UP (row index decreasing). The normal leans
 * away from rising ground: x = -dh/dx, y = +dh/drow (a row step goes down the image, so +dh/drow is
 * -dh/dy). Neighbours wrap on both axes, so a tileable height map gives a seamless normal map.
 * `strength` scales the central-difference slope (height units per texel) before normalising.
 */
export function normalFromHeight(h: Float32Array, w: number, hgt: number, strength: number): Float32Array {
  const out = new Float32Array(w * hgt * 2);
  for (let y = 0; y < hgt; y++) {
    const up = ((y - 1 + hgt) % hgt) * w; // row above in the image
    const down = ((y + 1) % hgt) * w;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const l = (x - 1 + w) % w;
      const r = (x + 1) % w;
      const gx = (h[row + r] - h[row + l]) * 0.5;
      const gy = (h[down + x] - h[up + x]) * 0.5;
      const nx = -gx * strength;
      const ny = gy * strength;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      const o = (row + x) * 2;
      out[o] = nx * inv;
      out[o + 1] = ny * inv;
    }
  }
  return out;
}

/** Divides each channel by its own mean so the mean becomes 1.0 (a channel that is all zero stays zero). */
export function normaliseMean(rgb: Float32Array): Float32Array {
  const n = rgb.length / 3;
  const sum = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) sum[c] += rgb[i * 3 + c];
  const scale = sum.map((s) => (s > 1e-12 ? n / s : 0));
  const out = new Float32Array(rgb.length);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = rgb[i * 3 + c] * scale[c];
  return out;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** One axis of makeTileable. `len` texels along the axis, `stride` floats between them, `lines` rows/columns. */
function blendAxis(src: Float32Array, len: number, stride: number, lines: number, lineStride: number, blend: number): Float32Array {
  const out = new Float32Array(src.length);
  const half = len >> 1;
  const ramp = Math.max(1e-6, blend * len * 0.5); // texels from the seam over which the original fades in
  for (let l = 0; l < lines; l++) {
    for (let i = 0; i < len; i++) {
      const d = Math.min(i + 0.5, len - i - 0.5); // distance to the nearest seam
      const wgt = smooth(Math.min(1, d / ramp));
      const a = l * lineStride + i * stride;
      const b = l * lineStride + ((i + half) % len) * stride;
      for (let c = 0; c < 3; c++) out[a + c] = src[a + c] * wgt + src[b + c] * (1 - wgt);
    }
  }
  return out;
}

/**
 * Makes an image tile by cross-fading it with a copy shifted by half the image: at the seam the
 * output is entirely the shifted copy, whose neighbouring texels are continuous across the wrap
 * (they sit next to each other in the source). `blend` (0..1) is the width of the fade as a
 * fraction of each half; 0.5 keeps the middle half of the image untouched. Both axes.
 */
export function makeTileable(rgb: Float32Array, w: number, h: number, blend: number): Float32Array {
  const horizontal = blendAxis(rgb, w, 3, h, w * 3, blend);
  return blendAxis(horizontal, h, w * 3, w, 3, blend);
}

/** Detail factor (1.0 = neutral) to its byte: `clamp(round(f * 128), 0, 255)`. */
export function encodeDetail(f: number): number {
  return Math.max(0, Math.min(255, Math.round(f * 128)));
}
