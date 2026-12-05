import { describe, expect, it } from 'vitest';
import { GameLoop, MAX_FRAME, STEP } from '../../src/game/loop';

/** A requestAnimationFrame stand-in the test drives by hand. */
function fakeRaf() {
  const queue: ((t: number) => void)[] = [];
  return {
    raf: (cb: (t: number) => void) => {
      queue.push(cb);
      return queue.length;
    },
    caf: () => {},
    frame(t: number) {
      const cb = queue.shift();
      if (!cb) throw new Error('no frame scheduled');
      cb(t);
    },
  };
}

function rig(extra: Partial<ConstructorParameters<typeof GameLoop>[0]> = {}) {
  const f = fakeRaf();
  const log: string[] = [];
  const stepDts: number[] = [];
  const renderDts: number[] = [];
  const loop = new GameLoop({
    raf: f.raf,
    caf: f.caf,
    step: (dt) => {
      stepDts.push(dt);
      log.push('step');
    },
    render: (dt) => {
      renderDts.push(dt);
      log.push('render');
    },
    ...extra,
  });
  loop.start();
  return { f, loop, log, stepDts, renderDts };
}

describe('capture clock', () => {
  it('rAF neither steps nor renders once capture() has been called', () => {
    const { f, loop, stepDts, renderDts } = rig();
    f.frame(0);
    f.frame(1000 / 60);
    f.frame(2000 / 60);
    expect(stepDts.length).toBeGreaterThan(0); // real time was running
    expect(renderDts).toHaveLength(3);
    const steps = stepDts.length;

    loop.capture();
    f.frame(5_000);
    f.frame(5_000 + 1000 / 60);
    f.frame(9_000);
    expect(stepDts).toHaveLength(steps);
    expect(renderDts).toHaveLength(3);
    expect(loop.steps).toBe(steps);
  });

  it('stepFrame runs exactly one step and then one render, and the render gets STEP exactly', async () => {
    const { loop, log, stepDts, renderDts } = rig();
    loop.capture();
    await loop.stepFrame();
    expect(log).toEqual(['step', 'render']);
    expect(stepDts).toEqual([STEP]);
    expect(renderDts).toEqual([STEP]);
    expect(renderDts[0]).toBe(1 / 60);
    expect(loop.steps).toBe(1);

    await loop.stepFrame();
    await loop.stepFrame();
    expect(log).toEqual(['step', 'render', 'step', 'render', 'step', 'render']);
    expect(loop.steps).toBe(3);
  });

  it('stepFrame ignores how late rAF is: the render delta is never the wall-clock delta', async () => {
    const { f, loop, renderDts } = rig();
    loop.capture();
    f.frame(0);
    f.frame(7_000);
    await loop.stepFrame();
    expect(renderDts).toEqual([STEP]);
  });

  it('stepFrame waits for the worker before the step and again before the render', async () => {
    const log: string[] = [];
    let outstanding = true;
    const settle = () =>
      new Promise<void>((resolve) => {
        log.push('settle');
        setTimeout(() => {
          outstanding = false;
          resolve();
        }, 2);
      });
    const { loop } = rig({
      busy: () => outstanding,
      settle,
      step: () => {
        log.push('step');
        outstanding = true; // the step queued a carve
      },
      render: () => {
        log.push(`render(outstanding=${outstanding})`);
      },
    });
    loop.capture();
    await loop.stepFrame();
    expect(log).toEqual(['settle', 'step', 'settle', 'render(outstanding=false)']);
  });

  it('does not settle when nothing is outstanding', async () => {
    let settles = 0;
    const { loop, log } = rig({ busy: () => false, settle: async () => void settles++ });
    loop.capture();
    await loop.stepFrame();
    expect(settles).toBe(0);
    expect(log).toEqual(['step', 'render']);
  });

  it('stepFrame calls that overlap run one after the other', async () => {
    const { loop, log } = rig({
      busy: () => false,
      step: () => {
        log.push('step');
      },
    });
    loop.capture();
    const a = loop.stepFrame();
    const b = loop.stepFrame();
    const c = loop.stepFrame();
    await Promise.all([a, b, c]);
    expect(log).toEqual(['step', 'render', 'step', 'render', 'step', 'render']);
  });

  it('a failing step rejects that stepFrame and the next one still runs', async () => {
    let n = 0;
    const { loop, log } = rig({
      step: () => {
        if (++n === 1) throw new Error('boom');
        log.push('step');
      },
    });
    loop.capture();
    await expect(loop.stepFrame()).rejects.toThrow('boom');
    await loop.stepFrame();
    expect(log).toEqual(['step', 'render']);
  });

  it('stepFrame rejects until capture() has been called, and runs nothing', async () => {
    const { loop, log } = rig();
    await expect(loop.stepFrame()).rejects.toThrow(/capture/);
    expect(log).toEqual([]);
    expect(loop.steps).toBe(0);
  });

  it('capture() twice changes nothing', async () => {
    const { loop, log } = rig();
    loop.capture();
    loop.capture();
    await loop.stepFrame();
    expect(log).toEqual(['step', 'render']);
  });
});

describe('real time without capture()', () => {
  it('steps on the 1/60 s accumulator and renders every rAF with the capped real delta', () => {
    const { f, log, stepDts, renderDts } = rig();
    f.frame(0);
    expect(renderDts).toEqual([0]); // the first frame has no delta
    f.frame(1000 / 120); // half a step
    expect(stepDts).toHaveLength(0);
    f.frame(2 * (1000 / 120)); // one whole step
    expect(stepDts).toHaveLength(1);
    f.frame(2 * (1000 / 120) + 500); // a 500 ms stall: two steps at most, delta capped for rendering
    expect(stepDts).toHaveLength(3);
    expect(new Set(stepDts)).toEqual(new Set([STEP]));
    expect(renderDts).toHaveLength(4);
    expect(renderDts[0]).toBe(0);
    expect(renderDts[1]).toBeCloseTo(1 / 120, 9);
    expect(renderDts[2]).toBeCloseTo(1 / 120, 9);
    expect(renderDts[3]).toBe(MAX_FRAME);
    expect(log.filter((l) => l === 'render')).toHaveLength(4);
  });

  it('records every real rAF delta, and the render still comes after the frame\'s steps', () => {
    const { f, loop, log } = rig();
    f.frame(0);
    f.frame(1000 / 60);
    expect(loop.frameTimes()).toHaveLength(1);
    expect(log).toEqual(['render', 'step', 'render']);
  });
});
