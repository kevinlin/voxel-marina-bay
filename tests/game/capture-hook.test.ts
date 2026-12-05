import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SoundLog, captureHookPart, playerHookPart, recordingAudio, type AudioLike } from '../../src/game/hook-wiring';
import { createHook } from '../../src/game/hook';
import { GameLoop, STEP } from '../../src/game/loop';
import { Player, cameraPose } from '../../src/game/player';
import type { SfxName } from '../../src/audio/audio';
import type { ToolId, Vec3 } from '../../src/types';
import { SparseGrid } from '../../src/voxel/grid';
import { FakeCanvas, FakeDocument, FakeNode } from '../ui/fake-dom';

const NEW_METHODS = ['view', 'select', 'capture', 'stepFrame', 'camera', 'sounds'] as const;

describe('hook surface', () => {
  it('every new method is on window.__marina from the start, and says "not wired" until a provider exists', () => {
    const hook = createHook([]);
    for (const name of NEW_METHODS) {
      expect(typeof hook[name], name).toBe('function');
      expect(() => (hook[name] as () => unknown)(), name).toThrow(`not wired: ${name}`);
    }
  });

  it('a provider part answers them', () => {
    const hook = createHook([{ select: () => {}, sounds: () => [] }]);
    expect(() => hook.select('cannon')).not.toThrow();
    expect(hook.sounds()).toEqual([]);
  });
});

// ---- select / view / camera through a real Player ---------------------------------------------------------------------

function makePlayer() {
  const doc = new FakeDocument() as FakeDocument & { defaultView: FakeNode };
  doc.defaultView = new FakeNode();
  const canvas = new FakeCanvas() as FakeCanvas & { ownerDocument: unknown };
  canvas.ownerDocument = doc;
  const camera = new THREE.PerspectiveCamera();
  const hudTools: ToolId[] = []; // what hud.setTool saw
  const player = new Player(
    camera,
    canvas as unknown as HTMLElement,
    { grid: new SparseGrid(0.5, [0, 0, 0], [32, 32, 32]) },
    { onSelect: (t) => hudTools.push(t) },
  );
  const hook = createHook([playerHookPart(player, () => cameraPose(camera)), { tool: () => player.tool }]);
  return { player, camera, hook, hudTools };
}

describe('select', () => {
  it('puts the tool in hand through the path a key press takes, so the HUD sees it and tool() returns it', () => {
    const { hook, player, hudTools } = makePlayer();
    expect(hook.tool()).toBe('rocket');
    hook.select('cannon');
    expect(player.tool).toBe('cannon');
    expect(hook.tool()).toBe('cannon');
    expect(hudTools).toEqual(['cannon']);
    expect(player.previous).toBe('rocket'); // Q swaps back, as after a key press
  });

  it('selects each of the six belt slots', () => {
    const { hook, hudTools } = makePlayer();
    const ids: ToolId[] = ['charge', 'satchel', 'airstrike', 'cannon', 'meteor', 'rocket'];
    for (const id of ids) {
      hook.select(id);
      expect(hook.tool()).toBe(id);
    }
    expect(hudTools).toEqual(ids);
  });

  it('selecting the tool already held reports it again, like pressing its key twice', () => {
    const { hook, hudTools } = makePlayer();
    hook.select('charge');
    hook.select('charge');
    expect(hudTools).toEqual(['charge', 'charge']);
  });

  it('throws for a name that is not on the belt and changes nothing', () => {
    const { hook, player, hudTools } = makePlayer();
    expect(() => hook.select('laser' as ToolId)).toThrow(/unknown tool/);
    expect(player.tool).toBe('rocket');
    expect(hudTools).toEqual([]);
  });
});

describe('view and camera', () => {
  it('view() puts the rendered camera at the eye, looking at the target, before any step runs', () => {
    const { hook } = makePlayer();
    hook.view([400, 260, 400], [0, 150, 0]);
    const pose = hook.camera();
    expect(pose.eye).toEqual([400, 260, 400]);
    const len = Math.hypot(400, 110, 400);
    pose.forward.forEach((v, i) => expect(v).toBeCloseTo([-400, -110, -400][i] / len, 6));
  });

  it('view() throws when eye and target are the same point', () => {
    const { hook } = makePlayer();
    expect(() => hook.view([1, 1, 1], [1, 1, 1])).toThrow(RangeError);
  });
});

// ---- the sound log -----------------------------------------------------------------------------------------------------

describe('sound log', () => {
  const rig = () => {
    const forwarded: { name: SfxName; p?: Vec3; gain?: number }[] = [];
    let audio: AudioLike | undefined; // undefined = still locked, as before the Click-to-play gesture
    const unlocked: AudioLike = { play: (name, p, gain) => void forwarded.push({ name, p, gain }), stopAll: () => {} };
    const log = new SoundLog();
    const facade = recordingAudio(() => audio, log);
    return { log, facade, forwarded, unlock: () => (audio = unlocked) };
  };

  it('logs nothing before capture() starts it', () => {
    const { log, facade } = rig();
    facade.play('crumble_small', [1, 2, 3], 0.5);
    expect(log.entries()).toEqual([]);
  });

  it('logs name, position, gain and frame for every play, while the audio is locked', () => {
    const { log, facade, forwarded } = rig();
    log.start();
    facade.play('charge_place', [1, 2, 3], 0.8);
    facade.play('explosion_far');
    expect(log.entries()).toEqual([
      { name: 'charge_place', p: [1, 2, 3], gain: 0.8, frame: 0 },
      { name: 'explosion_far', p: undefined, gain: undefined, frame: 0 },
    ]);
    expect(forwarded).toEqual([]); // no AudioContext, nothing to play
  });

  it('still forwards to the real audio once it is unlocked, and logs the same', () => {
    const { log, facade, forwarded, unlock } = rig();
    log.start();
    unlock();
    facade.play('rocket_launch', [4, 5, 6], 1);
    expect(forwarded).toEqual([{ name: 'rocket_launch', p: [4, 5, 6], gain: 1 }]);
    expect(log.entries()).toEqual([{ name: 'rocket_launch', p: [4, 5, 6], gain: 1, frame: 0 }]);
  });

  it('the frame counts stepFrame() calls since capture()', async () => {
    const { log, facade } = rig();
    facade.play('splash_small'); // before capture: not logged
    const loop = new GameLoop({ step: () => {}, render: () => {} });
    const hook = createHook([captureHookPart({ loop, sounds: log, enter: () => {}, hud: () => {} })]);
    hook.capture();
    facade.play('a' as SfxName);
    await hook.stepFrame();
    facade.play('b' as SfxName);
    facade.play('c' as SfxName);
    await hook.stepFrame();
    await hook.stepFrame();
    facade.play('d' as SfxName);
    expect(hook.sounds().map((s) => [s.name, s.frame])).toEqual([['a', 0], ['b', 1], ['c', 1], ['d', 3]]);
  });

  it('a sound asked for during a frame\'s step carries that frame\'s number', async () => {
    const { log, facade } = rig();
    let n = 0;
    const loop = new GameLoop({ step: () => facade.play(`step${n++}` as SfxName), render: () => {} });
    const hook = createHook([captureHookPart({ loop, sounds: log, enter: () => {}, hud: () => {} })]);
    hook.capture();
    await hook.stepFrame();
    await hook.stepFrame();
    expect(hook.sounds().map((s) => [s.name, s.frame])).toEqual([['step0', 0], ['step1', 1]]);
  });

  it('a sound that arrives while stepFrame waits for the worker belongs to that frame', async () => {
    const { log, facade } = rig();
    let outstanding = false;
    const loop = new GameLoop({
      step: () => {
        outstanding = true;
      },
      render: () => {},
      busy: () => outstanding,
      settle: () =>
        new Promise<void>((r) =>
          setTimeout(() => {
            facade.play('crumble_large' as SfxName); // the carve reply
            outstanding = false;
            r();
          }, 1),
        ),
    });
    const hook = createHook([captureHookPart({ loop, sounds: log, enter: () => {}, hud: () => {} })]);
    hook.capture();
    await hook.stepFrame();
    await hook.stepFrame();
    expect(hook.sounds().map((s) => [s.name, s.frame])).toEqual([['crumble_large', 0], ['crumble_large', 1]]);
  });

  it('sounds() is a copy: changing it, or the position that was passed in, does not change the log', () => {
    const { log, facade } = rig();
    log.start();
    const p: Vec3 = [1, 2, 3];
    facade.play('wind_high', p);
    p[0] = 99;
    const out = log.entries();
    out[0].frame = 77;
    out.push({ name: 'x', frame: 1 });
    expect(log.entries()).toEqual([{ name: 'wind_high', p: [1, 2, 3], gain: undefined, frame: 0 }]);
  });

  it('survives a JSON round trip, which is how a page hands it to the runner', () => {
    const { log, facade } = rig();
    log.start();
    facade.play('charge_detonate', [1, 2, 3], 0.5);
    facade.play('rocket_launch');
    expect(JSON.parse(JSON.stringify(log.entries()))).toEqual([
      { name: 'charge_detonate', p: [1, 2, 3], gain: 0.5, frame: 0 },
      { name: 'rocket_launch', frame: 0 },
    ]);
  });

  it('stopAll goes to the real audio when there is one, and is quiet when there is not', () => {
    let stopped = 0;
    let audio: AudioLike | undefined;
    const facade = recordingAudio(() => audio, new SoundLog());
    expect(() => facade.stopAll()).not.toThrow();
    audio = { play: () => {}, stopAll: () => void stopped++ };
    facade.stopAll();
    expect(stopped).toBe(1);
  });
});

// ---- capture() ---------------------------------------------------------------------------------------------------------

describe('capture()', () => {
  const rig = () => {
    const calls: string[] = [];
    const loop = new GameLoop({ step: () => calls.push('step'), render: (dt) => calls.push(`render ${dt === STEP ? 'STEP' : dt}`) });
    const real = { capture: loop.capture.bind(loop), stepFrame: loop.stepFrame.bind(loop) };
    const spyLoop = { capture: () => { calls.push('loop.capture'); real.capture(); }, stepFrame: real.stepFrame };
    const sounds = new SoundLog();
    const hook = createHook([
      captureHookPart({
        loop: spyLoop,
        sounds,
        enter: () => void calls.push('enter'),
        hud: (v) => void calls.push(`hud ${v}`),
      }),
    ]);
    return { hook, calls, sounds };
  };

  it('switches the clock, pins and hides once, and hides the HUD unless asked to keep it', () => {
    const { hook, calls } = rig();
    hook.capture({ hud: false });
    expect(calls).toEqual(['loop.capture', 'enter', 'hud false']);
  });

  it('with no argument the HUD is hidden', () => {
    const { hook, calls } = rig();
    hook.capture();
    expect(calls.at(-1)).toBe('hud false');
  });

  it('{ hud: true } keeps the HUD', () => {
    const { hook, calls } = rig();
    hook.capture({ hud: true });
    expect(calls.at(-1)).toBe('hud true');
  });

  it('a second capture() only changes the HUD: no second pin, no restart of the frame count', async () => {
    const { hook, calls } = rig();
    hook.capture({ hud: false });
    await hook.stepFrame();
    hook.capture({ hud: true });
    expect(calls.filter((c) => c === 'enter')).toHaveLength(1);
    expect(calls.filter((c) => c === 'loop.capture')).toHaveLength(1);
    expect(calls.at(-1)).toBe('hud true');
  });

  it('stepFrame() before capture() rejects and runs nothing', async () => {
    const { hook, calls } = rig();
    await expect(hook.stepFrame()).rejects.toThrow(/capture/);
    expect(calls).toEqual([]);
  });

  it('stepFrame() after capture() is one step then one render of STEP', async () => {
    const { hook, calls } = rig();
    hook.capture();
    calls.length = 0;
    await hook.stepFrame();
    expect(calls).toEqual(['step', 'render STEP']);
  });

  it('a frame that failed does not count', async () => {
    const log = new SoundLog();
    const loop = new GameLoop({ step: () => { throw new Error('boom'); }, render: () => {} });
    const hook = createHook([captureHookPart({ loop, sounds: log, enter: () => {}, hud: () => {} })]);
    hook.capture();
    await expect(hook.stepFrame()).rejects.toThrow('boom');
    expect(log.frame).toBe(0);
  });
});
