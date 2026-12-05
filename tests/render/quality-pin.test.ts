import { describe, expect, it } from 'vitest';
import { Quality } from '../../src/render/quality';

function setup(dpr = 2) {
  const ratios: number[] = [];
  const ao: boolean[] = [];
  const q = new Quality({ setPixelRatio: (v) => ratios.push(v) }, { devicePixelRatio: dpr, ao: (on) => ao.push(on) });
  const run = (seconds: number, dt: number) => {
    for (let t = 0; t < seconds; t += dt) q.sample(dt);
  };
  return { q, ratios, ao, run };
}

describe('Quality.pin', () => {
  it('sets the render scale to exactly 1 on the renderer and keeps AO on', () => {
    const { q, ratios } = setup(2); // starts at 1.25
    expect(q.pixelRatio).toBe(1.25);
    q.pin();
    expect(q.pixelRatio).toBe(1);
    expect(ratios.at(-1)).toBe(1);
    expect(q.ao).toBe(true);
  });

  it('switches AO back on when the scaler had already dropped it, and tells the renderer', () => {
    const { q, ao, run } = setup(2);
    run(1, 1 / 20); // slow frames: AO goes first
    expect(q.ao).toBe(false);
    q.pin();
    expect(q.ao).toBe(true);
    expect(ao.at(-1)).toBe(true);
  });

  it('brings a scale the scaler had lowered back to 1', () => {
    const { q, run } = setup(2);
    run(30, 1 / 20); // AO off, then the scale down to its floor
    expect(q.pixelRatio).toBeLessThan(1);
    q.pin();
    expect(q.pixelRatio).toBe(1);
  });

  it('is 1 even where the display ratio would clamp it lower (a zoomed-out page)', () => {
    const { q } = setup(0.75);
    q.pin();
    expect(q.pixelRatio).toBe(1);
  });

  it('never adapts afterwards, however slow or fast the frames are', () => {
    const { q, ratios, ao, run } = setup(2);
    q.pin();
    const calls = ratios.length;
    const aoCalls = ao.length;
    run(60, 1 / 15); // sustained load
    run(60, 1 / 240); // and sustained headroom
    q.sample(1 / 60);
    expect(q.pixelRatio).toBe(1);
    expect(q.ao).toBe(true);
    expect(ratios).toHaveLength(calls);
    expect(ao).toHaveLength(aoCalls);
  });

  it('pin() twice is the same as once', () => {
    const { q } = setup(2);
    q.pin();
    q.pin();
    expect(q.pixelRatio).toBe(1);
    expect(q.ao).toBe(true);
  });

  it('an unpinned Quality still adapts as before', () => {
    const { q, run } = setup(2);
    run(2, 1 / 30);
    expect(q.ao).toBe(false);
  });
});
