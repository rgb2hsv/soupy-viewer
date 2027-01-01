// What each WebGL2 shader is put after: gl-header, then its defines, then gl-common.
"use strict";
Shaders["gl-header"] = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp samplerCube;
precision highp usampler2D;
precision highp sampler2DArray;
precision highp isampler2DArray;
`;
Shaders["gl-common"] = `
const float Pi = 3.141592653589793, Near = 0.01, Cutoff = 4.5;
const float FlatNear = 0.2, FlatLeast = 0.70710678; // 2DGS's: how near its splats are drawn, and their least deviation, in pixels
const float TexturedReach = 3.33; // GStex's and Texture-GS's splats, in deviations: at the most opaque, where their alpha is 1/255
const float Covered = 0.02; // a pixel springls cover less of than this counts as empty
const float SmoothReach = 2.6; // an exponent of 0 is a smoothstep instead, down to 0 this many widths out (the trainer's fog_math.hpp)

// Clip-space depth of something at camera depth z, as the meshes' projection has it (1 - near / z), and at the near plane
// for what's nearer: what draws a whole primitive at one depth (springls, Gaussians) is tested against the overlay with it.
float flatDepth(float z, float near) { return 2.0 * max(0.0, 1.0 - near / z) - 1.0; }
// What a pixel's alpha has to be above to show, where see-through things are dithered. own is a number of the thing's own, up to
// some thousands: what's behind another has to show independently of it, or the two don't mix as they do when they're blended.
// Quads' is interleaved gradient noise, moved by a step of each one's own: neighboring pixels get values far apart, so that a small
// blur evens them out. Over the many layers of Gaussians it shows as a weave, so theirs is random,
// and so is that of models' see-through parts: the few layers there are mustn't go by one another's.
float dither(vec2 p, float own) {
  return fract(52.9829189 * fract(dot(p + own * vec2(0.7548777, 0.5698403), vec2(0.06711056, 0.00583715))));
}
float randomDither(vec2 p, float own) {
  vec3 q = fract(vec3(p, own) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float expm1(float x) { return abs(x) < 1e-4 ? x + 0.5 * x * x : exp(x) - 1.0; }
// The normal distribution up to x, and its density: the trainer's splatCdf() and splatPdf(). Off by at most 1e-7 (Abramowitz and Stegun, 7.1.26).
float normalPdf(float x) { return 0.3989422804 * exp(-0.5 * x * x); }
float normalCdf(float x) {
  float t = 1.0 / (1.0 + 0.2316418882 * abs(x));
  float past = 0.5 * exp(-0.5 * x * x) * t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return x > 0.0 ? 1.0 - past : past;
}
// How many pixels a quad with centered edges covers, in all, at a peak of 1: the trainer's centeredSplatMass().
float centeredMass(float area, float perimeter, float w) {
  float tails = 0.3989422804 * perimeter * w + 0.5 * Pi * w * w;
  if (!(perimeter > 0.0) || !(area > 0.0)) return tails;
  float r = 2.0 * area / perimeter, q = r / w, below = normalCdf(-q), density = normalPdf(q);
  float g0 = r * below + w * (0.3989422804 - density), g1 = 0.5 * r * r * below + 0.5 * w * w * (0.5 - below - q * density);
  return area - perimeter * g0 + perimeter / r * g1 + tails;
}

// The basis, signs and order of src/raster/fog/fog_sh.hpp (and 3DGS's), for a unit direction from the eye.
void shBasis(vec3 d, out float Y[16]) {
  float x = d.x, y = d.y, z = d.z, xx = x * x, yy = y * y, zz = z * z;
  Y[0] = 0.28209479177387814;
  Y[1] = -0.4886025119029199 * y; Y[2] = 0.4886025119029199 * z; Y[3] = -0.4886025119029199 * x;
  Y[4] = 1.0925484305920792 * x * y; Y[5] = -1.0925484305920792 * y * z; Y[6] = 0.31539156525252005 * (2.0 * zz - xx - yy);
  Y[7] = -1.0925484305920792 * x * z; Y[8] = 0.5462742152960396 * (xx - yy);
  Y[9] = -0.5900435899266435 * y * (3.0 * xx - yy); Y[10] = 2.890611442640554 * x * y * z;
  Y[11] = -0.4570457994644658 * y * (4.0 * zz - xx - yy); Y[12] = 0.3731763325901154 * z * (2.0 * zz - 3.0 * xx - 3.0 * yy);
  Y[13] = -0.4570457994644658 * x * (4.0 * zz - xx - yy); Y[14] = 1.445305721320277 * z * (xx - yy);
  Y[15] = -0.5900435899266435 * x * (xx - 3.0 * yy);
}

// A clay matcap from the camera's view of a normal (x right, y down, z forward, turned toward the eye).
vec3 matcap(vec3 n) {
  vec3 light = normalize(vec3(-0.45, -0.6, -0.65)), halfway = normalize(light + vec3(0.0, 0.0, -1.0));
  float diffuse = max(dot(n, light), 0.0), fill = 0.5 + 0.15 * n.y;
  float specular = pow(max(dot(n, halfway), 0.0), 48.0), rim = pow(1.0 - abs(n.z), 3.0);
  return vec3(0.78, 0.74, 0.70) * (0.18 * fill + 0.8 * diffuse) + 0.3 * specular + 0.18 * rim;
}
// Turbo (Google's polynomial fit), from 0 (far, blue) to 1 (near, red).
vec3 turbo(float x) {
  x = clamp(x, 0.0, 1.0);
  vec4 v4 = vec4(1.0, x, x * x, x * x * x);
  vec2 v2 = v4.zw * v4.z;
  return vec3(dot(v4, vec4(0.13572138, 4.61539260, -42.66032258, 132.13108234)) + dot(v2, vec2(-152.94239396, 59.28637943)),
              dot(v4, vec4(0.09140261, 2.19418839, 4.84296658, -14.18503333)) + dot(v2, vec2(4.27729857, 2.82956604)),
              dot(v4, vec4(0.10667330, 12.64194608, -60.58204836, 110.36276771)) + dot(v2, vec2(-89.90310912, 27.34824973)));
}
uniform vec3 uWireColor;  // the wireframe's

// Matcap and Normals blend the normals in a pixel by slerp, then shade the one that comes out. Blending can't slerp, but it can add
// up, so what's see-through is drawn twice, each time "over" as colors are: first the normals, for their mean, then how far each is
// from it around the sphere, as an angle times a direction (the sphere's log map). gl-shade goes that far from the mean. For two
// normals that's slerp by their opacities; for more, about their mean on the sphere, weighted the same.
vec3 meanNormal(vec4 sum) { float l = length(sum.xyz); return l > 1e-5 * sum.a ? sum.xyz / l : vec3(0.0, 0.0, 1.0); }
#ifdef LAYER
uniform int uLayer;       // 0 the normals, 1 how far they are from their mean, 2 how much of the shading and of the lines shows
uniform sampler2D uMean;  // what 0 drew
const vec3 LineColor = vec3(0.0, 1.0, 0.0), ShadeColor = vec3(1.0, 0.0, 0.0); // 2's
vec4 layer(ivec2 pixel, vec3 normal, vec3 parts, float alpha) {
  if (uLayer == 0) return vec4(normal * alpha, alpha);
  if (uLayer == 2) return vec4(parts * alpha, alpha);
  vec3 mean = meanNormal(texelFetch(uMean, pixel, 0));
  float c = dot(mean, normal);
  vec3 away = normal - c * mean;
  float s = length(away);
  return vec4(s > 1e-6 ? away * (atan(s, c) / s * alpha) : vec3(0.0), alpha);
}
#else
#define LineColor uWireColor
#endif
// How much of a pixel a line covers: the line reaches reach (world units) from where d = 0, d is this pixel's world
// distance from there and pixel the world size of a pixel there, for antialiasing.
float lineCover(float d, float pixel, float reach) { return clamp(0.5 + (reach - d) / max(pixel, 1e-20), 0.0, 1.0); }
`;
