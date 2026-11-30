import { expect, it } from 'vitest';
import { runDebrisBenchmark } from '../../scripts/benchmark-debris';

it.each([0, 3, 8, 97])('settles both towers after the capped frame loop with collider rotation %i', async (rotate) => {
  const { window, settling } = await runDebrisBenchmark({ rotate, browser: true, settle: true });
  expect(window.steps).toBe(780);
  expect(window.roofs.T1).toBeLessThan(100);
  expect(window.roofs.T2).toBeLessThan(100);
  expect(settling?.extraSeconds).toBeLessThanOrEqual(60);
  expect(settling?.awake, JSON.stringify(settling?.stuck)).toBe(0);
  expect(settling?.awakeAfterQuietWindow).toBe(0);
  expect(settling?.impactCarvesDuringQuietWindow).toBe(0);
}, 150_000);
