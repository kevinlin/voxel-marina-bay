// Builds the voxel texture arrays the renderer samples. XX is the index in the corresponding manifest v2 array:
//   public/tex/voxel/albedo-XX.webp, public/tex/voxel/normal-XX.webp (1024 x 1024)
//   public/tex/voxel/logo-XX.webp (2048 x 512, transparent padding)
// and the street ground sets (the `ground` map in scripts/texture-sources.json, rendered by src/render/streets.ts):
//   public/tex/ground/<name>-albedo.webp (sRGB colour, lossy), public/tex/ground/<name>-normal.webp (OpenGL normal, near-lossless), 1K
// Byte contract (docs/specs/plan_textures-weapons-help.md, "Frozen contracts > Texture data"):
//   albedo RGB   detail: b / 128 = per-channel detail factor, neutral 128; absolute: sRGB albedo
//   albedo A     255; zero marks an unavailable absolute swatch
//   normal R, G  tangent-space XY as b / 255 * 2 - 1, OpenGL (+v = image up)
//   normal B     roughness factor b / 128, neutral 128
//   logo RGBA    sRGB ink with alpha coverage
// Sources: scanned ambientCG sets from `npm run fetch-pbr` (data/tex-src/pbr/<id>/), generated landmark
// swatches from `npm run gen-textures` (data/tex-src/gen/<surface>.png), and artwork under data/texture-refs/.
// Missing facade inputs get a neutral layer. No network. Usage: npm run build-textures
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { logoContentBox, type Manifest } from '../src/render/voxel-textures';
import { MATERIALS } from '../src/voxel/materials';
import { encodeDetail, makeTileable, meanColour, normaliseMean, normalFromHeight, readTextureSources } from './texture-math';

const SIZE = 1024;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sources = readTextureSources(root);
const texDir = resolve(root, 'public/tex');
const outDir = resolve(texDir, 'voxel');
mkdirSync(outDir, { recursive: true });

interface Layer {
  albedo: Uint8Array; // RGBA, SIZE x SIZE
  normal: Uint8Array; // RGBA
  lossless: boolean; // neutral albedo must decode to exactly 128: lossy WebP goes through YUV and would not
  source: string;
  mean: [number, number, number];
}

function neutralLayer(source: string, mean: Layer['mean'], absolute: boolean): Layer {
  const albedo = new Uint8Array(SIZE * SIZE * 4).fill(128);
  const normal = new Uint8Array(SIZE * SIZE * 4).fill(128);
  for (let i = 3; i < albedo.length; i += 4) {
    albedo[i] = absolute ? 0 : 255;
    normal[i] = 255;
  }
  return { albedo, normal, lossless: true, source, mean };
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

async function scannedLayer(assetId: string): Promise<Layer | null> {
  const dir = resolve(root, 'data/tex-src/pbr', assetId);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).sort();
  const [colorFile, normalFile, roughFile] = ['_Color.jpg', '_NormalGL.jpg', '_Roughness.jpg']
    .map((suffix) => files.find((name) => name.endsWith(suffix)));
  if (!colorFile || !normalFile || !roughFile) return null;
  const color = await readRgb(resolve(dir, colorFile));
  const normalGl = await readRgb(resolve(dir, normalFile));
  const rough = await readGrey(resolve(dir, roughFile));

  let mean = 0;
  for (let i = 0; i < rough.length; i++) mean += rough[i];
  mean /= rough.length;

  const normal = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i++) {
    normal[i * 4] = normalGl[i * 3]; // NormalGL is already OpenGL, +v = image up
    normal[i * 4 + 1] = normalGl[i * 3 + 1];
    normal[i * 4 + 2] = mean ? encodeDetail(rough[i] / mean) : 128;
    normal[i * 4 + 3] = 255;
  }
  return { albedo: detailBytes(toLinear(color)), normal, lossless: false, source: assetId, mean: meanColour(color, 3) };
}

async function generatedLayer(surface: string, strength: number, absolute: boolean): Promise<Layer | null> {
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
  const srgb = Uint8Array.from(tileable, (c) => Math.round(255 * linearToSrgb(c)));
  const albedo = absolute ? new Uint8Array(SIZE * SIZE * 4) : detailBytes(tileable);
  if (absolute) for (let i = 0; i < SIZE * SIZE; i++) {
    albedo[i * 4] = srgb[i * 3];
    albedo[i * 4 + 1] = srgb[i * 3 + 1];
    albedo[i * 4 + 2] = srgb[i * 3 + 2];
    albedo[i * 4 + 3] = 255;
  }
  return { albedo, normal, lossless: false, source: `${surface}.png`, mean: meanColour(srgb, 3) };
}

// Normals are stored lossless (4:2:0 chroma would smear RG against B), after dropping
// the low bits: RG keep 7 bits, the roughness factor in B keeps 5 bits (steps of 1/16). 128 survives both
// quantisers, so a neutral layer stays exactly neutral. No smoothing: the scanned detail is kept as shipped.
const NORMAL_RG_STEP = 2;
const NORMAL_B_STEP = 8;
const ALBEDO_QUALITY = 85;
const BUDGET_MIB = 70;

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

const manifest: Manifest = { size: SIZE, layers: [], logos: { width: 2048, height: 512, pad: 8, layers: [] } };
const facadeRows = new Map(MATERIALS.filter((def) => !def.logo).map((def) => [def.layer ?? def.name, def]));
const names = new Set([...facadeRows.keys(), ...Object.keys(sources.scanned), ...Object.keys(sources.generated)]);
for (const name of names) {
  const id = manifest.layers.length;
  const def = facadeRows.get(name);
  const generated = sources.generated[name];
  const colour = generated ? generated.colour ?? 'detail' : sources.scanned[name] ? 'detail' : def?.colour ?? 'detail';
  const absolute = colour === 'absolute';
  let layer: Layer | null = null;
  if (sources.scanned[name]) layer = await scannedLayer(sources.scanned[name]);
  else if (generated) layer = await generatedLayer(generated.surface, generated.normalStrength, absolute);
  const normal = layer ? quantiseNormal(layer.normal) : null;
  layer ??= neutralLayer(name === 'Air' ? 'Air' : `${name} (no swatch yet)`, def?.rgb ?? [0, 0, 0], absolute);

  await writeWebp(resolve(outDir, `albedo-${pad(id)}.webp`), layer.albedo, layer.lossless);
  await writeWebp(resolve(outDir, `normal-${pad(id)}.webp`), normal ?? layer.normal, true);
  manifest.layers.push({ name, colour, mean: layer.mean });
  console.log(`${pad(id)} ${name.padEnd(10)} ${layer.source}`);
}

for (const [name, { src }] of Object.entries(sources.logos)) {
  if (!name.startsWith('logo-') || names.has(name)) throw new Error(`Invalid logo layer name: ${name}`);
  const file = resolve(root, 'data/texture-refs', src);
  if (!existsSync(file)) {
    console.log(`skip ${name} (no artwork yet)`);
    continue;
  }
  const { width, height } = await sharp(file).metadata();
  const aspect = width / height;
  const { x, y, w, h } = logoContentBox(manifest.logos, aspect);
  for (const def of MATERIALS) {
    if (def.logo && (def.layer ?? def.name) === name && Math.min(w / def.logo.width, h / def.logo.height) < 32) {
      throw new Error(`${def.name}: ${name} needs at least 32 texels per metre of artwork`);
    }
  }
  const density = Math.ceil(72 * Math.max(1, w / width, h / height));
  const pixels = await sharp(file, { density })
    .resize(w, h, { fit: 'fill' }).toColourspace('srgb').ensureAlpha()
    .extend({ left: x, top: y, right: manifest.logos.width - x - w, bottom: manifest.logos.height - y - h,
      background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .raw().toBuffer();
  const id = manifest.logos.layers.length;
  await sharp(pixels, { raw: { width: manifest.logos.width, height: manifest.logos.height, channels: 4 } })
    .webp({ lossless: true, effort: 6 }).toFile(resolve(outDir, `logo-${pad(id)}.webp`));
  manifest.logos.layers.push({ name, aspect, mean: meanColour(pixels, 4) });
  console.log(`${pad(id)} ${name} ${src}`);
}

writeFileSync(resolve(texDir, 'voxel-textures.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`wrote ${manifest.layers.length} facade pairs, ${manifest.logos.layers.length} logos and public/tex/voxel-textures.json`);

for (const file of readdirSync(outDir, { withFileTypes: true })) {
  const layer = /^(albedo|normal|logo)-(\d{2,})\.webp$/.exec(file.name);
  if (!file.isFile() || !layer) continue;
  const count = layer[1] === 'logo' ? manifest.logos.layers.length : manifest.layers.length;
  if (Number(layer[2]) >= count) unlinkSync(resolve(outDir, file.name));
}

// --- street ground: plain sRGB albedo and OpenGL normal maps, sampled with world-metre UVs (no detail encoding) ---
const groundSources: Record<string, string> = JSON.parse(readFileSync(resolve(root, 'scripts/texture-sources.json'), 'utf8')).ground ?? {};
const groundDir = resolve(texDir, 'ground');
for (const [name, assetId] of Object.entries(groundSources)) {
  const dir = resolve(root, 'data/tex-src/pbr', assetId);
  const files = existsSync(dir) ? readdirSync(dir) : [];
  const colorFile = files.find((f) => f.endsWith('_Color.jpg'));
  const normalFile = files.find((f) => f.endsWith('_NormalGL.jpg'));
  if (!colorFile || !normalFile) {
    console.log(`skip ground ${name} (no ${assetId} in data/tex-src/pbr; run npm run fetch-pbr)`);
    continue;
  }
  mkdirSync(groundDir, { recursive: true });
  const fit = { fit: 'fill' as const };
  await sharp(resolve(dir, colorFile)).removeAlpha().resize(SIZE, SIZE, fit).toColourspace('srgb')
    .webp({ quality: ALBEDO_QUALITY, effort: 6 }).toFile(resolve(groundDir, `${name}-albedo.webp`));
  await sharp(resolve(dir, normalFile)).removeAlpha().resize(SIZE, SIZE, fit).toColourspace('srgb')
    .webp({ nearLossless: true, quality: 60, effort: 6 }).toFile(resolve(groundDir, `${name}-normal.webp`));
  console.log(`ground ${name.padEnd(8)} ${assetId}`);
}

const total = readdirSync(texDir, { recursive: true, withFileTypes: true }).reduce((sum, entry) =>
  entry.isDirectory() ? sum : sum + statSync(resolve(entry.parentPath, entry.name)).size, 0);
console.log(`public/tex/ totals ${(total / 1048576).toFixed(2)} MiB of ${BUDGET_MIB} MiB`);
if (total > BUDGET_MIB * 1048576) throw new Error(`Texture budget exceeded: public/tex/ must be at most ${BUDGET_MIB} MiB`);
