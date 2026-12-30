#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// Gaussians.
layout(std430, set = 0, binding = 1) readonly buffer Splats { vec4 splats[]; };  // 4 a Gaussian: center and opacity; covariance xx xy xz yy; yz zz and normal x y; base color and normal z
layout(std430, set = 0, binding = 2) readonly buffer Harmonics { uvec4 sh[]; };  // the rest of the harmonics, 8 half floats each, uShTexels a Gaussian, (b - 1) * 3 + c
layout(std430, set = 0, binding = 3) readonly buffer Order { uint order[]; };

layout(location = 0) flat out vec2 vMean;       // the center, in pixels numbered from the top left, whole numbers at their centers
layout(location = 1) flat out vec3 vConic;      // the inverse of the 2D covariance: xx, xy, yy
layout(location = 2) flat out float vOpacity;
layout(location = 3) flat out float vDepth;
layout(location = 4) flat out vec3 vColor;
layout(location = 5) flat out vec3 vNormal;
layout(location = 6) flat out vec3 vNormalCamera;
#ifdef OPAQUE
layout(location = 7) flat out float vOwn;       // for its dithering
#endif

vec4 fetch(int i) { return splats[i]; }
void cull() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }

void main() {
  int id = int(order[gl_InstanceIndex]), base = id * 4; // dithered, in any order: each is tested at its center's depth
#ifdef OPAQUE
  vOwn = float(id & 4095);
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
      uvec4 q = sh[id * uShTexels + k];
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
  vec2 at = vec2((gl_VertexIndex & 1) != 0 ? high.x : low.x, (gl_VertexIndex & 2) != 0 ? high.y : low.y);
  gl_Position = vec4((at.x + 0.5) / uSize.x * 2.0 - 1.0, 1.0 - (at.y + 0.5) / uSize.y * 2.0, flatDepth(t.z, uNear), 1.0);
}
