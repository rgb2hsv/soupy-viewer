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
#ifdef FILL
uniform sampler2D uFill;
#endif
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
#ifdef FILL
  vec4 fill = texelFetch(uFill, ivec2(gl_FragCoord.xy), 0);
  if (c.a < Covered && fill.a > 0.0) color = fill.rgb;
#endif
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
// The gaps' fill: SEED it with the pixels springls cover, GROW it by a pixel, SHRINK it by a pixel. Alpha is 1 where it's filled.
uniform sampler2D uImage;
out vec4 outColor;
#ifdef SEED
void main() {
  // The springls' own color. Alpha is above 1 where the capture's cameras show.
  vec4 c = texelFetch(uImage, ivec2(gl_FragCoord.xy), 0);
  outColor = c.a >= Covered && c.a <= 1.01 ? vec4(clamp(c.rgb / c.a, 0.0, 1.0), 1.0) : vec4(0.0);
}
#else
// Past the image's edge is the pixel itself, which neither fills nor empties it.
vec4 at(int x, int y) { return texelFetch(uImage, clamp(ivec2(gl_FragCoord.xy) + ivec2(x, y), ivec2(0), textureSize(uImage, 0) - 1), 0); }
void main() {
  vec4 c = at(0, 0), left = at(-1, 0), right = at(1, 0), down = at(0, -1), up = at(0, 1);
#ifdef GROW
  vec4 sum = left + right + down + up; // empty pixels are 0
  outColor = c.a > 0.0 || sum.a == 0.0 ? c : sum / sum.a;
#else
  outColor = min(min(left.a, right.a), min(down.a, up.a)) > 0.0 ? c : vec4(0.0);
#endif
}
#endif
`;
