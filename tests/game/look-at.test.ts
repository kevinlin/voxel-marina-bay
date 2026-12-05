import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PLAYER, Player, aimAt, cameraPose, spawnState, type PlayerState } from '../../src/game/player';
import type { Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { FakeCanvas, FakeDocument, FakeNode } from '../ui/fake-dom';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (v: Vec3): Vec3 => {
  const n = Math.hypot(...v);
  return [v[0] / n, v[1] / n, v[2] / n];
};
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const expectVec = (got: Vec3, want: Vec3, digits = 9) => want.forEach((w, i) => expect(got[i], `axis ${i}`).toBeCloseTo(w, digits));

function makePlayer() {
  const doc = new FakeDocument() as FakeDocument & { defaultView: FakeNode };
  doc.defaultView = new FakeNode();
  const canvas = new FakeCanvas() as FakeCanvas & { ownerDocument: unknown };
  canvas.ownerDocument = doc;
  const camera = new THREE.PerspectiveCamera();
  const player = new Player(camera, canvas as unknown as HTMLElement, { grid: new SparseGrid(0.5, [0, 0, 0], [32, 32, 32]) });
  return { player, camera };
}

/** (eye, target) pairs: MBS from the trailer's opening shot, straight along each axis, steep, and arbitrary. */
const CASES: [Vec3, Vec3][] = [
  [[400, 260, 400], [0, 150, 0]],
  [[0, 50, 0], [0, 50, -100]], // north
  [[0, 50, 0], [100, 50, 0]], // east
  [[0, 50, 0], [0, 50, 100]], // south
  [[0, 50, 0], [-100, 50, 0]], // west
  [[10, 400, 20], [12, 0, 25]], // almost straight down
  [[-698, 8, -371], [-300, 120, -90]],
  [[3.5, -2, 9], [-7, 41, -66]],
];

describe('aimAt', () => {
  it('is the ?cam= maths: feet 1.62 m under the eye, yaw = atan2(-dx, -dz), pitch = asin(dy / len), flying', () => {
    const state: PlayerState = { ...spawnState(), vel: [3, 4, 5], onGround: true };
    expect(aimAt(state, [400, 260, 400], [0, 150, 0])).toBe(true);
    expect(PLAYER.eye).toBe(1.62);
    expect(state.pos).toEqual([400, 260 - 1.62, 400]);
    expect(state.yaw).toBe(Math.atan2(400, 400));
    expect(state.pitch).toBe(Math.asin(-110 / Math.hypot(400, 110, 400)));
    expect(state.fly).toBe(true);
    expect(state.vel).toEqual([0, 0, 0]);
  });

  it('round trip: the look vector of the stored yaw and pitch points from the eye at the target', () => {
    for (const [eye, target] of CASES) {
      const { player } = makePlayer();
      player.view(eye, target);
      expectVec(player.eye(), eye);
      expectVec(player.look(), unit(sub(target, eye)));
    }
  });

  it('walking back from the stored angles reaches the target', () => {
    const { player } = makePlayer();
    const eye: Vec3 = [400, 260, 400], target: Vec3 = [0, 150, 0];
    player.view(eye, target);
    const dist = Math.hypot(...sub(target, eye));
    const look = player.look();
    expectVec([eye[0] + look[0] * dist, eye[1] + look[1] * dist, eye[2] + look[2] * dist], target, 6);
  });

  it('leaves the state alone and says so when eye and target coincide or are not numbers', () => {
    const state = spawnState();
    const before = JSON.stringify(state);
    expect(aimAt(state, [1, 2, 3], [1, 2, 3])).toBe(false);
    expect(aimAt(state, [1, 2, 3], [1, NaN, 3])).toBe(false);
    expect(aimAt(state, [Infinity, 2, 3], [1, 2, 3])).toBe(false);
    expect(JSON.stringify(state)).toBe(before);
  });
});

describe('Player.view', () => {
  it('moves the rendered camera at once, while the player is paused (no pointer lock)', () => {
    const { player, camera } = makePlayer();
    expect(player.paused).toBe(true);
    player.view([400, 260, 400], [0, 150, 0]);
    expect(camera.position.toArray()).toEqual([400, 260, 400]);
    camera.updateMatrixWorld();
    const forward = camera.getWorldDirection(new THREE.Vector3()).toArray() as Vec3;
    expectVec(forward, unit([-400, -110, -400]), 6);
  });

  it('survives the next player update unchanged: a paused player does not move or drift', () => {
    const { player, camera } = makePlayer();
    player.view([400, 260, 400], [0, 150, 0]);
    for (let i = 0; i < 30; i++) player.update(1 / 60);
    expect(camera.position.toArray()).toEqual([400, 260, 400]);
    expectVec(player.look(), unit([-400, -110, -400]));
  });

  it('throws for an eye that equals the target instead of storing NaN', () => {
    const { player } = makePlayer();
    expect(() => player.view([5, 5, 5], [5, 5, 5])).toThrow(RangeError);
    expect(Number.isFinite(player.state.yaw)).toBe(true);
  });
});

describe('cameraPose', () => {
  it('reports eye, forward and up of the rendered camera in world metres', () => {
    const { player, camera } = makePlayer();
    for (const [eye, target] of CASES) {
      player.view(eye, target);
      const pose = cameraPose(camera);
      expectVec(pose.eye, eye);
      expectVec(pose.forward, unit(sub(target, eye)), 6);
      expect(Math.hypot(...pose.up)).toBeCloseTo(1, 9);
      expect(dot(pose.up, pose.forward)).toBeCloseTo(0, 9);
    }
  });

  it('up leans toward +y for a level or tilted view, and forward is level when the target is level', () => {
    const { player, camera } = makePlayer();
    player.view([0, 50, 0], [0, 50, -100]);
    const pose = cameraPose(camera);
    expectVec(pose.forward, [0, 0, -1], 9);
    expectVec(pose.up, [0, 1, 0], 9);
    player.view([0, 50, 0], [0, 250, -100]); // look up
    expect(cameraPose(camera).up[1]).toBeGreaterThan(0);
  });

  it('returns plain arrays a page can serialise', () => {
    const { camera } = makePlayer();
    const pose = cameraPose(camera);
    expect(JSON.parse(JSON.stringify(pose))).toEqual(pose);
    expect(Array.isArray(pose.eye) && Array.isArray(pose.forward) && Array.isArray(pose.up)).toBe(true);
  });
});
