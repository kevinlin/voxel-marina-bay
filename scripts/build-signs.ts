// Draws the sign faces as vectors and writes public/tex/signs.webp: one row of square cells, in the order of SIGN_ATLAS
// (src/render/streets.ts): Stop, Give Way, No Entry and a 3-aspect signal head, Singapore / Vienna-convention shapes.
// Letters are stroked paths, so the result does not depend on the fonts installed. Offline, no image generation.
// Usage: npx tsx scripts/build-signs.ts
import { mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { SIGN_ATLAS } from '../src/render/streets';
import type { StreetSign } from '../src/types';

const CELL = 256;
const RED = '#c8102e';
const WHITE = '#f6f4ee';

type Point = [number, number];
const points = (list: Point[]) => list.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ');

/** Stroked letters S, T, O, P in a 36 x 56 box. */
const LETTERS: Record<string, string> = {
  S: '<path d="M32 11 C31 3 24 2 18 2 C10 2 4 6 4 14 C4 25 32 30 32 43 C32 52 26 54 18 54 C9 54 4 50 4 43" />',
  T: '<path d="M1 3 H35 M18 3 V54" />',
  O: '<ellipse cx="18" cy="28" rx="14" ry="25" />',
  P: '<path d="M4 55 V3 H20 C29 3 32 9 32 16 C32 24 28 30 20 30 H4" />',
};

function stop(): string {
  const octagon: Point[] = Array.from({ length: 8 }, (_, k) => {
    const a = (Math.PI / 8) * (2 * k + 1);
    return [CELL / 2 + Math.cos(a) * 124, CELL / 2 + Math.sin(a) * 124] as Point;
  });
  const inner = octagon.map(([x, y]) => [CELL / 2 + (x - CELL / 2) * 0.91, CELL / 2 + (y - CELL / 2) * 0.91] as Point);
  const word = [...'STOP'].map((ch, i) => `<g transform="translate(${41 + i * 46} 100)">${LETTERS[ch]}</g>`).join('');
  return `<polygon points="${points(octagon)}" fill="${WHITE}" stroke-linejoin="round" />
<polygon points="${points(inner)}" fill="${RED}" stroke-linejoin="round" />
<g fill="none" stroke="${WHITE}" stroke-width="9" stroke-linecap="butt" stroke-linejoin="round">${word}</g>`;
}

function giveWay(): string {
  const outer: Point[] = [[12, 34], [244, 34], [128, 234]];
  const centroid: Point = [128, 100.67];
  const scale = (k: number) => outer.map(([x, y]) => [centroid[0] + (x - centroid[0]) * k, centroid[1] + (y - centroid[1]) * k] as Point);
  return `<polygon points="${points(outer)}" fill="${RED}" stroke="${RED}" stroke-width="10" stroke-linejoin="round" />
<polygon points="${points(scale(0.62))}" fill="${WHITE}" stroke="${WHITE}" stroke-width="4" stroke-linejoin="round" />`;
}

function noEntry(): string {
  return `<circle cx="128" cy="128" r="124" fill="${WHITE}" />
<circle cx="128" cy="128" r="112" fill="${RED}" />
<rect x="52" y="104" width="152" height="48" rx="5" fill="${WHITE}" />`;
}

function signal(): string {
  const [x, y, w, h] = [88, 26, 80, 204];
  const lamps: [number, string][] = [[y + h / 6, '#d62828'], [y + h / 2, '#e5a21a'], [y + (5 * h) / 6, '#1e9e5a']];
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#1b1d20" stroke="${WHITE}" stroke-width="4" />
${lamps.map(([cy, fill]) => `<circle cx="128" cy="${cy}" r="27" fill="${fill}" stroke="#0c0d0f" stroke-width="4" />`).join('')}`;
}

const DRAW: Record<StreetSign['kind'], () => string> = { stop, 'give-way': giveWay, 'no-entry': noEntry, signal };

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'public/tex/signs.webp');
mkdirSync(dirname(out), { recursive: true });

const cells = await Promise.all(
  SIGN_ATLAS.map(async (kind, i) => ({
    input: await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${CELL}" height="${CELL}" viewBox="0 0 ${CELL} ${CELL}">${DRAW[kind]()}</svg>`)).png().toBuffer(),
    left: i * CELL,
    top: 0,
  })),
);
// the transparent margin keeps a mid-grey colour so mip levels do not pull a black halo into the edges
await sharp({ create: { width: CELL * SIGN_ATLAS.length, height: CELL, channels: 4, background: { r: 200, g: 200, b: 200, alpha: 0 } } })
  .composite(cells)
  .webp({ lossless: true, exact: true, effort: 6 })
  .toFile(out);

console.log(`wrote public/tex/signs.webp ${CELL * SIGN_ATLAS.length}x${CELL}, ${SIGN_ATLAS.join(', ')}, ${statSync(out).size} bytes`);
