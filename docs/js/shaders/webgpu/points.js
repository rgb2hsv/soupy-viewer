// Point clouds.
"use strict";
Shaders["gpu-points"] = `
@group(0) @binding(0) var<uniform> V: View;

struct In {
  @builtin(vertex_index) vertex: u32,
  @location(0) position: vec3f,  // a point's, one each instance
  @location(1) color: vec4f,
  @location(2) normal: vec4f,    // 0 where the file has none
  @location(3) radius: f32,      // over the typical one, which is line.y
}
struct Out {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) color: vec3f,
  @location(2) normal: vec3f,
  @location(3) center: vec3f,
  @location(4) radius: f32,
}

@vertex
fn vertexMain(v: In) -> Out {
  var o: Out;
  let t = toCamera(v.position);
  // A square facing the camera, or across a surfel's normal, at least 1.5 pixels across.
  let radius = max(V.line.y * v.radius, 0.75 * t.z / V.lens.x);
  let corner = vec2f(f32(v.vertex & 1u), f32(v.vertex >> 1u)) * 2.0 - 1.0;
  o.uv = corner;
  o.color = v.color.rgb;
  o.normal = v.normal.xyz;
  o.center = t;
  o.radius = radius;
  var c = vec3f(t.xy + corner * radius, t.z);
  if (u32(V.line.z) == 3u && dot(v.normal.xyz, v.normal.xyz) > 0.25) {
    let n = normalize(turn(v.normal.xyz));
    let a = normalize(cross(n, select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), abs(n.z) < 0.9)));
    c = t + radius * (corner.x * a + corner.y * cross(n, a));
    o.center = c;  // where on the surfel the pixel is
  }
  let pixel = V.lens.xy * c.xy + V.lens.zw * c.z;
  o.position = vec4f(pixel.x / V.size.x * 2.0 - c.z, c.z - pixel.y / V.size.y * 2.0, c.z - V.depth.z, c.z);
  return o;
}

struct Fragment {
  @location(0) color: vec4f,
  @builtin(frag_depth) depth: f32,
}

@fragment
fn fragmentMain(i: Out) -> Fragment {
  let r2 = dot(i.uv, i.uv);
  let r = sqrt(r2);
  let pixel = fwidth(r) * i.radius;  // before the discard: derivatives need every pixel of the quad
  if (r2 > 1.0) { discard; }
  // line.z: 0 a disc, at its point's depth; 1 a right cone under each point (its tip the point, toward the camera's
  // plane), as far behind its tip as it is out from its axis (45°), so where cones meet the nearer wins; 2 a sphere,
  // its front in front of its center, so spheres meet where they intersect; 3 a surfel.
  let shape = u32(V.line.z);
  let cone = shape == 1u;
  var z = i.center.z;
  if (cone) { z += r * i.radius; } else if (shape == 2u) { z -= sqrt(max(0.0, 1.0 - r2)) * i.radius; }
  // As the camera sees it: the file's normal, turned toward the eye, else a sphere's or the cone's.
  var n: vec3f;
  if (dot(i.normal, i.normal) > 0.25) {
    n = normalize(turn(i.normal));
    if (dot(n, i.center) > 0.0) { n = -n; }
  } else if (cone) {
    n = select(vec3f(0.0, 0.0, -1.0), normalize(vec3f(i.uv / max(r, 1e-4), -1.0)), r > 1e-4);
  } else { n = vec3f(i.uv, -sqrt(max(0.0, 1.0 - r2))); }
  let mode = u32(V.j.w);
  var color: vec3f;
  if (mode == 2u) { color = 0.5 + 0.5 * (V.r0.xyz * n.x + V.r1.xyz * n.y + V.r2.xyz * n.z); }  // in world space
  else if (mode == 3u) { color = depthColor(z); }
  else if (mode == 0u && V.flags.w > 0.0) { color = i.color; }
  else { color = matcap(n); }
  if (V.flags.z > 0.0) { color = mix(color, V.wire.rgb, lineCover((1.0 - r) * i.radius, pixel, V.line.x)); }
  var o: Fragment;
  o.color = vec4f(color, 1.0);
  // As the vertex shader's projection has it at the disc. A surfel's sinks a little toward its edge, so of those that overlap in
  // one surface the one with the nearest center shows, whatever their order.
  o.depth = 1.0 - V.depth.z / select(z, z + 0.1 * r2 * i.radius, shape == 3u);
  return o;
}
`;
