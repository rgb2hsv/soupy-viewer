// Gaussians. With FLAT, 2D Gaussian Splatting's: discs that fade from their centers, each drawn where a pixel's ray crosses its plane.
// With TEXTURED too, GStex's: 2DGS's, with a texture each in place of the base color.
"use strict";
Shaders["gl-splat-vertex"] = `
uniform sampler2D uSplat;  // 4 texels a Gaussian: center and opacity; covariance xx xy xz yy; yz zz and normal x y; base color and normal z.
                           // A flat one has its two axes' x y z, each as long as its deviation, in place of the covariance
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
#ifdef FLAT
flat out vec3 vAcross, vDown, vCenter; // the axes over their lengths' squares, and the center, in the camera's space
#ifdef TEXTURED
uniform usampler2D uTexels; // each splat's first texel and how many it has along its first axis, one splat more, then the texels: 3 half floats each
flat out ivec3 vTexture;    // its first texel, and how many there are along its first axis and its second
uvec2 fetchTexel(int i) { return texelFetch(uTexels, ivec2(i % uDataWidth, i / uDataWidth), 0).xy; }
#endif
#else
flat out vec3 vConic;      // the inverse of the 2D covariance: xx, xy, yy
#endif
flat out float vOpacity, vDepth;
flat out vec3 vColor, vNormal, vNormalCamera;
#ifdef OPAQUE
flat out float vOwn;       // for its dithering
#endif

vec4 fetch(int i) { return texelFetch(uSplat, ivec2(i % uDataWidth, i / uDataWidth), 0); }
uvec4 fetchSh(int i) { return texelFetch(uShHalf, ivec2(i % uDataWidth, i / uDataWidth), 0); }
void cull() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }

void main() {
  int id = int(aId), base = id * 4; // dithered, in any order: each is tested at its center's depth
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
  uvec2 own = fetchTexel(id), after = fetchTexel(id + 1);
  vTexture = ivec3(own.x, own.y, (after.x - own.x) / max(own.y, 1u));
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
#endif
#ifndef TEXTURED
  vec2 low = vMean - radius, high = vMean + radius;
#endif
  if (high.x < -0.5 || high.y < -0.5 || low.x > uSize.x || low.y > uSize.y) { cull(); return; }
  vOpacity = a0.w * uOpacity;
  vDepth = t.z;
  vec3 normal = vec3(a2.z, a2.w, a3.w);
  if (dot(normal, uEye - a0.xyz) < 0.0) normal = -normal;
  vNormal = normal;
  vNormalCamera = uR * normal; // a flat one's plane, too
#ifdef TEXTURED
  vec3 color = vec3(0.0); // what the view adds to the texture's
#else
  vec3 color = a3.rgb;
#endif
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
#ifdef TEXTURED
  vColor = color;
#else
  vColor = max(color, 0.0);
#endif
#ifdef FLAT
  low = clamp(low, vec2(-1.0), uSize + 1.0); // one that reaches past the camera can have any size
  high = clamp(high, vec2(-1.0), uSize + 1.0);
#endif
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
#ifdef FLAT
flat in vec3 vAcross, vDown, vCenter;
#ifdef TEXTURED
uniform usampler2D uTexels;
uniform int uDataWidth;
flat in ivec3 vTexture;
uvec2 fetchTexel(int i) { return texelFetch(uTexels, ivec2(i % uDataWidth, i / uDataWidth), 0).xy; }
#endif
#ifdef TEXTURED
const float NearestFlat = Near;
#else
const float NearestFlat = FlatNear;
#endif
#else
flat in vec3 vConic;
#endif
flat in float vOpacity, vDepth;
flat in vec3 vColor, vNormal, vNormalCamera;
#ifdef OPAQUE
flat in float vOwn;
#endif
out vec4 outColor;

#ifdef TEXTURED
vec3 texel(int along, int across) {
  uvec2 q = fetchTexel(vTexture.x + along * vTexture.z + across);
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
  vec2 p = vec2(gl_FragCoord.x - 0.5, uSize.y - gl_FragCoord.y - 0.5), d = vMean - p;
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
`;
