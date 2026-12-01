// Builds the voxel texture layers the renderer samples (one layer per material id):
//   public/tex/voxel/albedo-XX.webp, public/tex/voxel/normal-XX.webp  (XX = material id, 1024 x 1024, alpha 255)
//   public/tex/voxel-textures.json                                     ({ size, layers: MATERIALS names })
// Byte contract (docs/specs/plan_textures-weapons-help.md, "Frozen contracts > Texture data"):
//   albedo RGB   b / 128 = per-channel detail factor, neutral 128; final albedo = vertex colour x factor
//   normal R, G  tangent-space XY as b / 255 * 2 - 1, OpenGL (+v = image up)
//   normal B     roughness factor b / 128, neutral 128
// Sources: scanned ambientCG sets from `npm run fetch-pbr` (data/tex-src/pbr/<id>/), generated landmark
// swatches from `npm run gen-textures` (data/tex-src/gen/<surface>.png). A missing swatch, and Air, get a
// neutral layer. No network. Usage: npm run build-textures
// v4 schema for scripts/texture-sources.json (contract frozen in plan_bay-frontage-realism.md C0; T2 implements it):
//   generated.<layer>: { surface, normalStrength, description,
//                        refs?: dir under data/texture-refs/ (default: surface),
//                        span?: metres covered by the square swatch (= the materials' tile),
//                        colour?: 'absolute' (default detail) }
//   logos.<layer>:     { src: path under data/texture-refs/ (svg or png) }   layer names start with "logo-"
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { MATERIALS } from '../src/voxel/materials';
import { encodeDetail, makeTileable, normaliseMean, normalFromHeight } from './texture-math';

const SIZE = 1024;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sources = JSON.parse(readFileSync(resolve(root, 'scripts/texture-sources.json'), 'utf8')) as {
  scanned: Record<string, string>;
  generated: Record<string, { surface: string; normalStrength: number }>;
};
const outDir = resolve(root, 'public/tex/voxel');
mkdirSync(outDir, { recursive: true });

interface Layer {
  albedo: Uint8Array; // RGBA, SIZE x SIZE
  normal: Uint8Array; // RGBA
  lossless: boolean; // neutral albedo must decode to exactly 128: lossy WebP goes through YUV and would not
  source: string;
}

function neutralLayer(source: string): Layer {
  const albedo = new Uint8Array(SIZE * SIZE * 4).fill(128);
  const normal = new Uint8Array(SIZE * SIZE * 4).fill(128);
  for (let i = 3; i < albedo.length; i += 4) albedo[i] = normal[i] = 255;
  return { albedo, normal, lossless: true, source };
}

async function readRgb(file: string): Promise<Uint8Array> {
  const { data } = await sharp(file)
    .removeAlpha()
    .resize(SIZE, SIZE, { fit: 'fill' })
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  return new Uint8Array(data.buffer, data.byteOffset, data.length);
}

async function readGrey(file: string): Promise<Uint8Array> {
  const { data } = await sharp(file).removeAlpha().resize(SIZE, SIZE, { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  return new Uint8Array(data.buffer, data.byteOffset, data.length);
}

// The scanned Color maps are sRGB JPEGs. The detail factor is a ratio of LINEAR light (colour / mean colour),
// so decode sRGB to linear first, divide by the per-channel mean there, and only then store the ratio as a byte
// (b = 128 * ratio). The shader treats the albedo texture as plain data (NoColorSpace, no sRGB decode), so the
// byte is the ratio itself, never an sRGB-encoded colour: do not "fix" this by saving the layer as sRGB.
const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const linearToSrgb = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);

function toLinear(rgb: Uint8Array): Float32Array {
  const out = new Float32Array(rgb.length);
  for (let i = 0; i < rgb.length; i++) out[i] = SRGB_TO_LINEAR[rgb[i]];
  return out;
}

function detailBytes(linearRgb: Float32Array): Uint8Array {
  const ratio = normaliseMean(linearRgb);
  const out = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i++) {
    for (let c = 0; c < 3; c++) out[i * 4 + c] = encodeDetail(ratio[i * 3 + c]);
    out[i * 4 + 3] = 255;
  }
  return out;
}

const unit = (v: number) => Math.max(0, Math.min(255, Math.round((v * 0.5 + 0.5) * 255)));

function findFile(dir: string, suffix: string): string {
  const f = readdirSync(dir).find((n) => n.endsWith(suffix));
  if (!f) throw new Error(`${dir}: no *${suffix} (run npm run fetch-pbr)`);
  return resolve(dir, f);
}

async function scannedLayer(assetId: string): Promise<Layer> {
  const dir = resolve(root, 'data/tex-src/pbr', assetId);
  if (!existsSync(dir)) throw new Error(`${assetId}: ${dir} missing (run npm run fetch-pbr)`);
  const color = await readRgb(findFile(dir, '_Color.jpg'));
  const normalGl = await readRgb(findFile(dir, '_NormalGL.jpg'));
  const rough = await readGrey(findFile(dir, '_Roughness.jpg'));

  let mean = 0;
  for (let i = 0; i < rough.length; i++) mean += rough[i];
  mean /= rough.length;

  const normal = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i++) {
    normal[i * 4] = normalGl[i * 3]; // NormalGL is already OpenGL, +v = image up
    normal[i * 4 + 1] = normalGl[i * 3 + 1];
    normal[i * 4 + 2] = encodeDetail(rough[i] / mean); // roughness factor relative to the set's own mean
    normal[i * 4 + 3] = 255;
  }
  return { albedo: detailBytes(toLinear(color)), normal, lossless: false, source: assetId };
}

async function generatedLayer(surface: string, strength: number): Promise<Layer | null> {
  const file = resolve(root, 'data/tex-src/gen', `${surface}.png`);
  if (!existsSync(file)) return null;
  const tileable = makeTileable(toLinear(await readRgb(file)), SIZE, SIZE, 0.5);

  const height = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < height.length; i++) {
    const y = 0.2126 * tileable[i * 3] + 0.7152 * tileable[i * 3 + 1] + 0.0722 * tileable[i * 3 + 2];
    height[i] = linearToSrgb(Math.max(0, Math.min(1, y))); // perceptual lightness as height
  }
  const xy = normalFromHeight(height, SIZE, SIZE, strength);
  const normal = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i++) {
    normal[i * 4] = unit(xy[i * 2]);
    normal[i * 4 + 1] = unit(xy[i * 2 + 1]);
    normal[i * 4 + 2] = 128; // roughness factor neutral: the swatch has no roughness information
    normal[i * 4 + 3] = 255;
  }
  return { albedo: detailBytes(tileable), normal, lossless: false, source: `${surface}.png` };
}

// Size budget: public/tex/voxel <= 30 MB for all 38 files (detail beats download size; textures load after the
// game is ready). Normals are stored lossless, never lossy (4:2:0 chroma would smear RG against B), after dropping
// the low bits: RG keep 7 bits, the roughness factor in B keeps 5 bits (steps of 1/16). 128 survives both
// quantisers, so a neutral layer stays exactly neutral. No smoothing: the scanned detail is kept as shipped.
const NORMAL_RG_STEP = 2;
const NORMAL_B_STEP = 8;
const ALBEDO_QUALITY = 85;
const BUDGET_BYTES = 30 * 1024 * 1024;

function quantiseNormal(rgba: Uint8Array): Uint8Array {
  const out = new Uint8Array(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    out[i] = Math.min(255, Math.round(rgba[i] / NORMAL_RG_STEP) * NORMAL_RG_STEP);
    out[i + 1] = Math.min(255, Math.round(rgba[i + 1] / NORMAL_RG_STEP) * NORMAL_RG_STEP);
    out[i + 2] = Math.min(255, Math.round(rgba[i + 2] / NORMAL_B_STEP) * NORMAL_B_STEP);
    out[i + 3] = 255;
  }
  return out;
}

async function writeWebp(file: string, rgba: Uint8Array, lossless: boolean): Promise<void> {
  const img = sharp(rgba, { raw: { width: SIZE, height: SIZE, channels: 4 } });
  await (lossless ? img.webp({ lossless: true, effort: 6 }) : img.webp({ quality: ALBEDO_QUALITY, smartSubsample: true, effort: 6 })).toFile(file);
}

const pad = (n: number) => String(n).padStart(2, '0');

for (let id = 0; id < MATERIALS.length; id++) {
  const name = MATERIALS[id].name;
  let layer: Layer | null = null;
  if (sources.scanned[name]) layer = await scannedLayer(sources.scanned[name]);
  else if (sources.generated[name]) layer = await generatedLayer(sources.generated[name].surface, sources.generated[name].normalStrength);
  if (!layer) layer = neutralLayer(name === 'Air' ? 'Air' : `${name} (no swatch yet)`);

  // Albedo lossy except neutral layers; normal is always lossless (never lossy: 4:2:0 chroma would smear RG against B).
  await writeWebp(resolve(outDir, `albedo-${pad(id)}.webp`), layer.albedo, layer.lossless);
  await writeWebp(resolve(outDir, `normal-${pad(id)}.webp`), layer.lossless ? layer.normal : quantiseNormal(layer.normal), true);
  console.log(`${pad(id)} ${name.padEnd(10)} ${layer.source}`);
}

writeFileSync(resolve(root, 'public/tex/voxel-textures.json'), JSON.stringify({ size: SIZE, layers: MATERIALS.map((m) => m.name) }, null, 2) + '\n');
console.log(`wrote ${MATERIALS.length * 2} layer files and public/tex/voxel-textures.json`);

const total = readdirSync(outDir).reduce((sum, f) => sum + statSync(resolve(outDir, f)).size, 0);
console.log(`total ${(total / 1048576).toFixed(2)} MB of ${BUDGET_BYTES / 1048576} MB`);
if (total > BUDGET_BYTES) throw new Error('texture budget exceeded: lower ALBEDO_QUALITY or coarsen NORMAL_RG_STEP / NORMAL_B_STEP in scripts/build-textures.ts');
