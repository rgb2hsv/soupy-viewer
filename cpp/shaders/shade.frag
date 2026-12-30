#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
layout(set = 0, binding = 1) uniform texture2D uMean;
layout(set = 0, binding = 2) uniform texture2D uAway;
layout(set = 0, binding = 3) uniform texture2D uParts;
// Matcap and Normals of what common.glsl's layers drew, over the capture's cameras.
layout(location = 0) out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 sum = texelFetch(uMean, p, 0), away = texelFetch(uAway, p, 0);
  if (sum.a <= 0.0 || away.a <= 0.0) discard;
  vec3 n = meanNormal(sum), t = away.xyz / away.a;
  float angle = length(t);
  if (angle > 1e-6) n = normalize(cos(angle) * n + sin(angle) / angle * t);
  vec2 parts = uCells || uOutline ? texelFetch(uParts, p, 0).xy : vec2(sum.a, 0.0);
  outColor = vec4((uMode == 1 ? matcap(uR * n) : 0.5 + 0.5 * n) * parts.x + uWireColor * parts.y, sum.a);
}
