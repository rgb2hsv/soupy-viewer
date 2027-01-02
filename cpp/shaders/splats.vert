#version 460
#extension GL_GOOGLE_include_directive : require
#extension GL_EXT_samplerless_texture_functions : require
#include "common.glsl"
// Gaussians. With FLAT, 2D Gaussian Splatting's: discs that fade from their centers, each drawn where a pixel's ray crosses its plane.
// With TEXTURED too, GStex's: 2DGS's, with a texture each in place of the base color. With WRAPPED, Texture-GS's: 3D ones, with one texture, a cube map, around them all.
// With FLAT and BILLBOARD, BBSplat's: flat ones too, that have a texture each of their colors and of how see-through they are, in place of a Gaussian.
layout(std430, set = 0, binding = 1) readonly buffer Splats { vec4 splats[]; };  // 4 a Gaussian: center and opacity; covariance xx xy xz yy; yz zz and normal x y; base color and normal z. A flat one has its two axes' x y z, each as long as its deviation, in place of the covariance
layout(std430, set = 0, binding = 2) readonly buffer Harmonics { uvec4 sh[]; };  // the rest of the harmonics, 8 half floats each, uShTexels a Gaussian, (b - 1) * 3 + c
layout(std430, set = 0, binding = 3) readonly buffer Order { uint order[]; };

layout(location = 0) flat out vec2 vMean;       // the center, in pixels numbered from the top left, whole numbers at their centers
#ifdef FLAT
layout(location = 1) flat out vec3 vAcross;     // the axes, in the camera's space, over their lengths' squares
layout(location = 8) flat out vec3 vDown;
layout(location = 9) flat out vec3 vCenter;     // there too
#ifdef TEXTURED
layout(std430, set = 0, binding = 6) readonly buffer Texels { uvec2 texels[]; }; // each splat's first texel and how many it has along its first axis, one splat more, then the texels: 3 half floats each
layout(location = 10) flat out ivec3 vTexture;  // its first texel, and how many there are along its first axis and its second
#endif
#ifdef BILLBOARD
layout(std430, set = 0, binding = 6) readonly buffer Texels { uvec2 texels[]; }; // how many texels a texture's sides have, then the texels, two an entry: 8 bits each of red, green, blue and alpha
layout(location = 10) flat out ivec2 vTexture;  // its first texel, and how many its sides have
#endif
#else
layout(location = 1) flat out vec3 vConic;      // the inverse of the 2D covariance: xx, xy, yy
#ifdef WRAPPED
layout(std430, set = 0, binding = 6) readonly buffer Texels { uvec2 texels[]; }; // where the texels begin and how many the cube's sides have, then each splat's place on it, then the texels: 3 half floats each
layout(location = 8) flat out vec3 vCenter;     // in the camera's space
layout(location = 9) flat out vec4 vStart;      // where the center is on the sphere that the texture is around, and how far from the center that's followed
layout(location = 10) flat out mat3 vSlope;     // how it changes with the place in the camera's space
layout(location = 13) flat out ivec2 vPicture;  // the first texel, and how many the cube's sides have
#endif
#ifdef WRAPPED
const float SplatReach = TexturedReach; // it fills 16-pixel tiles as GStex does, which goes past 3 deviations
#else
const float SplatReach = 3.0;
#endif
#endif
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
#ifdef TEXTURED
  // GStex's own way (its get_aabb_2d): the box of the texture's corners, where those that are behind the camera are brought right before it. It fills the
  // 16-pixel tiles that the box touches, so that most splats show as far out as they have an alpha of 1/255, which is how far these go.
  if (t.z <= Near) { cull(); return; }
  vec3 across = uR * a1.xyz, down = uR * vec3(a1.w, a2.xy);
  vMean = t.xy / t.z * uLens.xy + uLens.zw - 0.5;
  vec2 low = vMean - TexturedReach * FlatLeast, high = vMean + TexturedReach * FlatLeast;
  for (int k = 0; k < 4; k++) {
    vec3 corner = t + TexturedReach * ((k & 1) != 0 ? across : -across) + TexturedReach * ((k & 2) != 0 ? down : -down);
    vec2 place = corner.xy / max(corner.z, Near) * uLens.xy + uLens.zw - 0.5;
    low = min(low, place);
    high = max(high, place);
  }
  vAcross = across / dot(across, across);
  vDown = down / dot(down, down);
  vCenter = t;
  uvec2 own = texels[id], after = texels[id + 1];
  vTexture = ivec3(own.x, own.y, (after.x - own.x) / max(own.y, 1u));
#elif defined(BILLBOARD)
  if (t.z <= FlatNear) { cull(); return; }
  vec3 across = uR * a1.xyz, down = uR * vec3(a1.w, a2.xy);
  int side = int(texels[0].x);
  // The box of what's drawn of it: as far as its texture fades out, a texel past its sizes, and no nearer than BBSplat's near plane, where its edges are cut off.
  vec3 right = across * float(side + 1) / float(side - 1), under = down * float(side + 1) / float(side - 1);
  vec3 corners[4] = vec3[4](t - right - under, t + right - under, t + right + under, t - right + under);
  vec2 low = vec2(1e9), high = vec2(-1e9);
  for (int k = 0; k < 4; k++) {
    vec3 from = corners[k], to = corners[(k + 1) & 3];
    if (from.z < FlatNear && to.z < FlatNear) continue;
    vec3 a = from.z < FlatNear ? mix(from, to, (FlatNear - from.z) / (to.z - from.z)) : from, b = to.z < FlatNear ? mix(from, to, (FlatNear - from.z) / (to.z - from.z)) : to;
    vec2 first = a.xy / a.z * uLens.xy + uLens.zw - 0.5, last = b.xy / b.z * uLens.xy + uLens.zw - 0.5;
    low = min(low, min(first, last));
    high = max(high, max(first, last));
  }
  vMean = t.xy / t.z * uLens.xy + uLens.zw - 0.5;
  vAcross = across / dot(across, across);
  vDown = down / dot(down, down);
  vCenter = t;
  vTexture = ivec2(id * side * side, side);
#elif defined(FLAT)
  // 2DGS's own way (its rasterizer's compute_aabb), but around where the center is in the picture, which floats have more digits for: the box
  // of the disc's outline 3 deviations out, as an ellipse in the picture, whose middle isn't the center's.
  if (t.z <= FlatNear) { cull(); return; }
  vec3 across = uR * a1.xyz, down = uR * vec3(a1.w, a2.xy);
  vec2 center = t.xy / t.z;
  vec3 X = uLens.x * vec3(across.x - center.x * across.z, down.x - center.x * down.z, 0.0), Y = uLens.y * vec3(across.y - center.y * across.z, down.y - center.y * down.z, 0.0);
  vec3 Z = vec3(across.z, down.z, t.z), outline = vec3(9.0, 9.0, -1.0);
  float d = dot(outline, Z * Z);
  if (d == 0.0) { cull(); return; }
  outline /= d;
  vec2 middle = vec2(dot(outline, X * Z), dot(outline, Y * Z));
  vec2 reach = sqrt(max(vec2(1e-4), middle * middle - vec2(dot(outline, X * X), dot(outline, Y * Y))));
  float radius = ceil(max(max(reach.x, reach.y), 3.0 * FlatLeast));
  vMean = center * uLens.xy + uLens.zw - 0.5 + middle;
  vAcross = across / dot(across, across);
  vDown = down / dot(down, down);
  vCenter = t;
#else
#ifdef WRAPPED
  if (t.z <= FlatNear) { cull(); return; }
  // Where the texture is, for the plane through the center: Sink::splatTextures() has the layout.
  int own = 1 + id * 7;
  uvec2 w0 = texels[own], w1 = texels[own + 1], w2 = texels[own + 2], w3 = texels[own + 3], w4 = texels[own + 4], w5 = texels[own + 5], w6 = texels[own + 6];
  mat3 byRows = mat3(uintBitsToFloat(uvec3(w1.y, w2)), uintBitsToFloat(uvec3(w3, w4.x)), uintBitsToFloat(uvec3(w4.y, w5)));
  vStart = uintBitsToFloat(uvec4(w0, w1.x, w6.x));
  vSlope = transpose(byRows) * transpose(uR); // from the camera's space
  vCenter = t;
  vPicture = ivec2(texels[0]);
#endif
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
  float mid = 0.5 * (a + c), radius = ceil(SplatReach * sqrt(mid + sqrt(max(0.1, mid * mid - det))));
  vMean = vec2(fx * t.x / t.z + uLens.z - 0.5, fy * t.y / t.z + uLens.w - 0.5);
#endif
#if !defined(TEXTURED) && !defined(BILLBOARD)
  vec2 low = vMean - radius, high = vMean + radius;
#endif
  if (high.x < -0.5 || high.y < -0.5 || low.x > uSize.x || low.y > uSize.y) { cull(); return; }
#ifdef BILLBOARD
  vOpacity = uOpacity; // its texture has its own
#else
  vOpacity = a0.w * uOpacity;
#endif
  vDepth = t.z;
  vec3 normal = vec3(a2.z, a2.w, a3.w);
  if (dot(normal, uEye - a0.xyz) < 0.0) normal = -normal;
  vNormal = normal;
  vNormalCamera = uR * normal; // a flat one's plane, too
#if defined(TEXTURED) || defined(WRAPPED)
  vec3 color = vec3(0.0); // what the view adds to the texture's
#else
  vec3 color = a3.rgb;
#endif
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
#if defined(TEXTURED) || defined(WRAPPED)
  vColor = color;
#else
  vColor = max(color, 0.0);
#endif
#ifdef FLAT
  low = clamp(low, vec2(-1.0), uSize + 1.0); // one that reaches past the camera can have any size
  high = clamp(high, vec2(-1.0), uSize + 1.0);
#endif
  vec2 at = vec2((gl_VertexIndex & 1) != 0 ? high.x : low.x, (gl_VertexIndex & 2) != 0 ? high.y : low.y);
  gl_Position = vec4((at.x + 0.5) / uSize.x * 2.0 - 1.0, 1.0 - (at.y + 0.5) / uSize.y * 2.0, flatDepth(t.z, uNear), 1.0);
}
