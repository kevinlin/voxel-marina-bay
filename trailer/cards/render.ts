// Renders the trailer's cards from trailer/cards/card.html to PNGs at the output size, with a transparent background
// (the end card's dimmed backdrop is its own opaque layer). Playwright with headless Chrome, the same browser the capture runner uses.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TEMPLATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'card.html');

export interface CardSize { width: number; height: number }

export type CardJob =
  | { file: string; kind: 'text'; text: string }
  /** A small place name at the title position (Inter 40 px, no scrim). */
  | { file: string; kind: 'caption'; text: string }
  /** A preview's stand-in for a window no run has: an opaque picture naming the window (`title`), what it will show (`sub`) and why it is there (`note`). */
  | { file: string; kind: 'slate'; title: string; sub: string; note: string }
  | { file: string; kind: 'end' }
  /** The end card's backdrop: `frame`, an image file of real footage, scaled to fill under navy at 75%. */
  | { file: string; kind: 'end-bg'; frame: string }
  /** One PNG per entry of `texts`, in order: the count-up's frames. `file` has a `%d` that becomes the frame number (3 digits). */
  | { file: string; kind: 'bill'; texts: string[] };

export const billFrameFile = (pattern: string, i: number): string => pattern.replace('%d', String(i).padStart(3, '0'));

/** Renders every job into `dir`; returns the file paths written. */
export async function renderCards(dir: string, size: CardSize, jobs: readonly CardJob[]): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const { chromium } = await import('@playwright/test'); // loaded here so importing this module stays cheap in tests
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const written: string[] = [];
  try {
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('requestfailed', (r) => problems.push(`${r.url()} failed: ${r.failure()?.errorText}`));
    for (const job of jobs) {
      const url = new URL(pathToFileURL(TEMPLATE).href);
      url.searchParams.set('kind', job.kind);
      if (job.kind === 'text' || job.kind === 'caption') url.searchParams.set('text', job.text);
      if (job.kind === 'slate') { url.searchParams.set('text', job.title); url.searchParams.set('sub', job.sub); url.searchParams.set('note', job.note); }
      if (job.kind === 'end-bg') url.searchParams.set('bg', pathToFileURL(path.resolve(job.frame)).href);
      await page.goto(url.href);
      await page.evaluate(() => (window as unknown as { cardReady: Promise<boolean> }).cardReady);
      if (job.kind === 'bill') {
        await page.evaluate((t) => (window as unknown as { reserveBill(t: string): void }).reserveBill(t), job.texts[job.texts.length - 1]);
        for (let i = 0; i < job.texts.length; i++) {
          await page.evaluate((t) => (window as unknown as { setBill(t: string): void }).setBill(t), job.texts[i]);
          const file = path.join(dir, billFrameFile(job.file, i));
          await page.screenshot({ path: file, omitBackground: true });
          written.push(file);
        }
      } else {
        const file = path.join(dir, job.file);
        await page.screenshot({ path: file, omitBackground: true });
        written.push(file);
      }
    }
    if (problems.length) throw new Error(`the card template had problems: ${problems.join('; ')}`);
  } finally {
    await browser.close();
  }
  return written;
}
