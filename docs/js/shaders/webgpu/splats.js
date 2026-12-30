// Gaussians.
"use strict";
Shaders["gpu-splat"] = `
@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var<storage, read> splat: array<vec4f>;  // 4 a Gaussian, as in WebGL2's texture
@group(0) @binding(2) var<storage, read> shHalf: array<vec4u>; // the rest of the harmonics: 8 half floats each, counts.z a Gaussian
@group(0) @binding(3) var<storage, read> order: array<u32>;    // far to near

struct Out {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) mean: vec2f,
  @location(1) @interpolate(flat) conic: vec3f,
  @location(2) @interpolate(flat) opacityDepth: vec2f,
  @location(3) @interpolate(flat) color: vec3f,
  @location(4) @interpolate(flat) normal: vec3f,
  @location(5) @interpolate(flat) normalCamera: vec3f,
  @location(6) @interpolate(flat) own: f32, // for its dithering
}

@vertex
fn vertexMain(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Out {
  var o: Out;
  o.position = vec4f(2.0, 2.0, 2.0, 1.0);
#ifdef OPAQUE
  let id = instance; // in any order: each is tested at its center's depth, which they're otherwise sorted by
#endif
#ifndef OPAQUE
  let id = order[instance];
#endif
  o.own = f32(id & 4095u);
  let base = id * 4u;
  let a0 = splat[base];
  let a1 = splat[base + 1u];
  let a2 = splat[base + 2u];
  let a3 = splat[base + 3u];
  let t = toCamera(a0.xyz);
  if (t.z < Near) { return o; }
  // 3DGS's projection: the Jacobian at the center (clamped a little past the view, as 3DGS clamps it), then blur.
  let fx = V.lens.x;
  let fy = V.lens.y;
  let limX = 1.3 * max(V.lens.z, V.size.x - V.lens.z) / fx;
  let limY = 1.3 * max(V.lens.w, V.size.y - V.lens.w) / fy;
  let tx = clamp(t.x / t.z, -limX, limX) * t.z;
  let ty = clamp(t.y / t.z, -limY, limY) * t.z;
  let m0 = (fx / t.z) * V.r0.xyz - (fx * tx / (t.z * t.z)) * V.r2.xyz;
  let m1 = (fy / t.z) * V.r1.xyz - (fy * ty / (t.z * t.z)) * V.r2.xyz;
  let S = mat3x3f(a1.x, a1.y, a1.z, a1.y, a1.w, a2.x, a1.z, a2.x, a2.y);
  let s0 = S * m0;
  let s1 = S * m1;
  let a = dot(m0, s0) + V.shape.x;
  let b = dot(m0, s1);
  let c = dot(m1, s1) + V.shape.x;
  let det = a * c - b * b;
  if (!(det > 0.0)) { return o; }
  o.conic = vec3f(c, -b, a) / det;
  let mid = 0.5 * (a + c);
  let radius = ceil(3.0 * sqrt(mid + sqrt(max(0.1, mid * mid - det))));
  o.mean = vec2f(fx * t.x / t.z + V.lens.z - 0.5, fy * t.y / t.z + V.lens.w - 0.5);
  let low = o.mean - radius;
  let high = o.mean + radius;
  if (high.x < -0.5 || high.y < -0.5 || low.x > V.size.x || low.y > V.size.y) { return o; }
  o.opacityDepth = vec2f(a0.w * V.shape.y, t.z);
  var normal = vec3f(a2.z, a2.w, a3.w);
  if (dot(normal, V.eye.xyz - a0.xyz) < 0.0) { normal = -normal; }
  o.normal = normal;
  o.normalCamera = turn(normal);
  var color = a3.rgb;
  let bases = u32(V.shape.w);
  if (bases > 1u) {
    let texels = V.counts.z;
    var h: array<f32, 48>;
    for (var k = 0u; k < texels; k++) {
      var q = shHalf[id * texels + k];
      for (var j = 0u; j < 4u; j++) {
        let two = unpack2x16float(q[j]);
        h[k * 8u + j * 2u] = two.x;
        h[k * 8u + j * 2u + 1u] = two.y;
      }
    }
    var Y = shBasis(normalize(a0.xyz - V.eye.xyz));
    for (var b = 1u; b < bases; b++) { color += vec3f(h[(b - 1u) * 3u], h[(b - 1u) * 3u + 1u], h[(b - 1u) * 3u + 2u]) * Y[b]; }
  }
  o.color = max(color, vec3f(0.0));
  o.position = clipAt(vec2f(select(low.x, high.x, (vertex & 1u) != 0u), select(low.y, high.y, (vertex & 2u) != 0u)), t.z);
  return o;
}

@fragment
fn fragmentMain(i: Out) -> @location(0) vec4f {
  let d = i.mean - (i.position.xy - 0.5);
  let power = -0.5 * (i.conic.x * d.x * d.x + i.conic.z * d.y * d.y) - i.conic.y * d.x * d.y;
  let sigmas = sqrt(max(-2.0 * power, 0.0));
  let sigmasSlope = length(vec2f(dpdx(sigmas), dpdy(sigmas)));
  if (power > 0.0) { discard; }
  var alpha = min(0.999, i.opacityDepth.x * exp(power));
  let mode = u32(V.j.w);
  var color = i.color;
  if (mode == 1u) { color = matcap(normalize(i.normalCamera)); }
  else if (mode == 2u) { color = 0.5 + 0.5 * normalize(i.normal); }
  else if (mode == 3u) { color = depthColor(i.opacityDepth.y); }
#ifdef LAYER
  color = ShadeColor;
#endif
  if (V.flags.z > 0.0) {
    // The 2-sigma ellipse, the wireframe's width: pixels from it, in world units at the Gaussian's depth.
    let pixel = i.opacityDepth.y / V.lens.x;
    let cover = lineCover(abs(sigmas - 2.0) / max(sigmasSlope, 1e-20) * pixel, pixel, 0.5 * V.line.x);
    color = mix(color, LineColor, cover);
    alpha = mix(alpha, max(alpha, 0.9), cover);
  }
#ifdef OPAQUE
  if (alpha <= dither(i.position.xy - 0.5, i.own)) { discard; } // how see-through it is comes from how many of its pixels are there
  alpha = 1.0;
#endif
  if (alpha < 1.0 / 255.0) { discard; }
#ifdef LAYER
  return layer(vec2i(i.position.xy), normalize(i.normal), color, alpha);
#endif
#ifndef LAYER
  return vec4f(color * alpha, alpha);
#endif
}
`;
