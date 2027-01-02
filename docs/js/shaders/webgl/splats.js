// Gaussians. With FLAT, 2D Gaussian Splatting's: discs that fade from their centers, each drawn where a pixel's ray crosses its plane.
// With TEXTURED too, GStex's: 2DGS's, with a texture each in place of the base color. With WRAPPED, Texture-GS's: 3D ones, with one texture, a cube map, around them all.
// With FLAT and BILLBOARD, BBSplat's: flat ones too, that have a texture each of their colors and of how see-through they are, in place of a Gaussian.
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
#ifdef BILLBOARD
uniform usampler2D uTexels; // how many texels a texture's sides have, then the texels, two an entry: 8 bits each of red, green, blue and alpha
flat out ivec2 vTexture;    // its first texel, and how many its sides have
#endif
#else
flat out vec3 vConic;      // the inverse of the 2D covariance: xx, xy, yy
#ifdef WRAPPED
uniform usampler2D uTexels; // where the texels begin and how many the cube's sides have, then each splat's place on it, then the texels: 3 half floats each
flat out vec3 vCenter;      // in the camera's space
flat out vec4 vStart;       // where the center is on the sphere that the texture is around, and how far from the center that's followed
flat out mat3 vSlope;       // how it changes with the place in the camera's space
flat out ivec2 vPicture;    // the first texel, and how many the cube's sides have
uvec2 fetchTexel(int i) { return texelFetch(uTexels, ivec2(i % uDataWidth, i / uDataWidth), 0).xy; }
#endif
#ifdef WRAPPED
const float SplatReach = TexturedReach; // it fills 16-pixel tiles as GStex does, which goes past 3 deviations
#else
const float SplatReach = 3.0;
#endif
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
#elif defined(BILLBOARD)
  if (t.z <= FlatNear) { cull(); return; }
  vec3 across = uR * a1.xyz, down = uR * vec3(a1.w, a2.xy);
  int side = int(texelFetch(uTexels, ivec2(0), 0).x);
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
  // Where the texture is, for the plane through the center: startWrapped (formats/texgs.js) has the layout.
  int own = 1 + id * 7;
  uvec2 w0 = fetchTexel(own), w1 = fetchTexel(own + 1), w2 = fetchTexel(own + 2), w3 = fetchTexel(own + 3), w4 = fetchTexel(own + 4), w5 = fetchTexel(own + 5), w6 = fetchTexel(own + 6);
  mat3 byRows = mat3(uintBitsToFloat(uvec3(w1.y, w2)), uintBitsToFloat(uvec3(w3, w4.x)), uintBitsToFloat(uvec3(w4.y, w5)));
  vStart = uintBitsToFloat(uvec4(w0, w1.x, w6.x));
  vSlope = transpose(byRows) * transpose(uR); // from the camera's space
  vCenter = t;
  vPicture = ivec2(fetchTexel(0));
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
#if defined(TEXTURED) || defined(WRAPPED)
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
#ifdef BILLBOARD
uniform usampler2D uTexels;
uniform int uDataWidth;
flat in ivec2 vTexture;
#endif
#ifdef TEXTURED
const float NearestFlat = Near;
#else
const float NearestFlat = FlatNear;
#endif
#else
flat in vec3 vConic;
#ifdef WRAPPED
uniform usampler2D uTexels;
uniform int uDataWidth;
flat in vec3 vCenter;
flat in vec4 vStart;
flat in mat3 vSlope;
flat in ivec2 vPicture;
uvec2 fetchTexel(int i) { return texelFetch(uTexels, ivec2(i % uDataWidth, i / uDataWidth), 0).xy; }
#endif
#ifdef WRAPPED
const float SplatMost = 0.99;
#else
const float SplatMost = 0.999;
#endif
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

#ifdef BILLBOARD
vec4 texel(ivec2 at) {
  int side = vTexture.y;
  if (at.x < 0 || at.y < 0 || at.x >= side || at.y >= side) return vec4(0.0);
  int k = vTexture.x + at.y * side + at.x, i = 1 + (k >> 1);
  uvec2 two = texelFetch(uTexels, ivec2(i % uDataWidth, i / uDataWidth), 0).xy;
  uint q = (k & 1) != 0 ? two.y : two.x;
  return vec4(q & 255u, q >> 8 & 255u, q >> 16 & 255u, q >> 24) / 255.0;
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
  uvec2 q = fetchTexel(vPicture.x + (face * w + at.y) * w + at.x);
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
`;
