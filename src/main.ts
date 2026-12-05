// Game entry: loads the world (sim worker + mirror grid, backdrop worker, ground), then wires the player, tools, debris
// physics, effects, audio, HUD and start screen into one fixed-step loop. All the wiring lives in game/hook-wiring.ts
// (the Game class and window.__marina) and game/loop.ts (the loop); this file creates the real parts and connects them.
import RAPIER from '@dimforge/rapier3d-compat';
import { AudioListener, BufferAttribute, BufferGeometry, Group, Mesh, WebGLRenderTarget } from 'three';
import { createAudio, type Audio } from './audio/audio';
import { LEVELS } from './config';
import { Particles } from './fx/particles';
import { Activator } from './game/activation';
import {
  Game, SoundLog, captureHookPart, createGameHook, createReadiness, landmarkBoxes, playerHookPart, recordingAudio,
} from './game/hook-wiring';
import { GameLoop } from './game/loop';
import { Player, aimAt, cameraPose } from './game/player';
import { BackdropIndex } from './game/raycast';
import { mbsTowerFootprints } from './game/tools';
import { BackdropTiles } from './render/backdrop-tiles';
import { ChunkMeshes } from './render/chunks';
import { buildGround } from './render/ground';
import { loadGroundTextures } from './render/streets';
import { createScene } from './render/scene';
import { createVoxelMaterial, setVoxelTextures } from './render/voxel-material';
import { loadVoxelTextures } from './render/voxel-textures';
import { Debris } from './sim/debris';
import { SimClient } from './sim/client';
import { StaticColliders } from './sim/static-colliders';
import type { Footprint, GroundData, StreetsData, TextureStatus } from './types';
import { createControlsPanel } from './ui/controls';
import { createHud } from './ui/hud';
import { createStartScreen } from './ui/start-screen';
import type { BackdropMsg } from './world/backdrop';
import { pointInPolygons } from './world/ground';
import { BACKDROP_LANDMARKS, backdropFootprints } from './world/registry';

const canvas = document.getElementById('game') as HTMLCanvasElement;

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const params = new URLSearchParams(location.search);
const requestedMode = params.get('tex') ?? import.meta.env.VITE_TEX_MODE ?? 'on';
const textureMode = requestedMode === 'off' || requestedMode === 'flat' || requestedMode === 'probe' ? requestedMode : 'on';
const neutral = params.get('neutral') === '1';
const textureStatus: Omit<TextureStatus, 'gpuTextures'> = {
  state: textureMode === 'off' ? 'off' : 'loading', layers: 0, boundMaterials: 0, framesSinceBound: 0,
  ground: textureMode === 'off' ? 'missing' : 'loading',
};
let gpuTextures = () => 0;

// window.__marina exists from the first line so a test can await `ready` while the world loads.
const readiness = createReadiness();
const gameHook = createGameHook(readiness, { textures: () => ({ ...textureStatus, gpuTextures: gpuTextures() }) });
window.__marina = gameHook.hook;

async function main() {
  const kit = createScene(canvas);
  if (import.meta.env.DEV) (window as unknown as { __marinaScene?: typeof kit }).__marinaScene = kit; // dev console: AO targets, look knobs
  const base = import.meta.env.BASE_URL;
  gpuTextures = () => kit.renderer.info.memory.textures;
  const backdropMaterial = createVoxelMaterial(1);
  const zoneMaterial = createVoxelMaterial(0.5);
  const debrisMaterial = createVoxelMaterial(0.5, { texPos: true });
  const voxelMaterials = [zoneMaterial, backdropMaterial, debrisMaterial];
  for (const material of voxelMaterials) kit.useShadows(material);

  if (textureMode !== 'off') {
    const fallback = (error: unknown) => {
      for (const material of voxelMaterials) setVoxelTextures(material, null);
      textureStatus.state = 'failed';
      console.warn('[marina] voxel textures unavailable', error);
    };
    void loadVoxelTextures(base, textureMode).then((tex) => {
      const gl = kit.renderer.getContext();
      try {
        // WebGL reports allocation errors through getError, even when initTexture returns normally.
        while (gl.getError() !== gl.NO_ERROR && !gl.isContextLost()) { /* discard errors from earlier draws */ }
        for (const texture of [tex.albedo, tex.normal, tex.logos]) {
          kit.renderer.initTexture(texture);
          const error = gl.getError();
          if (error !== gl.NO_ERROR || gl.isContextLost()) {
            throw new Error(`Voxel texture upload failed (WebGL 0x${error.toString(16)})`);
          }
        }
        const env = neutral ? null : kit.skyEnvironment();
        for (const material of voxelMaterials) {
          if (neutral) material.defines!.VOXEL_NEUTRAL = 1;
          setVoxelTextures(material, tex);
          material.envMap = env; // voxels only: ground and water keep their own lighting
        }
        // Link the textured programs now: a material first drawn later (the zone, on a first hit) stalls that frame.
        // The program key includes the chunk attribute layout and the composer's linear, untonemapped target.
        const sample = new BufferGeometry()
          .setAttribute('position', new BufferAttribute(new Float32Array(3), 3))
          .setAttribute('normal', new BufferAttribute(new Int8Array(4), 4))
          .setAttribute('color', new BufferAttribute(new Uint8Array(4), 4, true));
        const warm = new Group().add(...voxelMaterials.map((material) => new Mesh(sample, material)));
        const target = new WebGLRenderTarget(1, 1), previous = kit.renderer.getRenderTarget();
        kit.renderer.setRenderTarget(target);
        void kit.renderer.compileAsync(warm, kit.camera, kit.scene).then(() => sample.dispose());
        kit.renderer.setRenderTarget(previous);
        target.dispose();
      } catch (error) {
        tex.dispose();
        throw error;
      }

      // Wait for an actual voxel draw, even if the uploads finish before any worker has sent a mesh.
      const beforeRender = voxelMaterials.map((material) => material.onBeforeRender);
      for (const material of voxelMaterials) material.onBeforeRender = (_r, _s, _c, _g, mesh) => {
        // Three allocates the surface uniform buffers on their first draw.
        while (gl.getError() !== gl.NO_ERROR && !gl.isContextLost()) { /* discard errors from earlier draws */ }
        const afterRender = mesh.onAfterRender;
        mesh.onAfterRender = (...args) => {
          mesh.onAfterRender = afterRender;
          voxelMaterials.forEach((m, i) => { m.onBeforeRender = beforeRender[i]; });
          const error = gl.getError();
          afterRender.apply(mesh, args);
          if (error !== gl.NO_ERROR || gl.isContextLost()) {
            fallback(new Error(`Voxel texture draw failed (WebGL 0x${error.toString(16)})`));
            tex.dispose();
            return;
          }
          textureStatus.state = 'bound';
          textureStatus.layers = tex.layers.length;
          textureStatus.boundMaterials = voxelMaterials.length;
        };
      };
    }).catch(fallback);
  }

  // ---- data (Rapier's wasm initialises meanwhile) ----
  const ok = (r: Response) => { if (!r.ok) throw new Error(`${r.url}: HTTP ${r.status}`); return r; };
  // the street layer is optional: without it the ground falls back to flat land
  const streetsLoad = Promise.all([
    fetch(`${base}data/streets.json`).then(ok).then((r) => r.json() as Promise<StreetsData>),
    fetch(`${base}data/streets.bin`).then(ok).then((r) => r.arrayBuffer()),
  ]).then(([data, buf]) => ({ data, bin: new Float32Array(buf) }), (error: unknown) => {
    console.warn('[marina] street data unavailable, flat ground', error);
    return undefined;
  });
  const [ground, footprints, streets] = await Promise.all([
    fetch(`${base}data/ground.json`).then((r) => r.json() as Promise<GroundData>),
    fetch(`${base}data/buildings.json`).then((r) => r.json() as Promise<Footprint[]>),
    streetsLoad,
    RAPIER.init(),
  ]);
  const tFetched = performance.now();

  // ---- the backdrop worker is the long pole: start it first ----
  const backdropWorker = new Worker(new URL('./world/backdrop.worker.ts', import.meta.url), { type: 'module' });
  const backdropTiles = new BackdropTiles(kit.scene, backdropMaterial);
  const tiles = { loaded: 0, expected: 0 };
  let tBackdrop = 0;
  const backdropDone = new Promise<void>((resolve, reject) => {
    backdropWorker.onmessage = (e: MessageEvent<BackdropMsg>) => {
      const msg = e.data;
      if (msg.t === 'plan') tiles.expected = msg.expected;
      else if (msg.t === 'tile') {
        backdropTiles.add(msg.tile, msg.mesh, msg.items);
        tiles.loaded++;
      } else {
        tBackdrop = performance.now();
        resolve();
      }
    };
    backdropWorker.onerror = (e) => reject(new Error(`backdrop worker failed: ${e.message}`));
  });
  backdropWorker.postMessage({ t: 'start', footprints });

  // ---- sim client, meshes, physics ----
  const simWorker = new Worker(new URL('./sim/sim.worker.ts', import.meta.url), { type: 'module' });
  const client = new SimClient(simWorker, { footprints });
  const meshes = new ChunkMeshes(kit.scene, zoneMaterial);

  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const statics = new StaticColliders(RAPIER, world, ground);
  const towers = mbsTowerFootprints(footprints);
  const debris = new Debris(RAPIER, world, kit.scene, debrisMaterial, towers);

  // ---- backdrop collision: OSM buildings at once, hand-built landmarks once their voxels are reduced to boxes ----
  let backdropIndex = new BackdropIndex(backdropFootprints(footprints));
  const boxesDone = landmarkBoxes(BACKDROP_LANDMARKS).then((boxes) => {
    backdropIndex = new BackdropIndex(backdropFootprints(footprints), { boxes });
  });

  // ---- presentation ----
  const hud = createHud();
  const controls = createControlsPanel();
  const particles = new Particles(kit.scene);
  // The AudioContext may only start inside the "Click to play" gesture, so audio is created there. The facade also
  // logs every sound asked for after capture() (hook `sounds()`), whether or not audio exists yet.
  let audio: Audio | undefined;
  const soundLog = new SoundLog();
  const audioFacade = recordingAudio(() => audio, soundLog);

  const game = new Game({
    client,
    activator: new Activator({ client, tiles: backdropTiles, index: () => backdropIndex, footprints }),
    meshes,
    statics,
    debris,
    particles,
    audio: audioFacade,
    hud,
    listener: () => [kit.camera.position.x, kit.camera.position.y, kit.camera.position.z],
    tools: {
      get backdrop() {
        return backdropIndex;
      },
      towers,
      scene: kit.scene,
    },
    backdropTiles: () => ({ ...tiles }),
    ao: () => kit.quality.ao,
  });

  // The zone worker starts only now: the game's chunk listener has to be in place before the first reply.
  let tZone = 0;
  const zoneDone = client
    .init()
    .then(() => game.loadColliders())
    .then(() => {
      tZone = performance.now();
    });

  const groundLayer = buildGround(ground, streets);
  kit.attachGround(groundLayer);
  const tGround = performance.now();
  if (textureMode !== 'off') {
    // street textures stream in after ready; flat colours until then
    void loadGroundTextures(base).then((tex) => {
      groundLayer.setGroundTextures(tex);
      textureStatus.ground = groundLayer.groundTextureState;
    });
  }

  // ---- player, start screen ----
  const player = new Player(
    kit.camera,
    canvas,
    {
      grid: client.mirror,
      get backdrop() {
        return backdropIndex;
      },
      groundY: (x, z) => (pointInPolygons(ground.land, x, z) ? LEVELS.land : LEVELS.water),
    },
    {
      onUse: (origin, dir, tool) => game.use(tool, origin, dir),
      onSelect: (tool) => hud.setTool(tool),
      onDetonate: () => game.detonate(),
      onReset: () => void game.reset(),
      // Esc / lost pointer lock: the start screen listens for pointerlockchange itself and reopens with the reason.
    },
  );
  const startScreen = createStartScreen({
    canvas,
    onPlay: () => {
      if (!audio) {
        const listener = new AudioListener();
        kit.camera.add(listener);
        audio = createAudio(listener);
      }
      void audio.unlock(); // inside the gesture, before pointer lock is requested
      audio.ambience(true);
    },
  });

  // ?cam=x,y,z,tx,ty,tz puts the (flying) player at an eye position looking at a target: for screenshots.
  const q = params.get('cam')?.split(',').map(Number);
  if (q && q.length >= 6 && q.every(Number.isFinite)) aimAt(player.state, [q[0], q[1], q[2]], [q[3], q[4], q[5]]);

  // ---- the loop: fixed 1/60 s steps, one render per animation frame ----
  const loop = new GameLoop({
    step: (dt) => {
      player.update(dt);
      game.step(dt);
    },
    render: (frameDt) => {
      particles.update(frameDt);
      // the quality scaler waits for the world and the textures: load hitches are not rendering load
      kit.update(frameDt, readiness.readyAt > 0 && textureStatus.state !== 'loading');
      const alreadyBound = textureStatus.state === 'bound';
      kit.render();
      if (alreadyBound) textureStatus.framesSinceBound++;
    },
    busy: () => game.busy(),
    settle: () => game.settled(),
  });
  loop.start();
  gameHook.wire(game, loop, () => player.tool, [
    playerHookPart(player, () => cameraPose(kit.camera)),
    captureHookPart({
      loop,
      sounds: soundLog,
      enter: () => {
        kit.quality.pin(1); // AO on, render scale 1, no more adaptation for the life of the page
        startScreen.dialog.close(); // nothing in capture asks for pointer lock, so it stays closed
        controls.element.hidden = true;
      },
      hud: (visible) => {
        hud.element.hidden = !visible;
      },
    }),
  ]);

  // ---- ready: zone meshes + colliders, every backdrop tile and the landmark boxes are in, input is attached ----
  await Promise.all([zoneDone, backdropDone, boxesDone]);
  await nextFrame();
  await nextFrame();
  readiness.resolve();
  const ms = (n: number) => `${(n / 1000).toFixed(2)} s`;
  console.info(
    `[marina] ready in ${ms(readiness.readyAt)} (zone+colliders ${ms(tZone)}, backdrop ${ms(tBackdrop)}, ground ${ms(tGround)}, ` +
      `data ${ms(tFetched)}); ${client.mirror.count().toLocaleString()} zone voxels in ${client.mirror.chunkKeys().length} chunks, ` +
      `${meshes.drawCalls()} zone draw calls, ${tiles.loaded}/${tiles.expected} backdrop tiles`,
  );
}

main().catch((e) => {
  console.error('[marina] failed to load the world', e);
});
