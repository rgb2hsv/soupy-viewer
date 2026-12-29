// The capture's cameras: lines and balls.
"use strict";
Shaders["gpu-overlay"] = `
// The capture's cameras: an instance is a line, line.w pixels wide, or a ball (where from.w, its radius, is more than 0).
@group(0) @binding(0) var<uniform> V: View;

struct Out {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) color: vec3f,
  @location(2) @interpolate(flat) ball: u32,
}
fn place(pixel: vec2f, z: f32) -> vec4f {
  return vec4f((pixel.x / V.size.x * 2.0 - 1.0) * z, (1.0 - pixel.y / V.size.y * 2.0) * z, z - V.depth.z, z);
}

@vertex
fn vertexMain(@builtin(vertex_index) vertex: u32, @location(0) start: vec4f, @location(1) end: vec3f, @location(2) color: vec3f) -> Out {
  let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - 1.0;
  let near = V.depth.z * 1.001;
  var o: Out;
  o.uv = corner;
  o.color = color;
  o.ball = select(0u, 1u, start.w > 0.0);
  o.position = vec4f(2.0, 2.0, 2.0, 1.0);
  var a = toCamera(start.xyz);
  if (o.ball == 1u) {
    if (a.z < near) { return o; }
    let radius = clamp(start.w * V.lens.x / a.z, V.line.w, 4.0 * V.line.w); // 2 to 8 times as wide as the lines
    o.position = place(V.lens.xy * a.xy / a.z + V.lens.zw + corner * radius, a.z);
    return o;
  }
  var b = toCamera(end);
  if (a.z < near && b.z < near) { return o; }
  if (a.z < near) { a = mix(a, b, (near - a.z) / (b.z - a.z)); }
  else if (b.z < near) { b = mix(b, a, (near - b.z) / (a.z - b.z)); }
  let p = V.lens.xy * a.xy / a.z + V.lens.zw;
  let q = V.lens.xy * b.xy / b.z + V.lens.zw;
  let size = length(q - p);
  let along = select(vec2f(1.0, 0.0), (q - p) / max(size, 1e-6), size > 1e-6);
  let side = vec2f(-along.y, along.x) * corner.y * 0.5 * V.line.w;
  if (corner.x < 0.0) { o.position = place(p + side, a.z); } else { o.position = place(q + side, b.z); }
  return o;
}

@fragment
fn fragmentMain(i: Out) -> @location(0) vec4f {
  var light = 1.0;
  if (i.ball == 1u) {
    let r2 = dot(i.uv, i.uv);
    if (r2 > 1.0) { discard; }
    light = 0.3 + 0.7 * max(dot(vec3f(i.uv.x, -i.uv.y, sqrt(1.0 - r2)), normalize(vec3f(0.3, 0.5, 1.0))), 0.0); // as the viewer's
  }
  return vec4f(i.color * light, 2.0); // where it shows, alpha stays above 1: the gaps' fill leaves it alone
}
`;
