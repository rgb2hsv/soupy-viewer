// Meshes, with TEXTURED defined, their textured parts, and with MESHLETS defined, meshlets.
"use strict";
Shaders["gpu-mesh"] = `
@group(0) @binding(0) var<uniform> V: View;
#ifdef TEXTURED
@group(0) @binding(1) var picture: texture_2d<f32>;
@group(0) @binding(2) var smoothly: sampler;
#endif

struct In {
  @builtin(vertex_index) vertex: u32,
  @location(0) position: vec3f,
  @location(1) color: vec4f,  // RGB, and in A which of the triangle's edges are its polygon's (bit i: the edge facing corner i)
  @location(2) normal: vec4f, // 0 where the file has none
#ifdef TEXTURED
  @location(3) uv: vec2f,
#endif
#ifdef MESHLETS
  @location(3) uv: vec2f,     // bits 3 to 5 of the color's A: which edges are the meshlet's
#endif
}
struct Out {
  @builtin(position) position: vec4f,
  @location(0) world: vec3f,
  @location(1) color: vec3f,
  @location(2) normal: vec3f,
  @location(3) bary: vec3f,
  @location(4) depth: f32,
  @location(5) @interpolate(flat) edges: u32,
#ifdef TEXTURED
  @location(6) uv: vec2f,
#endif
#ifdef MESHLETS
  @location(6) uv: vec2f,
  @location(7) @interpolate(flat) triangle: u32,
#endif
}
#ifdef MESHLETS
fn hashColor(v: u32) -> vec3f {
  var x = v;
  x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u;
  return vec3f(f32(x & 255u), f32((x >> 8u) & 255u), f32((x >> 16u) & 255u)) / 255.0 * 0.75 + 0.25;
}
// meshlet-viewer's light, up and to the left behind the eye, for a normal from the camera.
fn meshletLight(n: vec3f, toEye: vec3f) -> f32 {
  return 0.12 + 0.68 * max(dot(n, normalize(vec3f(-0.5, -0.7, -0.6))), 0.0) + 0.25 * max(dot(n, toEye), 0.0);
}
// meshlet-viewer's UV grid: how much of the pixel a line covers, and a faint checker's shade; both fade out where cells
// are smaller than a few pixels.
fn uvGrid(p: vec2f, size: vec2f) -> vec2f {
  let pixel = max(size, vec2f(1e-6));
  let line = clamp(1.125 - abs(fract(p + 0.5) - 0.5) / pixel, vec2f(0.0), vec2f(1.0));
  let fade = clamp(1.5 - 4.0 * max(pixel.x, pixel.y), 0.0, 1.0);
  let sum = floor(p.x) + floor(p.y);
  return vec2f(max(line.x, line.y) * fade, 1.0 - 0.1 * (sum - 2.0 * floor(0.5 * sum)) * fade);
}
#endif

@vertex
fn vertexMain(v: In) -> Out {
  var o: Out;
  let t = toCamera(v.position);
  o.world = v.position;
  o.depth = t.z;
  o.color = v.color.rgb;
  o.normal = v.normal.xyz;
  let corner = v.vertex % 3u;
  o.bary = vec3f(f32(corner == 0u), f32(corner == 1u), f32(corner == 2u));
  o.edges = u32(v.color.a * 255.0 + 0.5);
#ifdef TEXTURED
  o.uv = v.uv;
#endif
#ifdef MESHLETS
  o.uv = v.uv;
  o.triangle = v.vertex / 3u;
#endif
  // Pixels from the top left, as the splats number them; depth 1 - near / z (no far plane), w = z for perspective.
  let pixel = V.lens.xy * t.xy + V.lens.zw * t.z;
  o.position = vec4f(pixel.x / V.size.x * 2.0 - t.z, t.z - pixel.y / V.size.y * 2.0, t.z - V.depth.z, t.z);
  return o;
}

@fragment
fn fragmentMain(i: Out) -> @location(0) vec4f {
  let wx = dpdx(i.world);
  let wy = dpdy(i.world);
  let flatNormal = cross(wx, wy);
  // World distances to the edges: barycentric coordinates are affine in the triangle's plane, so their world gradient
  // comes from the screen derivatives, and its length is 1 over the altitude.
  let a = dot(wx, wx);
  let b = dot(wx, wy);
  let c = dot(wy, wy);
  let det = max(a * c - b * b, 1e-30);
  let bx = dpdx(i.bary);
  let by = dpdy(i.bary);
  let altitude = inverseSqrt(max((c * bx * bx - 2.0 * b * bx * by + a * by * by) / det, vec3f(1e-30)));
  let toEdge = i.bary * altitude;
  let pixel = fwidth(i.bary) * altitude;
#ifdef TEXTURED
  let textured = textureSample(picture, smoothly, i.uv).rgb;
#endif
#ifdef MESHLETS
  let uvPixel = fwidth(i.uv) * V.meshlet.y;
#endif
  var n = normalize(select(flatNormal, i.normal, dot(i.normal, i.normal) > 0.25));
  if (dot(n, V.eye.xyz - i.world) < 0.0) { n = -n; }
  let mode = u32(V.j.w);
  var color: vec3f;
  if (mode == 2u) { color = 0.5 + 0.5 * n; }
  else if (mode == 3u) { color = depthColor(i.depth); }
#ifdef MESHLETS
  else if (mode == 0u || mode == 4u) {
    let light = meshletLight(normalize(turn(n)), normalize(turn(V.eye.xyz - i.world)));
    if (mode == 0u) { color = i.color * mix(0.62, 1.0, clamp(light, 0.0, 1.0)); } else { color = hashColor(i.triangle) * light; }
  }
#endif
#ifdef TEXTURED
  else if (mode == 0u) { color = textured; }
#endif
  else if (mode == 0u && V.flags.w > 0.0) { color = i.color; }
  else { color = matcap(normalize(turn(n))); }
#ifdef MESHLETS
  if (V.meshlet.y > 0.0) {
    let grid = uvGrid(i.uv * V.meshlet.y, uvPixel);
    color = mix(color * grid.y, vec3f(0.0), grid.x * 0.75);
  }
  // Black, as meshlet-viewer's: the triangles' lines, lighter, then the meshlets' outlines over them.
  var cover = 0.0;
  var around = 0.0;
  for (var k = 0u; k < 3u; k++) {
    if (V.flags.z > 0.0) { cover = max(cover, lineCover(toEdge[k], pixel[k], 0.5 * V.line.x)); }
    if (V.meshlet.x > 0.0 && (i.edges & (8u << k)) != 0u) { around = max(around, lineCover(toEdge[k], pixel[k], 0.5 * V.meshlet.x)); }
  }
  return vec4f(color * (1.0 - 0.75 * cover) * (1.0 - around), 1.0);
#endif
#ifndef MESHLETS
  if (V.flags.z > 0.0) {
    var cover = 0.0;
    for (var k = 0u; k < 3u; k++) {
      if ((i.edges & (1u << k)) != 0u) { cover = max(cover, lineCover(toEdge[k], pixel[k], 0.5 * V.line.x)); } // half from each side of a shared edge
    }
    color = mix(color, WireColor, cover);
  }
  return vec4f(color, 1.0);
#endif
}
`;
// Half of a texture's level, as the next.
Shaders["gpu-halve"] = `
@group(0) @binding(0) var level: texture_2d<f32>;
@group(0) @binding(1) var smoothly: sampler;
struct Out { @builtin(position) position: vec4f, @location(0) uv: vec2f }

@vertex
fn vertexMain(@builtin(vertex_index) k: u32) -> Out {
  let uv = vec2f(f32(k & 1u), f32(k >> 1u)) * 2.0;
  return Out(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}
@fragment
fn fragmentMain(i: Out) -> @location(0) vec4f { return textureSample(level, smoothly, i.uv); }
`;
