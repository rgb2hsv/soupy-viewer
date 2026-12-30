#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// Meshes, with TEXTURED defined, their textured parts, and with MESHLETS defined, meshlets.
layout(location = 0) in vec3 vWorld;
layout(location = 1) in vec3 vColor;
layout(location = 2) in vec3 vNormal;
layout(location = 3) in vec3 vBary;
layout(location = 4) in float vDepth;
layout(location = 5) flat in int vEdges;
layout(location = 0) out vec4 outColor;
#ifdef TEXTURED
layout(set = 0, binding = 1) uniform sampler2D uTexture;
layout(location = 6) in vec2 vUv;
#endif
#ifdef MESHLETS
layout(location = 6) in vec2 vUv;
layout(location = 7) flat in uint vTriangle;

vec3 hashColor(uint x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
  return vec3(x & 255u, (x >> 8) & 255u, (x >> 16) & 255u) / 255.0 * 0.75 + 0.25;
}
// meshlet-viewer's light, up and to the left behind the eye, for a normal from the camera.
float meshletLight(vec3 n, vec3 toEye) {
  return 0.12 + 0.68 * max(dot(n, normalize(vec3(-0.5, -0.7, -0.6))), 0.0) + 0.25 * max(dot(n, toEye), 0.0);
}
// meshlet-viewer's UV grid: how much of the pixel a line covers, and a faint checker's shade; both fade out where cells
// are smaller than a few pixels.
vec2 uvGrid(vec2 p) {
  vec2 pixel = max(fwidth(p), vec2(1e-6)), away = abs(fract(p + 0.5) - 0.5) / pixel, line = clamp(1.125 - away, 0.0, 1.0);
  float fade = clamp(1.5 - 4.0 * max(pixel.x, pixel.y), 0.0, 1.0), checker = mod(floor(p.x) + floor(p.y), 2.0);
  return vec2(max(line.x, line.y) * fade, 1.0 - 0.1 * checker * fade);
}
#endif

void main() {
  vec3 wx = dFdx(vWorld), wy = dFdy(vWorld), flat_ = cross(wx, wy);
  vec3 n = normalize(dot(vNormal, vNormal) > 0.25 ? vNormal : flat_);
  if (dot(n, uEye - vWorld) < 0.0) n = -n;
  vec3 color;
  if (uMode == 2) color = 0.5 + 0.5 * n;
  else if (uMode == 3) color = turbo(1.0 - (vDepth - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-9));
#ifdef MESHLETS
  else if (uMode == 0 || uMode == 4) {
    float light = meshletLight(normalize(uR * n), normalize(uR * (uEye - vWorld)));
    color = uMode == 0 ? vColor * mix(0.62, 1.0, clamp(light, 0.0, 1.0)) : hashColor(vTriangle) * light;
  }
#endif
#ifdef TEXTURED
  else if (uMode == 0) color = texture(uTexture, vUv).rgb;
#endif
  else if (uMode == 0 && uHasColor) color = vColor;
  else color = matcap(normalize(uR * n));
#ifdef MESHLETS
  if (uUvCells > 0.0) {
    vec2 grid = uvGrid(vUv * uUvCells);
    color = mix(color * grid.y, vec3(0.0), grid.x * 0.75);
  }
  if (uOutline || uMeshletWidth > 0.0) {
#else
  if (uOutline) {
#endif
    // World distances to the edges: barycentric coordinates are affine in the triangle's plane, so their world gradient
    // comes from the screen derivatives, and its length is 1 over the altitude.
    float a = dot(wx, wx), b = dot(wx, wy), c = dot(wy, wy), det = max(a * c - b * b, 1e-30);
    vec3 bx = dFdx(vBary), by = dFdy(vBary), altitude = inversesqrt(max((c * bx * bx - 2.0 * b * bx * by + a * by * by) / det, vec3(1e-30)));
    vec3 d = vBary * altitude, pixel = fwidth(vBary) * altitude;
    float cover = 0.0;
#ifdef MESHLETS
    // The triangles' lines, lighter than their color, then the meshlets' outlines over them, black as meshlet-viewer's.
    float around = 0.0;
    for (int i = 0; i < 3; i++) {
      if (uOutline) cover = max(cover, lineCover(d[i], pixel[i], 0.5 * uLineWidth));
      if (uMeshletWidth > 0.0 && (vEdges & (8 << i)) != 0) around = max(around, lineCover(d[i], pixel[i], 0.5 * uMeshletWidth));
    }
    color = mix(color, uWireColor, 0.75 * cover) * (1.0 - around);
#else
    for (int i = 0; i < 3; i++) if ((vEdges & (1 << i)) != 0) cover = max(cover, lineCover(d[i], pixel[i], 0.5 * uLineWidth)); // half from each side of a shared edge
    color = mix(color, uWireColor, cover);
#endif
  }
  outColor = vec4(color, 1.0);
}
