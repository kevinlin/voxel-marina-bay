import { MeshStandardMaterial } from 'three';
import type { DataArrayTexture } from 'three';
import { MATERIALS } from '../voxel/materials';
import type { VoxelTextures } from './voxel-textures';

type TextureUniforms = {
  voxAlbedo: { value: DataArrayTexture | null };
  voxNormal: { value: DataArrayTexture | null };
  voxLogos: { value: DataArrayTexture | null };
};

const uniformsByMaterial = new WeakMap<MeshStandardMaterial, TextureUniforms>();

export function setVoxelTextures(material: MeshStandardMaterial, tex: VoxelTextures | null): void {
  const uniforms = uniformsByMaterial.get(material);
  if (uniforms) {
    uniforms.voxAlbedo.value = tex?.albedo ?? null;
    uniforms.voxNormal.value = tex?.normal ?? null;
    uniforms.voxLogos.value = tex?.logos ?? null;
    // WebGLRenderer accepts uniform groups on built-in materials too.
    Object.assign(material, { uniformsGroups: tex?.surface ?? [] });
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
// Every triangle of a voxel quad has one axis normal and one material id.
flat varying vec4 vVoxFace;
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
  material.defines = { VOXEL_SIZE: voxelSize.toFixed(4), VOXEL_ROWS: MATERIALS.length * 3 };
  if (opts?.texPos) material.defines.VOXEL_TEXPOS = 1;
  const uniforms: TextureUniforms = {
    voxAlbedo: { value: null },
    voxNormal: { value: null },
    voxLogos: { value: null },
  };
  uniformsByMaterial.set(material, uniforms);
  material.customProgramCacheKey = () => 'voxel-material-v4';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
${patternVaryings}
#ifdef VOXEL_TEXPOS
attribute vec3 texPos;
#endif`,
      )
      .replace(
        '#include <color_vertex>',
        /* glsl */ `#include <color_vertex>
vVoxFace = vec4( normal, 0.0 );
#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
  vColor.rgb = pow( vColor.rgb, vec3( 2.2 ) );
#endif
#ifdef USE_COLOR_ALPHA
  #ifdef VOXEL_TEXTURES
    vVoxFace.w = vColor.a;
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
uniform mat3 normalMatrix;
layout(std140) uniform VoxelSurfaces { vec4 voxSurfaceRows[VOXEL_ROWS]; };
layout(std140) uniform VoxelArtwork { vec4 voxArtworkRows[VOXEL_ROWS]; };

float voxAO( float inverseBrightness, vec3 linearColor ) {
  #ifdef USE_COLOR_ALPHA
    // All corners scale the same RGB by AO, so the brightest channel stays the same across the face.
    // Its already-linearized varying is the interpolated AO times the linear substrate brightness.
    if ( inverseBrightness > 0.0 ) return min( max3( linearColor ) * inverseBrightness, 1.0 );
  #endif
  return 1.0;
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

vec2 voxProject( vec3 p, vec3 u, vec3 v ) {
  return vec2( dot( p, u ), dot( p, v ) );
}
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
vec3 voxN = vVoxFace.xyz;
vec3 q = vVoxPos / VOXEL_SIZE;
vec3 voxDx = dFdx( q );
vec3 voxDy = dFdy( q );
#ifdef VOXEL_TEXTURES
  int voxRow = int( round( vVoxFace.w * 255.0 ) ) * 3;
  vec4 surface = voxSurfaceRows[voxRow];
  vec4 projection = voxSurfaceRows[voxRow + 1];
  #ifdef USE_COLOR_ALPHA
    vec3 voxVertexColor = vColor.rgb;
  #else
    vec3 voxVertexColor = vec3( 1.0 );
  #endif
  vec2 voxNormalXY = vec2( 0.0 );
  vec3 voxT, voxB;
  vec3 wallRight = vec3( projection.x, 0.0, projection.y );
  bool useWall = abs( voxN.y ) <= 0.5 && dot( wallRight, wallRight ) > 0.5;
  float voxRoughness = surface.z;
  float voxMetalness = surface.w;
  float voxNoiseStrength = 1.0;
  // Differentiate position before branching, then project its gradients using the same linear UV frame.
  vec3 posDx = voxDx * VOXEL_SIZE, posDy = voxDy * VOXEL_SIZE;
  if ( surface.x >= 0.0 ) {
    voxFaceFrame( voxN, voxT, voxB );
    vec3 u = useWall ? wallRight : voxT;
    vec3 v = -voxB;
    vec3 coord = vec3( voxProject( vVoxPos, u, v ) / surface.y, surface.x );
    vec2 dx = voxProject( posDx, u, v ) / surface.y;
    vec2 dy = voxProject( posDy, u, v ) / surface.y;
    vec3 albedo = textureGrad( voxAlbedo, coord, dx, dy ).rgb;
    if ( projection.z > 0.5 ) {
      diffuseColor.rgb = pow( albedo, vec3( 2.2 ) ) * voxAO( voxSurfaceRows[voxRow + 2].x, voxVertexColor );
    } else {
      diffuseColor.rgb *= albedo * ( 255.0 / 128.0 );
    }
    vec3 normalTexel = textureGrad( voxNormal, coord, dx, dy ).rgb;
    voxNormalXY = normalTexel.rg * 2.0 - 1.0;
    // 127 and 128 both encode a flat normal.
    voxNormalXY *= step( vec2( 1.01 / 255.0 ), abs( voxNormalXY ) );
    voxRoughness *= normalTexel.b * ( 255.0 / 128.0 );
    voxNoiseStrength = 0.5;
  }
  if ( projection.w >= 0.0 ) {
    vec4 facing = voxArtworkRows[voxRow + 1];
    if ( dot( voxN.xz, facing.xy ) > 0.2 ) {
      vec4 rect = voxArtworkRows[voxRow];
      // Keep in sync with logoUv. Rectangle uv is image-up and clips before array sampling.
      vec3 u = vec3( facing.y, 0.0, -facing.x ) * rect.w;
      vec3 v = vec3( 0.0, facing.z, 0.0 );
      vec2 uv = voxProject( vVoxPos - rect.xyz, u, v );
      if ( all( greaterThanEqual( uv, vec2( 0.0 ) ) ) && all( lessThanEqual( uv, vec2( 1.0 ) ) ) ) {
        vec4 box = voxArtworkRows[voxRow + 2];
        vec3 coord = vec3( box.xy + vec2( uv.x, 1.0 - uv.y ) * box.zw, projection.w );
        vec2 dx = voxProject( posDx, u, -v ) * box.zw;
        vec2 dy = voxProject( posDy, u, -v ) * box.zw;
        vec4 ink = textureGrad( voxLogos, coord, dx, dy );
        if ( ink.a > 0.0 ) {
          vec4 base = voxSurfaceRows[voxRow + 2];
          vec3 inkLinear = pow( ink.rgb / ink.a, vec3( 2.2 ) ) * voxAO( base.x, voxVertexColor );
          diffuseColor.rgb = mix( diffuseColor.rgb, inkLinear, ink.a );
          voxNormalXY *= 1.0 - ink.a;
          voxRoughness = mix( voxRoughness, facing.w, ink.a );
          voxMetalness = mix( voxMetalness, base.w, ink.a );
          voxNoiseStrength *= 1.0 - ink.a;
        }
      }
    }
  }
#else
  const float voxNoiseStrength = 1.0;
#endif
{
  float cellsPerPixel = max( length( abs( voxDx ) + abs( voxDy ) ), 1e-4 );
  // the voxel behind this face: step a quarter voxel against the outward normal before flooring
  float h = voxHash( floor( q - voxN * 0.25 ) );
  float noiseFade = 1.0 - smoothstep( 0.35, 1.0, cellsPerPixel );
  diffuseColor.rgb *= 1.0 + ( h - 0.5 ) * 0.12 * noiseFade * voxNoiseStrength;
  // distance to the nearest voxel edge, measured only along the two axes that lie in this face
  vec3 f = fract( q );
  vec3 e = min( f, 1.0 - f );
  e = mix( e, vec3( 1.0 ), abs( voxN ) );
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
        /* glsl */ `// The sky contributes specular radiance only. The hemisphere light supplies diffuse fill.
#ifdef USE_LIGHTMAP
  irradiance += texture2D( lightMap, vLightMapUv ).rgb * lightMapIntensity;
#endif
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
  radiance += getIBLRadiance( geometryViewDir, geometryNormal, material.roughness );
#endif`,
      )
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `// With zero IBL irradiance, only the single-scatter term contributes to sky reflections.
#undef RE_IndirectSpecular
#include <lights_fragment_end>
#ifdef USE_ENVMAP
  vec3 dielectric = material.specularColor * material.dfg.x + material.specularF90 * material.dfg.y;
  vec3 metallic = material.diffuseColor * material.dfg.x + material.specularF90 * material.dfg.y;
  reflectedLight.indirectSpecular += radiance * mix( dielectric, metallic, material.metalness );
#endif`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
#ifdef VOXEL_TEXTURES
  if ( any( notEqual( voxNormalXY, vec2( 0.0 ) ) ) ) {
    if ( useWall ) {
      vec3 projectedT = wallRight - voxN * dot( voxN, wallRight );
      if ( dot( projectedT, projectedT ) > 1e-6 ) voxT = projectedT;
    }
    float z = sqrt( max( 1.0 - dot( voxNormalXY, voxNormalXY ), 0.0 ) );
    normal = normalize( normalize( normalMatrix * voxT ) * voxNormalXY.x
                      + normalize( normalMatrix * voxB ) * voxNormalXY.y + normal * z );
  }
#endif`,
      );
  };
  return material;
}
