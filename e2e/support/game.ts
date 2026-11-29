import type { Page } from '@playwright/test';
import type { MarinaTestHook, TextureStatus, ToolId, Tower, Vec3 } from '../../src/types';
import { TIMEOUTS } from './target';

// Typed handle on window.__marina. Every call is a thin page.evaluate over the real hook: nothing is stubbed or cached,
// so a scenario can only pass if the game itself reports it.

export type Leg = 'west' | 'east';
export interface ChargePoint {
  p: Vec3;
  n: Vec3;
}
export type Stats = ReturnType<MarinaTestHook['stats']>;
export type Hit = ReturnType<MarinaTestHook['lastHit']>;

export interface FrameSample {
  /** window.__marina.frameTimes() read at the end of the window (last 1,200 rAF deltas, ms). */
  frames: number[];
  /** rAF callbacks an independent counter inside the page saw during the window (frames delivered since it started). */
  browserFrames: number;
  /** Wall time the window really lasted, ms (setTimeout overshoots a little). */
  elapsedMs: number;
}

/** One sample of the line scan: distance along the line, the world point, the material id there (0 = air). */
export interface LineSample {
  s: number;
  p: Vec3;
  m: number;
}

/** A wheel event as the page received it (what the game's own listener sees). */
export interface WheelRecord {
  deltaY: number;
  deltaMode: number;
}

export class Game {
  constructor(readonly page: Page) {}

  /**
   * Fresh navigation. Does not wait for the game: MB-02 looks at the page before and independent of `ready`.
   * `search` is a query string such as `?cam=...` (see camAtLegFoot).
   */
  async open(search = ''): Promise<void> {
    await this.page.goto(`/${search}`, { waitUntil: 'domcontentloaded' });
  }

  /** Reload the current page (same browser context, so localStorage survives). Does not wait for the game. */
  async reload(): Promise<void> {
    await this.page.reload({ waitUntil: 'domcontentloaded' });
  }

  /** Waits for the hook to be installed and `ready` to resolve; returns the game's own `readyAt` (ms since navigation start). */
  async whenReady(): Promise<number> {
    await this.page.waitForFunction(() => window.__marina !== undefined, undefined, {
      timeout: TIMEOUTS.ready,
      polling: 50, // interval, not rAF: the page may be busy uploading when the hook appears
    });
    return this.page.evaluate(async (timeoutMs) => {
      const hook = window.__marina!;
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`window.__marina.ready did not resolve within ${timeoutMs} ms`)), timeoutMs),
      );
      await Promise.race([hook.ready, timeout]);
      return hook.readyAt;
    }, TIMEOUTS.ready);
  }

  /** open() then whenReady(). */
  async load(): Promise<number> {
    await this.open();
    return this.whenReady();
  }

  /**
   * Click "Click to play" the way a player would, so timing scenarios run in the playing state (audio context resumed,
   * start screen gone). Returns false if no such control showed up; that is reported, not fatal, because MB-02 owns the
   * start screen and a refused pointer lock must not fail a frame-time scenario.
   */
  async enterGame(): Promise<boolean> {
    try {
      await this.page.getByText(/click to play/i).first().click({ timeout: 5_000 });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Click "Click to play" the way a player would and wait until the browser really granted pointer lock to the canvas
   * (`document.pointerLockElement` is `canvas#game`, the only canvas in index.html). Unlike enterGame() this is not
   * best-effort: scenarios that press keys, scroll and click need the lock, so a refusal fails here with the start
   * screen's own reason.
   */
  async enterPlay(): Promise<void> {
    await this.page.bringToFront(); // pointer lock needs a focused document
    await this.page.getByRole('button', { name: /click to play/i }).click({ timeout: TIMEOUTS.pointerLock });
    try {
      await this.page.waitForFunction(
        () => {
          const canvas = document.querySelector('canvas#game');
          return canvas !== null && document.pointerLockElement === canvas;
        },
        undefined,
        { timeout: TIMEOUTS.pointerLock },
      );
    } catch {
      const said = await this.page.locator('dialog [role="status"]').first().textContent({ timeout: 1_000 }).catch(() => null);
      throw new Error(
        `document.pointerLockElement did not become the canvas within ${TIMEOUTS.pointerLock} ms of "Click to play"` +
          (said?.trim() ? ` (the start screen says: "${said.trim()}")` : ''),
      );
    }
  }

  /** A real key press (keydown + keyup) by `KeyboardEvent.code`, e.g. 'Digit3', 'KeyQ', 'KeyH'. */
  async press(code: string): Promise<void> {
    await this.page.keyboard.press(code);
  }

  /**
   * One real mouse-wheel event of `deltaY` pixels (positive = wheel down) at the pointer's current position. The pointer is
   * not moved first: under pointer lock a move would turn the camera. Returns the wheel events the page received while this
   * ran, so a scenario can report the delta the game actually saw.
   */
  async wheel(deltaY: number): Promise<WheelRecord[]> {
    type Held = Window & { __e2eWheel?: WheelRecord[] };
    await this.page.evaluate(() => {
      const w = window as Held;
      if (!w.__e2eWheel) {
        const log: WheelRecord[] = [];
        w.__e2eWheel = log;
        // Capture phase on window: sees the event before the game does and changes nothing.
        window.addEventListener('wheel', (e) => log.push({ deltaY: e.deltaY, deltaMode: e.deltaMode }), { capture: true, passive: true });
      }
      w.__e2eWheel.length = 0;
    });
    await this.page.mouse.wheel(0, deltaY);
    return this.page.evaluate(() => [...((window as Held).__e2eWheel ?? [])]);
  }

  /** A real left click (button down, button up) at the pointer's current position, without moving it. */
  async leftClick(): Promise<void> {
    await this.page.mouse.down({ button: 'left' });
    await this.page.mouse.up({ button: 'left' });
  }

  stats(): Promise<Stats> {
    return this.page.evaluate(() => window.__marina!.stats());
  }
  gridHash(): Promise<number> {
    return this.page.evaluate(() => window.__marina!.gridHash());
  }
  lastHit(): Promise<Hit> {
    return this.page.evaluate(() => window.__marina!.lastHit());
  }
  trackedTop(tower: Tower): Promise<number> {
    return this.page.evaluate((t) => window.__marina!.trackedTop(t), tower);
  }
  roofTop(tower: Tower): Promise<number> {
    return this.page.evaluate((t) => window.__marina!.roofTop(t), tower);
  }
  standingTop(tower: Tower): Promise<number> {
    return this.page.evaluate((t) => window.__marina!.standingTop(t), tower);
  }
  towerVoxels(tower: Tower): Promise<number> {
    return this.page.evaluate((t) => window.__marina!.towerVoxels(t), tower);
  }
  deckVoxelsAbove(tower: Tower): Promise<number> {
    return this.page.evaluate((t) => window.__marina!.deckVoxelsAbove(t), tower);
  }
  legRing(tower: Tower, leg: Leg, count: number): Promise<ChargePoint[]> {
    return this.page.evaluate(([t, l, c]) => window.__marina!.legRing(t, l, c), [tower, leg, count] as const);
  }

  /** Places every charge in one page round trip, in the order given. */
  async placeCharges(points: ChargePoint[]): Promise<void> {
    await this.page.evaluate((pts) => {
      for (const c of pts) window.__marina!.placeCharge(c.p, c.n);
    }, points);
  }
  async detonate(): Promise<void> {
    await this.page.evaluate(() => window.__marina!.detonate());
  }
  async fireRocket(from: Vec3, dir: Vec3): Promise<void> {
    await this.page.evaluate(([f, d]) => window.__marina!.fireRocket(f, d), [from, dir] as const);
  }
  /** The hook's entry for a left click with `tool` selected. */
  async useTool(tool: ToolId, from: Vec3, dir: Vec3): Promise<void> {
    await this.page.evaluate(([t, f, d]) => window.__marina!.useTool(t, f, d), [tool, from, dir] as const);
  }
  /** The player's current selection. */
  tool(): Promise<ToolId> {
    return this.page.evaluate(() => window.__marina!.tool());
  }
  voxelAt(p: Vec3): Promise<number> {
    return this.page.evaluate((q) => window.__marina!.voxelAt(q), p);
  }
  textures(): Promise<TextureStatus> {
    return this.page.evaluate(() => window.__marina!.textures());
  }

  /**
   * voxelAt() sampled every `stepM` along the line from + dir * s for s in [fromM, toM], in one page round trip. The step
   * is below the voxel size (0.5 m) so no cell the line passes through can be skipped.
   */
  voxelsAlong(from: Vec3, dir: Vec3, fromM: number, toM: number, stepM: number): Promise<LineSample[]> {
    return this.page.evaluate(
      ([f, d, a, b, step]) => {
        const hook = window.__marina!;
        const out: { s: number; p: [number, number, number]; m: number }[] = [];
        const n = Math.floor((b - a) / step + 1e-9);
        for (let i = 0; i <= n; i++) {
          const s = a + i * step;
          const p: [number, number, number] = [f[0] + d[0] * s, f[1] + d[1] * s, f[2] + d[2] * s];
          out.push({ s, p, m: hook.voxelAt(p) });
        }
        return out;
      },
      [from, dir, fromM, toM, stepM] as const,
    );
  }

  /** Fixed 1/60 s steps, waits for worker replies. Correctness only; never use it to measure time. */
  async advance(seconds: number): Promise<void> {
    await this.page.evaluate((s) => window.__marina!.advance(s), seconds);
  }
  async reset(): Promise<void> {
    await this.page.evaluate(() => window.__marina!.reset());
  }
  /** detonate() immediately followed by reset() in the same task, so the worker's carve replies arrive after the reset. */
  async detonateThenResetAtOnce(): Promise<void> {
    await this.page.evaluate(() => {
      const hook = window.__marina!;
      hook.detonate();
      return hook.reset();
    });
  }

  /**
   * Advance in `stepSeconds` chunks until `done()` holds or `maxSeconds` of simulated time have passed.
   * Chunking does not change the simulation (each chunk is a whole number of 1/60 s steps when stepSeconds is a multiple of 1/60).
   * Returns whether `done()` held and how many simulated seconds were used; the caller still asserts the outcome.
   */
  async advanceUntil(
    done: () => Promise<boolean>,
    opts: { maxSeconds: number; stepSeconds: number },
  ): Promise<{ met: boolean; simulatedSeconds: number }> {
    let simulatedSeconds = 0;
    while (simulatedSeconds < opts.maxSeconds) {
      await this.advance(opts.stepSeconds);
      simulatedSeconds += opts.stepSeconds;
      if (await done()) return { met: true, simulatedSeconds };
    }
    return { met: await done(), simulatedSeconds };
  }

  /**
   * Real time, never advance(): let `durationMs` of real frames go by (optionally detonating at the start of the window)
   * and return the hook's frame buffer next to an independent in-page rAF count. Done in one evaluate so the window
   * starts exactly at the detonation and no driver round trip lands inside it. The timer is armed before detonate(),
   * so a main-thread stall inside detonate() counts toward the window instead of pushing its end out.
   */
  sampleFrames(opts: { durationMs: number; detonate?: boolean }): Promise<FrameSample> {
    return this.page.evaluate(
      async ({ durationMs, detonate }) => {
        const hook = window.__marina!;
        let browserFrames = 0;
        let live = true;
        const tick = () => {
          browserFrames++;
          if (live) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        const t0 = performance.now();
        const windowEnds = new Promise<void>((resolve) => setTimeout(resolve, durationMs));
        if (detonate) hook.detonate();
        await windowEnds;
        live = false;
        return { frames: hook.frameTimes(), browserFrames, elapsedMs: performance.now() - t0 };
      },
      { durationMs: opts.durationMs, detonate: opts.detonate ?? false },
    );
  }
}
