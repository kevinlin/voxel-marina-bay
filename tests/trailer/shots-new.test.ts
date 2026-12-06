import { describe, expect, it } from 'vitest';
import { MAX_DRONE_SPEED, peakSpeed } from '../../trailer/camera';
import { clearanceProblems } from '../../trailer/clearance';
import { validateExpectations } from '../../trailer/payoff';
import { resolveWindows, type SessionId, type ShotWindow } from '../../trailer/shots';
import { windowsC } from '../../trailer/shots-c';
import { windowsN } from '../../trailer/shots-n';
import { cutFrames, validateTimeline, windowFrames, windowRange } from '../../trailer/timeline';

const N = windowsN();
const C = windowsC();
const NEW = [...N, ...C];
/** Windows still stubs (V2 filled in session N; V3b replaces C's). */
const STUBS = [...C];

describe('the windows of sessions N and C', () => {
  it('have the IDs and cut lengths of the v2 shot list', () => {
    expect(N.map((w) => [w.id, w.cut])).toEqual([['N1', cutFrames(6)], ['N2', cutFrames(10)]]);
    expect(C.map((w) => [w.id, w.cut])).toEqual([['C1', cutFrames(10)], ['C2', cutFrames(6)], ['C3', cutFrames(8)], ['C4', cutFrames(4)]]);
    expect(N.every((w) => w.session === 'N')).toBe(true);
    expect(C.every((w) => w.session === 'C')).toBe(true);
  });

  it('stubs do nothing yet: no actions, no checks', () => {
    for (const w of STUBS) {
      expect(w.actions, w.id).toEqual([]);
      expect(w.checks, w.id).toEqual([]);
    }
  });

  it('sit on a valid timeline, and C4 follows C3 after 6 unsaved frames', () => {
    expect(validateTimeline(N)).toEqual([]);
    expect(validateTimeline(C)).toEqual([]);
    const c3 = C.find((w) => w.id === 'C3')!, c4 = C.find((w) => w.id === 'C4')!;
    expect(c4.start - windowRange(c3).end).toBe(6);
  });

  it('give every camera path as many frames as its window saves, and the HUD only to C2 (max mayhem, POV)', () => {
    for (const w of NEW) expect(w.camera.frames, w.id).toBe(windowFrames(w.cut));
    expect(NEW.filter((w) => w.kind === 'pov').map((w) => w.id)).toEqual(['C2']);
  });

  it('keep every camera sample, handles included, 8 m clear of tall footprints and the NS Square bowl', () => {
    for (const w of NEW) expect(clearanceProblems(w.id, w.camera), w.id).toEqual([]);
  });

  it('never fly faster than 120 m/s; a stub only drifts (its placeholder is a hold, not a flight)', () => {
    for (const w of NEW) expect(peakSpeed(w.camera), `${w.id} peak m/s`).toBeLessThanOrEqual(MAX_DRONE_SPEED);
    for (const w of STUBS) expect(peakSpeed(w.camera), `${w.id} peak m/s`).toBeLessThan(10);
  });

  it('declare nothing the runner would refuse', () => {
    expect(validateExpectations(N)).toEqual([]);
    expect(validateExpectations(C)).toEqual([]);
  });

  it('resolve by session letter through resolveWindows', () => {
    const ids = (s: SessionId) => resolveWindows(s).map((w: ShotWindow) => w.id);
    expect(ids('N')).toEqual(['N1', 'N2']);
    expect(ids('C')).toEqual(['C1', 'C2', 'C3', 'C4']);
  });
});
