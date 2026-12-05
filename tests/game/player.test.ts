import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CANNON_BURST, Player, stepPlayer, SUBSTEP, WHEEL_STEP, type PlayerInput, type PlayerState } from '../../src/game/player';
import { BackdropIndex } from '../../src/game/raycast';
import type { Footprint, ToolId, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { M } from '../../src/voxel/materials';
import { FakeCanvas, FakeDocument, FakeNode } from '../ui/fake-dom';

/** Delivers an event with fields to the listeners a node registered. */
function fire(node: FakeNode, type: string, fields: Record<string, unknown> = {}): void {
  const e = { type, preventDefault() {}, ...fields };
  for (const fn of node.listeners.get(type) ?? []) (fn as (e: unknown) => void)(e);
}

function rig() {
  const doc = new FakeDocument() as FakeDocument & { defaultView: FakeNode };
  doc.defaultView = new FakeNode();
  const canvas = new FakeCanvas() as FakeCanvas & { ownerDocument: unknown };
  canvas.ownerDocument = doc;
  const selected: ToolId[] = [];
  const used: ToolId[] = [];
  let detonated = 0;
  const player = new Player(
    new THREE.PerspectiveCamera(),
    canvas as unknown as HTMLElement,
    { grid: new SparseGrid(0.5, [0, 0, 0], [32, 32, 32]) },
    { onSelect: (t) => selected.push(t), onUse: (_o: Vec3, _d: Vec3, t) => used.push(t), onDetonate: () => detonated++ },
  );
  // lock the pointer the way the browser reports it
  doc.pointerLockElement = canvas;
  fire(doc, 'pointerlockchange');
  const key = (code: string) => fire(doc, 'keydown', { code, repeat: false });
  const wheel = (deltaY: number, deltaMode = 0) => fire(doc, 'wheel', { deltaY, deltaMode });
  return { doc, canvas, player, selected, used, key, wheel, detonated: () => detonated };
}

describe('belt input', () => {
  it('Digit1 to Digit6 select the six tools', () => {
    const r = rig();
    const ids: ToolId[] = ['rocket', 'charge', 'satchel', 'airstrike', 'cannon', 'meteor'];
    ids.forEach((id, i) => {
      r.key(`Digit${i + 1}`);
      expect(r.player.tool).toBe(id);
    });
    expect(r.selected.at(-1)).toBe('meteor');
  });

  it('Digit7 and Digit0 do nothing', () => {
    const r = rig();
    r.key('Digit7');
    r.key('Digit0');
    expect(r.player.tool).toBe('rocket');
    expect(r.selected).toEqual([]);
  });

  it('the wheel moves one slot per 50 px, accumulating small deltas, and wraps', () => {
    const r = rig();
    r.wheel(WHEEL_STEP - 1);
    expect(r.player.tool).toBe('rocket');
    r.wheel(1);
    expect(r.player.tool).toBe('charge');
    r.wheel(3 * WHEEL_STEP);
    expect(r.player.tool).toBe('cannon');
    r.wheel(-WHEEL_STEP);
    expect(r.player.tool).toBe('airstrike');
    r.key('Digit1');
    r.wheel(-WHEEL_STEP); // before the first slot wraps to the last
    expect(r.player.tool).toBe('meteor');
    r.wheel(WHEEL_STEP);
    expect(r.player.tool).toBe('rocket');
  });

  it('the wheel is ignored while the pointer is not locked', () => {
    const r = rig();
    r.doc.pointerLockElement = null;
    fire(r.doc, 'pointerlockchange');
    r.wheel(500);
    expect(r.player.tool).toBe('rocket');
  });

  it('a wheel that counts in lines moves a slot per line-ish notch (16 px a line)', () => {
    const r = rig();
    r.wheel(4, 1); // 64 px
    expect(r.player.tool).toBe('charge');
  });

  it('Q swaps back to the last tool, and again forward', () => {
    const r = rig();
    r.key('Digit4');
    r.key('Digit6');
    r.key('KeyQ');
    expect(r.player.tool).toBe('airstrike');
    r.key('KeyQ');
    expect(r.player.tool).toBe('meteor');
    r.wheel(WHEEL_STEP); // meteor -> rocket
    r.key('KeyQ');
    expect(r.player.tool).toBe('meteor');
  });

  it('pressing the key of the tool already held keeps Q\'s target', () => {
    const r = rig();
    r.key('Digit3');
    r.key('Digit3');
    r.key('KeyQ');
    expect(r.player.tool).toBe('rocket');
  });

  it('a left click uses the selected tool, and G detonates', () => {
    const r = rig();
    r.key('Digit5');
    fire(r.canvas, 'mousedown', { button: 0 });
    expect(r.used).toEqual(['cannon']);
    r.key('KeyG');
    expect(r.detonated()).toBe(1);
  });

  it('holding the button keeps the cannon firing until release; other tools fire once', () => {
    const r = rig();
    const hold = (s: number) => { for (let t = 0; t < s - 1e-9; t += 1 / 60) r.player.update(1 / 60); };
    r.key('Digit5');
    fire(r.canvas, 'mousedown', { button: 0 });
    hold(CANNON_BURST * 3 + 0.05); // a click, then three repeats
    expect(r.used).toEqual(Array(4).fill('cannon'));
    fire(r.doc, 'mouseup', { button: 0 });
    hold(1);
    expect(r.used.length).toBe(4);

    fire(r.canvas, 'mousedown', { button: 0 });
    r.doc.pointerLockElement = null;
    fire(r.doc, 'pointerlockchange'); // Esc while held: no mouseup arrives
    r.doc.pointerLockElement = r.canvas;
    fire(r.doc, 'pointerlockchange');
    hold(1);
    expect(r.used.length).toBe(5);

    r.key('Digit1');
    fire(r.canvas, 'mousedown', { button: 0 });
    hold(1);
    expect(r.used.slice(5)).toEqual(['rocket']);
  });
});

describe('stepPlayer (floor, lift and sub-steps)', () => {
  const none: PlayerInput = { forward: false, back: false, left: false, right: false, jump: false, down: false, fast: false };
  const stand = (x: number, y: number, z: number, fly = false): PlayerState => ({ pos: [x, y, z], vel: [0, 0, 0], yaw: 0, pitch: 0, fly, onGround: false });
  // voxel (0,0,0) starts at (-10, 0, -10), so a voxel index is (metres + 10) * 2 on x and z, metres * 2 on y
  const mk = (dimY = 80) => new SparseGrid(0.5, [-10, 0, -10], [80, dimY, 80]);
  const fillBox = (g: SparseGrid, a: Vec3, b: Vec3, m: number) => {
    for (let z = a[2]; z <= b[2]; z++) for (let y = a[1]; y <= b[1]; y++) for (let x = a[0]; x <= b[0]; x++) g.set(x, y, z, m);
  };
  const water = () => 0;

  it('sub-steps are at most 0.25 m, under the 0.35 m radius', () => {
    expect(SUBSTEP).toBe(0.25);
  });

  it('fly down over water stops at the surface', () => {
    const s = stand(0, 20, 0, true);
    for (let i = 0; i < 3 * 60; i++) stepPlayer(s, { ...none, down: true, fast: true }, 1 / 60, { grid: mk(), groundY: water });
    expect(s.pos[1]).toBeCloseTo(0, 3);
  });

  it('fast fly does not cross a 0.5 m wall', () => {
    const g = mk();
    fillBox(g, [0, 0, 10], [79, 79, 10], M.Concrete); // one voxel thick: z -5..-4.5
    for (let k = 0; k < 10; k++) { // different phases of the 2 m steps against the wall
      const s = stand(0, 5, 20 + k * 0.19, true); // yaw 0 flies towards -z
      s.vel[2] = -120;
      for (let i = 0; i < 60; i++) stepPlayer(s, { ...none, forward: true, fast: true }, 1 / 60, { grid: g, groundY: water });
      expect(s.pos[2]).toBeGreaterThanOrEqual(-4.5 + 0.35 - 1e-3);
      expect(s.pos[2]).toBeLessThan(-3); // it did reach the wall
    }
  });

  it('starting inside solid lifts straight up', () => {
    const g = mk();
    fillBox(g, [0, 0, 0], [79, 2, 79], M.Concrete); // block up to y = 1.5
    fillBox(g, [0, 7, 0], [79, 8, 79], M.Concrete); // ceiling from y = 3.5, leaving a 2 m gap
    const s = stand(1.25, 0.25, -2.5);
    stepPlayer(s, { ...none, forward: true, right: true }, 1 / 60, { grid: g, groundY: water });
    expect(s.pos[0]).toBe(1.25);
    expect(s.pos[2]).toBe(-2.5);
    expect(s.pos[1]).toBeCloseTo(1.5, 4);
  });

  it('below the floor lifts to the floor', () => {
    const s = stand(3, -3, 4);
    stepPlayer(s, none, 1 / 60, { grid: mk(), groundY: water });
    expect(s.pos[1]).toBeCloseTo(0, 4);
    expect(s.pos[0]).toBe(3);
    expect(s.pos[2]).toBe(4);
  });

  it('buried in a tall column lifts to its top', () => {
    const g = mk(500);
    fillBox(g, [18, 0, 18], [21, 399, 21], M.Concrete); // x, z -1..1, y 0..200
    const s = stand(0, 100, 0, true);
    stepPlayer(s, none, 1 / 60, { grid: g, groundY: water });
    expect(s.pos[1]).toBeCloseTo(200, 4);
  });

  it('lifts onto a backdrop roof when buried in an item', () => {
    const outer: [number, number][] = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
    const f: Footprint = { osm: 'way/1', outer, holes: [], height: 30, minHeight: 0, kind: 'office', seed: 1 };
    const backdrop = new BackdropIndex([f]); // land +2, so the roof is at 32
    const s = stand(0, 10, 0);
    stepPlayer(s, none, 1 / 60, { grid: mk(), backdrop, groundY: () => 2 });
    expect(s.pos[1]).toBeCloseTo(32, 4);
  });

  it('player on a backdrop roof survives the swap', () => {
    const grid = mk();
    const id = 'osm:way/roof';
    const backdrop = new BackdropIndex([], { boxes: [{ id, min: [-5, 2, -5], max: [5, 10, 5] }] });
    const s = stand(0.25, 10, 0.25);
    const env = { grid, backdrop, groundY: () => 2 };
    stepPlayer(s, none, 1 / 60, env);
    expect(s.pos[1]).toBeCloseTo(10, 4);
    // The applied half-metre grid has a slightly taller roof than the proxy.
    fillBox(grid, [10, 19, 10], [29, 20, 29], M.Concrete);
    backdrop.hide([id]);
    stepPlayer(s, none, 1 / 60, env);
    expect(s.pos).toEqual([0.25, expect.closeTo(10.5, 4), 0.25]);
    expect(s.onGround).toBe(true);
  });

  it('overlapping does not grant free movement', () => {
    const g = mk();
    fillBox(g, [0, 0, 0], [79, 9, 79], M.Concrete); // wide slab up to y = 5
    const s = stand(0, 2, 0);
    stepPlayer(s, { ...none, forward: true, fast: true }, 1 / 60, { grid: g, groundY: water });
    expect(s.pos[0]).toBe(0);
    expect(s.pos[2]).toBe(0);
    expect(s.pos[1]).toBeCloseTo(5, 4);
    // input resumes on the next step, on top of the slab
    stepPlayer(s, { ...none, forward: true }, 1 / 60, { grid: g, groundY: water });
    expect(s.pos[2]).toBeLessThan(0);
    expect(s.pos[1]).toBeCloseTo(5, 3);
  });
});
