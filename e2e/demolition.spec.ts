import type { Tower } from '../src/types';
import { ESPLANADE_HIT_RADIUS_M, horizontalDistance, rocketAtEsplanade, rocketAtLeg, horizontalDirection, splitFacing } from './support/aim';
import { expect, test } from './support/fixtures';
import type { Game } from './support/game';
import { assertWindowIsReal, measureWindow, recordTiming } from './support/timing';

// Executable counterpart of e2e/features/demolition.feature. Scenario IDs are in each title and tag; step titles repeat
// the Gherkin step text. Launch scaffolding, waits and the hook wrapper live in playwright.config.ts and e2e/support/.
// Everything goes through window.__marina. Collapse scenarios use advance() (correctness, no timing); only MB-08 and
// MB-09 look at real frames.

const BACKGROUND = 'Given a fresh page load of the production build in headed Chrome';
const READY = 'Given the game is ready';

/** Charges per leg ring. The design says 6-10 is enough to fail a leg. */
const RING = 8;
/** A tower that still stands has voxels or bodies tagged to it above this height, m. */
const STANDING_TOP_M = 60;
/** One leg cut: the uncut leg's stump may stand up to the legs' join (~84 m); no standing T1 structure above it. */
const ONE_LEG_TOP_M = 90;
const WINDOW_MS = 10_000;

const TOWERS: Tower[] = ['T1', 'T2', 'T3'];

async function ringsOf(game: Game, tower: Tower) {
  const west = await game.legRing(tower, 'west', RING);
  const east = await game.legRing(tower, 'east', RING);
  expect(west, `legRing(${tower}, 'west', ${RING}) points`).toHaveLength(RING);
  expect(east, `legRing(${tower}, 'east', ${RING}) points`).toHaveLength(RING);
  return { west, east };
}

async function towerVoxelCounts(game: Game): Promise<Record<Tower, number>> {
  return { T1: await game.towerVoxels('T1'), T2: await game.towerVoxels('T2'), T3: await game.towerVoxels('T3') };
}

test('MB-01 Ready within 15 s with zone and backdrop uploaded and no console errors', { tag: '@MB-01' }, async ({ game, consoleErrors }) => {
  const startedAt = Date.now();
  await test.step(BACKGROUND, () => game.open());
  const readyAt = await test.step('When the game reports ready', () => game.whenReady());
  const driverWaitedMs = Date.now() - startedAt;

  await test.step('Then readyAt is at most 15000 ms', () => {
    expect(readyAt, 'readyAt (ms since navigation start)').toBeLessThanOrEqual(15_000);
  });
  await test.step("And the driver's own clock saw ready within 1500 ms of readyAt", () => {
    // readyAt is self-reported; the test's clock started just before navigation, so it can only be later, by round trips.
    expect(driverWaitedMs, `driver clock ${driverWaitedMs} ms vs readyAt ${readyAt} ms`).toBeLessThanOrEqual(readyAt + 1_500);
  });
  const stats = await game.stats();
  await test.step('And stats().zoneDrawCalls is greater than 0', () => {
    expect(stats.zoneDrawCalls).toBeGreaterThan(0);
  });
  await test.step('And the backdrop tiles loaded equal the tiles expected, and at least one tile is expected', () => {
    expect(stats.backdropTiles.expected, 'backdrop tiles expected').toBeGreaterThan(0);
    expect(stats.backdropTiles.loaded, 'backdrop tiles loaded').toBe(stats.backdropTiles.expected);
  });
  await test.step('And no console errors were logged up to 2 s after ready', async () => {
    await game.page.waitForTimeout(2_000);
    expect(consoleErrors).toEqual([]);
  });
});

test('MB-02 Start screen shows the OpenStreetMap credit and the fan-made disclaimer', { tag: '@MB-02' }, async ({ game }, testInfo) => {
  await test.step(BACKGROUND, () => game.open());
  const { page } = game;
  await test.step('Then the start screen shows "© OpenStreetMap contributors"', async () => {
    await expect(page.getByText('© OpenStreetMap contributors').first()).toBeVisible();
  });
  await test.step('And the start screen shows "Fan-made. Not affiliated with Marina Bay Sands."', async () => {
    await expect(page.getByText('Fan-made. Not affiliated with Marina Bay Sands.').first()).toBeVisible();
  });
  await testInfo.attach('start-screen.png', { body: await page.screenshot(), contentType: 'image/png' });
});

test('MB-03 A rocket at a T1 leg destroys voxels and changes the grid', { tag: '@MB-03' }, async ({ game }) => {
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  const before = await test.step('And the destroyed count and the grid hash are recorded', async () => ({
    destroyed: (await game.stats()).destroyed,
    hash: await game.gridHash(),
  }));

  await test.step('When a rocket is fired at the west leg of T1 from 25 m outside it', async () => {
    const aim = rocketAtLeg(await game.legRing('T1', 'west', RING), 'west', 25);
    await game.fireRocket(aim.from, aim.dir);
  });
  await test.step('And the simulation advances until stats().destroyed increases (at most 15 s)', async () => {
    await game.advanceUntil(async () => (await game.stats()).destroyed > before.destroyed, { maxSeconds: 15, stepSeconds: 1 });
  });

  await test.step('Then stats().destroyed increased', async () => {
    expect((await game.stats()).destroyed).toBeGreaterThan(before.destroyed);
  });
  await test.step('And gridHash() changed', async () => {
    expect(await game.gridHash()).not.toBe(before.hash);
  });
});

test('MB-04 Cutting both T1 legs with rings of 8 charges drops the tower and separates the SkyPark', { tag: '@MB-04' }, async ({ game }) => {
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  const before = await test.step("And T1 stands: trackedTop('T1') is above 60 m and deckVoxelsAbove('T1') is greater than 0", async () => {
    const top = await game.trackedTop('T1');
    const deck = await game.deckVoxelsAbove('T1');
    expect(top, "trackedTop('T1') before the cut").toBeGreaterThan(STANDING_TOP_M);
    expect(deck, "deckVoxelsAbove('T1') before the cut").toBeGreaterThan(0);
    return { top, deck };
  });

  await test.step('When a ring of 8 charges is placed on each of the west and east legs of T1', async () => {
    const { west, east } = await ringsOf(game, 'T1');
    await game.placeCharges([...west, ...east]);
  });
  await test.step('And the charges are detonated and the simulation advances 20 s', async () => {
    await game.detonate();
    await game.advance(20);
  });

  const top = await game.trackedTop('T1');
  await test.step("Then trackedTop('T1') is below 60 m", () => {
    expect(top, "trackedTop('T1') after the cut").toBeLessThan(STANDING_TOP_M);
  });
  await test.step("And trackedTop('T1') is lower than before the detonation", () => {
    expect(top).toBeLessThan(before.top);
  });
  await test.step("And deckVoxelsAbove('T1') is 0", async () => {
    expect(await game.deckVoxelsAbove('T1'), "SkyPark deck voxels above T1's footprint").toBe(0);
  });
});

test('MB-04b Cutting one T1 leg with a ring of 8 charges topples the tower', { tag: '@MB-04b' }, async ({ game }) => {
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  await test.step("And T1 stands: trackedTop('T1') is above 60 m", async () => {
    expect(await game.trackedTop('T1'), "trackedTop('T1') before the cut").toBeGreaterThan(STANDING_TOP_M);
  });

  await test.step('When a ring of 8 charges is placed on the west leg of T1 only', async () => {
    await game.placeCharges(await game.legRing('T1', 'west', RING));
  });
  await test.step('And the charges are detonated and the simulation advances 25 s', async () => {
    await game.detonate();
    await game.advance(25);
  });

  await test.step("Then roofTop('T1') is below 60 m: the roof section has come down", async () => {
    expect(await game.roofTop('T1'), "roofTop('T1') after cutting one leg").toBeLessThan(STANDING_TOP_M);
  });
  await test.step("And standingTop('T1') is below 90 m, the legs' join height: no standing T1 structure remains above the join", async () => {
    expect(await game.standingTop('T1'), "standingTop('T1') after cutting one leg").toBeLessThan(ONE_LEG_TOP_M);
  });
});

test('MB-05 T1 falls toward T2 and smashes it with no tool used on T2', { tag: '@MB-05' }, async ({ game }) => {
  // A tower tips toward the side that loses its support (the notch in tree felling), so the charges facing T2 go first.
  // The tower row is rotated about 24 degrees, so "facing T2" is computed from geometry, never from the sign of normal z:
  // T1->T2 is the horizontal vector between the centroids of the T1 and T2 leg rings (legRing only reads geometry).
  // No charge is placed on and no rocket is fired at T2.
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  const before = await test.step('And the T2 voxel count and stats().impactCarves are recorded', async () => ({
    t2Voxels: await game.towerVoxels('T2'),
    impactCarves: (await game.stats()).impactCarves,
  }));

  const { t1Charges, toT2 } = await test.step(
    'And the T1->T2 direction is the horizontal vector from the centroid of the T1 leg rings to the centroid of the T2 leg rings (read-only: nothing is placed on or fired at T2)',
    async () => {
      const t1 = await ringsOf(game, 'T1');
      const t2 = await ringsOf(game, 'T2');
      const t1Charges = [...t1.west, ...t1.east];
      return { t1Charges, toT2: horizontalDirection(t1Charges, [...t2.west, ...t2.east]) };
    },
  );
  const { facing, rest } = await test.step(
    'And the T1 charges of rings of 8 on both legs are split into those facing T2 (outward normal with a positive horizontal dot product with that direction) and the rest',
    () => {
      const split = splitFacing(t1Charges, toT2);
      expect(split.facing.length, `T1 charges whose outward normal faces T2 (direction ${JSON.stringify(toT2)})`).toBeGreaterThan(0);
      return split;
    },
  );
  await test.step('When the T1 charges facing T2 are placed and detonated', async () => {
    await game.placeCharges(facing);
    await game.detonate();
  });
  await test.step('And the remaining T1 charges are placed and detonated 1 s of simulated time later', async () => {
    await game.advance(1);
    await game.placeCharges(rest);
    await game.detonate();
  });
  await test.step('And the simulation advances until T2 has lost voxels and impactCarves has risen (at most 45 s)', async () => {
    await game.advanceUntil(
      async () => (await game.stats()).impactCarves > before.impactCarves && (await game.towerVoxels('T2')) < before.t2Voxels,
      { maxSeconds: 45, stepSeconds: 1 },
    );
  });

  await test.step('Then stats().impactCarves is greater than 0', async () => {
    const { impactCarves } = await game.stats();
    expect(impactCarves, 'stats().impactCarves after T1 fell').toBeGreaterThan(0);
    expect(impactCarves, 'impactCarves must rise during the fall').toBeGreaterThan(before.impactCarves);
  });
  await test.step("And towerVoxels('T2') is lower than before", async () => {
    expect(await game.towerVoxels('T2'), `towerVoxels('T2') after (before: ${before.t2Voxels})`).toBeLessThan(before.t2Voxels);
  });
});

test('MB-06 A rocket at the Esplanade hits the static backdrop and leaves the grid untouched', { tag: '@MB-06' }, async ({ game, consoleErrors }) => {
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  const before = await test.step('And the grid hash and the explosion count are recorded', async () => ({
    hash: await game.gridHash(),
    explosions: (await game.stats()).explosions,
  }));
  const shot = rocketAtEsplanade();

  await test.step('When a rocket is fired at the Esplanade (lat 1.2897, lon 103.8553)', () => game.fireRocket(shot.from, shot.dir));
  await test.step('And the simulation advances until stats().explosions increases (at most 60 s), then 2 s more', async () => {
    await game.advanceUntil(async () => (await game.stats()).explosions > before.explosions, { maxSeconds: 60, stepSeconds: 1 });
    await game.advance(2);
  });

  const hit = await game.lastHit();
  await test.step('Then lastHit().backdrop is true', () => {
    expect(hit, 'lastHit() after the rocket').not.toBeNull();
    expect(hit?.backdrop, 'lastHit().backdrop').toBe(true);
  });
  await test.step('And the hit point is within 200 m of the Esplanade', () => {
    const distance = horizontalDistance(hit!.p, shot.target);
    expect(distance, `hit ${JSON.stringify(hit?.p)} vs Esplanade ${JSON.stringify(shot.target)}`).toBeLessThanOrEqual(ESPLANADE_HIT_RADIUS_M);
  });
  await test.step('And stats().explosions increased', async () => {
    expect((await game.stats()).explosions).toBeGreaterThan(before.explosions);
  });
  await test.step('And gridHash() is unchanged', async () => {
    expect(await game.gridHash()).toBe(before.hash);
  });
  await test.step('And no console errors were logged', () => {
    expect(consoleErrors).toEqual([]);
  });
});

test('MB-07 R mid-collapse restores the bay exactly and no stale reply revives state', { tag: '@MB-07' }, async ({ game }) => {
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  const initial = await test.step('And the initial grid hash and tower voxel counts are recorded', async () => ({
    hash: await game.gridHash(),
    voxels: await towerVoxelCounts(game),
  }));

  await test.step(
    'When a ring of 8 charges is placed on each T1 leg and detonated, and the simulation advances until stats().bodies is above 0 (at most 30 s)',
    async () => {
      const { west, east } = await ringsOf(game, 'T1');
      await game.placeCharges([...west, ...east]);
      await game.detonate();
      await game.advanceUntil(async () => (await game.stats()).bodies > 0, { maxSeconds: 30, stepSeconds: 0.5 });
    },
  );
  await test.step('Then the collapse is under way: stats().bodies is above 0 and gridHash() differs from the initial hash', async () => {
    expect((await game.stats()).bodies, 'bodies mid-collapse').toBeGreaterThan(0);
    expect(await game.gridHash(), 'gridHash() mid-collapse').not.toBe(initial.hash);
  });

  await test.step('When reset() is called mid-collapse', () => game.reset());
  await test.step('Then gridHash() equals the initial hash', async () => {
    expect(await game.gridHash()).toBe(initial.hash);
  });
  await test.step('And stats().bodies is 0', async () => {
    expect((await game.stats()).bodies).toBe(0);
  });
  await test.step('And every tower has its initial voxel count', async () => {
    expect(await towerVoxelCounts(game)).toEqual(initial.voxels);
  });

  await test.step('When the simulation advances 2 s', () => game.advance(2));
  await test.step('Then gridHash() still equals the initial hash', async () => {
    expect(await game.gridHash(), 'a stale worker reply revived state').toBe(initial.hash);
  });
  await test.step('And stats().bodies is still 0', async () => {
    expect((await game.stats()).bodies, 'a stale worker reply revived bodies').toBe(0);
  });

  // The harder race: the carve replies are still in flight when the reset lands.
  await test.step('When rings of 8 charges are placed on each T1 leg again, and detonate() and reset() are called in the same task', async () => {
    const { west, east } = await ringsOf(game, 'T1');
    await game.placeCharges([...west, ...east]);
    await game.detonateThenResetAtOnce();
  });
  await test.step('And the simulation advances 2 s', () => game.advance(2));
  await test.step('Then gridHash() equals the initial hash and stats().bodies is 0', async () => {
    expect(await game.gridHash(), 'a late carve reply from before the reset revived state').toBe(initial.hash);
    expect((await game.stats()).bodies).toBe(0);
  });
});

test('MB-08 Real-time collapse of T1 holds the frame budget for 10 s', { tag: ['@MB-08', '@timing'] }, async ({ game, browser }, testInfo) => {
  const thresholds = { p50Ms: 33.3, p95Ms: 50, maxMs: 250 };
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  const entered = await test.step('And the player has clicked "Click to play"', () => game.enterGame());
  testInfo.annotations.push({ type: 'entered-game', description: String(entered) });
  await test.step('And the game has idled for 2 s', () => game.page.waitForTimeout(2_000));
  await test.step('And a ring of 8 charges is placed on each of the west and east legs of T1', async () => {
    const { west, east } = await ringsOf(game, 'T1');
    await game.placeCharges([...west, ...east]);
  });

  const destroyedBefore = (await game.stats()).destroyed;
  const sample = await test.step('When the charges are detonated and real frames are recorded for 10 s', () =>
    game.sampleFrames({ durationMs: WINDOW_MS, detonate: true }));
  const measured = measureWindow(sample, WINDOW_MS);
  const destroyedAfter = (await game.stats()).destroyed;
  await test.step('And the machine and the Chrome version are recorded in the test output', () =>
    recordTiming(testInfo, game.page, browser, 'MB-08', thresholds, measured, { enteredGame: entered, destroyedDuringWindow: destroyedAfter - destroyedBefore }));

  await test.step("Then the frame window is real: frameTimes() holds the frames the browser delivered and its deltas add up to the window length", () => {
    assertWindowIsReal(measured);
  });
  await test.step('And the detonation destroyed voxels', () => {
    expect(destroyedAfter, 'stats().destroyed during the window').toBeGreaterThan(destroyedBefore);
  });
  const { p50, p95, max } = measured.summary;
  await test.step('And p50 of the window is at most 33.3 ms', () => {
    expect(p50, 'p50 frame time, ms').toBeLessThanOrEqual(thresholds.p50Ms);
  });
  await test.step('And p95 of the window is at most 50 ms', () => {
    expect(p95, 'p95 frame time, ms').toBeLessThanOrEqual(thresholds.p95Ms);
  });
  await test.step('And max of the window is at most 250 ms', () => {
    expect(max, 'max frame time, ms').toBeLessThanOrEqual(thresholds.maxMs);
  });
});

test('MB-09 Idle in the zone holds 60 fps for 10 s', { tag: ['@MB-09', '@timing'] }, async ({ game, browser }, testInfo) => {
  const thresholds = { p50Ms: 16.9, p95Ms: 20 };
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  const entered = await test.step('And the player has clicked "Click to play"', () => game.enterGame());
  testInfo.annotations.push({ type: 'entered-game', description: String(entered) });
  await test.step('And the game has idled for 2 s', () => game.page.waitForTimeout(2_000));

  const sample = await test.step('When real frames are recorded for 10 s with the player idle in the zone', () =>
    game.sampleFrames({ durationMs: WINDOW_MS }));
  const measured = measureWindow(sample, WINDOW_MS);
  await test.step('And the machine and the Chrome version are recorded in the test output', () =>
    recordTiming(testInfo, game.page, browser, 'MB-09', thresholds, measured, { enteredGame: entered }));

  await test.step("Then the frame window is real: frameTimes() holds the frames the browser delivered and its deltas add up to the window length", () => {
    assertWindowIsReal(measured);
  });
  const { p50, p95 } = measured.summary;
  await test.step('And p50 of the window is at most 16.9 ms', () => {
    expect(p50, 'p50 frame time, ms').toBeLessThanOrEqual(thresholds.p50Ms);
  });
  await test.step('And p95 of the window is at most 20 ms', () => {
    expect(p95, 'p95 frame time, ms').toBeLessThanOrEqual(thresholds.p95Ms);
  });
});
