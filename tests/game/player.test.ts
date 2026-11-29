import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Player, WHEEL_STEP } from '../../src/game/player';
import type { ToolId, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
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
});
