import { MeshStandardMaterial, Vector4 } from 'three';
import type { DataArrayTexture } from 'three';
import { MATERIALS, type MaterialDef } from '../voxel/materials';
import type { VoxelTextures } from './voxel-textures';

type Surface = MaterialDef & { tile?: number; roughness?: number; metalness?: number };
const uniformsByMaterial = new WeakMap<MeshStandardMaterial, {
  voxAlbedo: { value: DataArrayTexture | null };
  voxNormal: { value: DataArrayTexture | null };
  voxSurface: { value: Vector4[] };
}>();

export function setVoxelTextures(material: MeshStandardMaterial, tex: VoxelTextures | null): void {
  const uniforms = uniformsByMaterial.get(material);
  if (uniforms) {
    uniforms.voxAlbedo.value = tex?.albedo ?? null;
    uniforms.voxNormal.value = tex?.normal ?? null;
    uniforms.voxSurface.value.forEach((surface, id) => {
      surface.w = tex?.neutralLayers?.[id] ? 0 : 1;
    });
  }
  if (tex) {
    (material.defines ??= {}).VOXEL_TEXTURES = MATERIALS.length;
  } else {
    if (material.defines) delete material.defines.VOXEL_TEXTURES;
    material.roughness = 0.88;
    material.metalness = 0;
    material.envMap = null;
  }
  material.needsUpdate = true;
}

const patternVaryings = /* glsl */ `
varying vec3 vVoxPos;
varying vec3 vVoxN;
#ifdef VOXEL_TEXTURES
varying vec2 vVoxUv;
flat varying float vVoxLayer;
flat varying vec3 vVoxSurface; // roughness, metalness, detail strength flag
flat varying vec3 vVoxT;
flat varying vec3 vVoxB;
#endif
`;

/**
 * Shared PBR lighting for voxel meshes, using the mesher's vertex colours (material colour x ambient occlusion)
 * and optional texture arrays. Two shader effects keep faces from reading as flat blocks:
 *  - per-voxel brightness noise, +-6 %, hashed from the voxel cell the fragment is in;
 *  - faint darkening along voxel edges on each face.
 * Both fade out as voxels shrink below a pixel (fwidth), so distant skyline does not sparkle or moire.
 *
 * Vertex RGB arrives as sRGB bytes. A holds the material id. The face axes are local to the mesh,
 * even when debris is moving and uses its original position to sample the pattern.
 *
 * CSM: pass the result to SceneKit.useShadows(), which composes with this onBeforeCompile.
 */
export function createVoxelMaterial(voxelSize: number, opts?: { texPos?: boolean }): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 });
  material.defines = { VOXEL_SIZE: voxelSize.toFixed(4) };
  if (opts?.texPos) material.defines.VOXEL_TEXPOS = 1;
  const uniforms = {
    voxAlbedo: { value: null },
    voxNormal: { value: null },
    voxSurface: {
      value: MATERIALS.map(({ tile, roughness, metalness }: Surface) =>
        new Vector4(tile ?? 4, roughness ?? 0.88, metalness ?? 0, 0)),
    },
  };
  uniformsByMaterial.set(material, uniforms);
  material.customProgramCacheKey = () => 'voxel-material-v2';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
${patternVaryings}
#ifdef VOXEL_TEXPOS
attribute vec3 texPos;
#endif
#ifdef VOXEL_TEXTURES
uniform vec4 voxSurface[ VOXEL_TEXTURES ];

// T is image right and B is image up. Keep in sync with faceFrame in voxel-textures.ts.
void voxFaceFrame( vec3 n, out vec3 t, out vec3 b ) {
  if ( abs( n.x ) > 0.5 ) {
    t = vec3( 0.0, 0.0, -n.x );
    b = vec3( 0.0, 1.0, 0.0 );
  } else {
    t = vec3( n.y + n.z, 0.0, 0.0 );
    b = abs( n.y ) > 0.5 ? vec3( 0.0, 0.0, -1.0 ) : vec3( 0.0, 1.0, 0.0 );
  }
}
#endif`,
      )
      .replace(
        '#include <color_vertex>',
        /* glsl */ `#include <color_vertex>
#ifdef USE_COLOR
  vColor.rgb = pow( vColor.rgb, vec3( 2.2 ) );
#endif
#ifdef USE_COLOR_ALPHA
  #ifdef VOXEL_TEXTURES
    vVoxLayer = round( vColor.a * 255.0 );
  #endif
  vColor.a = 1.0;
#endif`,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
#ifdef VOXEL_TEXPOS
  vVoxPos = texPos;
#else
  vVoxPos = position;
#endif
vVoxN = normal;
#ifdef VOXEL_TEXTURES
  vec3 t, b;
  voxFaceFrame( normal, t, b );
  vec4 surface = voxSurface[ int( vVoxLayer ) ];
  vVoxUv = vec2( dot( vVoxPos, t ), -dot( vVoxPos, b ) ) / surface.x;
  vVoxSurface = surface.yzw;
  vVoxT = normalize( normalMatrix * t );
  vVoxB = normalize( normalMatrix * b );
#endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
${patternVaryings}
#ifdef VOXEL_TEXTURES
uniform highp sampler2DArray voxAlbedo;
uniform highp sampler2DArray voxNormal;
#endif
float voxHash( vec3 p3 ) {
  p3 = fract( p3 * 0.1031 );
  p3 += dot( p3, p3.zyx + 31.32 );
  return fract( ( p3.x + p3.y ) * p3.z );
}`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
#ifdef VOXEL_TEXTURES
  vec3 voxCoord = vec3( vVoxUv, vVoxLayer );
  diffuseColor.rgb *= texture( voxAlbedo, voxCoord ).rgb * ( 255.0 / 128.0 );
  vec3 voxNormalTexel = texture( voxNormal, voxCoord ).rgb;
  float voxNoiseStrength = 1.0 - 0.5 * vVoxSurface.z;
#else
  const float voxNoiseStrength = 1.0;
#endif
{
  vec3 n = normalize( vVoxN );
  vec3 q = vVoxPos / VOXEL_SIZE;
  float cellsPerPixel = max( length( fwidth( q ) ), 1e-4 );
  // the voxel behind this face: step a quarter voxel against the outward normal before flooring
  float h = voxHash( floor( q - n * 0.25 ) );
  float noiseFade = 1.0 - smoothstep( 0.35, 1.0, cellsPerPixel );
  diffuseColor.rgb *= 1.0 + ( h - 0.5 ) * 0.12 * noiseFade * voxNoiseStrength;
  // distance to the nearest voxel edge, measured only along the two axes that lie in this face
  vec3 f = fract( q );
  vec3 e = min( f, 1.0 - f );
  e = mix( e, vec3( 1.0 ), abs( n ) );
  float edge = smoothstep( 0.0, 0.12, min( e.x, min( e.y, e.z ) ) );
  float edgeFade = 1.0 - smoothstep( 0.12, 0.45, cellsPerPixel );
  diffuseColor.rgb *= mix( 1.0, mix( 0.86, 1.0, edge ), edgeFade * voxNoiseStrength );
}`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        /* glsl */ `#include <metalnessmap_fragment>
#if defined( VOXEL_TEXTURES ) && !defined( VOXEL_NEUTRAL )
  roughnessFactor = clamp( vVoxSurface.x * voxNormalTexel.b * ( 255.0 / 128.0 ), 0.04, 1.0 );
  metalnessFactor = vVoxSurface.y;
#endif`,
      )
      .replace(
        '#include <lights_fragment_maps>',
        /* glsl */ `#include <lights_fragment_maps>
// The sky environment is for reflections only: the hemisphere light already gives the diffuse fill, and the Sky
// shader's raw HDR radiance as diffuse light washes every surface out.
iblIrradiance = vec3( 0.0 );`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
#ifdef VOXEL_TEXTURES
  vec2 xy = voxNormalTexel.rg * 2.0 - 1.0;
  // Both encodings of the midpoint (127 and 128) represent zero on a neutral layer.
  if ( vVoxSurface.z == 0.0 ) xy = sign( xy ) * max( abs( xy ) - vec2( 1.0 / 255.0 ), vec2( 0.0 ) );
  float z = sqrt( max( 1.0 - dot( xy, xy ), 0.0 ) );
  normal = normalize( vVoxT * xy.x + vVoxB * xy.y + normal * z );
#endif`,
      );
  };
  return material;
}
