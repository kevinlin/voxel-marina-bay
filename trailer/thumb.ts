// The trailer's thumbnail candidates (docs/specs/design_marketing-trailer.md, "Thumbnail and YouTube package"; handoff T8).
//
//   npm run trailer:thumb -- type [T1 T2 T3]                  free: Inter typography over real frames
//   npm run trailer:thumb -- letter L1 L2 L3 [--dry-run]      PAID: one OpenAI Images call per lettering style, guarded and logged
//   npm run trailer:thumb -- compose [A1 ...]                 free: the generated letterings over real frames
//   npm run trailer:thumb -- package                          free: index.json, contact.jpg, small.jpg, copy into the evidence folder
//   npm run trailer:thumb -- all                              type + compose + package (never spends)
//
// Every picture of the game is real capture. A candidate is a real frame from a captured clip, scaled once to 1280x720, with a
// transparent layer composited over it in code: either Inter typography from trailer/cards/thumb.html or an AI-generated
// lettering PNG. The AI only ever makes that lettering (a text prompt goes out, no frame ever does). For every candidate the tool
// compares the result with the source frame outside the layer's alpha mask and records what differs.
//
// `letter` spends money. The only secret it reads is the OPENAI_API_KEY line of .env.local, and the only place it sends it is
// https://api.openai.com. A line is written to .handoff/evidence/T8/spend.jsonl before each call and another after it.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { ffmpeg } from './media';
import { parseEnvKey } from './music-spend';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = path.join(ROOT, 'trailer', 'cards', 'thumb.html');
const DEFAULT_RUN = '2026-12-05T14-38-07-625Z';
const OUT = path.join(ROOT, 'trailer', 'build', 'thumbs');
const FRAMES = path.join(OUT, 'frames');
const LETTER_DIR = path.join(OUT, 'lettering');
const RECORDS = path.join(OUT, 'records');
const EVIDENCE = path.join(ROOT, '.handoff', 'evidence', 'T8');
const LEDGER = path.join(EVIDENCE, 'spend.jsonl');
const PRICING = path.join(EVIDENCE, 'pricing.md');

export const W = 1280;
export const H = 720;
/** JPEG settings for every candidate: 4:4:4 so no chroma is averaged across blocks, and a quality high enough that ringing is small. */
export const JPEG = { quality: 100, chromaSubsampling: '4:4:4' } as const;
/** A block is 8x8 in a 4:4:4 JPEG, so a pixel more than 8 px from the mask shares no block with it. */
const BLOCK = 8;
/** Alpha at or under this is treated as clear in a generated lettering: haze the eye cannot see, which would otherwise put the whole picture in the mask. */
export const ALPHA_FLOOR = 4;
/** Alpha at or over this is treated as solid in a generated lettering. */
export const ALPHA_SOLID = 250;

const t0 = Date.now();
const log = (msg: string) => console.log(`[thumb +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

// ---- rasters: compositing and the outside-mask diff ----------------------------------------------------------------

export interface Raster { width: number; height: number; channels: 3 | 4; data: Uint8Array }

/**
 * `overlay` (RGBA) over `base` (RGB) at (left, top), the usual "over" blend rounded to 8 bits. A pixel the overlay does not
 * cover, or covers with alpha 0, comes out byte-for-byte as it went in. Returns a new image and the mask: 1 wherever the
 * overlay's alpha is above 0, in the base's coordinates. Neither input is changed.
 */
export function compositeOver(base: Raster, overlay: Raster, left = 0, top = 0): { image: Raster; mask: Uint8Array } {
  if (base.channels !== 3) throw new Error('compositeOver: the base must be RGB (3 channels)');
  if (overlay.channels !== 4) throw new Error('compositeOver: the overlay must be RGBA (4 channels)');
  const data = Uint8Array.from(base.data);
  const mask = new Uint8Array(base.width * base.height);
  for (let oy = 0; oy < overlay.height; oy++) {
    const y = top + oy;
    if (y < 0 || y >= base.height) continue;
    for (let ox = 0; ox < overlay.width; ox++) {
      const x = left + ox;
      if (x < 0 || x >= base.width) continue;
      const o = (oy * overlay.width + ox) * 4;
      const a = overlay.data[o + 3];
      if (a === 0) continue;
      const p = y * base.width + x;
      mask[p] = 1;
      for (let c = 0; c < 3; c++) {
        data[p * 3 + c] = a === 255 ? overlay.data[o + c] : Math.round((overlay.data[o + c] * a + data[p * 3 + c] * (255 - a)) / 255);
      }
    }
  }
  return { image: { width: base.width, height: base.height, channels: 3, data }, mask };
}

export interface DiffStats {
  /** Pixels outside the mask. */
  outsidePixels: number;
  /** Of those, how many differ in any channel. */
  differing: number;
  share: number;
  /** The largest difference in any one channel. */
  maxDiff: number;
  meanAbsDiff: number;
}

/** How `output` differs from `source` on every pixel the mask does not cover. */
export function diffOutsideMask(source: Raster, output: Raster, mask: Uint8Array): DiffStats {
  if (source.width !== output.width || source.height !== output.height) throw new Error('diffOutsideMask: the rasters differ in size');
  if (source.channels !== output.channels) throw new Error('diffOutsideMask: the rasters differ in channels');
  if (mask.length !== source.width * source.height) throw new Error('diffOutsideMask: the mask does not match the raster size');
  const n = source.channels;
  let outsidePixels = 0, differing = 0, maxDiff = 0, sum = 0;
  for (let p = 0; p < mask.length; p++) {
    if (mask[p]) continue;
    outsidePixels++;
    let pixelMax = 0;
    for (let c = 0; c < n; c++) {
      const d = Math.abs(source.data[p * n + c] - output.data[p * n + c]);
      sum += d;
      if (d > pixelMax) pixelMax = d;
    }
    if (pixelMax > 0) differing++;
    if (pixelMax > maxDiff) maxDiff = pixelMax;
  }
  return { outsidePixels, differing, share: outsidePixels ? differing / outsidePixels : 0, maxDiff, meanAbsDiff: outsidePixels ? sum / (outsidePixels * n) : 0 };
}

/** The mask grown by `radius` pixels in every direction (a square), clipped at the edges. */
export function dilateMask(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const across = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      for (let dx = Math.max(0, x - radius); dx <= Math.min(width - 1, x + radius); dx++) across[y * width + dx] = 1;
    }
  }
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!across[y * width + x]) continue;
      for (let dy = Math.max(0, y - radius); dy <= Math.min(height - 1, y + radius); dy++) out[dy * width + x] = 1;
    }
  }
  return out;
}

/** The box of pixels whose alpha is at least `minAlpha`, or null when there are none. */
export function alphaBounds(r: Raster, minAlpha = 1): { left: number; top: number; width: number; height: number } | null {
  if (r.channels !== 4) throw new Error('alphaBounds: needs RGBA');
  let left = r.width, top = r.height, right = -1, bottom = -1;
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      if (r.data[(y * r.width + x) * 4 + 3] < minAlpha) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  return right < 0 ? null : { left, top, width: right - left + 1, height: bottom - top + 1 };
}

export type Anchor = 'center' | `${'top' | 'bottom' | 'center'}-${'left' | 'right' | 'center'}`;

/** Where content of this size goes when scaled to fit a box (aspect kept) and pinned to one of its corners or its middle. */
export function fitInBox(content: { width: number; height: number }, box: { x: number; y: number; width: number; height: number }, anchor: Anchor) {
  const scale = Math.min(box.width / content.width, box.height / content.height);
  const width = Math.round(content.width * scale), height = Math.round(content.height * scale);
  const [v, h] = anchor === 'center' ? ['center', 'center'] : anchor.split('-');
  const left = h === 'left' ? box.x : h === 'right' ? box.x + box.width - width : box.x + Math.round((box.width - width) / 2);
  const top = v === 'top' ? box.y : v === 'bottom' ? box.y + box.height - height : box.y + Math.round((box.height - height) / 2);
  return { left, top, width, height, scale };
}

/** Is this really a lettering on a clear background: RGBA, clear corners, and most of the picture clear. Alpha at or under ALPHA_FLOOR counts as clear. */
export function isTransparentCutout(r: Raster): { ok: boolean; transparentShare: number; cornersClear: boolean } {
  if (r.channels !== 4) return { ok: false, transparentShare: 0, cornersClear: false };
  let clear = 0;
  for (let p = 0; p < r.width * r.height; p++) if (r.data[p * 4 + 3] <= ALPHA_FLOOR) clear++;
  const alphaAt = (x: number, y: number) => r.data[(y * r.width + x) * 4 + 3];
  const cornersClear = [alphaAt(0, 0), alphaAt(r.width - 1, 0), alphaAt(0, r.height - 1), alphaAt(r.width - 1, r.height - 1)].every((a) => a <= ALPHA_FLOOR);
  const transparentShare = clear / (r.width * r.height);
  return { ok: cornersClear && transparentShare >= 0.2, transparentShare, cornersClear };
}

/**
 * Tidies a generated lettering in place: alpha at or under ALPHA_FLOOR becomes 0 (haze the eye cannot see, which would otherwise
 * put the whole picture in the mask), alpha at or over ALPHA_SOLID becomes 255 (the generator leaves its faces at 253 or 254).
 * This is the AI asset, never the game frame.
 */
export function cleanCutout(r: Raster): { hazeCleared: number; madeSolid: number } {
  let hazeCleared = 0, madeSolid = 0;
  for (let p = 0; p < r.width * r.height; p++) {
    const a = r.data[p * 4 + 3];
    if (a > 0 && a <= ALPHA_FLOOR) { r.data[p * 4 + 3] = 0; hazeCleared++; }
    else if (a >= ALPHA_SOLID && a < 255) { r.data[p * 4 + 3] = 255; madeSolid++; }
  }
  return { hazeCleared, madeSolid };
}

// ---- the paid call: model, prices, ledger, guard --------------------------------------------------------------------

export const SERVICE = 'openai-images';
export const ORIGIN = 'https://api.openai.com';
/**
 * The current GPT Image model the docs say supports `background: "transparent"`: the Images API reference lists `gpt-image-2.5-sunburst`
 * and `gpt-image-2.5-flare` for opaque and transparent backgrounds (gpt-image-2 has it "in preview"; 2.6 is not listed for it).
 * Sunburst is the one the docs pick "for workflows where precision matters most".
 */
export const MODEL = 'gpt-image-2.5-sunburst';
export const QUALITY = 'high';
/** The user's allocation for this row (handoff T8): US$8, at most 6 calls, US$1.50 for any one call. */
export const CAPS = { totalUsd: 8, perCallUsd: 1.5, maxCalls: 6 } as const;
export const SAFETY_FACTOR = 4;
/** More text input than any of the prompts below, billed at the text rate. */
const PROMPT_TOKENS_BOUND = 1500;
export const USD_PER_M = { textInput: 5, imageInput: 8, imageOutput: 30 } as const;

/**
 * The published per-image output price of gpt-image-2 (image generation guide, "Historical output costs"). The model pages say of
 * GPT-Image-2.5 that "Token rates match GPT Image 2. The GPT Image 2 calculator does not estimate GPT-Image-2.5 token
 * consumption", so there is no published per-image figure for 2.5 and these are the basis for its worst case.
 */
const PUBLISHED_USD: Record<string, Record<string, number>> = {
  low: { '1024x1024': 0.006, '1536x1024': 0.005, '1024x1536': 0.005 },
  medium: { '1024x1024': 0.053, '1536x1024': 0.041, '1024x1536': 0.041 },
  high: { '1024x1024': 0.211, '1536x1024': 0.165, '1024x1536': 0.165 },
};
const PRICED_LIKE = new Set(['gpt-image-2.5-sunburst', 'gpt-image-2.5-flare']);

/** What one call may cost at most: the published price for this size and quality times a safety factor, plus a text-input bound. */
export function worstCaseUsd(model: string, size: string, quality: string): number {
  const published = PRICED_LIKE.has(model) ? PUBLISHED_USD[quality]?.[size] : undefined;
  if (published === undefined) throw new Error(`no published price recorded for ${model} at ${size}, ${quality}, so no worst case can be set`);
  return SAFETY_FACTOR * published + (PROMPT_TOKENS_BOUND * USD_PER_M.textInput) / 1e6;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  total_tokens?: number;
  input_tokens_details?: { text_tokens?: number; image_tokens?: number };
}

/** Dollars for the tokens the API says a call used, at the published rates; null when the usage is missing or malformed. */
export function usageUsd(usage: Usage | null | undefined): number | null {
  if (!usage || typeof usage.input_tokens !== 'number' || typeof usage.output_tokens !== 'number') return null;
  const text = usage.input_tokens_details?.text_tokens ?? 0;
  const image = usage.input_tokens_details?.image_tokens ?? 0;
  const unsplit = Math.max(0, usage.input_tokens - text - image);
  return (text * USD_PER_M.textInput + (image + unsplit) * USD_PER_M.imageInput + usage.output_tokens * USD_PER_M.imageOutput) / 1e6;
}

export interface PreLine { ts: string; service: typeof SERVICE; purpose: string; model: string; size: string; quality: string; worstCaseUsd: number }
export interface PostLine { ts: string; requestId: string | null; outcome: string; usage: Usage | null; usedUsd: number | null }
export interface Call { pre: PreLine; post?: PostLine }

export function parseLedger(text: string): Call[] {
  const calls: Call[] = [];
  text.split('\n').forEach((raw, i) => {
    if (!raw.trim()) return;
    let line: PreLine | PostLine;
    try { line = JSON.parse(raw); } catch { throw new Error(`spend ledger line ${i + 1} is not JSON`); }
    if ('worstCaseUsd' in line) {
      calls.push({ pre: line });
    } else if ('outcome' in line) {
      const last = calls[calls.length - 1];
      if (!last || last.post) throw new Error(`spend ledger line ${i + 1} is an outcome with no call before it`);
      last.post = line;
    } else {
      throw new Error(`spend ledger line ${i + 1} is neither a call nor an outcome`);
    }
  });
  return calls;
}

export type SpendVerdict = { ok: true; used: number; unresolved: number } | { ok: false; reason: string; used: number; unresolved: number };

/** May one more call with this worst case go out? A call with no outcome counts at its worst case, and ends the spending. */
export function checkSpend(calls: readonly Call[], newWorstUsd: number, caps: typeof CAPS = CAPS): SpendVerdict {
  const used = calls.reduce((sum, c) => (c.post ? sum + (c.post.usedUsd ?? c.pre.worstCaseUsd) : sum), 0);
  const open = calls.filter((c) => !c.post);
  const unresolved = open.reduce((sum, c) => sum + c.pre.worstCaseUsd, 0);
  const refuse = (reason: string): SpendVerdict => ({ ok: false, reason, used, unresolved });

  if (open.length) {
    return refuse(`${open.length} earlier call(s) have no recorded outcome and count at their worst case, US$${unresolved.toFixed(2)}: stop spending and report`);
  }
  if (newWorstUsd > caps.perCallUsd) return refuse(`this call's worst case, US$${newWorstUsd.toFixed(2)}, is over the US$${caps.perCallUsd} limit for one call`);
  if (calls.length >= caps.maxCalls) return refuse(`${calls.length} calls are already recorded; the allocation allows at most ${caps.maxCalls}`);
  if (used + unresolved + newWorstUsd > caps.totalUsd + 1e-9) {
    return refuse(`used US$${used.toFixed(2)} + this call's worst case US$${newWorstUsd.toFixed(2)} would pass the US$${caps.totalUsd} allocation`);
  }
  return { ok: true, used, unresolved };
}

/** The value of OPENAI_API_KEY in a dotenv file's text, looking at that one line only. */
export function readOpenAiKey(envText: string): string | undefined {
  const line = envText.split('\n').find((l) => /^\s*(?:export\s+)?OPENAI_API_KEY\s*=/.test(l));
  return line ? parseEnvKey(line, 'OPENAI_API_KEY') : undefined;
}

// ---- the lettering styles and the request ----------------------------------------------------------------------------

export type LetterId = 'L1' | 'L2' | 'L3';
export interface LetterStyle { id: LetterId; lines: string[]; size: string; look: string; prompt: string }

const NOTHING_ELSE = [
  'Title lettering for a video thumbnail, delivered on a fully transparent background.',
  'The picture contains only the lettering and nothing else: no scene, no ground, no cast shadow, no glow, no sparks, no debris, no loose cubes,',
  'no frame, no logo, no watermark, and no other text or extra text of any kind.',
].join(' ');

const promptFor = (lines: string[], look: string): string => [
  NOTHING_ELSE,
  `Spell exactly this, in capital letters, as ${lines.length} centred line${lines.length > 1 ? 's' : ''} from top to bottom: ${lines.map((l, i) => `${['first', 'second', 'third'][i]} line "${l}"`).join(', ')}. Every letter must be correct and fully legible.`,
  look,
  'The lettering fills most of the picture, letters large and tightly packed, bold enough to read at 168 by 94 pixels.',
].join('\n');

const style = (id: LetterId, lines: string[], size: string, look: string): LetterStyle => ({ id, lines, size, look, prompt: promptFor(lines, look) });

/** Three looks, so that each can go over two real frames: the palette is amber #ffb347, warm white #f4f1ea and navy #0b1220. */
export const LETTERING: Record<LetterId, LetterStyle> = {
  L1: style('L1', ['BRING IT', 'DOWN'], '1536x1024',
    'Chunky 3D block letters built from a visible grid of cubes, like a voxel game, seen from the front and slightly from above with deep extrusion. On the first line leave a clearly visible gap between BRING and IT, about the width of one letter, so the two words do not run together. Front faces saturated amber #ffb347, top faces warm white #f4f1ea, side faces a darker amber. A crisp deep navy #0b1220 outline round every letter, so they stay readable over any background. Flat, even lighting.'),
  L2: style('L2', ['EVERYTHING', 'BREAKS'], '1536x1024',
    'Chunky 3D voxel letters, each built from a visible grid of cubes with slightly bevelled cube edges. Front faces warm white #f4f1ea, thick extruded sides in amber #ffb347 falling to the lower right, and a crisp deep navy #0b1220 outline round every letter. Straight-on view, flat, even lighting.'),
  L3: style('L3', ['BRING', 'IT', 'DOWN'], '1024x1536',
    'Tall stacked voxel letters made of large visible cubes with bevelled edges. BRING and IT have warm white #f4f1ea faces with amber #ffb347 sides; DOWN has amber #ffb347 faces with warm white #f4f1ea top faces. A crisp deep navy #0b1220 outline round every letter. Three-quarter isometric view, flat, even lighting.'),
};

export interface ImagesRequest { model: string; prompt: string; size: string; quality: string; background: 'transparent'; output_format: 'png'; n: 1 }

/** The whole request body: a text prompt and the output options. There is no image, mask or file field, so no game frame can go out. */
export function buildRequest(s: LetterStyle): ImagesRequest {
  return { model: MODEL, prompt: s.prompt, size: s.size, quality: QUALITY, background: 'transparent', output_format: 'png', n: 1 };
}

// ---- the typography layer (trailer/cards/thumb.html) -----------------------------------------------------------------

export interface OverlaySpec {
  lines: { text: string; color: 'ink' | 'accent' | 'navy' }[];
  box: { x: number; y: number; width: number };
  align: 'left' | 'right';
  fit: 'justify' | 'uniform';
  outline: 'navy' | 'ink' | 'none';
  scrim?: { corner: 'tl' | 'tr' | 'bl' | 'br'; alpha: number; reachX: number; reachY: number };
  wordmark: { color: 'ink' | 'navy'; at?: { x: number; y: number } };
}
interface Rect { x: number; y: number; width: number; height: number }
export interface OverlayLayout { title: Rect; lines: (Rect & { text: string; fontSize: number })[]; wordmark: Rect }

/** Renders each spec at 1280x720 on a transparent background with the thumbnail template, in headless Chrome. */
export async function renderOverlays(specs: readonly OverlaySpec[]): Promise<{ png: Buffer; layout: OverlayLayout }[]> {
  const { chromium } = await import('@playwright/test'); // loaded here so importing this module stays cheap in tests
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const out: { png: Buffer; layout: OverlayLayout }[] = [];
  try {
    const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('requestfailed', (r) => problems.push(`${r.url()} failed: ${r.failure()?.errorText}`));
    for (const spec of specs) {
      const url = new URL(pathToFileURL(TEMPLATE).href);
      url.searchParams.set('spec', JSON.stringify(spec));
      await page.goto(url.href);
      await page.evaluate(() => (window as unknown as { thumbReady: Promise<boolean> }).thumbReady);
      const layout = await page.evaluate(() => (window as unknown as { thumbLayout(): OverlayLayout }).thumbLayout());
      out.push({ png: await page.screenshot({ omitBackground: true }), layout });
    }
    if (problems.length) throw new Error(`the thumbnail template had problems: ${problems.join('; ')}`);
  } finally {
    await browser.close();
  }
  return out;
}

// ---- the candidates ---------------------------------------------------------------------------------------------------

export interface FrameRef { window: string; frame: number }

interface TypeVersion { id: string; frame: FrameRef; overlay: OverlaySpec }
interface LetterVersion { id: string; lettering: LetterId; frame: FrameRef; box: { x: number; y: number; width: number; height: number }; anchor: Anchor }

const TOWER: FrameRef = { window: 'S6a', frame: 75 }; // Tower 1 tips, the SkyPark torn in two
const TOWER_EARLY: FrameRef = { window: 'S6a', frame: 45 }; // the same fall a second and a half earlier, the SkyPark just breaking away
const TOWER_LOW: FrameRef = { window: 'S6b', frame: 60 }; // from the ground, looking up at the leaning tower and chunks falling past
const SKYLOOP: FrameRef = { window: 'S8', frame: 390 }; // IR2's crown tumbling
const SKYLOOP_EARLY: FrameRef = { window: 'S8', frame: 270 }; // the crown just lifting off the tower
const POSTCARD: FrameRef = { window: 'S4', frame: 120 }; // the bay before: MBS whole

const TYPE_VERSIONS: TypeVersion[] = [
  {
    id: 'T1', frame: TOWER,
    overlay: {
      lines: [{ text: 'BRING IT', color: 'ink' }, { text: 'DOWN', color: 'accent' }],
      box: { x: 700, y: 36, width: 540 }, align: 'right', fit: 'justify', outline: 'navy',
      scrim: { corner: 'tr', alpha: 0.5, reachX: 0.55, reachY: 0.6 }, wordmark: { color: 'ink' },
    },
  },
  {
    id: 'T2', frame: SKYLOOP,
    overlay: {
      lines: [{ text: 'BREAK', color: 'ink' }, { text: 'IT ALL', color: 'accent' }],
      box: { x: 810, y: 50, width: 420 }, align: 'right', fit: 'justify', outline: 'navy',
      scrim: { corner: 'tr', alpha: 0.5, reachX: 0.5, reachY: 0.6 }, wordmark: { color: 'ink' },
    },
  },
  {
    id: 'T3', frame: POSTCARD,
    overlay: {
      // The title goes over the low podium and the water, below the towers, so the SkyPark stays clear; the wordmark sits on the pale sky.
      lines: [{ text: 'EVERYTHING', color: 'ink' }, { text: 'BREAKS', color: 'accent' }],
      box: { x: 60, y: 466, width: 640 }, align: 'left', fit: 'justify', outline: 'navy',
      scrim: { corner: 'bl', alpha: 0.5, reachX: 0.65, reachY: 0.5 }, wordmark: { color: 'navy', at: { x: 60, y: 36 } },
    },
  },
];

// Each lettering goes over two different real frames, in the part of the frame that holds no subject. The box is where the lettering
// may go; it is scaled to fit that box and pinned to the anchor corner.
const LETTER_VERSIONS: LetterVersion[] = [
  { id: 'A1', lettering: 'L1', frame: TOWER, box: { x: 690, y: 30, width: 560, height: 330 }, anchor: 'top-right' },
  { id: 'A2', lettering: 'L1', frame: SKYLOOP, box: { x: 780, y: 40, width: 470, height: 300 }, anchor: 'top-right' },
  { id: 'A3', lettering: 'L2', frame: POSTCARD, box: { x: 40, y: 420, width: 720, height: 290 }, anchor: 'bottom-left' },
  { id: 'A4', lettering: 'L2', frame: TOWER_LOW, box: { x: 30, y: 24, width: 620, height: 300 }, anchor: 'top-left' },
  { id: 'A5', lettering: 'L3', frame: TOWER_EARLY, box: { x: 830, y: 40, width: 430, height: 520 }, anchor: 'top-right' },
  { id: 'A6', lettering: 'L3', frame: SKYLOOP_EARLY, box: { x: 850, y: 30, width: 400, height: 500 }, anchor: 'top-right' },
];

// ---- the capture run and its frames ---------------------------------------------------------------------------------

interface ManifestClip { id: string; file: string; sha256: string; frames: number; fps: number; sessionRange: { first: number; last: number } }
interface Manifest { runId: string; buildSha: string; chrome: string; viewport: [number, number]; clips: ManifestClip[] }

const sha256 = (data: Buffer | Uint8Array): string => createHash('sha256').update(data).digest('hex');
const sha256File = (file: string): string => sha256(readFileSync(file));

export interface Run { id: string; dir: string; manifest: Manifest; manifestSha256: string }

function loadRun(id: string): Run {
  const dir = path.join(ROOT, 'trailer', 'build', id);
  const file = path.join(dir, 'manifest.json');
  if (!existsSync(file)) throw new Error(`no capture run at ${path.relative(ROOT, dir)}`);
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
  return { id, dir, manifest, manifestSha256: sha256File(file) };
}

interface Extracted { png: string; pngSha256: string; clipFile: string; clipSha256: string; sessionFrame: number; fullSize: [number, number] }
const verifiedClips = new Map<string, string>();

/** The frame, taken from the clip at full size (2560x1440), scaled once to 1280x720 and kept as a lossless PNG: the source every candidate is compared against. */
async function extractFrame(run: Run, ref: FrameRef): Promise<Extracted> {
  const clip = run.manifest.clips.find((c) => c.id === ref.window);
  if (!clip) throw new Error(`the run has no window ${ref.window}`);
  if (ref.frame < 0 || ref.frame >= clip.frames) throw new Error(`${ref.window} has ${clip.frames} frames; frame ${ref.frame} is outside it`);
  const clipFile = path.join(run.dir, clip.file);
  let actual = verifiedClips.get(clipFile);
  if (!actual) {
    actual = sha256File(clipFile);
    verifiedClips.set(clipFile, actual);
  }
  if (actual !== clip.sha256) throw new Error(`${clip.file} does not match the SHA-256 in the run's manifest`);

  mkdirSync(FRAMES, { recursive: true });
  const stem = `${ref.window}-${ref.frame}`;
  const full = path.join(FRAMES, `${stem}.full.png`);
  const png = path.join(FRAMES, `${stem}.png`);
  await ffmpeg([
    '-i', clipFile,
    '-vf', `select=eq(n\\,${ref.frame}),scale=in_range=tv:out_range=full:in_color_matrix=bt709`,
    '-frames:v', '1', '-fps_mode', 'passthrough', full,
  ]);
  const meta = await sharp(full).metadata();
  if (meta.width !== 2560 || meta.height !== 1440) throw new Error(`${stem}: expected a 2560x1440 frame, got ${meta.width}x${meta.height}`);
  await sharp(full).resize(W, H, { kernel: 'lanczos3', fit: 'fill' }).removeAlpha().png().toFile(png);
  rmSync(full);
  return { png, pngSha256: sha256File(png), clipFile: path.relative(ROOT, clipFile), clipSha256: clip.sha256, sessionFrame: clip.sessionRange.first + ref.frame, fullSize: [meta.width, meta.height] };
}

const readRaster = async (input: string | Buffer, channels: 3 | 4): Promise<Raster> => {
  const image = sharp(input);
  const { data, info } = await (channels === 3 ? image.removeAlpha() : image.ensureAlpha()).raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, channels, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
};
const rasterBuffer = (r: Raster): Buffer => Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength);

// ---- building and proving a candidate --------------------------------------------------------------------------------

export interface Proof {
  mask: { pixels: number; share: number };
  /** The composite against the source, outside the mask, before any JPEG: must be exactly 0. */
  beforeJpeg: DiffStats;
  /** The decoded thumbnail against the source, outside the mask. */
  afterJpeg: DiffStats;
  /** The untouched source through the same JPEG settings, against the source, outside the same mask: the codec's own noise. */
  jpegOnly: DiffStats;
  /** The thumbnail against that JPEG-only image, outside the mask grown by one block: 0 means the codec treated every block that holds no lettering exactly as it treats the plain frame. */
  farField: { marginPx: number; outsidePixels: number; differing: number; maxDiff: number };
  pass: boolean;
}

export interface Candidate {
  id: string;
  family: 'typography' | 'lettering';
  file: string;
  bytes: number;
  sha256: string;
  width: number;
  height: number;
  text: string;
  frame: { run: string; window: string; frame: number; sessionFrame: number; clipFile: string; clipSha256: string; sourceFile: string; sourceSha256: string; fullSize: [number, number] };
  overlay?: { spec: OverlaySpec; layout: OverlayLayout };
  lettering?: { id: LetterId; file: string; sha256: string; requestId: string | null; model: string; size: string; quality: string; prompt: string; usage: Usage | null; placement: { left: number; top: number; width: number; height: number }; hazeCleared: number; madeSolid: number };
  proof: Proof;
  sideBySide: string;
}

const encodeJpeg = (r: Raster): Promise<Buffer> =>
  sharp(rasterBuffer(r), { raw: { width: r.width, height: r.height, channels: 3 } }).jpeg({ ...JPEG }).toBuffer();

/** Composites `overlay` over the source frame, encodes the JPEG, and measures how the frame outside the overlay's mask changed. */
export async function buildImage(source: Raster, overlay: Raster, left: number, top: number): Promise<{ jpeg: Buffer; proof: Proof }> {
  const { image, mask } = compositeOver(source, overlay, left, top);
  const jpeg = await encodeJpeg(image);
  const decoded = await readRaster(jpeg, 3);
  const jpegOnly = await readRaster(await encodeJpeg(source), 3);
  const grown = dilateMask(mask, source.width, source.height, BLOCK);
  const maskPixels = mask.reduce((a, b) => a + b, 0);
  const beforeJpeg = diffOutsideMask(source, image, mask);
  const far = diffOutsideMask(jpegOnly, decoded, grown);
  const proof: Proof = {
    mask: { pixels: maskPixels, share: maskPixels / mask.length },
    beforeJpeg,
    afterJpeg: diffOutsideMask(source, decoded, mask),
    jpegOnly: diffOutsideMask(source, jpegOnly, mask),
    farField: { marginPx: BLOCK, outsidePixels: far.outsidePixels, differing: far.differing, maxDiff: far.maxDiff },
    pass: beforeJpeg.differing === 0 && far.differing === 0,
  };
  return { jpeg, proof };
}

const GAP = 8;
async function writeSideBySide(sourcePng: string, jpeg: Buffer, file: string): Promise<void> {
  await sharp({ create: { width: W * 2 + GAP, height: H, channels: 3, background: '#0b1220' } })
    .composite([{ input: sourcePng, left: 0, top: 0 }, { input: jpeg, left: W + GAP, top: 0 }])
    .jpeg({ quality: 88 }).toFile(file);
}

function writeRecord(c: Candidate): void {
  mkdirSync(RECORDS, { recursive: true });
  writeFileSync(path.join(RECORDS, `${c.id}.json`), `${JSON.stringify(c, null, 2)}\n`);
}

const readRecord = (id: string): Candidate | undefined => {
  const file = path.join(RECORDS, `${id}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Candidate) : undefined;
};

async function finish(
  run: Run, id: string, family: Candidate['family'], text: string, ref: FrameRef, frame: Extracted, source: Raster,
  built: { jpeg: Buffer; proof: Proof }, extra: Pick<Candidate, 'overlay' | 'lettering'>,
): Promise<Candidate> {
  mkdirSync(OUT, { recursive: true });
  const file = `${id}.jpg`;
  writeFileSync(path.join(OUT, file), built.jpeg);
  const sideBySide = `${id}.side.jpg`;
  await writeSideBySide(frame.png, built.jpeg, path.join(OUT, sideBySide));
  const c: Candidate = {
    id, family, file, bytes: built.jpeg.length, sha256: sha256(built.jpeg), width: source.width, height: source.height, text,
    frame: { run: run.id, window: ref.window, frame: ref.frame, sessionFrame: frame.sessionFrame, clipFile: frame.clipFile, clipSha256: frame.clipSha256, sourceFile: path.relative(ROOT, frame.png), sourceSha256: frame.pngSha256, fullSize: frame.fullSize },
    ...extra, proof: built.proof, sideBySide,
  };
  writeRecord(c);
  const p = c.proof;
  log(`${id}: ${ref.window}@${ref.frame} "${text}" ${(c.bytes / 1024).toFixed(0)} KB; mask ${(p.mask.share * 100).toFixed(1)}% of the frame; outside it: before JPEG ${p.beforeJpeg.differing} px differ, after JPEG ${(p.afterJpeg.share * 100).toFixed(3)}% differ (max ${p.afterJpeg.maxDiff}); plain-frame JPEG alone ${(p.jpegOnly.share * 100).toFixed(3)}% (max ${p.jpegOnly.maxDiff}); far field ${p.farField.differing} px differ from it${p.pass ? '' : ' - FAILED'}`);
  return c;
}

async function buildType(run: Run, versions: readonly TypeVersion[]): Promise<Candidate[]> {
  const overlays = await renderOverlays(versions.map((v) => v.overlay));
  const out: Candidate[] = [];
  for (const [i, v] of versions.entries()) {
    const frame = await extractFrame(run, v.frame);
    const source = await readRaster(frame.png, 3);
    const overlay = await readRaster(overlays[i].png, 4);
    const built = await buildImage(source, overlay, 0, 0);
    out.push(await finish(run, v.id, 'typography', v.overlay.lines.map((l) => l.text).join(' '), v.frame, frame, source, built, { overlay: { spec: v.overlay, layout: overlays[i].layout } }));
  }
  return out;
}

interface LetterMeta { id: LetterId; requestId: string | null; model: string; size: string; quality: string; prompt: string; usage: Usage | null; created?: number; file: string; sha256: string }
const letterMeta = (id: LetterId): LetterMeta | undefined => {
  const file = path.join(LETTER_DIR, `${id}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as LetterMeta) : undefined;
};

async function buildLettering(run: Run, versions: readonly LetterVersion[]): Promise<Candidate[]> {
  const out: Candidate[] = [];
  for (const v of versions) {
    const file = path.join(LETTER_DIR, `${v.lettering}.png`);
    const meta = letterMeta(v.lettering);
    if (!existsSync(file) || !meta) { log(`${v.id}: skipped, ${v.lettering} has not been generated`); continue; }
    const frame = await extractFrame(run, v.frame);
    const source = await readRaster(frame.png, 3);

    const cut = await readRaster(file, 4);
    const tidied = cleanCutout(cut);
    const bounds = alphaBounds(cut, 16);
    if (!bounds) throw new Error(`${v.lettering}.png has no lettering in it`);
    const fit = fitInBox(bounds, v.box, v.anchor);
    const { data, info } = await sharp(rasterBuffer(cut), { raw: { width: cut.width, height: cut.height, channels: 4 } })
      .extract(bounds).resize(fit.width, fit.height, { kernel: 'lanczos3', fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
    const overlay: Raster = { width: info.width, height: info.height, channels: 4, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
    cleanCutout(overlay); // resizing leaves new faint and near-opaque values at the edges

    const built = await buildImage(source, overlay, fit.left, fit.top);
    const style = LETTERING[v.lettering];
    out.push(await finish(run, v.id, 'lettering', style.lines.join(' '), v.frame, frame, source, built, {
      lettering: {
        id: v.lettering, file: path.relative(ROOT, file), sha256: meta.sha256, requestId: meta.requestId, model: meta.model, size: meta.size, quality: meta.quality,
        prompt: meta.prompt, usage: meta.usage, placement: { left: fit.left, top: fit.top, width: fit.width, height: fit.height }, ...tidied,
      },
    }));
  }
  return out;
}

// ---- the paid call ---------------------------------------------------------------------------------------------------

let apiKey: string | undefined;
function key(): string {
  if (apiKey) return apiKey;
  const file = path.join(ROOT, '.env.local');
  if (!existsSync(file)) throw new Error('.env.local is missing');
  apiKey = readOpenAiKey(readFileSync(file, 'utf8'));
  if (!apiKey) throw new Error('.env.local has no OPENAI_API_KEY line');
  return apiKey;
}
/** Anything printed goes through here, so the key cannot reach a log even inside an error message. */
const scrub = (text: string) => (apiKey ? text.split(apiKey).join('***') : text);

function request(pathAndQuery: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(pathAndQuery, ORIGIN);
  if (url.origin !== ORIGIN) throw new Error(`refusing to send the key to ${url.origin}`);
  return fetch(url, { ...init, redirect: 'error', headers: { ...init.headers, authorization: `Bearer ${key()}` } });
}

const readLedger = (): Call[] => parseLedger(existsSync(LEDGER) ? readFileSync(LEDGER, 'utf8') : '');
const append = (line: object) => appendFileSync(LEDGER, `${JSON.stringify(line)}\n`, { flush: true });
/** Statuses that mean the request was refused before any image was made, so nothing was billed. */
const NOT_BILLED = new Set([401, 403, 404, 429]);

/** Free: is the model there for this key? Saves a paid call on a typo or a missing access grant. */
async function modelAvailable(): Promise<void> {
  const res = await request(`/v1/models/${MODEL}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`GET /v1/models/${MODEL} answered ${res.status}: this key cannot use the model, nothing was spent`);
}

/** A re-roll keeps the lettering it replaces as `<id>.prev-<n>.png` and `.json`, so the ledger's earlier request still has its file. */
function archivePrevious(id: LetterId): void {
  let n = 1;
  while (existsSync(path.join(LETTER_DIR, `${id}.prev-${n}.png`)) || existsSync(path.join(LETTER_DIR, `${id}.prev-${n}.json`))) n++;
  for (const ext of ['png', 'json']) {
    const from = path.join(LETTER_DIR, `${id}.${ext}`);
    if (existsSync(from)) renameSync(from, path.join(LETTER_DIR, `${id}.prev-${n}.${ext}`));
  }
}

async function generate(id: LetterId, o: { dryRun: boolean; reroll: boolean }): Promise<void> {
  const s = LETTERING[id];
  if (!existsSync(PRICING)) throw new Error('.handoff/evidence/T8/pricing.md is missing: record the price before any spend');
  const worst = worstCaseUsd(MODEL, s.size, QUALITY);
  const calls = readLedger();
  const purpose = `title lettering ${id} "${s.lines.join(' / ')}", ${MODEL}, ${s.size}, ${QUALITY}, transparent PNG`;
  const file = path.join(LETTER_DIR, `${id}.png`);
  if (!o.reroll && (existsSync(file) || calls.some((c) => c.pre.purpose.startsWith(`title lettering ${id} `)))) {
    throw new Error(`lettering ${id} already has a ledger entry or a file; a re-roll is a second paid call (--reroll)`);
  }
  const verdict = checkSpend(calls, worst);
  if (!verdict.ok) throw new Error(`refusing to spend: ${verdict.reason}`);
  log(`${id}: ${MODEL}, ${s.size}, ${QUALITY}, worst case US$${worst.toFixed(3)}, used so far US$${verdict.used.toFixed(3)} in ${calls.length} call(s)${o.dryRun ? ' [dry run, no call]' : ''}`);
  if (o.dryRun) return;

  await modelAvailable();
  mkdirSync(EVIDENCE, { recursive: true });
  mkdirSync(LETTER_DIR, { recursive: true });
  const body = buildRequest(s);
  append({ ts: new Date().toISOString(), service: SERVICE, purpose, model: MODEL, size: s.size, quality: QUALITY, worstCaseUsd: worst } satisfies PreLine);

  let outcome = 'network_error', requestId: string | null = null, usage: Usage | null = null, status = 0, created: number | undefined, saved: Buffer | undefined;
  try {
    const res = await request('/v1/images/generations', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(600_000),
    });
    status = res.status;
    requestId = res.headers.get('x-request-id');
    if (res.ok) {
      const json = (await res.json()) as { created?: number; usage?: Usage; data?: { b64_json?: string }[] };
      usage = json.usage ?? null;
      created = json.created;
      const b64 = json.data?.[0]?.b64_json;
      if (b64) { saved = Buffer.from(b64, 'base64'); outcome = saved.length ? 'ok' : 'empty_body'; } else { outcome = 'empty_body'; }
    } else {
      const text = await res.text().catch(() => '');
      let code = '';
      try { const c = JSON.parse(text)?.error?.code; if (typeof c === 'string' && /^[a-z0-9_]{1,64}$/.test(c)) code = `:${c}`; } catch { /* not JSON */ }
      outcome = `http_${status}${code}`;
      log(`the API said: ${scrub(text).slice(0, 400)}`);
    }
  } catch (error) {
    log(`call failed: ${scrub(error instanceof Error ? error.message : String(error))}`);
  }
  // usedUsd null counts the call at its worst case: so does a call whose usage the API did not return.
  const usedUsd = outcome === 'ok' ? usageUsd(usage) : NOT_BILLED.has(status) ? 0 : null;
  append({ ts: new Date().toISOString(), requestId, outcome, usage, usedUsd } satisfies PostLine);
  log(`${id}: ${outcome}; request ${requestId ?? 'none'}; counted US$${(usedUsd ?? worst).toFixed(4)}${usage ? ` (${usage.output_tokens} output tokens)` : ''}`);
  if (outcome !== 'ok' || !saved) throw new Error(`lettering ${id} did not generate (${outcome}); stopping`);

  const raster = await readRaster(saved, 4);
  const clear = isTransparentCutout(raster);
  archivePrevious(id);
  const target = clear.ok ? file : path.join(LETTER_DIR, `${id}.not-transparent.png`);
  writeFileSync(target, saved);
  writeFileSync(path.join(LETTER_DIR, `${id}.json`), `${JSON.stringify({
    id, requestId, model: MODEL, size: s.size, quality: QUALITY, prompt: s.prompt, usage, created, file: path.relative(ROOT, target), sha256: sha256(saved),
    width: raster.width, height: raster.height, transparentShare: clear.transparentShare, cornersClear: clear.cornersClear,
  }, null, 2)}\n`);
  log(`${id}: ${raster.width}x${raster.height}, ${(clear.transparentShare * 100).toFixed(0)}% clear, saved ${path.relative(ROOT, target)}`);
  if (!clear.ok) throw new Error(`lettering ${id} came back without a transparent background; stopping`);
}

// ---- the contact images, the index and the evidence ------------------------------------------------------------------

/** All candidates at 640x360, three to a row, each id on a strip under its tile so no label covers a picture. */
async function makeContact(cs: readonly Candidate[]): Promise<void> {
  const cols = 3, tw = 640, th = 360, strip = 34, rows = Math.ceil(cs.length / cols);
  const cell = th + strip;
  const tiles = await Promise.all(cs.map((c, i) => sharp(path.join(OUT, c.file)).resize(tw, th, { kernel: 'lanczos3', fit: 'fill' }).toBuffer().then((input) => ({ input, left: (i % cols) * tw, top: Math.floor(i / cols) * cell }))));
  const names = cs.map((c, i) => `<text x="${(i % cols) * tw + 14}" y="${Math.floor(i / cols) * cell + th + 24}" font-size="20" font-weight="700" fill="#f4f1ea">${c.id}</text>`).join('');
  const svg = `<svg width="${cols * tw}" height="${rows * cell}" xmlns="http://www.w3.org/2000/svg" font-family="Helvetica, Arial, sans-serif">${names}</svg>`;
  await sharp({ create: { width: cols * tw, height: rows * cell, channels: 3, background: '#0b1220' } })
    .composite([...tiles, { input: Buffer.from(svg), left: 0, top: 0 }]).jpeg({ quality: 90 }).toFile(path.join(OUT, 'contact.jpg'));
}

/** Every candidate at YouTube's smallest size, 168x94, in one row on a dark ground with its id under it. */
async function makeSmall(cs: readonly Candidate[]): Promise<void> {
  const tw = 168, th = 94, gutter = 12, strip = 22;
  const width = cs.length * tw + (cs.length + 1) * gutter, height = th + 2 * gutter + strip;
  const tiles = await Promise.all(cs.map((c, i) => sharp(path.join(OUT, c.file)).resize(tw, th, { kernel: 'lanczos3', fit: 'fill' }).toBuffer().then((input) => ({ input, left: gutter + i * (tw + gutter), top: gutter }))));
  const names = cs.map((c, i) => `<text x="${gutter + i * (tw + gutter) + tw / 2}" y="${gutter + th + 16}" font-size="13" text-anchor="middle" fill="#cfd3da">${c.id}</text>`).join('');
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" font-family="Helvetica, Arial, sans-serif">${names}</svg>`;
  await sharp({ create: { width, height, channels: 3, background: '#202124' } })
    .composite([...tiles, { input: Buffer.from(svg), left: 0, top: 0 }]).jpeg({ quality: 95 }).toFile(path.join(OUT, 'small.jpg'));
}

const order = (id: string) => (id.startsWith('T') ? 0 : 1) * 100 + Number(id.slice(1));

async function packageUp(run: Run): Promise<void> {
  const ids = [...TYPE_VERSIONS.map((v) => v.id), ...LETTER_VERSIONS.map((v) => v.id)];
  const cs = ids.map(readRecord).filter((c): c is Candidate => !!c).sort((a, b) => order(a.id) - order(b.id));
  if (!cs.length) throw new Error('no candidates built yet: run `type` and `compose` first');
  const problems: string[] = [];
  for (const c of cs) {
    if (c.bytes >= 2 * 1024 * 1024) problems.push(`${c.id} is ${c.bytes} bytes, over 2 MB`);
    if (c.width !== W || c.height !== H) problems.push(`${c.id} is ${c.width}x${c.height}`);
    if (!c.proof.pass) problems.push(`${c.id}: the frame outside the layer changed`);
    if (sha256File(path.join(OUT, c.file)) !== c.sha256) problems.push(`${c.id}.jpg changed after it was recorded`);
  }
  await makeContact(cs);
  await makeSmall(cs);

  const calls = readLedger();
  const used = calls.reduce((sum, c) => sum + (c.post ? (c.post.usedUsd ?? c.pre.worstCaseUsd) : c.pre.worstCaseUsd), 0);
  const index = {
    generatedAt: new Date().toISOString(),
    run: { id: run.id, buildSha: run.manifest.buildSha, chrome: run.manifest.chrome, manifestSha256: run.manifestSha256 },
    size: { width: W, height: H },
    jpeg: { ...JPEG },
    palette: { ink: '#f4f1ea', navy: '#0b1220', accent: '#ffb347' },
    notes: [
      'Every frame is real capture from the run above: a 2560x1440 frame taken from the clip and scaled once to 1280x720 (frames/<window>-<frame>.png), never AI-generated or AI-edited.',
      'AI made the title lettering only (L1..L3, transparent PNG, text prompt only). It is composited in code; proof.* compares each thumbnail with its source frame outside the layer\'s alpha mask.',
    ],
    spend: { service: SERVICE, model: MODEL, calls: calls.length, usedUsd: used, allocationUsd: CAPS.totalUsd, maxCalls: CAPS.maxCalls, ledger: path.relative(ROOT, LEDGER) },
    files: { contact: 'contact.jpg', small: 'small.jpg' },
    candidates: cs,
    problems,
  };
  writeFileSync(path.join(OUT, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);

  mkdirSync(EVIDENCE, { recursive: true });
  for (const f of ['index.json', 'contact.jpg', 'small.jpg', ...readdirSync(OUT).filter((f) => f.endsWith('.side.jpg'))]) copyFileSync(path.join(OUT, f), path.join(EVIDENCE, f));
  log(`${cs.length} candidates (${cs.map((c) => c.id).join(', ')}); index.json, contact.jpg and small.jpg written; copied to ${path.relative(ROOT, EVIDENCE)}; spend US$${used.toFixed(4)} in ${calls.length} call(s)`);
  if (problems.length) throw new Error(`problems:\n  ${problems.join('\n  ')}`);
}

// ---- command line ----------------------------------------------------------------------------------------------------

const USAGE = 'usage: npm run trailer:thumb -- type [T1..] | letter L1 [L2 L3] [--dry-run] [--reroll] | compose [A1..] | package | all  [--run <run id>]';

export function parseArgs(argv: string[]): { command: string; ids: string[]; dryRun: boolean; reroll: boolean; run: string } {
  const [command, ...rest] = argv;
  const out = { command: command ?? '', ids: [] as string[], dryRun: false, reroll: false, run: DEFAULT_RUN };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--reroll') out.reroll = true;
    else if (a === '--run') out.run = rest[++i] ?? '';
    else if (/^[TAL]\d+$/.test(a)) out.ids.push(a);
    else throw new Error(`unknown argument "${a}"\n${USAGE}`);
  }
  if (!['type', 'letter', 'compose', 'package', 'all'].includes(out.command)) throw new Error(USAGE);
  if (out.command === 'letter') {
    if (!out.ids.length) throw new Error(`name the lettering styles (${Object.keys(LETTERING).join(', ')})\n${USAGE}`);
    for (const id of out.ids) if (!(id in LETTERING)) throw new Error(`no lettering style ${id}\n${USAGE}`);
  }
  return out;
}

const pick = <T extends { id: string }>(all: readonly T[], ids: string[]): T[] => {
  if (!ids.length) return [...all];
  const chosen = all.filter((v) => ids.includes(v.id));
  const unknown = ids.filter((id) => !all.some((v) => v.id === id));
  if (unknown.length) throw new Error(`no such candidate: ${unknown.join(', ')}`);
  return chosen;
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(OUT, { recursive: true });
  if (args.command === 'letter') {
    for (const id of args.ids as LetterId[]) await generate(id, args);
    return;
  }
  const run = loadRun(args.run);
  if (args.command === 'type' || args.command === 'all') await buildType(run, pick(TYPE_VERSIONS, args.command === 'all' ? [] : args.ids));
  if (args.command === 'compose' || args.command === 'all') await buildLettering(run, pick(LETTER_VERSIONS, args.command === 'all' ? [] : args.ids));
  if (args.command === 'package' || args.command === 'all') await packageUp(run);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(scrub(error instanceof Error ? error.message : String(error)));
    process.exit(1);
  });
}
