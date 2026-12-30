#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// The capture's cameras: lines and balls.
layout(location = 0) in vec2 vUv;
layout(location = 1) flat in vec3 vColor;
layout(location = 2) flat in int vBall;
layout(location = 0) out vec4 outColor;
void main() {
  float light = 1.0, r2 = dot(vUv, vUv);
  if (vBall == 1) {
    if (r2 > 1.0) discard;
    light = 0.3 + 0.7 * max(dot(vec3(vUv.x, -vUv.y, sqrt(1.0 - r2)), normalize(vec3(0.3, 0.5, 1.0))), 0.0); // as the viewer's
  }
  outColor = vec4(vColor * light, 2.0); // where it shows, alpha stays above 1: the gaps' fill leaves it alone
}
