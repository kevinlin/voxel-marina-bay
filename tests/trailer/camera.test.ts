import { describe, expect, it } from 'vitest';
import {
  catmullRom,
  eyeSpeeds,
  inCentralView,
  lookPose,
  orbitKeys,
  peakSpeed,
  progress,
  sampleCamera,
  type CameraPath,
} from '../../trailer/camera';

const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** A path that moves along x only, so speed is easy to reason about. */
function straight(frames: number, length: number, ease = 0.2): CameraPath {
  return {
    keys: [
      { eye: [0, 10, 0], target: [0, 10, -100] },
      { eye: [length, 10, 0], target: [length, 10, -100] },
    ],
    frames,
    easeIn: ease,
    easeOut: ease,
  };
}

describe('progress (ease in and out)', () => {
  it('starts at 0, ends at 1 and never goes backwards', () => {
    let last = -1;
    for (let i = 0; i <= 1000; i++) {
      const s = progress(i / 1000, 0.25, 0.25);
      expect(s).toBeGreaterThanOrEqual(last - 1e-12);
      last = s;
    }
    expect(progress(0, 0.25, 0.25)).toBe(0);
    expect(progress(1, 0.25, 0.25)).toBeCloseTo(1, 12);
  });

  it('is the identity when there is no ease', () => {
    for (const u of [0, 0.1, 0.5, 0.9, 1]) expect(progress(u, 0, 0)).toBeCloseTo(u, 12);
  });

  it('is slow at both ends and fastest in the middle', () => {
    const v = (u: number) => (progress(u + 1e-4, 0.3, 0.3) - progress(u - 1e-4, 0.3, 0.3)) / 2e-4;
    expect(v(0.01)).toBeLessThan(0.05 * v(0.5));
    expect(v(0.99)).toBeLessThan(0.05 * v(0.5));
    expect(v(0.5)).toBeGreaterThan(1);
  });

  it('is symmetric: the second half mirrors the first', () => {
    for (const u of [0.05, 0.2, 0.37, 0.49]) {
      expect(progress(u, 0.2, 0.2) + progress(1 - u, 0.2, 0.2)).toBeCloseTo(1, 12);
    }
  });

  it('clamps outside 0..1 and rejects ramps that overlap', () => {
    expect(progress(-3, 0.2, 0.2)).toBe(0);
    expect(progress(7, 0.2, 0.2)).toBeCloseTo(1, 12);
    expect(() => progress(0.5, 0.6, 0.6)).toThrow(/ease/);
  });
});

describe('catmullRom', () => {
  it('passes through its two middle points', () => {
    const p0: [number, number, number] = [0, 0, 0], p1: [number, number, number] = [1, 2, 3], p2: [number, number, number] = [4, 1, 0], p3: [number, number, number] = [5, 5, 5];
    expect(catmullRom(p0, p1, p2, p3, 0)).toEqual(p1);
    expect(catmullRom(p0, p1, p2, p3, 1).map((v, i) => +v.toFixed(12))).toEqual(p2);
  });

  it('is a straight line through collinear, evenly spaced points', () => {
    const at = catmullRom([0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0], 0.25);
    expect(at[0]).toBeCloseTo(1.25, 12);
  });
});

describe('sampleCamera', () => {
  const path: CameraPath = {
    keys: [
      { eye: [0, 50, 0], target: [0, 50, -100] },
      { eye: [100, 60, 20], target: [50, 50, -100] },
      { eye: [220, 40, 0], target: [100, 40, -100] },
      { eye: [300, 80, -50], target: [100, 60, -100] },
    ],
    frames: 241,
    easeIn: 0.15,
    easeOut: 0.15,
  };

  it('starts on the first key and ends on the last', () => {
    expect(sampleCamera(path, 0)).toEqual(path.keys[0]);
    const end = sampleCamera(path, 240);
    expect(dist(end.eye, path.keys[3].eye)).toBeLessThan(1e-9);
    expect(dist(end.target, path.keys[3].target)).toBeLessThan(1e-9);
  });

  it('holds the first and last pose outside the path', () => {
    expect(sampleCamera(path, -20)).toEqual(sampleCamera(path, 0));
    expect(sampleCamera(path, 9999)).toEqual(sampleCamera(path, 240));
  });

  it('is continuous: no frame-to-frame jump bigger than the speed allows, and acceleration stays small', () => {
    const eyes = Array.from({ length: path.frames }, (_, f) => sampleCamera(path, f).eye);
    const steps = eyes.slice(1).map((e, i) => dist(e, eyes[i]));
    const peak = Math.max(...steps);
    expect(peak).toBeLessThan(5); // 300 m over 4 s with ease: about 1.5 m a frame
    for (let i = 1; i < steps.length; i++) expect(Math.abs(steps[i] - steps[i - 1])).toBeLessThan(0.2 * peak);
  });

  it('passes through every interior key at its evenly spaced parameter', () => {
    // find the frame where eased progress crosses 1/3 and 2/3 and check the eye is on the key there
    for (const [k, s] of [[1, 1 / 3], [2, 2 / 3]] as const) {
      let lo = 0, hi = 1;
      for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        if (progress(mid, 0.15, 0.15) < s) lo = mid; else hi = mid;
      }
      const eye = sampleCamera(path, lo * (path.frames - 1)).eye;
      expect(dist(eye, path.keys[k].eye)).toBeLessThan(0.05);
    }
  });

  it('eases in and out: the first and last frames move far less than the middle', () => {
    const speeds = eyeSpeeds(path);
    const mid = speeds[Math.floor(speeds.length / 2)];
    expect(speeds[0]).toBeLessThan(0.05 * mid);
    expect(speeds[speeds.length - 1]).toBeLessThan(0.05 * mid);
  });

  it('needs two keys and a positive length', () => {
    expect(() => sampleCamera({ keys: [path.keys[0]], frames: 10 }, 0)).toThrow(/keys/);
    expect(() => sampleCamera({ keys: path.keys, frames: 1 }, 0)).toThrow(/frames/);
  });
});

describe('keyed paths (keys that carry their own frame)', () => {
  const keyed: CameraPath = {
    frames: 301,
    keys: [
      { frame: 0, eye: [0, 5, 0], target: [0, 5, -50] },
      { frame: 30, eye: [0, 5, 0], target: [0, 5, -50] }, // dwell
      { frame: 120, eye: [40, 6, 10], target: [30, 5, -50] },
      { frame: 150, eye: [60, 6, 10], target: [50, 5, -50] },
      { frame: 300, eye: [60, 12, 40], target: [50, 5, -50] },
    ],
  };

  it('is on every key at that key\'s frame', () => {
    for (const k of keyed.keys) {
      const s = sampleCamera(keyed, k.frame!);
      expect(dist(s.eye, k.eye)).toBeLessThan(1e-9);
      expect(dist(s.target, k.target)).toBeLessThan(1e-9);
    }
  });

  it('is continuous: no jump between frames, and a repeated key dwells (nearly still: the spline tangent at the key lets it drift a little)', () => {
    let prev = sampleCamera(keyed, 0).eye;
    let peak = 0;
    for (let f = 1; f < keyed.frames; f++) {
      const e = sampleCamera(keyed, f).eye;
      peak = Math.max(peak, dist(e, prev));
      prev = e;
    }
    expect(peak).toBeLessThan(1); // 40 m over 90 frames is under half a metre a frame
    expect(dist(sampleCamera(keyed, 5).eye, sampleCamera(keyed, 25).eye)).toBeLessThan(0.5);
    expect(dist(sampleCamera(keyed, 0).eye, sampleCamera(keyed, 30).eye)).toBeLessThan(1e-9);
  });

  it('holds the first pose before the first key and the last pose after the last', () => {
    expect(sampleCamera(keyed, -5)).toEqual(sampleCamera(keyed, 0));
    expect(sampleCamera({ ...keyed, frames: 400 }, 380)).toEqual(sampleCamera(keyed, 300));
  });

  it('counts in metres per second like any other path', () => {
    expect(peakSpeed(keyed)).toBeGreaterThan(0);
    expect(peakSpeed(keyed)).toBeLessThan(120);
  });

  it('rejects keys whose frames are not strictly increasing, or only some keys with frames', () => {
    const bad = { frames: 100, keys: [{ frame: 0, eye: [0, 0, 0], target: [0, 0, -1] }, { frame: 0, eye: [1, 0, 0], target: [1, 0, -1] }] } as CameraPath;
    expect(() => sampleCamera(bad, 5)).toThrow(/increasing/);
    const mixed = { frames: 100, keys: [{ frame: 0, eye: [0, 0, 0], target: [0, 0, -1] }, { eye: [1, 0, 0], target: [1, 0, -1] }] } as CameraPath;
    expect(() => sampleCamera(mixed, 5)).toThrow(/every key/);
  });
});

describe('peakSpeed (the 120 m/s limit)', () => {
  it('measures metres per second between consecutive 60 Hz frames', () => {
    // 600 m over 600 frames (10 s) with no ease is 60 m/s
    expect(peakSpeed(straight(601, 600, 0))).toBeCloseTo(60, 6);
  });

  it('shows the cost of easing: the middle runs faster than the average', () => {
    const eased = peakSpeed(straight(601, 600, 0.25));
    expect(eased).toBeGreaterThan(60 * 1.2);
    expect(eased).toBeLessThan(60 * 1.5);
  });

  it('can fail: a path that is too fast reports more than 120 m/s', () => {
    expect(peakSpeed(straight(121, 400, 0.1))).toBeGreaterThan(120);
  });
});

describe('orbitKeys', () => {
  const centre: [number, number, number] = [10, 0, -20];
  const keys = orbitKeys({ centre, radius: 200, height: 240, startDeg: 30, sweepDeg: 360, count: 13, targetY: 192 });

  it('puts every eye on the circle at the requested height and aims at the centre column', () => {
    expect(keys).toHaveLength(13);
    for (const k of keys) {
      expect(Math.hypot(k.eye[0] - centre[0], k.eye[2] - centre[2])).toBeCloseTo(200, 9);
      expect(k.eye[1]).toBe(240);
      expect(k.target).toEqual([centre[0], 192, centre[2]]);
    }
  });

  it('covers the sweep: the last key is a full turn after the first', () => {
    expect(dist(keys[0].eye, keys[12].eye)).toBeLessThan(1e-9);
    const a0 = Math.atan2(keys[0].eye[2] - centre[2], keys[0].eye[0] - centre[0]);
    const a1 = Math.atan2(keys[1].eye[2] - centre[2], keys[1].eye[0] - centre[0]);
    expect(Math.abs(a1 - a0)).toBeCloseTo((30 * Math.PI) / 180, 9);
  });

  it('stays on the circle between keys once sampled: 0.5 m inside the path, 2.5% of the radius in the end segments', () => {
    // The spline reflects the neighbour at each end, so the first and last segments bow out a little. Shots put those
    // in the handles.
    const path: CameraPath = { keys, frames: 721, easeIn: 0.05, easeOut: 0.05 };
    const seg = 1 / (keys.length - 1);
    for (let f = 0; f < path.frames; f++) {
      const e = sampleCamera(path, f).eye;
      const s = progress(f / (path.frames - 1), 0.05, 0.05);
      const inside = s >= seg && s <= 1 - seg;
      expect(Math.abs(Math.hypot(e[0] - centre[0], e[2] - centre[2]) - 200)).toBeLessThan(inside ? 0.5 : 5);
    }
  });
});

describe('lookPose and the frustum check', () => {
  const pose = lookPose([0, 10, 0], [0, 10, -100]); // looking north, level

  it('looks along the aim with no roll', () => {
    expect(pose.forward).toEqual([0, 0, -1]);
    expect(pose.up[1]).toBeCloseTo(1, 12);
    const tilted = lookPose([0, 0, 0], [0, 50, -50]);
    expect(Math.hypot(...tilted.forward)).toBeCloseTo(1, 12);
    expect(Math.hypot(...tilted.up)).toBeCloseTo(1, 12);
    expect(tilted.forward[0] * tilted.up[0] + tilted.forward[1] * tilted.up[1] + tilted.forward[2] * tilted.up[2]).toBeCloseTo(0, 12);
  });

  it('accepts a point dead ahead', () => {
    expect(inCentralView(pose, [0, 10, -100])).toBe(true);
  });

  it('uses a 55 degree vertical field of view and 16:9: 80% of the half-height is tan(27.5) x 0.8 x depth', () => {
    const depth = 100;
    const halfH = Math.tan((27.5 * Math.PI) / 180) * depth;
    expect(inCentralView(pose, [0, 10 + halfH * 0.79, -depth])).toBe(true);
    expect(inCentralView(pose, [0, 10 + halfH * 0.81, -depth])).toBe(false);
    expect(inCentralView(pose, [0, 10 - halfH * 0.79, -depth])).toBe(true);
    expect(inCentralView(pose, [0, 10 - halfH * 0.81, -depth])).toBe(false);
    const halfW = halfH * (16 / 9);
    expect(inCentralView(pose, [halfW * 0.79, 10, -depth])).toBe(true);
    expect(inCentralView(pose, [halfW * 0.81, 10, -depth])).toBe(false);
    expect(inCentralView(pose, [-halfW * 0.79, 10, -depth])).toBe(true);
    expect(inCentralView(pose, [-halfW * 0.81, 10, -depth])).toBe(false);
  });

  it('rejects points behind the camera, even when they line up with the view axis', () => {
    expect(inCentralView(pose, [0, 10, 100])).toBe(false);
    expect(inCentralView(pose, [0, 10, 0.2])).toBe(false);
  });

  it('follows the camera orientation (right is +x when looking north)', () => {
    expect(inCentralView(pose, [30, 10, -100])).toBe(true);
    const east = lookPose([0, 10, 0], [100, 10, 0]);
    expect(inCentralView(east, [100, 10, 30])).toBe(true); // south of an east-facing camera is to its right
    expect(inCentralView(east, [100, 10, 200])).toBe(false);
  });

  it('takes the fraction as an option', () => {
    const halfH = Math.tan((27.5 * Math.PI) / 180) * 100;
    expect(inCentralView(pose, [0, 10 + halfH * 0.95, -100], { fraction: 1 })).toBe(true);
    expect(inCentralView(pose, [0, 10 + halfH * 0.95, -100], { fraction: 0.5 })).toBe(false);
  });
});
