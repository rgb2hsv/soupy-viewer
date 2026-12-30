#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// The capture's cameras: lines and balls.
// The capture's cameras: an instance is a line, uLinePixels wide, or a ball (where aFrom.w, its radius, is more than 0).
layout(location = 0) in vec4 aFrom;
layout(location = 1) in vec3 aTo;
layout(location = 2) in vec3 aColor;
layout(location = 0) out vec2 vUv;
layout(location = 1) flat out vec3 vColor;
layout(location = 2) flat out int vBall;

void place(vec2 pixel, float z) {
  gl_Position = vec4((pixel.x / uSize.x * 2.0 - 1.0) * z, (1.0 - pixel.y / uSize.y * 2.0) * z, z - uNear, z);
}
void main() {
  vec2 corner = vec2(float(gl_VertexIndex & 1), float(gl_VertexIndex >> 1)) * 2.0 - 1.0;
  float near = uNear * 1.001;
  vUv = corner;
  vColor = aColor;
  vBall = aFrom.w > 0.0 ? 1 : 0;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vec3 a = uR * aFrom.xyz + uT;
  if (vBall == 1) {
    if (a.z < near) return;
    float radius = clamp(aFrom.w * uLens.x / a.z, uLinePixels, 4.0 * uLinePixels); // 2 to 8 times as wide as the lines
    place(uLens.xy * a.xy / a.z + uLens.zw + corner * radius, a.z);
    return;
  }
  vec3 b = uR * aTo + uT;
  if (a.z < near && b.z < near) return;
  if (a.z < near) a = mix(a, b, (near - a.z) / (b.z - a.z));
  else if (b.z < near) b = mix(b, a, (near - b.z) / (a.z - b.z));
  vec2 p = uLens.xy * a.xy / a.z + uLens.zw, q = uLens.xy * b.xy / b.z + uLens.zw, along = q - p;
  float size = length(along);
  along = size > 1e-6 ? along / size : vec2(1.0, 0.0);
  vec2 side = vec2(-along.y, along.x) * corner.y * 0.5 * uLinePixels;
  if (corner.x < 0.0) place(p + side, a.z); else place(q + side, b.z);
}
