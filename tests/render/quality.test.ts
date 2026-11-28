import { describe, expect, it } from 'vitest';
import { Quality } from '../../src/render/quality';

function setup(dpr = 2) {
  const calls: number[] = [];
  const renderer = { setPixelRatio: (v: number) => calls.push(v) };
  const q = new Quality(renderer, { devicePixelRatio: dpr });
  const run = (seconds: number, dt: number) => {
    for (let t = 0; t < seconds; t += dt) q.sample(dt);
  };
  return { q, calls, run };
}

describe('Quality', () => {
  it('starts inside [0.6, min(devicePixelRatio, 1.5)] and applies it to the renderer', () => {
    for (const dpr of [1, 1.25, 2, 3]) {
      const { q, calls } = setup(dpr);
      expect(q.pixelRatio).toBeGreaterThanOrEqual(0.6);
      expect(q.pixelRatio).toBeLessThanOrEqual(Math.min(dpr, 1.5));
      expect(calls.at(-1)).toBe(q.pixelRatio);
    }
  });

  it('never goes above 1.5 even on a 3x display after a long run of fast frames', () => {
    const { q, run } = setup(3);
    run(120, 1 / 120);
    expect(q.pixelRatio).toBe(1.5);
  });

  it('never goes above devicePixelRatio on a 1x display', () => {
    const { q, run } = setup(1);
    run(120, 1 / 60);
    expect(q.pixelRatio).toBe(1);
  });

  it('drops the pixel ratio when frames stay slow, and stops at 0.6', () => {
    const { q, run } = setup(2);
    const start = q.pixelRatio;
    run(2, 1 / 30);
    expect(q.pixelRatio).toBeLessThan(start);
    run(60, 1 / 20);
    expect(q.pixelRatio).toBe(0.6);
  });

  it('leaves the ratio alone at a steady 60 fps for the first seconds', () => {
    const { q, calls, run } = setup(2);
    const start = q.pixelRatio;
    run(1.5, 1 / 60);
    expect(q.pixelRatio).toBe(start);
    expect(calls).toHaveLength(1);
  });

  it('ignores a single long frame (a spike is not sustained load)', () => {
    const { q, run } = setup(2);
    run(2, 1 / 60);
    const before = q.pixelRatio;
    q.sample(0.25);
    run(0.5, 1 / 60);
    expect(q.pixelRatio).toBe(before);
  });

  it('recovers resolution after load goes away', () => {
    const { q, run } = setup(2);
    run(5, 1 / 20);
    const low = q.pixelRatio;
    run(60, 1 / 60);
    expect(q.pixelRatio).toBeGreaterThan(low);
  });

  it('backs off after a failed upgrade so it does not oscillate every few seconds', () => {
    const { q, calls, run } = setup(2);
    // GPU can only sustain 60 fps at <= 1.0: frame time is 22 ms above that, 16.6 ms at or below
    const dtFor = () => (q.pixelRatio > 1.0 ? 1 / 45 : 1 / 60);
    for (let i = 0; i < 60 * 120; i++) q.sample(dtFor());
    const changesInLast = calls.length;
    for (let i = 0; i < 60 * 60; i++) q.sample(dtFor());
    // over a further minute, far fewer than one change per 3 s window
    expect(calls.length - changesInLast).toBeLessThanOrEqual(8);
    expect(q.pixelRatio).toBeLessThanOrEqual(1.1);
    void run;
  });

  it('only calls setPixelRatio when the value actually changes', () => {
    const { calls, run } = setup(2);
    run(10, 1 / 60);
    for (let i = 1; i < calls.length; i++) expect(calls[i]).not.toBe(calls[i - 1]);
  });
});
