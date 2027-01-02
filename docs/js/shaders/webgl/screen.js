// Passes over the whole picture: to the canvas, the blur and the gaps' fill.
"use strict";
Shaders["gl-resolve-vertex"] = `
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }
`;
Shaders["gl-resolve-fragment"] = `
uniform sampler2D uImage;
#ifdef ENVIRONMENT
uniform sampler2D uPose;
uniform mat3 uR;
uniform vec4 uLens;
uniform vec2 uSize;
vec4 pose(int texel) { return texelFetch(uPose, ivec2(texel & 1023, texel >> 10), 0); }
` + Shaders["gl-environment"] + `
#endif
uniform vec3 uBackground;
uniform bool uNormalize;
out vec4 outColor;
void main() {
  // Alpha is how much of the pixel is covered, and above 1 where the capture's cameras show.
  vec4 c = texelFetch(uImage, ivec2(gl_FragCoord.xy), 0);
  vec3 behind = uBackground;
#ifdef ENVIRONMENT
  vec2 at = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y);
  behind = encode(clamp(toneMap(environmentToward(transpose(uR) * vec3((at - uLens.zw) / uLens.xy, 1.0), 0.0)), 0.0, 1.0));
#endif
  vec3 color = c.rgb + max(1.0 - c.a, 0.0) * behind;
  if (uNormalize && c.a >= Covered && c.a < 1.0) color = c.rgb / c.a;
  outColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;
Shaders["gl-shade-fragment"] = `
// Matcap and Normals of what gl-common's layers drew, over the capture's cameras.
uniform sampler2D uMean, uAway, uParts;
uniform mat3 uR;
uniform int uMode;
uniform bool uCells, uOutline;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 sum = texelFetch(uMean, p, 0), away = texelFetch(uAway, p, 0);
  if (sum.a <= 0.0 || away.a <= 0.0) discard;
  vec3 n = meanNormal(sum), t = away.xyz / away.a;
  float angle = length(t);
  if (angle > 1e-6) n = normalize(cos(angle) * n + sin(angle) / angle * t);
  vec2 parts = uCells || uOutline ? texelFetch(uParts, p, 0).xy : vec2(sum.a, 0.0);
  outColor = vec4((uMode == 1 ? matcap(uR * n) : 0.5 + 0.5 * n) * parts.x + uWireColor * parts.y, sum.a);
}
`;
Shaders["gl-blur-fragment"] = `
// The picture blurred along one axis by a Gaussian, over what's in it, as SoupKernels.cu's blurPicture does. The capture's cameras,
// where alpha is above 1, stay as they are and don't spread.
uniform sampler2D uImage;
uniform ivec2 uAxis;
uniform float uPictureBlur;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), size = textureSize(uImage, 0);
  outColor = texelFetch(uImage, p, 0);
  if (outColor.a > 1.01) return;
  int reach = int(ceil(4.0 * uPictureBlur));
  vec4 sum = vec4(0.0);
  float weights = 0.0;
  for (int k = -reach; k <= reach; k++) {
    ivec2 q = p + k * uAxis;
    if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) continue;
    vec4 c = texelFetch(uImage, q, 0);
    if (c.a > 1.01) continue;
    float w = exp(-0.5 * float(k * k) / (uPictureBlur * uPictureBlur));
    sum += w * c;
    weights += w;
  }
  outColor = sum / weights;
}
`;
Shaders["gl-fill-fragment"] = `
// Which gaps to fill, in alpha: SEED it with the pixels springls cover, GROW it by a pixel, SHRINK it by a pixel. What they're filled with is gl-gaps-fragment's.
uniform sampler2D uImage;
out vec4 outColor;
// Past the image's edge is the pixel itself, which neither fills nor empties it.
float at(int x, int y) { return texelFetch(uImage, clamp(ivec2(gl_FragCoord.xy) + ivec2(x, y), ivec2(0), textureSize(uImage, 0) - 1), 0).a; }
void main() {
  float c = at(0, 0);
#ifdef SEED
  bool on = c >= Covered && c <= 1.01; // above 1 is where the capture's cameras show
#else
  float left = at(-1, 0), right = at(1, 0), down = at(0, -1), up = at(0, 1);
#ifdef GROW
  bool on = c + left + right + down + up > 0.0;
#else
  bool on = c > 0.0 && min(min(left, right), min(down, up)) > 0.0;
#endif
#endif
  outColor = vec4(0.0, 0.0, 0.0, on ? 1.0 : 0.0);
}
`;
Shaders["gl-gaps-fragment"] = `
// The gaps' colors: Laplace's equation between the quads' around them, by multigrid V-cycles. It's the part of gpu-seams that doesn't need the seams, and its passes have
// the same names there, and comments on what they do. uA to uD are its a, b or c, and e.
uniform sampler2D uA, uB, uC, uD;
out vec4 outColor;
const ivec2 Right = ivec2(1, 0), Down = ivec2(0, 1);
bool within(ivec2 p, ivec2 size) { return all(greaterThanEqual(p, ivec2(0))) && all(lessThan(p, size)); }
float ownShare(float sum) { return min(1.0 / max(sum, 1e-5), 65504.0); }
bool quads(vec4 color) { return color.a >= Covered && color.a <= 1.01; }
vec4 shown(ivec2 p) {
  vec4 color = texelFetch(uA, p, 0);
  return quads(color) ? vec4(clamp(color.rgb / color.a, 0.0, 1.0), 1.0) : vec4(0.0);
}
#ifdef WEIGHTS
float halved(ivec2 p, ivec2 axis, ivec2 size) {
  float weight = 0.0;
  for (int k = 0; k < 2; k++) {
    ivec2 q = 2 * p + axis + k * (ivec2(1) - axis);
    if (within(q, size)) weight += 0.5 * dot(texelFetch(uA, q, 0).xy, vec2(axis));
  }
  return weight;
}
#endif
#ifdef FIRST
vec3 of(ivec2 p) { return 0.8 * texelFetch(uB, p, 0).rgb * texelFetch(uC, p, 0).w; }
#elif defined(BACK)
vec3 of(ivec2 p) { return texelFetch(uA, p, 0).rgb + texelFetch(uD, p / 2, 0).rgb; }
#else
vec3 of(ivec2 p) { return texelFetch(uA, p, 0).rgb; }
#endif
// d's neighbors by their weights, uC, and the weights' sum.
vec4 around(ivec2 p, ivec2 size) {
  vec4 sum = vec4(0.0);
  vec2 weight = texelFetch(uC, p, 0).xy;
  if (p.x + 1 < size.x) sum += vec4(of(p + Right), 1.0) * weight.x;
  if (p.y + 1 < size.y) sum += vec4(of(p + Down), 1.0) * weight.y;
  if (p.x > 0) sum += vec4(of(p - Right), 1.0) * texelFetch(uC, p - Right, 0).x;
  if (p.y > 0) sum += vec4(of(p - Down), 1.0) * texelFetch(uC, p - Down, 0).y;
  return sum;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), size = textureSize(uA, 0);
#if defined(SIDE) || defined(HOLD) // gaps, whose two textures are a pass each here
  vec4 side = vec4(0.0), gap = vec4(0.0);
  if (shown(p).a == 0.0) {
    for (int k = 0; k < 4; k++) {
      ivec2 q = p + (k < 2 ? Right : Down) * (1 - 2 * (k & 1));
      if (!within(q, size)) continue;
      vec4 color = shown(q);
      side += color;
      gap[k] = 1.0 - color.a;
    }
  }
#ifdef SIDE
  outColor = vec4(side.rgb, 0.0);
#else
  outColor = vec4(gap.x, gap.z, side.a, ownShare(side.a + dot(gap, vec4(1.0))));
#endif
#elif defined(WEIGHTS)
  float screen = 0.0;
  for (int k = 0; k < 4; k++) if (within(2 * p + ivec2(k & 1, k >> 1), size)) screen += texelFetch(uA, 2 * p + ivec2(k & 1, k >> 1), 0).z;
  float right = halved(p, Right, size), down = halved(p, Down, size), left = p.x > 0 ? halved(p - Right, Right, size) : 0.0, up = p.y > 0 ? halved(p - Down, Down, size) : 0.0;
  outColor = vec4(right, down, screen, ownShare(screen + right + down + left + up));
#elif defined(PICTUREMEANS) || defined(MEANS)
  vec4 sum = vec4(0.0);
  for (int k = 0; k < 4; k++) {
    ivec2 q = 2 * p + ivec2(k & 1, k >> 1);
#ifdef MEANS
    if (within(q, size)) sum += texelFetch(uA, q, 0);
#else
    if (within(q, size)) sum += shown(q);
#endif
  }
  outColor = sum.a > 0.0 ? sum / sum.a : vec4(0.0);
#elif defined(FARTHEST)
  vec4 color = texelFetch(uA, p, 0);
  if (color.a == 0.0) for (int y = 0; y < size.y; y++) for (int x = 0; x < size.x; x++) {
    vec4 other = texelFetch(uA, ivec2(x, y), 0);
    vec2 to = vec2(ivec2(x, y) - p);
    if (other.a > 0.0) color += other / (dot(to, to) * dot(to, to));
  }
  outColor = color.a > 0.0 ? vec4(color.rgb / color.a, 0.0) : vec4(0.0);
#elif defined(BETWEEN)
  vec4 color = texelFetch(uA, p, 0);
  if (color.a == 0.0) {
    ivec2 q = p / 2, to = clamp(q + 2 * (p & 1) - 1, ivec2(0), textureSize(uB, 0) - 1);
    color = (9.0 * texelFetch(uB, q, 0) + 3.0 * (texelFetch(uB, ivec2(to.x, q.y), 0) + texelFetch(uB, ivec2(q.x, to.y), 0)) + texelFetch(uB, to, 0)) / 16.0;
  }
  outColor = vec4(color.rgb, 0.0);
#elif defined(FIRST) || defined(RELAX) || defined(BACK) // uB: the right side
#ifdef FIRST
  size = textureSize(uB, 0);
#endif
  outColor = vec4(mix(of(p), (texelFetch(uB, p, 0).rgb + around(p, size).rgb) * texelFetch(uC, p, 0).w, 0.8), 0.0);
#elif defined(REST)
  vec3 rest = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    ivec2 q = 2 * p + ivec2(k & 1, k >> 1);
    if (!within(q, size)) continue;
    vec4 sum = around(q, size);
    rest += texelFetch(uB, q, 0).rgb + sum.rgb - (texelFetch(uC, q, 0).z + sum.a) * texelFetch(uA, q, 0).rgb;
  }
  outColor = vec4(rest, 0.0);
#else // FILL. uC: the gaps' colors; uD: which of them to fill
  outColor = texelFetch(uA, p, 0);
  if (outColor.a < Covered && texelFetch(uD, p, 0).a > 0.0) outColor = vec4(clamp(texelFetch(uC, p, 0).rgb, 0.0, 1.0), 1.0);
#endif
}
`;
