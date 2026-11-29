import type { Browser, Page, TestInfo } from '@playwright/test';
import { expect } from '@playwright/test';
import type { FrameSample } from './game';

// Frame-time statistics and the machine record for the timing scenarios (MB-08, MB-09).

export interface FrameSummary {
  /** Frames inside the window. */
  frames: number;
  /** Sum of those frames' deltas, ms. */
  windowMs: number;
  p50: number;
  p95: number;
  max: number;
  mean: number;
}

/** Nearest-rank percentile of an ascending array: the smallest value with at least q of the data at or below it. */
export function percentile(ascending: number[], q: number): number {
  if (ascending.length === 0) return Number.NaN;
  return ascending[Math.min(ascending.length - 1, Math.max(0, Math.ceil(q * ascending.length) - 1))];
}

export function summarise(frames: number[]): FrameSummary {
  const ascending = [...frames].sort((a, b) => a - b);
  const windowMs = frames.reduce((a, b) => a + b, 0);
  return {
    frames: frames.length,
    windowMs,
    p50: percentile(ascending, 0.5),
    p95: percentile(ascending, 0.95),
    max: ascending.length ? ascending[ascending.length - 1] : Number.NaN,
    mean: frames.length ? windowMs / frames.length : Number.NaN,
  };
}

export interface MeasuredWindow {
  /** Statistics over the frames the browser delivered inside the window. */
  summary: FrameSummary;
  /** Requested window length, ms. */
  nominalMs: number;
  /** Window length actually elapsed, ms (the timer cannot fire early). */
  elapsedMs: number;
  /** Frames the browser delivered inside the window, counted by an independent in-page rAF counter. */
  browserFrames: number;
  /** Of those, frames already evicted from frameTimes() (it keeps the newest 1,200 only). */
  missingFrames: number;
}

/**
 * The window is exactly the frames delivered since it started: the newest `browserFrames` entries of the hook's ring
 * buffer. Cutting by frame count rather than by summed milliseconds keeps the very first frame after a detonation (the
 * likeliest spike) in the window however late the read happens. No assertions here; see assertWindowIsReal.
 */
export function measureWindow(sample: FrameSample, nominalMs: number): MeasuredWindow {
  const n = sample.browserFrames;
  const frames = n > 0 ? sample.frames.slice(-n) : [];
  return {
    summary: summarise(frames),
    nominalMs,
    elapsedMs: sample.elapsedMs,
    browserFrames: n,
    missingFrames: Math.max(0, n - sample.frames.length),
  };
}

/**
 * A window the page recorded itself (see ./frames.ts): every frame delta is there, so nothing is cut by the hook's ring and
 * nothing can be missing. Same statistics, same assertWindowIsReal.
 */
export function measureRecordedWindow(recorded: { frames: number[]; elapsedMs: number }, nominalMs: number): MeasuredWindow {
  return {
    summary: summarise(recorded.frames),
    nominalMs,
    elapsedMs: recorded.elapsedMs,
    browserFrames: recorded.frames.length,
    missingFrames: 0,
  };
}

/** Attach every frame delta of a recorded window (JSON array of ms), for looking at the shape of a collapse after the run. */
export async function attachFrames(testInfo: TestInfo, name: string, frames: number[]): Promise<void> {
  await testInfo.attach(`${name}-frames.json`, { body: JSON.stringify(frames), contentType: 'application/json' });
}

/**
 * Prove the window is a real one before its percentiles mean anything:
 *  - the browser delivered frames (a hidden or stalled tab fails here instead of passing on stale buffer data);
 *  - frameTimes() still holds (nearly) all of them: its ring keeps 1,200 frames, which is 10 s only up to ~120 Hz,
 *    and anything evicted can only be the oldest frames, so up to 3% missing is tolerated, more is not;
 *  - its deltas add up to the length of the window within 5%: a buffer that is stale, constant or not fed by real
 *    requestAnimationFrame callbacks cannot do that.
 */
export function assertWindowIsReal(w: MeasuredWindow): void {
  expect(w.browserFrames, 'the browser delivered no animation frames in the window (tab hidden or page stalled?)').toBeGreaterThan(0);
  expect(
    w.missingFrames / w.browserFrames,
    `frameTimes() lost the oldest ${w.missingFrames} of the ${w.browserFrames} frames delivered in the window (its ring holds 1,200: display above ~120 Hz?)`,
  ).toBeLessThanOrEqual(0.03);
  const accountedMs = w.summary.windowMs + w.missingFrames * w.summary.mean;
  expect(
    Math.abs(accountedMs - w.elapsedMs),
    `frameTimes() deltas add up to ${accountedMs.toFixed(0)} ms but the window lasted ${w.elapsedMs.toFixed(0)} ms: stale or not real requestAnimationFrame deltas`,
  ).toBeLessThanOrEqual(w.elapsedMs * 0.05);
}

interface UserAgentData {
  platform?: string;
  mobile?: boolean;
  brands?: { brand: string; version: string }[];
  getHighEntropyValues?: (hints: string[]) => Promise<Record<string, unknown>>;
}

export interface MachineRecord {
  chromeVersion: string;
  userAgent: string;
  os: { platform?: string; platformVersion?: unknown; architecture?: unknown; bitness?: unknown };
  cpu: { logicalCores: number; deviceMemoryGB?: number };
  gpu: { vendor?: string; renderer?: string };
  display: { innerWidth: number; innerHeight: number; devicePixelRatio: number };
  recordedAt: string;
}

/** OS, CPU and GPU as the browser reports them (Chrome hides the exact CPU model; the GPU renderer string names the Apple chip). */
export async function machineRecord(page: Page, browser: Browser): Promise<MachineRecord> {
  const fromPage = await page.evaluate(async () => {
    const nav = navigator as Navigator & { userAgentData?: UserAgentData; deviceMemory?: number };
    const uad = nav.userAgentData;
    const high = uad?.getHighEntropyValues
      ? await uad.getHighEntropyValues(['architecture', 'bitness', 'platformVersion'])
      : {};

    let vendor: string | undefined;
    let renderer: string | undefined;
    // OffscreenCanvas: an extra context that is not attached to the page, created only after the window was measured.
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    if (gl && ext) {
      vendor = String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL));
      renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
    }
    return {
      userAgent: navigator.userAgent,
      os: { platform: uad?.platform, platformVersion: high.platformVersion, architecture: high.architecture, bitness: high.bitness },
      cpu: { logicalCores: navigator.hardwareConcurrency, deviceMemoryGB: nav.deviceMemory },
      gpu: { vendor, renderer },
      display: { innerWidth: window.innerWidth, innerHeight: window.innerHeight, devicePixelRatio: window.devicePixelRatio },
    };
  });
  return { chromeVersion: browser.version(), ...fromPage, recordedAt: new Date().toISOString() };
}

/** Attach the numbers and the machine to the test output (JSON attachment, annotation, stdout). Call before asserting, so a failing run still records them. */
export async function recordTiming(
  testInfo: TestInfo,
  page: Page,
  browser: Browser,
  scenario: string,
  thresholds: Record<string, number>,
  measured: MeasuredWindow,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const machine = await machineRecord(page, browser);
  await attachReport(testInfo, scenario, { scenario, thresholds, measured, machine, ...extra });
  testInfo.annotations.push({
    type: 'machine',
    description: `${machine.gpu.renderer ?? 'unknown GPU'} | ${machine.os.platform ?? 'unknown OS'} | Chrome ${machine.chromeVersion}`,
  });
}

/**
 * recordTiming without the machine: the numbers only, so nothing is created in the page. For a window that is followed by
 * another one (MB-15): the machine record makes a WebGL context, and that is not to be alive while the next window is measured.
 */
export function recordNumbers(
  testInfo: TestInfo,
  scenario: string,
  thresholds: Record<string, number>,
  measured: MeasuredWindow,
  extra: Record<string, unknown> = {},
): Promise<void> {
  return attachReport(testInfo, scenario, { scenario, thresholds, measured, ...extra });
}

async function attachReport(testInfo: TestInfo, scenario: string, report: Record<string, unknown>): Promise<void> {
  const text = JSON.stringify(report, null, 2);
  await testInfo.attach(`${scenario}-timing.json`, { body: text, contentType: 'application/json' });
  console.log(`[${scenario}] ${text}`);
}
