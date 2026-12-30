// Gaussians.
"use strict";
Shaders["gl-splat-vertex"] = `
uniform sampler2D uSplat;  // 4 texels a Gaussian: center and opacity; covariance xx xy xz yy; yz zz and normal x y; base color and normal z
uniform float uNear;       // the overlay's near plane
uniform usampler2D uShHalf; // the rest of the harmonics, 8 half floats a texel, uShTexels texels a Gaussian, (b - 1) * 3 + c
uniform int uDataWidth, uShTexels;
uniform mat3 uR;
uniform vec3 uT, uEye;
uniform vec4 uLens;
uniform vec2 uSize;
uniform float uBlur, uOpacity;
uniform int uBases;

in uint aId;

flat out vec2 vMean;       // the center, in pixels numbered from the top left, whole numbers at their centers
flat out vec3 vConic;      // the inverse of the 2D covariance: xx, xy, yy
flat out float vOpacity, vDepth;
flat out vec3 vColor, vNormal, vNormalCamera;
#ifdef OPAQUE
flat out float vOwn;       // for its dithering
#endif

vec4 fetch(int i) { return texelFetch(uSplat, ivec2(i % uDataWidth, i / uDataWidth), 0); }
uvec4 fetchSh(int i) { return texelFetch(uShHalf, ivec2(i % uDataWidth, i / uDataWidth), 0); }
void cull() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }

void main() {
#ifdef OPAQUE
  int id = gl_InstanceID, base = id * 4; // in any order: each is tested at its center's depth, which they're otherwise sorted by
  vOwn = float(id & 4095);
#else
  int id = int(aId), base = id * 4;
#endif
  vec4 a0 = fetch(base), a1 = fetch(base + 1), a2 = fetch(base + 2), a3 = fetch(base + 3);
  vec3 t = uR * a0.xyz + uT;
  if (t.z < Near) { cull(); return; }
  // 3DGS's projection: the Jacobian at the center (clamped a little past the view, as 3DGS clamps it), then blur.
  float fx = uLens.x, fy = uLens.y;
  float limX = 1.3 * max(uLens.z, uSize.x - uLens.z) / fx, limY = 1.3 * max(uLens.w, uSize.y - uLens.w) / fy;
  float tx = clamp(t.x / t.z, -limX, limX) * t.z, ty = clamp(t.y / t.z, -limY, limY) * t.z;
  mat3 rows = transpose(uR);
  vec3 m0 = (fx / t.z) * rows[0] - (fx * tx / (t.z * t.z)) * rows[2];
  vec3 m1 = (fy / t.z) * rows[1] - (fy * ty / (t.z * t.z)) * rows[2];
  mat3 S = mat3(a1.x, a1.y, a1.z, a1.y, a1.w, a2.x, a1.z, a2.x, a2.y);
  vec3 s0 = S * m0, s1 = S * m1;
  float a = dot(m0, s0) + uBlur, b = dot(m0, s1), c = dot(m1, s1) + uBlur, det = a * c - b * b;
  if (!(det > 0.0)) { cull(); return; }
  vConic = vec3(c, -b, a) / det;
  float mid = 0.5 * (a + c), radius = ceil(3.0 * sqrt(mid + sqrt(max(0.1, mid * mid - det))));
  vMean = vec2(fx * t.x / t.z + uLens.z - 0.5, fy * t.y / t.z + uLens.w - 0.5);
  vec2 low = vMean - radius, high = vMean + radius;
  if (high.x < -0.5 || high.y < -0.5 || low.x > uSize.x || low.y > uSize.y) { cull(); return; }
  vOpacity = a0.w * uOpacity;
  vDepth = t.z;
  vec3 normal = vec3(a2.z, a2.w, a3.w);
  if (dot(normal, uEye - a0.xyz) < 0.0) normal = -normal;
  vNormal = normal;
  vNormalCamera = uR * normal;
  vec3 color = a3.rgb;
  if (uBases > 1) {
    float Y[16], h[48];
    shBasis(normalize(a0.xyz - uEye), Y);
    for (int k = 0; k < 6; k++) {
      if (k >= uShTexels) break;
      uvec4 q = fetchSh(id * uShTexels + k);
      for (int j = 0; j < 4; j++) {
        vec2 two = unpackHalf2x16(q[j]);
        h[k * 8 + j * 2] = two.x;
        h[k * 8 + j * 2 + 1] = two.y;
      }
    }
    for (int b = 1; b < 16; b++) {
      if (b >= uBases) break;
      color += vec3(h[(b - 1) * 3], h[(b - 1) * 3 + 1], h[(b - 1) * 3 + 2]) * Y[b];
    }
  }
  vColor = max(color, 0.0);
  vec2 at = vec2((gl_VertexID & 1) != 0 ? high.x : low.x, (gl_VertexID & 2) != 0 ? high.y : low.y);
  gl_Position = vec4((at.x + 0.5) / uSize.x * 2.0 - 1.0, 1.0 - (at.y + 0.5) / uSize.y * 2.0, flatDepth(t.z, uNear), 1.0);
}
`;
Shaders["gl-splat-fragment"] = `
uniform vec2 uSize, uDepthRange;
uniform vec4 uLens;
uniform int uMode;
uniform bool uOutline;
uniform float uLineWidth;  // the wireframe's width, in world units
flat in vec2 vMean;
flat in vec3 vConic;
flat in float vOpacity, vDepth;
flat in vec3 vColor, vNormal, vNormalCamera;
#ifdef OPAQUE
flat in float vOwn;
#endif
out vec4 outColor;

void main() {
  vec2 p = vec2(gl_FragCoord.x - 0.5, uSize.y - gl_FragCoord.y - 0.5), d = vMean - p;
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
  if (alpha <= dither(p, vOwn)) discard; // how see-through it is comes from how many of its pixels are there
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
`;
