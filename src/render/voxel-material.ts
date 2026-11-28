import { MeshStandardMaterial } from 'three';

/**
 * The one material every voxel chunk mesh shares (zone and backdrop). Standard PBR lighting on the mesher's vertex
 * colours (material colour x ambient occlusion), plus two shader effects so faces do not read as flat blocks:
 *  - per-voxel brightness noise, +-6 %, hashed from the voxel cell the fragment is in;
 *  - faint darkening along voxel edges on each face.
 * Both fade out as voxels shrink below a pixel (fwidth), so distant skyline does not sparkle or moire.
 *
 * Vertex colours arrive as sRGB bytes; they are converted to linear in the vertex shader. Meshes live in world metres
 * (identity transform), the mesher's Int8 normal attribute is the exact axis-aligned face normal.
 *
 * CSM: pass the result to SceneKit.useShadows(), which composes with this onBeforeCompile.
 */
export function createVoxelMaterial(voxelSize: number): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 });
  material.defines = { VOXEL_SIZE: voxelSize.toFixed(4) };
  material.customProgramCacheKey = () => 'voxel-material-v1';
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vVoxPos;\nvarying vec3 vVoxN;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvVoxPos = (modelMatrix * vec4( transformed, 1.0 )).xyz;\nvVoxN = normal;',
      )
      .replace(
        '#include <color_vertex>',
        '#include <color_vertex>\n#ifdef USE_COLOR\n vColor.rgb = pow( vColor.rgb, vec3( 2.2 ) );\n#endif',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
varying vec3 vVoxPos;
varying vec3 vVoxN;
float voxHash( vec3 p3 ) {
  p3 = fract( p3 * 0.1031 );
  p3 += dot( p3, p3.zyx + 31.32 );
  return fract( ( p3.x + p3.y ) * p3.z );
}`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
{
  vec3 n = normalize( vVoxN );
  vec3 q = vVoxPos / VOXEL_SIZE;
  float cellsPerPixel = max( length( fwidth( q ) ), 1e-4 );
  // the voxel behind this face: step a quarter voxel against the outward normal before flooring
  float h = voxHash( floor( q - n * 0.25 ) );
  float noiseFade = 1.0 - smoothstep( 0.35, 1.0, cellsPerPixel );
  diffuseColor.rgb *= 1.0 + ( h - 0.5 ) * 0.12 * noiseFade;
  // distance to the nearest voxel edge, measured only along the two axes that lie in this face
  vec3 f = fract( q );
  vec3 e = min( f, 1.0 - f );
  e = mix( e, vec3( 1.0 ), abs( n ) );
  float edge = smoothstep( 0.0, 0.12, min( e.x, min( e.y, e.z ) ) );
  float edgeFade = 1.0 - smoothstep( 0.12, 0.45, cellsPerPixel );
  diffuseColor.rgb *= mix( 1.0, mix( 0.86, 1.0, edge ), edgeFade );
}`,
      );
  };
  return material;
}
