#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// Gaussians.
layout(location = 0) flat in vec2 vMean;
#ifdef FLAT
layout(location = 1) flat in vec3 vAcross;
layout(location = 8) flat in vec3 vDown;
layout(location = 9) flat in vec3 vCenter;
#ifdef TEXTURED
layout(std430, set = 0, binding = 6) readonly buffer Texels { uvec2 texels[]; };
layout(location = 10) flat in ivec3 vTexture;
#endif
#ifdef TEXTURED
const float NearestFlat = Near;
#else
const float NearestFlat = FlatNear;
#endif
#else
layout(location = 1) flat in vec3 vConic;
#endif
layout(location = 2) flat in float vOpacity;
layout(location = 3) flat in float vDepth;
layout(location = 4) flat in vec3 vColor;
layout(location = 5) flat in vec3 vNormal;
layout(location = 6) flat in vec3 vNormalCamera;
#ifdef OPAQUE
layout(location = 7) flat in float vOwn;
#endif
layout(location = 0) out vec4 outColor;

#ifdef TEXTURED
vec3 texel(int along, int across) {
  uvec2 q = texels[vTexture.x + along * vTexture.z + across];
  return vec3(unpackHalf2x16(q.x), unpackHalf2x16(q.y).x);
}
// The texture's color at a place in the splat, in deviations from its center: it goes 3 out, and past that its edge goes on. A texel's color is at
// its first corner, not in its middle, as GStex has it.
vec3 textureAt(vec2 place) {
  ivec2 most = vTexture.yz - 1;
  vec2 at = clamp(0.5 + place / 6.0, 0.0, 1.0) * vec2(vTexture.yz);
  ivec2 a = ivec2(at), b = min(a + 1, most);
  vec2 part = at - vec2(a);
  a = min(a, most);
  return mix(mix(texel(a.x, a.y), texel(a.x, b.y), part.y), mix(texel(b.x, a.y), texel(b.x, b.y), part.y), part.x);
}
#endif

void main() {
  vec2 p = gl_FragCoord.xy - 0.5, d = vMean - p;
#ifdef FLAT
  // Where the pixel's ray crosses the disc's plane, in deviations from its center. At least one that's FlatLeast of a pixel wide shows, as 2DGS has it.
  vec3 ray = vec3((p + 0.5 - uLens.zw) / uLens.xy, 1.0);
  float depth = dot(vNormalCamera, vCenter) / dot(vNormalCamera, ray);
  if (!(depth >= NearestFlat)) discard;
  vec3 from = ray * depth - vCenter;
  float u = dot(from, vAcross), v = dot(from, vDown), away = u * u + v * v, least = dot(d, d) / (FlatLeast * FlatLeast);
  float power = -0.5 * (away < least ? away : least), most = 0.99;
#else
  float power = -0.5 * (vConic.x * d.x * d.x + vConic.z * d.y * d.y) - vConic.y * d.x * d.y, depth = vDepth, most = 0.999;
#endif
  float sigmas = sqrt(max(-2.0 * power, 0.0)), sigmasSlope = length(vec2(dFdx(sigmas), dFdy(sigmas)));
  if (power > 0.0) discard;
  float alpha = min(most, vOpacity * exp(power));
  vec3 color;
  if (uMode == 1) color = matcap(normalize(vNormalCamera));
  else if (uMode == 2) color = 0.5 + 0.5 * normalize(vNormal);
  else if (uMode == 3) color = turbo(1.0 - (depth - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-9));
#ifdef TEXTURED
  else color = vColor + textureAt(vec2(u, v));
#else
  else color = vColor;
#endif
#ifdef LAYER
  color = ShadeColor;
#endif
  if (uOutline) {
    // The 2-sigma ellipse, uLineWidth wide: pixels from it, in world units at the Gaussian's depth.
    float pixel = depth / uLens.x, cover = lineCover(abs(sigmas - 2.0) / max(sigmasSlope, 1e-20) * pixel, pixel, 0.5 * uLineWidth);
    color = mix(color, LineColor, cover);
    alpha = mix(alpha, max(alpha, 0.9), cover);
  }
#ifdef OPAQUE
  if (alpha <= randomDither(p, vOwn)) discard; // how see-through it is comes from how many of its pixels are there
  outColor = vec4(color, 1.0);
  return;
#endif
  if (alpha < 1.0 / 255.0) discard;
#ifdef LAYER
  outColor = layer(ivec2(gl_FragCoord.xy), normalize(vNormal), color, alpha);
#else
  outColor = vec4(color * alpha, alpha);
#endif
}
