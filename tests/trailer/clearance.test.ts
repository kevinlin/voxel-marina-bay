import { describe, expect, it } from 'vitest';
import type { CameraPath, Vec3 } from '../../trailer/camera';
import { NS_BOWL, clearanceAt, clearanceProblems, nsStageCentre, type Footprint } from '../../trailer/clearance';
import { buildingFootprints } from '../../trailer/places';
import { centroidOf } from '../../src/world/registry';
import { windowsD } from '../../trailer/shots';

/** A 20 m square tower, 100 m tall, with its west face on x = 0. */
const TOWER: Footprint = { name: 'Test Tower', height: 100, outer: [[0, 0], [20, 0], [20, 20], [0, 20]] };
const hold = (eye: Vec3, frames = 4): CameraPath => ({ keys: [{ eye, target: [eye[0], eye[1], eye[2] + 50] }, { eye, target: [eye[0], eye[1], eye[2] + 50] }], frames });

describe('camera clearance from buildings', () => {
  it('flags an eye inside a real tower of the data, and names it', () => {
    const t2 = buildingFootprints().find((b) => b.name === 'Marina Bay Financial Centre Tower 2')!;
    const [cx, cz] = centroidOf(t2.outer);
    const eye: Vec3 = [cx, 70, cz];
    const c = clearanceAt(eye);
    expect(c.distance).toBeLessThan(0);
    expect(c.blocker).toContain('Marina Bay Financial Centre Tower 2');
    const problems = clearanceProblems('X', hold(eye));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^X: frames 0-3 .*inside Marina Bay Financial Centre Tower 2/);
  });

  // Scouting got one black frame at the eye (-1080, 70, 300), first read as "inside a building". It is not: the nearest
  // footprint taller than 65 m (way/560203760, 158 m) is 17 m away, and a re-render of the same pose gave a clean view down
  // Central Boulevard, so the black frame was a one-off grab glitch. This test pins the measurement.
  it('measures the eye that scouting reported as black: 17 m from the nearest tall footprint, so the 8 m rule passes it', () => {
    const c = clearanceAt([-1080, 70, 300]);
    expect(c.distance).toBeCloseTo(17, 0);
    expect(c.blocker).toContain('158 m');
    expect(clearanceProblems('S', hold([-1080, 70, 300]))).toEqual([]);
    expect(clearanceProblems('S', hold([-1080, 70, 300]), { minClear: 20 })).not.toEqual([]);
  });

  it("passes v1's S2 orbit of the SkyPark", () => {
    const s2 = windowsD().find((w) => w.id === 'S2')!;
    expect(clearanceProblems('S2', s2.camera)).toEqual([]);
  });

  it('keeps 8 m of horizontal clearance: 7.9 m off a footprint fails, 8.1 m passes, inside it fails', () => {
    const fp = [TOWER];
    expect(clearanceProblems('T', hold([-7.9, 50, 10]), { footprints: fp })).not.toEqual([]);
    expect(clearanceProblems('T', hold([-8.1, 50, 10]), { footprints: fp })).toEqual([]);
    expect(clearanceProblems('T', hold([10, 50, 10]), { footprints: fp })).not.toEqual([]);
    expect(clearanceAt([10, 50, 10], fp).distance).toBeLessThan(0);
    expect(clearanceAt([-30, 50, 10], fp).distance).toBeCloseTo(30, 6);
  });

  it('only counts footprints taller than the eye minus 5 m', () => {
    const fp = [TOWER]; // 100 m tall
    expect(clearanceProblems('T', hold([-3, 105.5, 10]), { footprints: fp })).toEqual([]); // 100 < 105.5 - 5: the eye is above it
    expect(clearanceProblems('T', hold([-3, 104.5, 10]), { footprints: fp })).not.toEqual([]); // 100 >= 104.5 - 5
  });

  it('keeps 8 m off the NS Square bowl: within 105 m of the stage and under 40 m up', () => {
    const [sx, sz] = nsStageCentre();
    expect(sx).toBeCloseTo(-233, 0);
    expect(sz).toBeCloseTo(-583, 0);
    expect(NS_BOWL).toMatchObject({ radius: 105, top: 40 });
    const at = (r: number, y: number): Vec3 => [sx + r, y, sz];
    expect(clearanceProblems('B', hold(at(112, 20)), { footprints: [] })).not.toEqual([]); // 7 m off the bowl
    expect(clearanceProblems('B', hold(at(114, 20)), { footprints: [] })).toEqual([]);
    expect(clearanceProblems('B', hold(at(60, 20)), { footprints: [] })).not.toEqual([]); // inside the bowl
    expect(clearanceProblems('B', hold(at(60, 41)), { footprints: [] })).toEqual([]); // over its roof line
  });

  it('checks every frame of the path, handles included: a bad first or last frame is caught', () => {
    const fp = [TOWER];
    const path: CameraPath = {
      frames: 90,
      keys: [{ frame: 0, eye: [-4, 200, 10], target: [0, 200, 60] }, { frame: 45, eye: [-60, 200, 10], target: [0, 200, 60] }, { frame: 89, eye: [-4, 200, 10], target: [0, 200, 60] }],
    };
    // at 200 m the tower is below the eye, so nothing to flag; lower the path to 60 m and both ends are 4 m off the wall
    expect(clearanceProblems('H', path, { footprints: fp })).toEqual([]);
    const low: CameraPath = { ...path, keys: path.keys.map((k) => ({ ...k, eye: [k.eye[0], 60, k.eye[2]] as Vec3 })) };
    const problems = clearanceProblems('H', low, { footprints: fp });
    expect(problems).toHaveLength(2); // two runs: the start and the end
    expect(problems[0]).toMatch(/frames 0-\d+ /);
    expect(problems[1]).toMatch(/frames \d+-89 /);
  });
});
