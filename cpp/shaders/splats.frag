#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// Gaussians.
layout(location = 0) flat in vec2 vMean;
layout(location = 1) flat in vec3 vConic;
layout(location = 2) flat in float vOpacity;
layout(location = 3) flat in float vDepth;
layout(location = 4) flat in vec3 vColor;
layout(location = 5) flat in vec3 vNormal;
layout(location = 6) flat in vec3 vNormalCamera;
#ifdef OPAQUE
layout(location = 7) flat in float vOwn;
#endif
layout(location = 0) out vec4 outColor;

void main() {
  vec2 p = gl_FragCoord.xy - 0.5, d = vMean - p;
  float power = -0.5 * (vConic.x * d.x * d.x + vConic.z * d.y * d.y) - vConic.y * d.x * d.y;
  float sigmas = sqrt(max(-2.0 * power, 0.0)), sigmasSlope = length(vec2(dFdx(sigmas), dFdy(sigmas)));
  if (power > 0.0) discard;
  float alpha = min(0.999, vOpacity * exp(power));
  vec3 color;
  if (uMode == 1) color = matcap(normalize(vNormalCamera));
  else if (uMode == 2) color = 0.5 + 0.5 * normalize(vNormal);
  else if (uMode == 3) color = turbo(1.0 - (vDepth - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-9));
  else color = vColor;
#ifdef LAYER
  color = ShadeColor;
#endif
  if (uOutline) {
    // The 2-sigma ellipse, uLineWidth wide: pixels from it, in world units at the Gaussian's depth.
    float pixel = vDepth / uLens.x, cover = lineCover(abs(sigmas - 2.0) / max(sigmasSlope, 1e-20) * pixel, pixel, 0.5 * uLineWidth);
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
