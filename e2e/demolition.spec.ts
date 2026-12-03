import type { ToolId, Tower } from '../src/types';
import {
  ESPLANADE_HIT_RADIUS_M,
  horizontalDirection,
  horizontalDistance,
  legShot,
  rocketAtEsplanade,
  rocketAtLeg,
  splitFacing,
} from './support/aim';
import { ControlsPanel } from './support/controls-panel';
import { ESPLANADE_ITEM, esplanadeControl } from './support/esplanade';
import { expect, test } from './support/fixtures';
import {
  NEIGHBOUR_MIN_DISTANCE_M,
  RECAST_STEP_M,
  RESIDENCES,
  TOWER_2,
  loadFootprints,
  pointAlong,
  tower2Targets,
} from './support/first-hit';
import { recordWindow } from './support/frames';
import { Game, expectAllAccepted } from './support/game';
import { TIMEOUTS } from './support/target';
import { WARM_FRAMES, framesRendered, routeTexturesTo404, waitForTextureOutcome, waitForTexturesWarm } from './support/textures';
import { assertWindowIsReal, attachFrames, measureRecordedWindow, measureWindow, recordNumbers, recordTiming } from './support/timing';

// Executable counterpart of e2e/features/demolition.feature. Scenario IDs are in each title and tag; step titles repeat
// the Gherkin step text. Launch scaffolding, waits and the hook wrapper live in playwright.config.ts and e2e/support/.
// Everything goes through window.__marina, except MB-12 (the controls panel is DOM) and MB-14 (real keyboard input). Collapse scenarios use advance() (correctness, no timing); only MB-08, MB-09, MB-15 and MB-17
// look at real frames (MB-15 and MB-17 also use advance(), after their real-time window).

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

/** The new tools of MB-10, in belt order. */
const NEW_TOOLS = ['satchel', 'airstrike', 'cannon', 'meteor'] as const satisfies readonly ToolId[];
/**
 * How far outside the T1 west leg each MB-10 shot starts, m. The rocket-range tools start 25 m out like MB-03. The satchel is
 * thrown in an arc (gravity), so it starts 6 m out: it cannot fall short of the leg, and a landing on the leg's face is
 * within its 6 m blast of the leg wherever on the face it sticks.
 */
const STANDOFF_M: Record<(typeof NEW_TOOLS)[number], number> = { satchel: 6, airstrike: 25, cannon: 25, meteor: 25 };
/** Longest the slowest MB-10 tool needs is the meteor (3 s) or the satchel (flight plus 3.5 s fuse); the cap is generous. */
const TOOL_MAX_S = 15;

/** MB-11: voxelAt() is sampled this often along the shot, m. Half the 0.5 m voxel size, so no cell on the line is skipped. */
const SCAN_STEP_M = 0.25;
/** MB-11: one bore through one leg's skins takes far fewer voxels than this; a collapse takes hundreds of thousands. */
const BORE_VOXEL_LIMIT = 2_000;

/** MB-13: the textures must be bound this long after navigation start, ms. */
const TEXTURES_DEADLINE_MS = 15_000;
/** MB-13: voxel materials that use the arrays: zone, backdrop and debris. */
const BOUND_MATERIALS = 3;
/** MB-13: R presses on the good page. */
const RESETS = 3;
/** MB-13: frames drawn after each reset before gpuTextures is read, so a texture created on the next draw would show. */
const SETTLE_FRAMES = 30;


/** MB-15: charges per tower, a ring of RING on each of its two legs. The hook holds 24 live charges at most, so the two towers go in two batches of this size. */
const TOWER_CHARGES = 2 * RING;
/** MB-15: the real-time window, from the first detonation, ms. T2's rings go off T2_DELAY_MS after T1's. */
const TWO_TOWER_WINDOW_MS = 20_000;
const T2_DELAY_MS = 2_000;
/** MB-15: both roofs must be below this at the end of the window, m: the towers came down in real time, not only under advance(). */
const ROOF_DOWN_M = 100;
/** MB-15: the most simulated time the debris may take to go to sleep, s, and the quiet period after it in which no impact carve may land, s. */
const SETTLE_MAX_S = 60;
const QUIET_S = 5;

/** MB-16: the meteor takes 3 s to fall and the worker builds a tower first; the cap is generous (like TOOL_MAX_S). */
const FIRST_HIT_MAX_S = 15;

/** MB-17: charges in the ring round the IR2 tower's base. 24 is the hook's maximum of live charges and what tests/sim/ir2-fall.test.ts cuts with. */
const IR2_CHARGES = 24;
/** MB-17: the intact tower stands at 245 m; the page is not showing the finished IR2 below this height, m. */
const IR2_STANDS_M = 240;
/** MB-17: at the end of the real-time window the crown must be at least this far below its height before the detonation, m: the fall is under way. */
const IR2_CROWN_DROP_M = 30;
/** MB-17: simulated time advanced after the window, s, and what must be true after it: the highest standing voxel in the tower's outline and the crown's highest point, m. */
const IR2_FALL_S = 20;
const IR2_STANDING_TOP_MAX_M = 100;
const IR2_CROWN_TOP_MAX_M = 60;

/** MB-12: how a CONTROLS row names the arrow keys ("W A S D / arrows", or the glyphs) and the C key ("C / left Ctrl"). */
const ARROW_KEYS = /arrow|[↑↓←→]/i;
const C_KEY = /(^|[^A-Za-z])C([^A-Za-z]|$)/;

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

/** MB-08 / MB-09 precondition: textured frames are what gets measured, so they are bound and have been drawn for a second. */
async function texturesWarm(game: Game) {
  const status = await waitForTexturesWarm(game);
  expect(status.state, `textures() ${JSON.stringify(status)}`).toBe('bound');
  expect(status.framesSinceBound, `framesSinceBound in ${JSON.stringify(status)}`).toBeGreaterThanOrEqual(WARM_FRAMES);
  return status;
}

/** Poll tool() until it reports `expected` (a key or wheel event reaches the game a moment after the driver sends it). */
async function expectTool(game: Game, expected: ToolId, context = ''): Promise<void> {
  await expect
    .poll(() => game.tool(), { timeout: TIMEOUTS.input, message: `tool()${context ? ` ${context}` : ''}, expected ${expected}` })
    .toBe(expected);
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

test('MB-06 A rocket at the Esplanade makes it breakable', { tag: '@MB-06' }, async ({ game, consoleErrors }) => {
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  const before = await test.step('And nothing is active, and the grid hash and the explosion count are recorded', async () => {
    expect(await game.activated(), 'activated() on a fresh page').toEqual([]);
    return { hash: await game.gridHash(), explosions: (await game.stats()).explosions };
  });
  const shot = rocketAtEsplanade();

  await test.step('When a rocket is fired at the Esplanade (lat 1.2897, lon 103.8553)', () => game.fireRocket(shot.from, shot.dir));
  await test.step('And the simulation advances until the Esplanade is active and stats().explosions has increased (at most 60 s), then 2 s more', async () => {
    await game.advanceUntil(
      async () => (await game.stats()).explosions > before.explosions && (await game.activated()).includes(ESPLANADE_ITEM),
      { maxSeconds: 60, stepSeconds: 1 },
    );
    await game.advance(2);
  });

  const hit = await game.lastHit();
  await test.step('Then lastHit().backdrop is true', () => {
    expect(hit, 'lastHit() after the rocket').not.toBeNull();
    expect(hit?.backdrop, 'lastHit().backdrop').toBe(true);
  });
  await test.step('And lastHit().item is landmark:esplanade', () => {
    expect(hit?.item, `lastHit() ${JSON.stringify(hit)}`).toBe(ESPLANADE_ITEM);
  });
  // The two checks below are the old MB-06's, kept: they tie the shot to the Esplanade and the explosion to this rocket.
  await test.step('And the hit point is within 200 m of the Esplanade', () => {
    const distance = horizontalDistance(hit!.p, shot.target);
    expect(distance, `hit ${JSON.stringify(hit?.p)} vs Esplanade ${JSON.stringify(shot.target)}`).toBeLessThanOrEqual(ESPLANADE_HIT_RADIUS_M);
  });
  await test.step('And stats().explosions increased', async () => {
    expect((await game.stats()).explosions).toBeGreaterThan(before.explosions);
  });
  await test.step('And activated() contains landmark:esplanade', async () => {
    expect(await game.activated(), 'activated()').toContain(ESPLANADE_ITEM);
  });
  await test.step('And gridHash() changed', async () => {
    expect(await game.gridHash()).not.toBe(before.hash);
  });
  await test.step('And the voxel the re-cast hit, at lastHit().p + 0.25 x dir, is now 0', async () => {
    const cell = pointAlong(hit!.p, shot.dir, RECAST_STEP_M);
    expect(await game.voxelAt(cell), `voxelAt(${JSON.stringify(cell)}): lastHit().p ${JSON.stringify(hit?.p)} plus 0.25 m along the shot ${JSON.stringify(shot.dir)}`).toBe(0);
  });
  await test.step("And a control cell, the centre of the other theatre's shell wall (picked from the landmark's geometry, far from the hit), is non-zero", async () => {
    const control = esplanadeControl(hit!.p);
    const cell = control.otherTheatre.wallCentre;
    const m = await game.voxelAt(cell);
    expect(m, `voxelAt(${JSON.stringify(cell)}), the shell wall of the dome at ${JSON.stringify(control.otherTheatre.centre)}, ${control.distanceFromHitM.toFixed(0)} m from the hit`).not.toBe(0);
  });
  await test.step('And no console errors were logged', () => {
    expect(consoleErrors).toEqual([]);
  });

  await test.step('When reset() is called', () => game.reset());
  await test.step('Then activated() is empty', async () => {
    expect(await game.activated(), 'activated() after reset()').toEqual([]);
  });
  await test.step('And gridHash() equals the initial hash', async () => {
    expect(await game.gridHash()).toBe(before.hash);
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
  const texturesAtStart = await test.step('And the textures are bound and at least 60 frames have been drawn with them', () => texturesWarm(game));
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
    recordTiming(testInfo, game.page, browser, 'MB-08', thresholds, measured, {
      enteredGame: entered,
      texturesAtStart,
      destroyedDuringWindow: destroyedAfter - destroyedBefore,
    }));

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
  const texturesAtStart = await test.step('And the textures are bound and at least 60 frames have been drawn with them', () => texturesWarm(game));

  const sample = await test.step('When real frames are recorded for 10 s with the player idle in the zone', () =>
    game.sampleFrames({ durationMs: WINDOW_MS }));
  const measured = measureWindow(sample, WINDOW_MS);
  await test.step('And the machine and the Chrome version are recorded in the test output', () =>
    recordTiming(testInfo, game.page, browser, 'MB-09', thresholds, measured, { enteredGame: entered, texturesAtStart }));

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

test('MB-10 Satchel, air strike, cannon and meteor each destroy voxels and raise the bill', { tag: '@MB-10' }, async ({ game }) => {
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  const ring = await test.step('And the west leg ring of T1 is read: it gives every shot its line, straight at the leg at ring height', async () => {
    const points = await game.legRing('T1', 'west', RING);
    expect(points, `legRing('T1', 'west', ${RING}) points`).toHaveLength(RING);
    return points;
  });

  // Four tools, one after the other, each from a freshly reset bay: what one tool took out must not count for the next.
  // Each tool is one outer step named "For <tool>" holding the Gherkin steps. Soft assertions: a tool that fails does not
  // hide the verdict on the tools after it. The test still fails at the end.
  for (const tool of NEW_TOOLS) {
    await test.step(`For ${tool}`, async () => {
      const shot = rocketAtLeg(ring, 'west', STANDOFF_M[tool]);
      const before = await test.step('When reset() is called and the destroyed count and the bill are recorded', async () => {
        await game.reset();
        const { destroyed, bill } = await game.stats();
        return { destroyed, bill };
      });
      await test.step('And the tool is used through useTool at the west leg of T1 from its standoff (6 m for the satchel, which is thrown in an arc; 25 m for the others)', () =>
        game.useTool(tool, shot.from, shot.dir));
      await test.step(`And the simulation advances until stats().destroyed and stats().bill have both risen (at most ${TOOL_MAX_S} s)`, async () => {
        await game.advanceUntil(
          async () => {
            const now = await game.stats();
            return now.destroyed > before.destroyed && now.bill > before.bill;
          },
          { maxSeconds: TOOL_MAX_S, stepSeconds: 0.5 },
        );
      });
      const after = await game.stats();
      await test.step('Then stats().destroyed increased', () => {
        expect.soft(after.destroyed, `${tool}: stats().destroyed after (before: ${before.destroyed})`).toBeGreaterThan(before.destroyed);
      });
      await test.step('And stats().bill increased', () => {
        expect.soft(after.bill, `${tool}: stats().bill after (before: ${before.bill})`).toBeGreaterThan(before.bill);
      });
    });
  }
});

test('MB-11 A cannon bore through a T1 leg at ring height clears the first and last solid cells on its line without a collapse', { tag: '@MB-11' }, async ({ game }) => {
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  const shot = await test.step(
    'And the shot line starts 25 m outside the west leg of T1 at ring height and runs straight at the leg, and the far face of the leg is found from the ring',
    async () => {
      const ring = await game.legRing('T1', 'west', RING);
      expect(ring, `legRing('T1', 'west', ${RING}) points`).toHaveLength(RING);
      return legShot(ring, 'west', 25);
    },
  );
  const { first, last } = await test.step(
    `And the first and last solid cells along the shot line are found with voxelAt, sampled every ${SCAN_STEP_M} m from the start of the line to just past the leg's far face`,
    async () => {
      const samples = await game.voxelsAlong(shot.from, shot.dir, 0, shot.exitM, SCAN_STEP_M);
      const solid = samples.filter((s) => s.m !== 0);
      expect(solid.length, `solid samples along ${JSON.stringify(shot)}`).toBeGreaterThan(0);
      const [firstSolid, lastSolid] = [solid[0], solid[solid.length - 1]];
      // Two different cells, a whole leg apart (it is about 12 m deep): a graze that touched one cell would prove nothing.
      expect(lastSolid.s - firstSolid.s, 'distance along the line between the first and the last solid cell, m').toBeGreaterThanOrEqual(1);
      return { first: firstSolid, last: lastSolid };
    },
  );
  const before = await test.step("And stats().bodies and towerVoxels('T1') are recorded", async () => ({
    bodies: (await game.stats()).bodies,
    t1Voxels: await game.towerVoxels('T1'),
  }));

  await test.step('When the cannon is used through useTool along the shot line', () => game.useTool('cannon', shot.from, shot.dir));
  await test.step('And the simulation advances until the carve reply has been applied and both cells read 0 (at most 5 s)', async () => {
    await game.advanceUntil(async () => (await game.voxelAt(first.p)) === 0 && (await game.voxelAt(last.p)) === 0, { maxSeconds: 5, stepSeconds: 0.25 });
  });

  await test.step('Then the first solid cell reads 0', async () => {
    expect(await game.voxelAt(first.p), `voxelAt(${JSON.stringify(first.p)}), material ${first.m} before the shot`).toBe(0);
  });
  await test.step('And the last solid cell reads 0', async () => {
    expect(await game.voxelAt(last.p), `voxelAt(${JSON.stringify(last.p)}), material ${last.m} before the shot`).toBe(0);
  });
  await test.step('And stats().bodies did not increase', async () => {
    expect((await game.stats()).bodies, `stats().bodies after (before: ${before.bodies})`).toBeLessThanOrEqual(before.bodies);
  });
  await test.step(`And towerVoxels('T1') dropped by less than ${BORE_VOXEL_LIMIT}`, async () => {
    const dropped = before.t1Voxels - (await game.towerVoxels('T1'));
    expect(dropped, `towerVoxels('T1') dropped (before: ${before.t1Voxels})`).toBeLessThan(BORE_VOXEL_LIMIT);
    // The two cells above are inside T1's footprint, so something was removed; a count that did not move would be a broken hook.
    expect(dropped, `towerVoxels('T1') dropped (before: ${before.t1Voxels})`).toBeGreaterThan(0);
  });
});

test('MB-12 H toggles the controls panel during play, the state survives a reload, and the panel lists the arrow keys and C', { tag: '@MB-12' }, async ({ game }) => {
  const panel = new ControlsPanel(game.page);
  const expectOpen = (open: boolean, when: string) =>
    expect.poll(() => panel.isOpen(), { timeout: TIMEOUTS.input, message: `the controls panel's open state ${when}, expected ${open}` }).toBe(open);
  /** The player's way in: the page is ready and "Click to play" has been clicked (pointer lock is not required, see the feature). */
  const play = async () => {
    await game.whenReady();
    expect(await game.enterGame(), '"Click to play" was clicked').toBe(true);
    expect(await panel.count(), 'controls panels (<details> with a "Controls" <summary>) on the page').toBe(1);
  };

  await test.step(BACKGROUND, () => game.open());
  await test.step('Given the player has clicked "Click to play"', play);
  const initial = await panel.isOpen();

  await test.step('When the player presses H', () => game.press('KeyH'));
  await test.step('Then the controls panel has toggled', () => expectOpen(!initial, 'after the first H'));
  await test.step('When the player presses H again', () => game.press('KeyH'));
  await test.step('Then the controls panel has toggled back', () => expectOpen(initial, 'after the second H'));

  await test.step('When the controls panel is open', async () => {
    if (!initial) {
      await game.press('KeyH');
      await expectOpen(true, 'after opening it for the listing check');
    }
  });
  await test.step('Then the panel lists the arrow keys', async () => {
    expect(await panel.visibleText(), 'text of the open controls panel').toMatch(ARROW_KEYS);
  });
  await test.step('And the panel lists C', async () => {
    expect(await panel.visibleText(), 'text of the open controls panel').toMatch(C_KEY);
  });

  // Both directions: with a default of "open", persisting "open" alone would prove nothing, and the same the other way round.
  await test.step('When the player closes the panel with H and the page is reloaded and the player clicks "Click to play" again', async () => {
    await game.press('KeyH');
    await expectOpen(false, 'after closing it before the reload');
    await game.reload();
    await play();
  });
  await test.step('Then the controls panel is still closed', () => expectOpen(false, 'after the reload that followed closing it'));
  await test.step('When the player opens the panel with H and the page is reloaded and the player clicks "Click to play" again', async () => {
    await game.press('KeyH');
    await expectOpen(true, 'after opening it before the reload');
    await game.reload();
    await play();
  });
  await test.step('Then the controls panel is still open', () => expectOpen(true, 'after the reload that followed opening it'));
});

test('MB-13 Textures bind within 15 s and survive R without GPU growth, and a missing /tex/ leaves a playable game', { tag: '@MB-13' }, async ({ game, consoleErrors, context }) => {
  await test.step(BACKGROUND, () => game.open());
  const outcome = await test.step('When the game reports a final texture state, "bound" or "failed"', () => waitForTextureOutcome(game));
  await test.step('Then textures().state is "bound"', () => {
    expect(outcome.status.state, `textures() when it settled: ${JSON.stringify(outcome.status)}`).toBe('bound');
  });
  await test.step(`And that was at most ${TEXTURES_DEADLINE_MS} ms after navigation start`, () => {
    expect(outcome.atMs, 'ms since navigation start (the page clock) when the driver first saw "bound"').toBeLessThanOrEqual(TEXTURES_DEADLINE_MS);
  });
  await test.step('And the game is ready', () => game.whenReady());
  const bound = await test.step(`And ${WARM_FRAMES} frames have been drawn with the textures`, () => waitForTexturesWarm(game));
  await test.step(`And textures().boundMaterials is ${BOUND_MATERIALS}`, () => {
    expect(bound.boundMaterials, `textures() ${JSON.stringify(bound)}`).toBe(BOUND_MATERIALS);
  });
  await test.step('And no console errors were logged', () => {
    expect(consoleErrors).toEqual([]);
  });

  const baseline = await test.step('And gpuTextures is recorded as the baseline', async () => (await game.textures()).gpuTextures);
  for (let i = 1; i <= RESETS; i++) {
    await test.step(`When reset() is called (${i} of ${RESETS}) and ${SETTLE_FRAMES} frames are drawn`, async () => {
      await game.reset();
      await framesRendered(game.page, SETTLE_FRAMES);
    });
    await test.step(`Then textures().state is "bound" and gpuTextures equals the baseline (after reset ${i} of ${RESETS})`, async () => {
      const now = await game.textures();
      expect(now.state, `textures() after reset ${i}: ${JSON.stringify(now)}`).toBe('bound');
      expect(now.gpuTextures, `gpuTextures after reset ${i} (baseline ${baseline})`).toBe(baseline);
    });
  }
  await test.step('And still no console errors were logged', () => {
    expect(consoleErrors).toEqual([]);
  });

  // A second page in the same browser, where every request under /tex/ is a 404. Its console errors are its own business:
  // the browser logs each 404 as one. The fixture's consoleErrors only watches the first page.
  const bad = await context.newPage();
  try {
    const answered = await test.step('Given a second page where every request under /tex/ is answered 404', () => routeTexturesTo404(bad));
    const badGame = new Game(bad);
    await test.step('When the second page loads', () => badGame.open());
    await test.step('Then the game reaches ready', () => badGame.whenReady());
    const failed = await test.step('And the game reports a final texture state', () => waitForTextureOutcome(badGame));
    await test.step('And textures().state is "failed"', () => {
      expect(failed.status.state, `textures() when it settled: ${JSON.stringify(failed.status)}`).toBe('failed');
    });
    await test.step('And the 404 route answered at least one request under /tex/', () => {
      expect(answered.urls.length, 'requests under /tex/ answered 404 (none: the loader never asked, or the route does not see its requests)').toBeGreaterThan(0);
    });

    const before = await test.step('When the destroyed count is recorded and a rocket is fired at the west leg of T1 from 25 m outside it', async () => {
      const destroyed = (await badGame.stats()).destroyed;
      const aim = rocketAtLeg(await badGame.legRing('T1', 'west', RING), 'west', 25);
      await badGame.fireRocket(aim.from, aim.dir);
      return destroyed;
    });
    await test.step('And the simulation advances until stats().destroyed increases (at most 15 s)', () =>
      badGame.advanceUntil(async () => (await badGame.stats()).destroyed > before, { maxSeconds: 15, stepSeconds: 1 }));
    await test.step('Then stats().destroyed increased', async () => {
      expect((await badGame.stats()).destroyed, `stats().destroyed on the page without textures (before: ${before})`).toBeGreaterThan(before);
    });
  } finally {
    await bad.close();
  }
});

test('MB-14 Real number keys and Q select tools on the belt', { tag: '@MB-14' }, async ({ game }) => {
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  await test.step('And the player has clicked "Click to play"', async () => {
    expect(await game.enterGame(), '"Click to play" was clicked').toBe(true);
  });
  await test.step('When the player presses 3', () => game.press('Digit3'));
  await test.step('Then tool() is "satchel"', () => expectTool(game, 'satchel', 'after pressing 3'));
  await test.step('When the player presses 4', () => game.press('Digit4'));
  await test.step('Then tool() is "airstrike"', () => expectTool(game, 'airstrike', 'after pressing 4'));
  await test.step('When the player presses Q', () => game.press('KeyQ'));
  await test.step('Then tool() is "satchel"', () => expectTool(game, 'satchel', 'after Q (swap back to the last tool)'));
  await test.step('When the player presses 6', () => game.press('Digit6'));
  await test.step('Then tool() is "meteor"', () => expectTool(game, 'meteor', 'after pressing 6'));
});

test('MB-15 After two towers fall, the game stays responsive', { tag: ['@MB-15', '@timing'] }, async ({ game, browser }, testInfo) => {
  const collapseLimits = { p50Ms: 33.3, maxMs: 250 };
  const idleLimits = { p50Ms: 16.9, p95Ms: 20 };
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  const entered = await test.step('And the player has clicked "Click to play"', () => game.enterGame());
  testInfo.annotations.push({ type: 'entered-game', description: String(entered) });
  await test.step('And the game has idled for 2 s', () => game.page.waitForTimeout(2_000));
  const texturesAtStart = await test.step('And the textures are bound and at least 60 frames have been drawn with them', () => texturesWarm(game));
  const rings = await test.step('And a ring of 8 charges is read for each of the west and east legs of T1 and of T2 (read-only)', async () => {
    const t1 = await ringsOf(game, 'T1');
    const t2 = await ringsOf(game, 'T2');
    return { T1: [...t1.west, ...t1.east], T2: [...t2.west, ...t2.east] };
  });
  await test.step('And the 16 charges of the T1 rings are placed and every placeCharge returns true (the setup fails otherwise)', () =>
    game.placeChargesAllAccepted(rings.T1, 'the 16 charges of the T1 rings'));

  const destroyedBefore = (await game.stats()).destroyed;
  const recorded = await test.step(
    'When the T1 rings are detonated and every rAF delta is recorded in the page for 20 s, and 2 s after the first detonation the 16 charges of the T2 rings are placed (every placeCharge must return true) and detonated',
    () =>
      recordWindow(game.page, {
        durationMs: TWO_TOWER_WINDOW_MS,
        roofTops: ['T1', 'T2'],
        steps: [
          { atMs: 0, kind: 'detonate' },
          { atMs: T2_DELAY_MS, kind: 'place', label: 'the 16 charges of the T2 rings', charges: rings.T2 },
          { atMs: T2_DELAY_MS, kind: 'detonate' },
        ],
      }),
  );
  const measured = measureRecordedWindow(recorded, TWO_TOWER_WINDOW_MS);
  const destroyedAfter = (await game.stats()).destroyed;
  await test.step('And the numbers of the window and every frame delta are recorded in the test output', async () => {
    await recordNumbers(testInfo, 'MB-15-collapse', collapseLimits, measured, {
      enteredGame: entered,
      texturesAtStart,
      steps: recorded.steps,
      roofTops: recorded.roofTops,
      awakeAtEnd: recorded.awake,
      destroyedDuringWindow: destroyedAfter - destroyedBefore,
    });
    await attachFrames(testInfo, 'MB-15-collapse', recorded.frames);
  });

  await test.step('Then every placeCharge of the T2 rings returned true and both detonations ran (the setup fails otherwise)', () => {
    expect(recorded.aborted, `the window was cut short by a rejected placement: ${JSON.stringify(recorded.placements)}`).toBe(false);
    expect(recorded.placements.map((p) => p.label), 'placement steps that ran in the window').toEqual(['the 16 charges of the T2 rings']);
    for (const p of recorded.placements) expectAllAccepted(p.accepted, p.label, TOWER_CHARGES);
    const detonations = recorded.steps.filter((s) => s.kind === 'detonate');
    expect(detonations, 'detonations that ran in the window').toHaveLength(2);
    expect(detonations[1].ranAtMs - detonations[0].ranAtMs, 'ms between the first detonation and the second').toBeGreaterThanOrEqual(T2_DELAY_MS - 10);
  });
  await test.step("And the frame window is real: the page's own rAF deltas cover the window and add up to its length", () => {
    assertWindowIsReal(measured);
  });
  await test.step("And roofTop('T1') and roofTop('T2'), read at the end of the window before any advance(), are below 100 m", () => {
    for (const tower of ['T1', 'T2'] as const) {
      expect(recorded.roofTops[tower], `roofTop('${tower}') after ${TWO_TOWER_WINDOW_MS} ms of real time (${JSON.stringify(recorded.roofTops)})`).toBeLessThan(ROOF_DOWN_M);
    }
  });
  const { p50, max } = measured.summary;
  await test.step('And p50 of the whole window is at most 33.3 ms', () => {
    expect(p50, `p50 frame time over ${measured.browserFrames} frames, ms`).toBeLessThanOrEqual(collapseLimits.p50Ms);
  });
  await test.step('And max of the whole window is at most 250 ms', () => {
    expect(max, `max frame time over ${measured.browserFrames} frames, ms`).toBeLessThanOrEqual(collapseLimits.maxMs);
  });

  const settle = await test.step('When the simulation advances until stats().awake is 0 (at most 60 s)', () =>
    game.advanceUntil(async () => (await game.stats()).awake === 0, { maxSeconds: SETTLE_MAX_S, stepSeconds: 1 }));
  const asleep = await game.stats();
  await test.step('Then stats().awake is 0', () => {
    expect(settle.met, `stats().awake after ${settle.simulatedSeconds} s of simulation: ${asleep.awake} of ${asleep.bodies} bodies`).toBe(true);
    expect(asleep.awake, 'stats().awake').toBe(0);
  });
  await test.step('When stats().impactCarves is recorded and the simulation advances 5 s more', () => game.advance(QUIET_S));
  await test.step('Then stats().impactCarves is unchanged', async () => {
    expect((await game.stats()).impactCarves, `stats().impactCarves after ${QUIET_S} s more (before: ${asleep.impactCarves})`).toBe(asleep.impactCarves);
  });

  const idleSample = await test.step('When real frames are recorded for 10 s with the player idle', () => game.sampleFrames({ durationMs: WINDOW_MS }));
  const idle = measureWindow(idleSample, WINDOW_MS);
  await test.step('And the machine and the Chrome version are recorded in the test output', () =>
    recordTiming(testInfo, game.page, browser, 'MB-15-idle', idleLimits, idle, { enteredGame: entered, awake: asleep.awake, bodies: asleep.bodies }));
  await test.step('Then the frame window is real: frameTimes() holds the frames the browser delivered and its deltas add up to the window length', () => {
    assertWindowIsReal(idle);
  });
  await test.step('And p50 of the idle window is at most 16.9 ms', () => {
    expect(idle.summary.p50, 'p50 frame time, ms').toBeLessThanOrEqual(idleLimits.p50Ms);
  });
  await test.step('And p95 of the idle window is at most 20 ms', () => {
    expect(idle.summary.p95, 'p95 frame time, ms').toBeLessThanOrEqual(idleLimits.p95Ms);
  });
});

test('MB-16 A meteor on MBFC Tower 2 breaks that tower and nothing else', { tag: '@MB-16' }, async ({ game }, testInfo) => {
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  await test.step('And nothing is active', async () => {
    expect(await game.activated(), 'activated() on a fresh page').toEqual([]);
  });
  const target = await test.step(
    `And the targets are read from public/data/buildings.json: the centroid of ${TOWER_2.osm}, its first outline vertex, and the neighbour ${RESIDENCES.osm}, at least ${NEIGHBOUR_MIN_DISTANCE_M} m from that centroid`,
    () => {
      const targets = tower2Targets(loadFootprints(testInfo));
      expect(targets.neighbourM, `distance from the centroid of ${TOWER_2.osm} to the centroid of ${RESIDENCES.osm}, m`).toBeGreaterThanOrEqual(NEIGHBOUR_MIN_DISTANCE_M);
      return targets;
    },
  );

  await test.step('When a meteor is called in straight down onto the centroid of Tower 2 (way/116905042) from 400 m', () =>
    game.useTool('meteor', target.shot.from, target.shot.dir));
  await test.step(`And the simulation advances until lastHit().item is ${TOWER_2.item} and it is active (at most ${FIRST_HIT_MAX_S} s), then 2 s more`, async () => {
    await game.advanceUntil(
      async () => (await game.lastHit())?.item === TOWER_2.item && (await game.activated()).includes(TOWER_2.item),
      { maxSeconds: FIRST_HIT_MAX_S, stepSeconds: 0.5 },
    );
    await game.advance(2);
  });

  const hit = await game.lastHit();
  const active = await game.activated();
  await test.step(`Then lastHit().item is ${TOWER_2.item}`, () => {
    expect(hit?.item, `lastHit() ${JSON.stringify(hit)}`).toBe(TOWER_2.item);
  });
  await test.step(`And activated() contains ${TOWER_2.item}`, () => {
    expect(active, 'activated()').toContain(TOWER_2.item);
  });
  await test.step('And the voxel the re-cast hit, at lastHit().p + 0.25 x (0, -1, 0), is now 0', async () => {
    const cell = pointAlong(hit!.p, target.shot.dir, RECAST_STEP_M);
    expect(await game.voxelAt(cell), `voxelAt(${JSON.stringify(cell)}): lastHit().p ${JSON.stringify(hit?.p)} plus 0.25 m straight down`).toBe(0);
  });
  await test.step("And the control cell, the facade 30 m above land at Tower 2's first outline vertex stepped 0.25 m inside, is non-zero: the tower stands", async () => {
    expect(await game.voxelAt(target.facade), `voxelAt(${JSON.stringify(target.facade)}), the facade of ${TOWER_2.osm} at its first outline vertex`).not.toBe(0);
  });
  await test.step(`And ${RESIDENCES.item} (Marina Bay Residences, about 150 m away) is not activated`, () => {
    expect(active, 'activated()').not.toContain(RESIDENCES.item);
  });
  await test.step(`And ${ESPLANADE_ITEM} is not activated`, () => {
    expect(active, 'activated()').not.toContain(ESPLANADE_ITEM);
  });
});

test("MB-17 A ring of charges through the IR2 tower's base brings it down and holds the frame budget", { tag: ['@MB-17', '@timing'] }, async ({ game, browser }, testInfo) => {
  const thresholds = { p50Ms: 33.3, p95Ms: 50, maxMs: 250 };
  await test.step(BACKGROUND, () => game.open());
  await test.step(READY, () => game.whenReady());
  const entered = await test.step('And the player has clicked "Click to play"', () => game.enterGame());
  testInfo.annotations.push({ type: 'entered-game', description: String(entered) });
  await test.step('And the game has idled for 2 s', () => game.page.waitForTimeout(2_000));
  const texturesAtStart = await test.step('And the textures are bound and at least 60 frames have been drawn with them', () => texturesWarm(game));
  const before = await test.step('And IR2 stands: ir2StandingTop() is at least 240 m, and ir2CrownTop() is recorded', async () => {
    const standing = await game.ir2StandingTop();
    expect(standing, 'ir2StandingTop() before the cut').toBeGreaterThanOrEqual(IR2_STANDS_M);
    return { standing, crown: await game.ir2CrownTop() };
  });
  await test.step(
    `And a ring of ${IR2_CHARGES} charges is placed round the base of IR2 with ir2Ring(${IR2_CHARGES}) and every placeCharge returns true (the setup fails otherwise)`,
    async () => {
      const ring = await game.ir2Ring(IR2_CHARGES);
      expect(ring, `ir2Ring(${IR2_CHARGES}) points`).toHaveLength(IR2_CHARGES);
      await game.placeChargesAllAccepted(ring, `the ${IR2_CHARGES} charges of the IR2 ring`);
    },
  );

  const sample = await test.step('When the charges are detonated and real frames are recorded for 10 s', () =>
    game.sampleFrames({ durationMs: WINDOW_MS, detonate: true, ir2CrownTop: true }));
  const measured = measureWindow(sample, WINDOW_MS);
  await test.step('And the machine and the Chrome version are recorded in the test output', () =>
    recordTiming(testInfo, game.page, browser, 'MB-17', thresholds, measured, {
      enteredGame: entered,
      texturesAtStart,
      ir2Before: before,
      ir2CrownTopAtWindowEnd: sample.ir2CrownTop,
    }));

  await test.step("Then the frame window is real: frameTimes() holds the frames the browser delivered and its deltas add up to the window length", () => {
    assertWindowIsReal(measured);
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
  await test.step('And ir2CrownTop(), read at the end of the window before any advance(), is at least 30 m below its value before the detonation', () => {
    const end = sample.ir2CrownTop;
    expect(end, 'ir2CrownTop() read in the page at the end of the window').toBeDefined();
    expect(
      before.crown - end!,
      `ir2CrownTop() fell from ${before.crown} m to ${end} m in ${WINDOW_MS} ms of real time`,
    ).toBeGreaterThanOrEqual(IR2_CROWN_DROP_M);
  });

  await test.step(`When the simulation advances ${IR2_FALL_S} s`, () => game.advance(IR2_FALL_S));
  await test.step(`Then ir2StandingTop() is at most ${IR2_STANDING_TOP_MAX_M} m`, async () => {
    expect(await game.ir2StandingTop(), `ir2StandingTop() after ${IR2_FALL_S} s more`).toBeLessThanOrEqual(IR2_STANDING_TOP_MAX_M);
  });
  await test.step(`And ir2CrownTop() is at most ${IR2_CROWN_TOP_MAX_M} m`, async () => {
    expect(await game.ir2CrownTop(), `ir2CrownTop() after ${IR2_FALL_S} s more`).toBeLessThanOrEqual(IR2_CROWN_TOP_MAX_M);
  });
});
