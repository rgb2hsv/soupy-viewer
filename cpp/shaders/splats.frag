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
#ifdef BILLBOARD
layout(std430, set = 0, binding = 6) readonly buffer Texels { uvec2 texels[]; };
layout(location = 10) flat in ivec2 vTexture;
#endif
#ifdef TEXTURED
const float NearestFlat = Near;
#else
const float NearestFlat = FlatNear;
#endif
#else
layout(location = 1) flat in vec3 vConic;
#ifdef WRAPPED
layout(std430, set = 0, binding = 6) readonly buffer Texels { uvec2 texels[]; };
layout(location = 8) flat in vec3 vCenter;
layout(location = 9) flat in vec4 vStart;
layout(location = 10) flat in mat3 vSlope;
layout(location = 13) flat in ivec2 vPicture;
#endif
#ifdef WRAPPED
const float SplatMost = 0.99;
#else
const float SplatMost = 0.999;
#endif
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

#ifdef BILLBOARD
vec4 texel(ivec2 at) {
  int side = vTexture.y;
  if (at.x < 0 || at.y < 0 || at.x >= side || at.y >= side) return vec4(0.0);
  int k = vTexture.x + at.y * side + at.x;
  return unpackUnorm4x8(texels[1 + (k >> 1)][k & 1]);
}
// The texture's color and alpha at a place in the billboard, in its sizes from its center: the outermost texels are at its edges, and it fades out within a texel past them.
vec4 textureAt(vec2 place) {
  vec2 at = (place * 0.5 + 0.5) * float(vTexture.y - 1), first = floor(at), part = at - first;
  if (any(lessThan(at, vec2(-1.0))) || any(greaterThan(at, vec2(vTexture.y)))) return vec4(0.0);
  ivec2 a = ivec2(first);
  return mix(mix(texel(a), texel(a + ivec2(1, 0)), part.x), mix(texel(a + ivec2(0, 1)), texel(a + 1), part.x), part.y);
}
#endif

#ifdef WRAPPED
// The cube's face that a direction goes through: its axis, and those along its rows and down them, as OpenGL has them. Returns its number: +x -x +y -y +z -z.
int faceOf(vec3 way, out vec3 axis, out vec3 along, out vec3 down) {
  vec3 far = abs(way);
  if (far.z > max(far.x, far.y)) {
    float side = way.z < 0.0 ? -1.0 : 1.0;
    axis = vec3(0.0, 0.0, side); along = vec3(side, 0.0, 0.0); down = vec3(0.0, -1.0, 0.0);
    return way.z < 0.0 ? 5 : 4;
  }
  if (far.y > far.x) {
    float side = way.y < 0.0 ? -1.0 : 1.0;
    axis = vec3(0.0, side, 0.0); along = vec3(1.0, 0.0, 0.0); down = vec3(0.0, 0.0, side);
    return way.y < 0.0 ? 3 : 2;
  }
  float side = way.x < 0.0 ? -1.0 : 1.0;
  axis = vec3(side, 0.0, 0.0); along = vec3(0.0, 0.0, -side); down = vec3(0.0, -1.0, 0.0);
  return way.x < 0.0 ? 1 : 0;
}
// The texel in whose middle a place on the cube is. The cube goes from -w to w, so these are whole numbers, 2 from a texel to the next.
vec3 texelAt(vec3 place) {
  vec3 axis, along, down;
  int w = vPicture.y, face = faceOf(place, axis, along, down);
  ivec2 at = (ivec2(round(vec2(dot(place, along), dot(place, down)))) + w - 1) / 2;
  uvec2 q = texels[vPicture.x + (face * w + at.y) * w + at.x];
  return vec3(unpackHalf2x16(q.x), unpackHalf2x16(q.y).x);
}
// The texture's color in a direction, blended from the four texels around it, some of which can be on the next face. At the cube's corners there are only three: the fourth is their mean.
vec3 textureAround(vec3 way) {
  vec3 axis, along, down, sum = vec3(0.0);
  faceOf(way, axis, along, down);
  float w = float(vPicture.y);
  vec2 at = (vec2(dot(way, along), dot(way, down)) / dot(way, axis) * 0.5 + 0.5) * w - 0.5, first = floor(at), part = at - first;
  vec3 colors[4];
  int missing = -1;
  for (int k = 0; k < 4; k++) {
    vec2 to = 2.0 * (first + vec2(k & 1, k >> 1)) + 1.0 - w;
    bool offX = abs(to.x) > w, offY = abs(to.y) > w;
    colors[k] = vec3(0.0);
    if (offX && offY) missing = k;
    else if (offX) colors[k] = texelAt(axis * (w - 1.0) + along * sign(to.x) * w + down * to.y);
    else if (offY) colors[k] = texelAt(axis * (w - 1.0) + along * to.x + down * sign(to.y) * w);
    else colors[k] = texelAt(axis * w + along * to.x + down * to.y);
    sum += colors[k];
  }
  for (int k = 0; k < 4; k++) if (k == missing) colors[k] = sum / 3.0;
  return mix(mix(colors[0], colors[1], part.x), mix(colors[2], colors[3], part.x), part.y);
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
  float power = -0.5 * (vConic.x * d.x * d.x + vConic.z * d.y * d.y) - vConic.y * d.x * d.y, depth = vDepth, most = SplatMost;
#endif
#ifdef BILLBOARD
  vec4 picture = textureAt(vec2(u, v));
  float sigmas = 2.0 * max(abs(u), abs(v)), sigmasSlope = length(vec2(dFdx(sigmas), dFdy(sigmas))); // the wireframe's line, at 2, is its edge
  float alpha = min(most, vOpacity * picture.a);
#else
  float sigmas = sqrt(max(-2.0 * power, 0.0)), sigmasSlope = length(vec2(dFdx(sigmas), dFdy(sigmas)));
  if (power > 0.0) discard;
  float alpha = min(most, vOpacity * exp(power));
#endif
  vec3 color;
  if (uMode == 1) color = matcap(normalize(vNormalCamera));
  else if (uMode == 2) color = 0.5 + 0.5 * normalize(vNormal);
  else if (uMode == 3) color = turbo(1.0 - (depth - uDepthRange.x) / max(uDepthRange.y - uDepthRange.x, 1e-9));
#ifdef WRAPPED
  else {
    // Where the pixel's ray crosses the plane through the center, no farther from it than Texture-GS goes, and what the texture has there.
    vec3 ray = vec3((p + 0.5 - uLens.zw) / uLens.xy, 1.0);
    float facing = dot(vNormalCamera, ray);
    vec3 from = abs(facing) > 1e-6 ? ray * (dot(vNormalCamera, vCenter) / facing) - vCenter : vec3(0.0);
    float away = length(from);
    if (away > vStart.w) from *= vStart.w / away;
    color = max(vColor + textureAround(vStart.xyz + vSlope * from), 0.0);
  }
#elif defined(TEXTURED)
  else color = vColor + textureAt(vec2(u, v));
#elif defined(BILLBOARD)
  else color = vColor + picture.rgb;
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
