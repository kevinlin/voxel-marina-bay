import path from 'node:path';

// Where the gate points and how long it is willing to wait. Shared by playwright.config.ts and the helpers.
// Nothing here asserts behaviour; expected values live in demolition.spec.ts next to the scenario they belong to.

export const HOST = '127.0.0.1';
/** vite preview's default port. `--strictPort` makes a clash fail loudly instead of testing a stale server. */
export const PORT = 4173;
export const BASE_URL = `http://${HOST}:${PORT}`;

/** Always build first: the gate must run against the current commit, never a leftover dist/. */
export const WEB_SERVER_COMMAND = `npm run build && npm run preview -- --host ${HOST} --port ${PORT} --strictPort`;

/**
 * Environment variable that names the directory one run writes everything to: `results.json`, `report/`,
 * `test-results/` (attachments, screenshots). Give every run its own, e.g. `E2E_OUTPUT_DIR=/tmp/gate-full npm run e2e`,
 * so the full gate and the `--repeat-each 3` run do not overwrite each other. A relative value is relative to the
 * directory the command is run from. Unset or empty: `e2e/.artifacts` (gitignored).
 */
export const OUTPUT_DIR_ENV = 'E2E_OUTPUT_DIR';
const DEFAULT_OUTPUT_DIR = './e2e/.artifacts'; // relative to playwright.config.ts, as before

export function outputDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const chosen = env[OUTPUT_DIR_ENV]?.trim();
  return chosen ? path.resolve(chosen) : DEFAULT_OUTPUT_DIR;
}

export const OUTPUT_DIR = outputDir();

export const TIMEOUTS = {
  /** Per test. Fixed-step collapse scenarios advance 20-45 simulated seconds and may take minutes of wall time. */
  test: 15 * 60_000,
  /** Per auto-waiting expect(). */
  expect: 30_000,
  /** `npm run build` plus preview start-up. */
  webServer: 10 * 60_000,
  /** Whole run. */
  global: 2 * 60 * 60_000,
  /**
   * How long helpers wait for window.__marina to appear and for `ready` to resolve.
   * Deliberately far above the 15 s requirement: MB-01 asserts readyAt itself, every other scenario only needs the game up.
   */
  ready: 120_000,
  /**
   * How long helpers wait for textures().state to leave 'off'/'loading' (to 'bound' or 'failed'), or for 60 textured frames.
   * Far above the 15 s MB-13 requirement for the same reason as `ready`: MB-13 asserts the 15 s itself from the page's
   * navigation clock; the timing scenarios only need the textures in before they measure.
   */
  textures: 60_000,
  /** "Click to play" until document.pointerLockElement is the canvas. */
  pointerLock: 10_000,
  /** A key press or wheel notch until the game reports its effect (tool(), the controls panel). */
  input: 5_000,
  /** A requested number of rendered animation frames (a hidden tab renders none, so this must be finite). */
  frames: 30_000,
} as const;

/** Headed Chrome window as a Retina MacBook Pro would show it. Change here to re-measure at another size. */
export const VIEWPORT = { width: 1440, height: 900 } as const;
export const DEVICE_SCALE_FACTOR = 2;
