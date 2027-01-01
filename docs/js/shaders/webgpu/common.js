// What each WebGPU shader of a scene is put after.
"use strict";
Shaders["gpu-common"] = `
struct View {
  r0: vec4f, r1: vec4f, r2: vec4f, t: vec4f, // world to camera: rows of R, and T
  eye: vec4f,
  lens: vec4f,                               // fx, fy, cx, cy in pixels (pixel centers at +0.5)
  size: vec4f,                               // width, height, sigma, exponent
  shape: vec4f,                              // blur, opacity, beyond, bases (1, 4, 9 or 16)
  j: vec4f,                                  // makeFogConst's j[0..2], shading (0 color, 1 matcap, 2 normals, 3 depth, 5 to 9 what a quad stores)
  flags: vec4f,                              // colors past 0 to 1, outline cells, wireframe, the mesh has colors (or some of a soup's pages aren't in yet)
  depth: vec4f,                              // the range the depth (or area) shading spans, the mesh's near plane, the step of over
  counts: vec4u,                             // springls or Gaussians, workgroups across, harmonics texels a Gaussian, whether springls' colors blend between cells
  line: vec4f,                               // the wireframe's width in world units, a point's radius, its shape (0 disc, 1 cone, 2 sphere, 3 surfel), the overlay's lines' width in pixels
  meshlet: vec4f,                            // the meshlets' outlines' width, the UV grid's cells a unit (each 0: off), whether a model's see-through parts are dithered, for how many springls there's room before their cells' sizes (0: they have none)
  background: vec4f,                         // and whether springls' colors are divided by how much they cover
  wire: vec4f,                               // the wireframe's color, and whether quads' edges are centered
}

const Near = 0.01;
const Pi = 3.141592653589793;
const Cutoff = 4.5;
const FlatNear = 0.2; // 2DGS's: how near its splats are drawn, and their least deviation, in pixels
const FlatLeast = 0.70710678;
const TexturedReach = 3.33; // GStex's and Texture-GS's splats, in deviations: at the most opaque, where their alpha is 1/255
const Covered = 0.02; // a pixel springls cover less of than this counts as empty (gpu-fill has it too)
const SmoothReach = 2.6; // an exponent of 0 is a smoothstep instead, down to 0 this many widths out (the trainer's fog_math.hpp)

// How much of a pixel a line covers: the line reaches reach (world units) from where d = 0, d is this pixel's world
// distance from there and pixel the world size of a pixel there, for antialiasing.
fn lineCover(d: f32, pixel: f32, reach: f32) -> f32 { return clamp(0.5 + (reach - d) / max(pixel, 1e-20), 0.0, 1.0); }

fn toCamera(w: vec3f) -> vec3f { return vec3f(dot(V.r0.xyz, w), dot(V.r1.xyz, w), dot(V.r2.xyz, w)) + V.t.xyz; }
fn turn(w: vec3f) -> vec3f { return vec3f(dot(V.r0.xyz, w), dot(V.r1.xyz, w), dot(V.r2.xyz, w)); }
// What a pixel's alpha has to be above to show, where see-through things are dithered, as in WebGL2.
fn dither(p: vec2f, own: f32) -> f32 {
  return fract(52.9829189 * fract(dot(p + own * vec2f(0.7548777, 0.5698403), vec2f(0.06711056, 0.00583715))));
}
fn randomDither(p: vec2f, own: f32) -> f32 {
  var q = fract(vec3f(p, own) * vec3f(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
fn expm1(x: f32) -> f32 { if (abs(x) < 1e-4) { return x + 0.5 * x * x; } return exp(x) - 1.0; }
// The normal distribution up to x, and its density: the trainer's splatCdf() and splatPdf(). Off by at most 1e-7 (Abramowitz and Stegun, 7.1.26).
fn normalPdf(x: f32) -> f32 { return 0.3989422804 * exp(-0.5 * x * x); }
fn normalCdf(x: f32) -> f32 {
  let t = 1.0 / (1.0 + 0.2316418882 * abs(x));
  let past = 0.5 * exp(-0.5 * x * x) * t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return select(past, 1.0 - past, x > 0.0);
}
// How many pixels a quad with centered edges covers, in all, at a peak of 1: the trainer's centeredSplatMass().
fn centeredMass(area: f32, perimeter: f32, w: f32) -> f32 {
  let tails = 0.3989422804 * perimeter * w + 0.5 * Pi * w * w;
  if (!(perimeter > 0.0) || !(area > 0.0)) { return tails; }
  let r = 2.0 * area / perimeter;
  let q = r / w;
  let below = normalCdf(-q);
  let density = normalPdf(q);
  let g0 = r * below + w * (0.3989422804 - density);
  let g1 = 0.5 * r * r * below + 0.5 * w * w * (0.5 - below - q * density);
  return area - perimeter * g0 + perimeter / r * g1 + tails;
}

// The basis, signs and order of src/raster/fog/fog_sh.hpp (and 3DGS's), for a unit direction from the eye.
fn shBasis(d: vec3f) -> array<f32, 16> {
  let x = d.x; let y = d.y; let z = d.z; let xx = x * x; let yy = y * y; let zz = z * z;
  return array<f32, 16>(0.28209479177387814,
    -0.4886025119029199 * y, 0.4886025119029199 * z, -0.4886025119029199 * x,
    1.0925484305920792 * x * y, -1.0925484305920792 * y * z, 0.31539156525252005 * (2.0 * zz - xx - yy),
    -1.0925484305920792 * x * z, 0.5462742152960396 * (xx - yy),
    -0.5900435899266435 * y * (3.0 * xx - yy), 2.890611442640554 * x * y * z, -0.4570457994644658 * y * (4.0 * zz - xx - yy),
    0.3731763325901154 * z * (2.0 * zz - 3.0 * xx - 3.0 * yy), -0.4570457994644658 * x * (4.0 * zz - xx - yy),
    1.445305721320277 * z * (xx - yy), -0.5900435899266435 * x * (xx - 3.0 * yy));
}
fn matcap(n: vec3f) -> vec3f {
  let light = normalize(vec3f(-0.45, -0.6, -0.65));
  let halfway = normalize(light + vec3f(0.0, 0.0, -1.0));
  let diffuse = max(dot(n, light), 0.0);
  let fill = 0.5 + 0.15 * n.y;
  let specular = pow(max(dot(n, halfway), 0.0), 48.0);
  let rim = pow(1.0 - abs(n.z), 3.0);
  return vec3f(0.78, 0.74, 0.70) * (0.18 * fill + 0.8 * diffuse) + 0.3 * specular + 0.18 * rim;
}
fn turbo(t: f32) -> vec3f {
  let x = clamp(t, 0.0, 1.0);
  let v4 = vec4f(1.0, x, x * x, x * x * x);
  let v2 = v4.zw * v4.z;
  return vec3f(dot(v4, vec4f(0.13572138, 4.61539260, -42.66032258, 132.13108234)) + dot(v2, vec2f(-152.94239396, 59.28637943)),
               dot(v4, vec4f(0.09140261, 2.19418839, 4.84296658, -14.18503333)) + dot(v2, vec2f(4.27729857, 2.82956604)),
               dot(v4, vec4f(0.10667330, 12.64194608, -60.58204836, 110.36276771)) + dot(v2, vec2f(-89.90310912, 27.34824973)));
}
// Matcap and Normals blend the normals in a pixel by slerp, in layers, as in WebGL2: the normals (MEAN), how far each is from
// their mean around the sphere (AWAY), and how much of the shading and of the lines shows (PARTS).
fn meanNormal(sum: vec4f) -> vec3f {
  let l = length(sum.xyz);
  if (l > 1e-5 * sum.a) { return sum.xyz / l; }
  return vec3f(0.0, 0.0, 1.0);
}
#ifdef LAYER
fn lineColor() -> vec3f { return vec3f(0.0, 1.0, 0.0); } // PARTS's
const ShadeColor = vec3f(1.0, 0.0, 0.0);
#endif
#ifndef LAYER
fn lineColor() -> vec3f { return V.wire.rgb; }
#endif
#ifdef MEAN
fn layer(pixel: vec2i, normal: vec3f, parts: vec3f, alpha: f32) -> vec4f { return vec4f(normal * alpha, alpha); }
#endif
#ifdef AWAY
@group(1) @binding(0) var means: texture_2d<f32>; // what MEAN drew
fn layer(pixel: vec2i, normal: vec3f, parts: vec3f, alpha: f32) -> vec4f {
  let mean = meanNormal(textureLoad(means, pixel, 0));
  let c = dot(mean, normal);
  let away = normal - c * mean;
  let s = length(away);
  if (s <= 1e-6) { return vec4f(0.0, 0.0, 0.0, alpha); }
  return vec4f(away * (atan2(s, c) / s * alpha), alpha);
}
#endif
#ifdef PARTS
fn layer(pixel: vec2i, normal: vec3f, parts: vec3f, alpha: f32) -> vec4f { return vec4f(parts * alpha, alpha); }
#endif
fn depthColor(z: f32) -> vec3f { return turbo(1.0 - (z - V.depth.x) / max(V.depth.y - V.depth.x, 1e-9)); }
// Pixel x, y (from the top left, whole numbers at their centers) to clip space, for a primitive drawn whole at camera
// depth z: tested against the overlay at the depth the meshes' projection has there, or at the near plane if it's nearer.
fn clipAt(at: vec2f, z: f32) -> vec4f {
  return vec4f((at.x + 0.5) / V.size.x * 2.0 - 1.0, 1.0 - (at.y + 0.5) / V.size.y * 2.0, max(0.0, 1.0 - V.depth.z / z), 1.0);
}
`;
