import { MeshStandardMaterial } from 'three';
import type { DataArrayTexture, DataTexture } from 'three';
import type { VoxelTextures } from './voxel-textures';

type TextureUniforms = {
  voxAlbedo: { value: DataArrayTexture | null };
  voxNormal: { value: DataArrayTexture | null };
  voxLogos: { value: DataArrayTexture | null };
  voxSurface: { value: DataTexture | null };
};

const uniformsByMaterial = new WeakMap<MeshStandardMaterial, TextureUniforms>();

export function setVoxelTextures(material: MeshStandardMaterial, tex: VoxelTextures | null): void {
  const uniforms = uniformsByMaterial.get(material);
  if (uniforms) {
    uniforms.voxAlbedo.value = tex?.albedo ?? null;
    uniforms.voxNormal.value = tex?.normal ?? null;
    uniforms.voxLogos.value = tex?.logos ?? null;
    uniforms.voxSurface.value = tex?.surface ?? null;
  }
  if (tex) {
    (material.defines ??= {}).VOXEL_TEXTURES = 1;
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
varying vec4 vVoxLogoUv; // rectangle UV (image up), then array UV (row down)
varying float vVoxAO;
flat varying vec4 vVoxSurface; // layer, roughness, metalness, absolute colour
flat varying vec3 vVoxLogo; // layer, roughness, metalness
flat varying vec3 vVoxT;
flat varying vec3 vVoxB;
#endif
`;

/**
 * Shared PBR lighting for voxel meshes. Vertex RGB arrives as material sRGB bytes scaled by ambient
 * occlusion. A holds the material id. Frames stay local to the mesh, even when debris rotates;
 * debris samples at its standing position so the surface stays attached.
 *
 * CSM: pass the result to SceneKit.useShadows(), which composes with this onBeforeCompile.
 */
export function createVoxelMaterial(voxelSize: number, opts?: { texPos?: boolean }): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 });
  material.defines = { VOXEL_SIZE: voxelSize.toFixed(4) };
  if (opts?.texPos) material.defines.VOXEL_TEXPOS = 1;
  const uniforms: TextureUniforms = {
    voxAlbedo: { value: null },
    voxNormal: { value: null },
    voxLogos: { value: null },
    voxSurface: { value: null },
  };
  uniformsByMaterial.set(material, uniforms);
  material.customProgramCacheKey = () => 'voxel-material-v3';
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
uniform highp sampler2D voxSurface;

float voxMaxRGB( vec3 rgb ) {
  return max( rgb.r, max( rgb.g, rgb.b ) );
}

// T is image right and B is image up. Keep in sync with faceFrame and wallUv in voxel-textures.ts.
void voxFaceFrame( vec3 n, out vec3 t, out vec3 b ) {
  if ( abs( n.x ) > 0.5 ) {
    t = vec3( 0.0, 0.0, -n.x );
    b = vec3( 0.0, 1.0, 0.0 );
  } else {
    t = vec3( n.y + n.z, 0.0, 0.0 );
    b = abs( n.y ) > 0.5 ? vec3( 0.0, 0.0, -1.0 ) : vec3( 0.0, 1.0, 0.0 );
  }
}

// Keep in sync with logoUv. Clipping to the artwork rectangle is per fragment.
vec2 voxLogoUv( vec3 p, vec4 rect, vec4 facing ) {
  vec3 d = p - rect.xyz;
  return vec2( dot( d.xz, vec2( facing.y, -facing.x ) ) * rect.w, d.y * facing.z );
}
#endif`,
      )
      .replace(
        '#include <color_vertex>',
        /* glsl */ `#include <color_vertex>
#ifdef VOXEL_TEXTURES
  int voxId = 0;
  float voxVertexBrightness = 1.0;
  #ifdef USE_COLOR_ALPHA
    voxId = int( round( vColor.a * 255.0 ) );
    voxVertexBrightness = voxMaxRGB( vColor.rgb );
  #endif
#endif
#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
  vColor.rgb = pow( vColor.rgb, vec3( 2.2 ) );
#endif
#ifdef USE_COLOR_ALPHA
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
  vec4 surface = texelFetch( voxSurface, ivec2( 0, voxId ), 0 );
  vec4 projection = texelFetch( voxSurface, ivec2( 1, voxId ), 0 );
  vVoxSurface = vec4( surface.x, surface.zw, projection.z );
  vec3 t, b;
  voxFaceFrame( normal, t, b );
  vec3 wallRight = vec3( projection.x, 0.0, projection.y );
  bool useWall = abs( normal.y ) <= 0.5 && dot( wallRight, wallRight ) > 0.5;
  vVoxUv = vec2( dot( vVoxPos, useWall ? wallRight : t ), -dot( vVoxPos, b ) ) / surface.y;
  // Keep the normal map's basis in the actual voxel face plane.
  if ( useWall ) {
    vec3 projectedT = wallRight - normal * dot( normal, wallRight );
    if ( dot( projectedT, projectedT ) > 1e-6 ) t = projectedT;
  }
  vVoxT = normalize( normalMatrix * t );
  vVoxB = normalize( normalMatrix * b );

  vVoxAO = 1.0;
  vVoxLogo = vec3( -1.0, 0.0, 0.0 );
  vVoxLogoUv = vec4( 0.0 );
  if ( projection.z > 0.5 || projection.w >= 0.0 ) {
    vec4 base = texelFetch( voxSurface, ivec2( 2, voxId ), 0 );
    float meanBrightness = voxMaxRGB( base.rgb );
    if ( meanBrightness > 0.0 ) vVoxAO = pow( min( voxVertexBrightness / meanBrightness, 1.0 ), 2.2 );
    if ( projection.w >= 0.0 ) {
      vec4 facing = texelFetch( voxSurface, ivec2( 4, voxId ), 0 );
      if ( dot( normal.xz, facing.xy ) > 0.2 ) {
        vec4 rect = texelFetch( voxSurface, ivec2( 3, voxId ), 0 );
        vec4 box = texelFetch( voxSurface, ivec2( 5, voxId ), 0 );
        vVoxLogoUv.xy = voxLogoUv( vVoxPos, rect, facing );
        vVoxLogoUv.zw = box.xy + vec2( vVoxLogoUv.x, 1.0 - vVoxLogoUv.y ) * box.zw;
        vVoxLogo = vec3( projection.w, facing.w, base.w );
      }
    }
  }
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
uniform highp sampler2DArray voxLogos;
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
  vec2 voxDx = dFdx( vVoxUv ), voxDy = dFdy( vVoxUv );
  vec2 voxLogoDx = dFdx( vVoxLogoUv.zw ), voxLogoDy = dFdy( vVoxLogoUv.zw );
  vec2 voxNormalXY = vec2( 0.0 );
  float voxRoughness = vVoxSurface.y;
  float voxMetalness = vVoxSurface.z;
  float voxNoiseStrength = 1.0;
  if ( vVoxSurface.x >= 0.0 ) {
    vec3 coord = vec3( vVoxUv, vVoxSurface.x );
    vec3 albedo = textureGrad( voxAlbedo, coord, voxDx, voxDy ).rgb;
    if ( vVoxSurface.w > 0.5 ) diffuseColor.rgb = pow( albedo, vec3( 2.2 ) ) * vVoxAO;
    else diffuseColor.rgb *= albedo * ( 255.0 / 128.0 );
    vec3 normalTexel = textureGrad( voxNormal, coord, voxDx, voxDy ).rgb;
    voxNormalXY = normalTexel.rg * 2.0 - 1.0;
    // 127 and 128 both encode a flat normal.
    voxNormalXY *= step( vec2( 1.01 / 255.0 ), abs( voxNormalXY ) );
    voxRoughness *= normalTexel.b * ( 255.0 / 128.0 );
    voxNoiseStrength = 0.5;
  }
  if ( vVoxLogo.x >= 0.0 && all( greaterThanEqual( vVoxLogoUv.xy, vec2( 0.0 ) ) )
      && all( lessThanEqual( vVoxLogoUv.xy, vec2( 1.0 ) ) ) ) {
    vec4 ink = textureGrad( voxLogos, vec3( vVoxLogoUv.zw, vVoxLogo.x ), voxLogoDx, voxLogoDy );
    if ( ink.a > 0.0 ) {
      vec3 inkLinear = pow( ink.rgb / ink.a, vec3( 2.2 ) ) * vVoxAO;
      diffuseColor.rgb = mix( diffuseColor.rgb, inkLinear, ink.a );
      voxNormalXY *= 1.0 - ink.a;
      voxRoughness = mix( voxRoughness, vVoxLogo.y, ink.a );
      voxMetalness = mix( voxMetalness, vVoxLogo.z, ink.a );
      voxNoiseStrength *= 1.0 - ink.a;
    }
  }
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
  roughnessFactor = clamp( voxRoughness, 0.04, 1.0 );
  metalnessFactor = voxMetalness;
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
  float z = sqrt( max( 1.0 - dot( voxNormalXY, voxNormalXY ), 0.0 ) );
  normal = normalize( vVoxT * voxNormalXY.x + vVoxB * voxNormalXY.y + normal * z );
#endif`,
      );
  };
  return material;
}
