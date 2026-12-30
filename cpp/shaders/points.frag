#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// Point clouds.
layout(location = 0) in vec2 vUv;
layout(location = 1) in vec3 vColor;
layout(location = 2) in vec3 vNormal;
layout(location = 3) in vec3 vCenter;
layout(location = 4) in float vRadius;
layout(location = 0) out vec4 outColor;

void main() {
  float r2 = dot(vUv, vUv), r = sqrt(r2), pixel = fwidth(r) * vRadius;  // before the discard, as derivatives need
  if (r2 > 1.0) discard;
  // A cone's surface is as far behind its tip as it is out from its axis (45°): where cones meet, the nearer wins. A
  // sphere's front is in front of its center: spheres meet where they intersect.
  float z = vCenter.z + (uShape == 1 ? r * vRadius : uShape == 2 ? -sqrt(max(0.0, 1.0 - r2)) * vRadius : 0.0);
  // As the vertex shader's projection has it at the disc. A surfel's sinks a little toward its edge, so of those that overlap in
  // one surface the one with the nearest center shows, whatever their order.
  gl_FragDepth = 1.0 - uNear / (uShape == 3 ? z + 0.1 * r2 * vRadius : z);
  // As the camera sees it: the file's normal, turned toward the eye, else a sphere's or the cone's.
  vec3 n;
  if (dot(vNormal, vNormal) > 0.25) { n = normalize(uR * vNormal); if (dot(n, vCenter) > 0.0) n = -n; }
  else if (uShape == 1) n = r > 1e-4 ? normalize(vec3(vUv / r, -1.0)) : vec3(0.0, 0.0, -1.0);
  else n = vec3(vUv, -sqrt(1.0 - r2));
  vec3 color;
  if (uMode == 2) color = 0.5 + 0.5 * (n * uR);  // in world space
  else if (uMode == 3) color = turbo(1.0 - (z - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-9));
  else if (uMode == 0 && uHasColor) color = vColor;
  else color = matcap(n);
  if (uOutline) color = mix(color, uWireColor, lineCover((1.0 - r) * vRadius, pixel, uLineWidth));
  outColor = vec4(color, 1.0);
}
