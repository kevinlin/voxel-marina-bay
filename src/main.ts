// Game entry: loads the world (sim worker + mirror grid, backdrop worker, ground), then wires the player, tools, debris
// physics, effects, audio, HUD and start screen into one fixed-step loop. All the wiring lives in game/hook-wiring.ts
// (the Game class and window.__marina) and game/loop.ts (the loop); this file creates the real parts and connects them.
import RAPIER from '@dimforge/rapier3d-compat';
import { AudioListener, BufferAttribute, BufferGeometry, Mesh, type Scene } from 'three';
import { createAudio, type Audio } from './audio/audio';
import { LEVELS } from './config';
import { Particles } from './fx/particles';
import { Game, createGameHook, createReadiness, landmarkBoxes, type AudioLike } from './game/hook-wiring';
import { GameLoop } from './game/loop';
import { Player } from './game/player';
import { BackdropIndex } from './game/raycast';
import { mbsTowerFootprints } from './game/tools';
import { ChunkMeshes } from './render/chunks';
import { buildGround } from './render/ground';
import { createScene } from './render/scene';
import { createVoxelMaterial, setVoxelTextures } from './render/voxel-material';
import { loadVoxelTextures } from './render/voxel-textures';
import { Debris } from './sim/debris';
import { SimClient } from './sim/client';
import { StaticColliders } from './sim/static-colliders';
import type { Footprint, GroundData, MeshBuffers, TextureStatus, Vec3 } from './types';
import { createControlsPanel } from './ui/controls';
import { createHud } from './ui/hud';
import { createStartScreen } from './ui/start-screen';
import type { BackdropMsg } from './world/backdrop';
import { pointInPolygons } from './world/ground';
import { BACKDROP_LANDMARKS, backdropFootprints } from './world/registry';

const canvas = document.getElementById('game') as HTMLCanvasElement;

/** One merged backdrop tile as a single mesh. Same 4-byte vertex repack as ChunkMeshes (3-byte attributes are slow). */
function addTile(scene: Scene, material: ConstructorParameters<typeof Mesh>[1], m: MeshBuffers): Mesh | undefined {
  const n = m.positions.length / 3;
  if (n === 0 || m.indices.length === 0) return undefined;
  const normals = new Int8Array(n * 4);
  for (let k = 0; k < n; k++) {
    const s = k * 3, d = k * 4;
    normals[d] = m.normals[s];
    normals[d + 1] = m.normals[s + 1];
    normals[d + 2] = m.normals[s + 2];
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(m.positions, 3));
  geo.setAttribute('normal', new BufferAttribute(normals, 4, false));
  geo.setAttribute('color', new BufferAttribute(m.colors, 4, true));
  geo.setIndex(new BufferAttribute(m.indices, 1));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  const mesh = new Mesh(geo, material);
  mesh.castShadow = false; // the skyline does not shadow the zone
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; // vertices are already in world metres
  mesh.matrixWorldAutoUpdate = false;
  scene.add(mesh);
  return mesh;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const params = new URLSearchParams(location.search);
const requestedMode = params.get('tex') ?? import.meta.env.VITE_TEX_MODE ?? 'on';
const textureMode = requestedMode === 'off' || requestedMode === 'flat' || requestedMode === 'probe' ? requestedMode : 'on';
const neutral = params.get('neutral') === '1';
const textureStatus: Omit<TextureStatus, 'gpuTextures'> = {
  state: textureMode === 'off' ? 'off' : 'loading', layers: 0, boundMaterials: 0, framesSinceBound: 0,
};
let gpuTextures = () => 0;

// window.__marina exists from the first line so a test can await `ready` while the world loads.
const readiness = createReadiness();
const gameHook = createGameHook(readiness, { textures: () => ({ ...textureStatus, gpuTextures: gpuTextures() }) });
window.__marina = gameHook.hook;

async function main() {
  const kit = createScene(canvas);
  const base = import.meta.env.BASE_URL;
  gpuTextures = () => kit.renderer.info.memory.textures;
  const backdropMaterial = createVoxelMaterial(1);
  const zoneMaterial = createVoxelMaterial(0.5);
  const debrisMaterial = createVoxelMaterial(0.5, { texPos: true });
  const voxelMaterials = [zoneMaterial, backdropMaterial, debrisMaterial];
  for (const material of voxelMaterials) kit.useShadows(material);

  if (textureMode !== 'off') {
    void loadVoxelTextures(base, textureMode).then((tex) => {
      try {
        kit.renderer.initTexture(tex.albedo);
        kit.renderer.initTexture(tex.normal);
        const env = neutral ? null : kit.skyEnvironment();
        for (const material of voxelMaterials) {
          if (neutral) material.defines!.VOXEL_NEUTRAL = 1;
          setVoxelTextures(material, tex);
          material.envMap = env; // voxels only: ground and water keep their own lighting
        }
      } catch (error) {
        tex.dispose();
        throw error;
      }

      // Wait for an actual voxel draw, even if the uploads finish before any worker has sent a mesh.
      const beforeRender = voxelMaterials.map((material) => material.onBeforeRender);
      for (const material of voxelMaterials) material.onBeforeRender = (_r, _s, _c, _g, mesh) => {
        const afterRender = mesh.onAfterRender;
        mesh.onAfterRender = (...args) => {
          mesh.onAfterRender = afterRender;
          afterRender.apply(mesh, args);
          voxelMaterials.forEach((m, i) => { m.onBeforeRender = beforeRender[i]; });
          textureStatus.state = 'bound';
          textureStatus.layers = tex.layers.length;
          textureStatus.boundMaterials = voxelMaterials.length;
        };
      };
    }).catch((error) => {
      for (const material of voxelMaterials) setVoxelTextures(material, null);
      textureStatus.state = 'failed';
      console.warn('[marina] voxel textures unavailable', error);
    });
  }

  // ---- data (Rapier's wasm initialises meanwhile) ----
  const [ground, footprints] = await Promise.all([
    fetch(`${base}data/ground.json`).then((r) => r.json() as Promise<GroundData>),
    fetch(`${base}data/buildings.json`).then((r) => r.json() as Promise<Footprint[]>),
    RAPIER.init(),
  ]);
  const tFetched = performance.now();

  // ---- the backdrop worker is the long pole: start it first ----
  const backdropWorker = new Worker(new URL('./world/backdrop.worker.ts', import.meta.url), { type: 'module' });
  const tiles = { loaded: 0, expected: 0 };
  let tBackdrop = 0;
  const backdropDone = new Promise<void>((resolve, reject) => {
    backdropWorker.onmessage = (e: MessageEvent<BackdropMsg>) => {
      const msg = e.data;
      if (msg.t === 'plan') tiles.expected = msg.expected;
      else if (msg.t === 'tile') {
        addTile(kit.scene, backdropMaterial, msg.mesh);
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
  createControlsPanel();
  const particles = new Particles(kit.scene);
  // The AudioContext may only start inside the "Click to play" gesture, so audio is created there.
  let audio: Audio | undefined;
  const audioFacade: AudioLike = {
    play: (name, p, gain) => audio?.play(name, p, gain),
    stopAll: () => audio?.stopAll(),
  };

  const game = new Game({
    client,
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
  });

  // The zone worker starts only now: the game's chunk listener has to be in place before the first reply.
  let tZone = 0;
  const zoneDone = client
    .init()
    .then(() => game.loadColliders())
    .then(() => {
      tZone = performance.now();
    });

  kit.attachGround(buildGround(ground));
  const tGround = performance.now();

  // ---- player, start screen ----
  const player = new Player(
    kit.camera,
    canvas,
    {
      grid: client.mirror,
      get backdrop() {
        return backdropIndex;
      },
      groundY: (x, z) => (pointInPolygons(ground.land, x, z) ? LEVELS.land : LEVELS.bayFloor),
    },
    {
      onUse: (origin, dir, tool) => game.use(tool, origin, dir),
      onSelect: (tool) => hud.setTool(tool),
      onDetonate: () => game.detonate(),
      onReset: () => void game.reset(),
      // Esc / lost pointer lock: the start screen listens for pointerlockchange itself and reopens with the reason.
    },
  );
  createStartScreen({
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
  if (q && q.length >= 6 && q.every(Number.isFinite)) {
    const d: Vec3 = [q[3] - q[0], q[4] - q[1], q[5] - q[2]];
    const len = Math.hypot(...d);
    player.state.pos = [q[0], q[1] - 1.62, q[2]];
    player.state.yaw = Math.atan2(-d[0], -d[2]);
    player.state.pitch = Math.asin(d[1] / len);
    player.state.fly = true;
  }

  // ---- the loop: fixed 1/60 s steps, one render per animation frame ----
  const loop = new GameLoop({
    step: (dt) => {
      player.update(dt);
      game.step(dt);
    },
    render: (frameDt) => {
      particles.update(frameDt);
      kit.update(frameDt);
      const alreadyBound = textureStatus.state === 'bound';
      kit.render();
      if (alreadyBound) textureStatus.framesSinceBound++;
    },
    busy: () => game.busy(),
    settle: () => game.settled(),
  });
  loop.start();
  gameHook.wire(game, loop, () => player.tool);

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
