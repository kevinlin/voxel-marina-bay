import { expect, type Page } from '@playwright/test';
import type { BackdropItemId, MarinaTestHook, TextureStatus, ToolId, Tower, Vec3 } from '../../src/types';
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
  /** ir2CrownTop() read in the page right after the frames were taken, before the driver gets a turn (so before any advance()). Only when asked for. */
  ir2CrownTop?: number;
}

/** One sample of the line scan: distance along the line, the world point, the material id there (0 = air). */
export interface LineSample {
  s: number;
  p: Vec3;
  m: number;
}

/**
 * The setup fails unless the hook accepted every charge, and there were `count` of them when that is given: a refused charge
 * (24 live, bad arguments) would leave a collapse with fewer charges than the scenario claims.
 */
export function expectAllAccepted(accepted: boolean[], what: string, count?: number): void {
  const refused = accepted.filter((a) => !a).length;
  expect(refused, `setup failed: placeCharge returned false for ${refused} of ${accepted.length} ${what}`).toBe(0);
  if (count !== undefined) expect(accepted.length, `setup failed: charges placed for ${what}`).toBe(count);
}

/** A wheel event as the page received it (what the game's own listener sees). */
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

  /** A real key press (keydown + keyup) by `KeyboardEvent.code`, e.g. 'Digit3', 'KeyQ', 'KeyH'. */
  async press(code: string): Promise<void> {
    await this.page.keyboard.press(code);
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
  /** Backdrop items that are active (breakable) now, sorted. Empty on a fresh page and after reset(). */
  activated(): Promise<BackdropItemId[]> {
    return this.page.evaluate(() => window.__marina!.activated());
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
  /** Charge sites round the base of the IR2 tower, with outward normals (read-only: nothing is placed). */
  ir2Ring(count: number): Promise<ChargePoint[]> {
    return this.page.evaluate((c) => window.__marina!.ir2Ring(c), count);
  }
  ir2StandingTop(): Promise<number> {
    return this.page.evaluate(() => window.__marina!.ir2StandingTop());
  }
  ir2CrownTop(): Promise<number> {
    return this.page.evaluate(() => window.__marina!.ir2CrownTop());
  }

  /** Places every charge in one page round trip, in the order given. Returns what the hook answered for each (false: not accepted). */
  placeCharges(points: ChargePoint[]): Promise<boolean[]> {
    return this.page.evaluate((pts) => pts.map((c) => window.__marina!.placeCharge(c.p, c.n)), points);
  }
  /**
   * placeCharges, but the setup fails if the hook turned any charge down (24 live, bad arguments). A silent refusal would
   * leave a collapse scenario with fewer charges than it claims and no way to tell.
   */
  async placeChargesAllAccepted(points: ChargePoint[], what: string): Promise<void> {
    expectAllAccepted(await this.placeCharges(points), what, points.length);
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
   * `ir2CrownTop` also reads hook.ir2CrownTop() after the frames and the elapsed time were taken, in the same task, so the read
   * (it scans the debris) lands in no frame of the window and shows where the crown was when the window ended.
   */
  sampleFrames(opts: { durationMs: number; detonate?: boolean; ir2CrownTop?: boolean }): Promise<FrameSample> {
    return this.page.evaluate(
      async ({ durationMs, detonate, ir2CrownTop }) => {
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
        const sample = { frames: hook.frameTimes(), browserFrames, elapsedMs: performance.now() - t0 };
        return ir2CrownTop ? { ...sample, ir2CrownTop: hook.ir2CrownTop() } : sample;
      },
      { durationMs: opts.durationMs, detonate: opts.detonate ?? false, ir2CrownTop: opts.ir2CrownTop ?? false },
    );
  }
}
