import { defineConfig } from '@playwright/test';
import { BASE_URL, DEVICE_SCALE_FACTOR, TIMEOUTS, VIEWPORT, WEB_SERVER_COMMAND } from './e2e/support/target';

// Acceptance gate for the voxel Marina Bay demolition game.
// Headed Chrome only: the timing scenarios (MB-08, MB-09) measure real frames on the real GPU.
// Vitest collects tests/**/*.test.ts only, and this config collects e2e/**/*.spec.ts only, so neither picks up the other.
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  outputDir: './e2e/.artifacts/test-results',

  // One browser at a time: parallel tabs would share the GPU and corrupt the frame-time scenarios.
  fullyParallel: false,
  workers: 1,
  // No retries: a flaky pass must not hide a real regression in an acceptance gate.
  retries: 0,
  forbidOnly: true,
  timeout: TIMEOUTS.test,
  globalTimeout: TIMEOUTS.global,
  expect: { timeout: TIMEOUTS.expect },

  reporter: [
    ['list'],
    ['json', { outputFile: './e2e/.artifacts/results.json' }],
    ['html', { outputFolder: './e2e/.artifacts/report', open: 'never' }],
  ],

  webServer: {
    command: WEB_SERVER_COMMAND,
    url: BASE_URL,
    // Never reuse: a server left over from another commit would make the verdict name a build nobody tested.
    reuseExistingServer: false,
    timeout: TIMEOUTS.webServer,
    stdout: 'pipe',
    stderr: 'pipe',
  },

  use: {
    baseURL: BASE_URL,
    channel: 'chrome',
    headless: false,
    viewport: { ...VIEWPORT },
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
    // Tracing and video add per-frame work that would distort the timing scenarios.
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
  },
});
