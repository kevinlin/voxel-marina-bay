// Where the gate points and how long it is willing to wait. Shared by playwright.config.ts and the helpers.
// Nothing here asserts behaviour; expected values live in demolition.spec.ts next to the scenario they belong to.

export const HOST = '127.0.0.1';
/** vite preview's default port. `--strictPort` makes a clash fail loudly instead of testing a stale server. */
export const PORT = 4173;
export const BASE_URL = `http://${HOST}:${PORT}`;

/** Always build first: the gate must run against the current commit, never a leftover dist/. */
export const WEB_SERVER_COMMAND = `npm run build && npm run preview -- --host ${HOST} --port ${PORT} --strictPort`;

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
} as const;

/** Headed Chrome window as a Retina MacBook Pro would show it. Change here to re-measure at another size. */
export const VIEWPORT = { width: 1440, height: 900 } as const;
export const DEVICE_SCALE_FACTOR = 2;
