// Passes over the whole picture: to the canvas, the blur and the gaps' fill.
"use strict";
Shaders["gpu-resolve"] = `
@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var image: texture_2d<f32>;
#ifdef FILL
@group(0) @binding(2) var fill: texture_2d<f32>;
#endif
#ifdef ENVIRONMENT
@group(0) @binding(2) var<storage, read> pose: array<vec4f>;
@group(0) @binding(3) var environmentMap: texture_cube<f32>;
@group(0) @binding(4) var environmentSampler: sampler;
@group(0) @binding(5) var<uniform> environmentAt: vec4u;
` + Shaders["gpu-environment"] + `
#endif
@vertex
fn vertexMain(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
@fragment
fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  // Alpha is how much of the pixel is covered, and above 1 where the capture's cameras show.
  let c = textureLoad(image, vec2i(position.xy), 0);
  var behind = V.background.rgb;
#ifdef ENVIRONMENT
  let ray = vec3f((position.xy - V.lens.zw) / V.lens.xy, 1.0);
  behind = encode(clamp(toneMap(environmentToward(ray.x * V.r0.xyz + ray.y * V.r1.xyz + ray.z * V.r2.xyz, 0.0, environmentAt.x)), vec3f(0.0), vec3f(1.0)));
#endif
  var color = c.rgb + max(1.0 - c.a, 0.0) * behind;
  if (V.background.w > 0.0 && c.a >= Covered && c.a < 1.0) { color = c.rgb / c.a; }
#ifdef FILL
  let filled = textureLoad(fill, vec2i(position.xy), 0);
  if (c.a < Covered && filled.a > 0.0) { color = filled.rgb; }
#endif
  return vec4f(clamp(color, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;
Shaders["gpu-shade"] = `
// Matcap and Normals of what gpu-common's layers drew, over the capture's cameras.
@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var means: texture_2d<f32>;
@group(0) @binding(2) var aways: texture_2d<f32>;
@group(0) @binding(3) var partsShown: texture_2d<f32>;
@vertex
fn vertexMain(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
@fragment
fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let p = vec2i(position.xy);
  let sum = textureLoad(means, p, 0);
  let away = textureLoad(aways, p, 0);
  if (sum.a <= 0.0 || away.a <= 0.0) { discard; }
  var n = meanNormal(sum);
  let t = away.xyz / away.a;
  let angle = length(t);
  if (angle > 1e-6) { n = normalize(cos(angle) * n + sin(angle) / angle * t); }
  var parts = vec2f(sum.a, 0.0);
  if (V.flags.y > 0.0 || V.flags.z > 0.0) { parts = textureLoad(partsShown, p, 0).xy; }
  var color = 0.5 + 0.5 * n;
  if (V.j.w == 1.0) { color = matcap(turn(n)); }
  return vec4f(color * parts.x + V.wire.rgb * parts.y, sum.a);
}
`;
Shaders["gpu-blur"] = `
// The picture blurred along one axis by a Gaussian, as in WebGL2.
struct Blur { axis: vec2i, sigma: f32 }
@group(0) @binding(0) var<uniform> B: Blur;
@group(0) @binding(1) var image: texture_2d<f32>;
@group(0) @binding(2) var next: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(image));
  let p = vec2i(id.xy);
  if (any(p >= size)) { return; }
  var o = textureLoad(image, p, 0);
  if (o.a <= 1.01) {
    let reach = i32(ceil(4.0 * B.sigma));
    var sum = vec4f(0.0);
    var weights = 0.0;
    for (var k = -reach; k <= reach; k++) {
      let q = p + k * B.axis;
      if (any(q < vec2i(0)) || any(q >= size)) { continue; }
      let c = textureLoad(image, q, 0);
      if (c.a > 1.01) { continue; }
      let w = exp(-0.5 * f32(k * k) / (B.sigma * B.sigma));
      sum += w * c;
      weights += w;
    }
    o = sum / weights;
  }
  textureStore(next, p, o);
}
`;
Shaders["gpu-fill"] = `
// The gaps' fill, as in WebGL2: SEED it with the pixels springls cover, GROW it by a pixel, SHRINK it by a pixel. Alpha is 1 where it's filled.
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var next: texture_storage_2d<rgba16float, write>;
const Covered = 0.02;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(image));
  let p = vec2i(id.xy);
  if (any(p >= size)) { return; }
  let c = textureLoad(image, p, 0);
  var o = vec4f(0.0);
#ifdef SEED
  // The springls' own color. Alpha is above 1 where the capture's cameras show.
  if (c.a >= Covered && c.a <= 1.01) { o = vec4f(clamp(c.rgb / c.a, vec3f(0.0), vec3f(1.0)), 1.0); }
#endif
#ifndef SEED
  // Past the image's edge is the pixel itself, which neither fills nor empties it.
  let left = textureLoad(image, vec2i(max(p.x - 1, 0), p.y), 0);
  let right = textureLoad(image, vec2i(min(p.x + 1, size.x - 1), p.y), 0);
  let up = textureLoad(image, vec2i(p.x, max(p.y - 1, 0)), 0);
  let down = textureLoad(image, vec2i(p.x, min(p.y + 1, size.y - 1)), 0);
#endif
#ifdef GROW
  let sum = left + right + up + down; // empty pixels are 0
  if (c.a > 0.0 || sum.a == 0.0) { o = c; } else { o = sum / sum.a; }
#endif
#ifdef SHRINK
  if (min(min(left.a, right.a), min(up.a, down.a)) > 0.0) { o = c; }
#endif
  textureStore(next, p, o);
}
`;
