#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
#include "environment.glsl"
// glTF models. With DEFORM defined, those with skins or morph targets.
layout(push_constant) uniform Draw { int matrixAt, morphAt, targets, weightsAt, vertices, topology, skinned, material, lightsAt, lights; } D;
#define uMatrixAt D.matrixAt
#define uMorphAt D.morphAt
#define uTargets D.targets
#define uWeightsAt D.weightsAt
#define uVertices D.vertices
#define uTopology D.topology
#define uSkinned (D.skinned != 0)
#define uLightsAt D.lightsAt
#define uLights D.lights
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec4 aNormal;           // 0 where the file has none
layout(location = 2) in vec4 aTangent;          // in w which way the bitangent goes, or 0 where the file has none
layout(location = 3) in vec4 aUv;               // both sets
layout(location = 4) in vec4 aColor;
layout(location = 0) out vec3 vWorld;
layout(location = 1) out vec3 vNormal;
layout(location = 2) out vec3 vBary;
layout(location = 3) out vec4 vTangent;
layout(location = 4) out vec4 vUv;
layout(location = 5) out vec4 vColor;
layout(location = 6) out float vDepth;
layout(location = 7) flat out float vOwn; // the triangle's, for its dithering
#ifdef DEFORM
layout(location = 5) in uvec4 aJoints;
layout(location = 6) in vec4 aWeights;
layout(location = 7) in uint aVertex;
layout(std430, set = 0, binding = 3) readonly buffer Morphs { vec4 morphs[]; }; // what each target adds to each vertex: its position, normal and tangent
vec3 morph(int texel) { return morphs[texel].xyz; }
#endif

void main() {
  vec3 p = aPosition, n = aNormal.xyz, t = aTangent.xyz;
  vec4 r0 = pose(uMatrixAt), r1 = pose(uMatrixAt + 1), r2 = pose(uMatrixAt + 2);
#ifdef DEFORM
  for (int k = 0; k < uTargets; k++) {
    float w = pose(uWeightsAt + (k >> 2))[k & 3];
    int from = uMorphAt + (k * uVertices + int(aVertex)) * 3;
    if (w != 0.0) { p += w * morph(from); n += w * morph(from + 1); t += w * morph(from + 2); }
  }
  if (uSkinned) {
    r0 = r1 = r2 = vec4(0.0);
    for (int k = 0; k < 4; k++) {
      int at = uMatrixAt + 3 * int(aJoints[k]);
      if (aWeights[k] > 0.0) { r0 += aWeights[k] * pose(at); r1 += aWeights[k] * pose(at + 1); r2 += aWeights[k] * pose(at + 2); }
    }
  }
#endif
  vec4 at = vec4(p, 1.0);
  vWorld = vec3(dot(r0, at), dot(r1, at), dot(r2, at));
  // Normals go by the inverse's transpose, which the rows' cross products are but for the determinant.
  vec3 c0 = cross(r1.xyz, r2.xyz), c1 = cross(r2.xyz, r0.xyz), c2 = cross(r0.xyz, r1.xyz);
  float side = dot(r0.xyz, c0) < 0.0 ? -1.0 : 1.0;
  vec3 normal = side * vec3(dot(c0, n), dot(c1, n), dot(c2, n)), tangent = vec3(dot(r0.xyz, t), dot(r1.xyz, t), dot(r2.xyz, t));
  vNormal = dot(normal, normal) > 0.0 ? normalize(normal) : vec3(0.0);
  vTangent = dot(tangent, tangent) > 0.0 ? vec4(normalize(tangent), aTangent.w * side) : vec4(0.0);
  vUv = aUv;
  vColor = aColor;
  vOwn = float(gl_VertexIndex / 3 & 4095);
  int corner = gl_VertexIndex % 3;
  vBary = vec3(corner == 0, corner == 1, corner == 2);
  vec3 c = uR * vWorld + uT;
  vDepth = c.z;
  vec2 pixel = uLens.xy * c.xy + uLens.zw * c.z; // as the meshes'
  gl_Position = vec4(pixel.x / uSize.x * 2.0 - c.z, c.z - pixel.y / uSize.y * 2.0, c.z - uNear, c.z);
  gl_PointSize = 1.0;
}
