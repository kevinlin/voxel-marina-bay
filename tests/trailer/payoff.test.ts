import { describe, expect, it } from 'vitest';
import { lookPose } from '../../trailer/camera';
import { BLAST_SOUNDS, blastInFrame, dropInWindow, settled } from '../../trailer/payoff';
import { HANDLE } from '../../trailer/timeline';

const north = lookPose([0, 10, 0], [0, 10, -100]);
const posePerFrame = () => north;
const base = { names: BLAST_SOUNDS, frames: 192, cut: 132, poseAt: posePerFrame };

describe('blastInFrame', () => {
  it('passes when a blast sound lands in the window and projects inside the central 80% of that frame', () => {
    const r = blastInFrame([{ name: 'explosion_near', p: [5, 12, -80], rel: 60 }], base);
    expect(r.pass).toBe(true);
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0]).toMatchObject({ name: 'explosion_near', rel: 60, inCut: true });
  });

  it('fails when the blast is behind the camera, off to the side, or too high', () => {
    for (const p of [[0, 10, 80], [400, 10, -80], [0, 300, -80]] as const) {
      expect(blastInFrame([{ name: 'charge_detonate', p: [...p], rel: 60 }], base).pass).toBe(false);
    }
  });

  it('fails when the sound is outside the window, even if it would be in view', () => {
    expect(blastInFrame([{ name: 'explosion_near', p: [0, 10, -80], rel: -1 }], base).pass).toBe(false);
    expect(blastInFrame([{ name: 'explosion_near', p: [0, 10, -80], rel: 192 }], base).pass).toBe(false);
    expect(blastInFrame([{ name: 'explosion_near', p: [0, 10, -80], rel: 0 }], base).pass).toBe(true);
    expect(blastInFrame([{ name: 'explosion_near', p: [0, 10, -80], rel: 191 }], base).pass).toBe(true);
  });

  it('only counts blast sounds: a rumble or a place sound in view is not a payoff', () => {
    for (const name of ['collapse_rumble', 'charge_place', 'rocket_launch', 'glass_shatter']) {
      expect(blastInFrame([{ name, p: [0, 10, -80], rel: 60 }], base).pass).toBe(false);
    }
  });

  it('counts glass_shatter when the window allows it (S7d)', () => {
    const r = blastInFrame([{ name: 'glass_shatter', p: [0, 10, -80], rel: 60 }], { ...base, names: [...BLAST_SOUNDS, 'glass_shatter'] });
    expect(r.pass).toBe(true);
  });

  it('ignores a sound with no position', () => {
    expect(blastInFrame([{ name: 'explosion_far', rel: 60 }], base).pass).toBe(false);
  });

  it('judges each sound by the camera of its own frame', () => {
    // the camera pans away after frame 100: the same point is in view at frame 60 and out of it at frame 120
    const east = lookPose([0, 10, 0], [100, 10, 0]);
    const poseAt = (rel: number) => (rel < 100 ? north : east);
    const sound = (rel: number) => ({ name: 'explosion_near', p: [0, 10, -80] as [number, number, number], rel });
    expect(blastInFrame([sound(60)], { ...base, poseAt }).pass).toBe(true);
    expect(blastInFrame([sound(120)], { ...base, poseAt }).pass).toBe(false);
  });

  it('records whether the qualifying blast is inside the cut or only in a handle', () => {
    const inHandle = blastInFrame([{ name: 'explosion_near', p: [0, 10, -80], rel: 10 }], base);
    expect(inHandle.pass).toBe(true);
    expect(inHandle.hits[0].inCut).toBe(false);
    expect(blastInFrame([{ name: 'explosion_near', p: [0, 10, -80], rel: HANDLE }], base).hits[0].inCut).toBe(true);
    expect(blastInFrame([{ name: 'explosion_near', p: [0, 10, -80], rel: HANDLE + 132 }], base).hits[0].inCut).toBe(false);
  });

  it('skips a frame with no logged camera instead of throwing', () => {
    expect(blastInFrame([{ name: 'explosion_near', p: [0, 10, -80], rel: 60 }], { ...base, poseAt: () => undefined }).pass).toBe(false);
  });
});

describe('dropInWindow', () => {
  const series = (...values: number[]) => values.map((value, i) => ({ rel: i * 10, value }));

  it('passes when the value falls by at least the threshold between the first and last sample', () => {
    const r = dropInWindow(series(193, 190, 170, 120, 40), 20);
    expect(r.pass).toBe(true);
    expect(r.drop).toBe(153);
    expect(r.start).toBe(193);
    expect(r.end).toBe(40);
  });

  it('fails when the fall is smaller than the threshold', () => {
    expect(dropInWindow(series(193, 192, 180), 20).pass).toBe(false);
  });

  it('passes on exactly the threshold', () => {
    expect(dropInWindow(series(100, 50), 50).pass).toBe(true);
  });

  it('fails without two samples', () => {
    expect(dropInWindow(series(100), 20).pass).toBe(false);
    expect(dropInWindow([], 20).pass).toBe(false);
  });

  it('fails a rise', () => {
    expect(dropInWindow(series(10, 80), 20).pass).toBe(false);
  });
});

describe('settled', () => {
  it('passes only when no dynamic body is awake', () => {
    expect(settled(0).pass).toBe(true);
    expect(settled(1).pass).toBe(false);
    expect(settled(37).detail).toMatch(/37/);
  });
});
