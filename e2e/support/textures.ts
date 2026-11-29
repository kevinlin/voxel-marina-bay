import { errors, type Page } from '@playwright/test';
import type { TextureStatus } from '../../src/types';
import type { Game } from './game';
import { TIMEOUTS } from './target';

// Waiting and routing scaffolding for the texture scenarios (MB-13) and the texture precondition of MB-08/MB-09.
// Nothing here asserts; the scenarios assert on what these return.

/** Frames that must have been drawn with the textures before a timing window starts (MB-08, MB-09). */
export const WARM_FRAMES = 60;

export interface TextureOutcome {
  status: TextureStatus;
  /** performance.now() in the page when the driver's poll first saw a terminal state: ms since navigation start. */
  atMs: number;
}

/**
 * Wait until textures().state is 'bound' or 'failed' and report when, on the page's own navigation clock
 * (performance.now() is ms since navigation start, the same origin as `readyAt`). Polls every 25 ms inside the page, so
 * `atMs` is at most one poll (plus any main-thread stall) later than the real moment: it can only overstate. `textures()`
 * not being wired yet counts as "not yet" (the hook exists before its parts are wired), so a product that never wires it
 * runs into the timeout, whose message says so; any other error from the hook rejects the wait.
 */
export async function waitForTextureOutcome(game: Game, timeoutMs: number = TIMEOUTS.textures): Promise<TextureOutcome> {
  try {
    const handle = await game.page.waitForFunction(
      () => {
        const hook = window.__marina;
        if (!hook) return false; // the hook is installed a little after navigation starts
        let status;
        try {
          status = hook.textures();
        } catch (e) {
          // window.__marina exists from the first line of main.ts and the parts are wired later: not wired yet is "not yet".
          if (e instanceof Error && e.message.startsWith('not wired')) return false;
          throw e;
        }
        return status.state === 'bound' || status.state === 'failed' ? { status, atMs: performance.now() } : false;
      },
      undefined,
      { timeout: timeoutMs, polling: 25 },
    );
    return (await handle.jsonValue()) as TextureOutcome;
  } catch (e) {
    if (!(e instanceof errors.TimeoutError)) throw e;
    const last = await game.textures().then((t) => JSON.stringify(t), (err: Error) => `unreadable (${err.message})`);
    throw new Error(`textures().state was neither 'bound' nor 'failed' ${timeoutMs} ms into the wait; last status: ${last}`);
  }
}

/**
 * Wait until the textures are bound and at least `minFrames` frames have been drawn with them since (the precondition of
 * the timing windows), or until they failed. Returns the status; the caller asserts it. Times out with the last status.
 */
export async function waitForTexturesWarm(game: Game, minFrames: number = WARM_FRAMES, timeoutMs: number = TIMEOUTS.textures): Promise<TextureStatus> {
  try {
    const handle = await game.page.waitForFunction(
      (frames) => {
        const hook = window.__marina;
        if (!hook) return false;
        let status;
        try {
          status = hook.textures();
        } catch (e) {
          if (e instanceof Error && e.message.startsWith('not wired')) return false; // wired later than the hook itself
          throw e;
        }
        return status.state === 'failed' || (status.state === 'bound' && status.framesSinceBound >= frames) ? status : false;
      },
      minFrames,
      { timeout: timeoutMs, polling: 100 },
    );
    return (await handle.jsonValue()) as TextureStatus;
  } catch (e) {
    if (!(e instanceof errors.TimeoutError)) throw e;
    const last = await game.textures().then((t) => JSON.stringify(t), (err: Error) => `unreadable (${err.message})`);
    throw new Error(`the textures were not bound with ${minFrames} frames drawn ${timeoutMs} ms into the wait; last status: ${last}`);
  }
}

/** Resolve after `count` real animation frames in the page. Rejects after TIMEOUTS.frames (a hidden tab draws none). */
export function framesRendered(page: Page, count: number): Promise<void> {
  return page.evaluate(
    ([n, timeoutMs]) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${n} animation frames did not pass within ${timeoutMs} ms (tab hidden?)`)), timeoutMs);
        let left = n;
        const tick = () => {
          if (--left <= 0) {
            clearTimeout(timer);
            resolve();
          } else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    [count, TIMEOUTS.frames] as const,
  );
}

/**
 * Answer every request under /tex/ (the manifest and every layer) with 404, before the page's first navigation. Returns
 * the URLs it answered, so a scenario can show the failure came from these 404s and not from somewhere else.
 */
export async function routeTexturesTo404(page: Page): Promise<{ readonly urls: string[] }> {
  const urls: string[] = [];
  await page.route(
    (url) => url.pathname.startsWith('/tex/'),
    (route) => {
      urls.push(route.request().url());
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    },
  );
  return { urls };
}
