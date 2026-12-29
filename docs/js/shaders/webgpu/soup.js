// Springls.
"use strict";
Shaders["gpu-soup"] = `
@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var<storage, read> poly: array<vec4f>;  // 6 a springl, as in WebGL2's texture
@group(0) @binding(2) var<storage, read> sh: array<vec4f>;    // 15 a side with harmonics
@group(0) @binding(3) var<storage, read> order: array<u32>;   // far to near
@group(0) @binding(4) var atlas: texture_2d_array<f32>;
@group(0) @binding(5) var over: texture_2d_array<i32>;

struct Out {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) c0: vec3f,
  @location(1) @interpolate(flat) c1: vec3f,
  @location(2) @interpolate(flat) c2: vec3f,
  @location(3) @interpolate(flat) c3: vec3f,
  @location(4) @interpolate(flat) shape: vec2f,
  @location(5) @interpolate(flat) tile: vec4f,
  @location(6) @interpolate(flat) harmonic: vec3f,
  @location(7) @interpolate(flat) p0: vec3f,
  @location(8) @interpolate(flat) e0: vec3f,
  @location(9) @interpolate(flat) e1: vec3f,
  @location(10) @interpolate(flat) normal: vec3f,
  @location(11) @interpolate(flat) normalCamera: vec3f,
}

@vertex
fn vertexMain(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Out {
  var o: Out;
  o.position = vec4f(2.0, 2.0, 2.0, 1.0); // culled until it's known to show
  let base = order[instance] * 6u;
  let t0 = poly[base];
  let center = t0.xyz;
  let o0 = poly[base + 1u].xyz;
  let o1 = poly[base + 2u].xyz;
  let tau0 = t0.w * V.shape.y;
  var w = array<vec3f, 4>(center + o0, center + o1, center - o0, center - o1);
  var v: array<vec3f, 4>;
  for (var k = 0; k < 4; k++) {
    v[k] = toCamera(w[k]);
    if (v[k].z < Near) { return o; } // the trainer clips at the near plane; a springl that reaches it is left out here
  }
  // The side the eye sees (gridBack).
  let normal = normalize(cross(w[1] - w[0], w[3] - w[0]));
  let back = dot(normal, V.eye.xyz - w[0]) < 0.0;
  o.normal = select(normal, -normal, back);
  o.normalCamera = turn(o.normal);
  o.tile = select(poly[base + 3u], poly[base + 4u], back);
  let rows = poly[base + 5u];
  let row = select(rows.x, rows.y, back);
  let bases = u32(V.shape.w);
  o.harmonic = vec3f(0.0);
  if (row >= 0.0 && bases > 1u) {
    var Y = shBasis(normalize(center - V.eye.xyz));
    for (var b = 1u; b < bases; b++) { o.harmonic += sh[u32(row) * 15u + b - 1u].xyz * Y[b]; }
  }

  // projectPolygon.
  var face = 0.0;
  var surface = 0.0;
  var middle = vec3f(0.0);
  for (var k = 1; k < 3; k++) {
    let a = v[k] - v[0];
    let b = v[k + 1] - v[0];
    let size = 0.5 * length(cross(a, b));
    face += size / (v[0].z * v[k].z * v[k + 1].z);
    surface += size;
    middle += size * (v[0] + v[k] + v[k + 1]) / 3.0;
  }
  if (surface > 0.0) { middle = middle / surface; } else { middle = 0.25 * (v[0] + v[1] + v[2] + v[3]); }
  let z = max(middle.z, Near);
  let distance = max(length(middle), Near);
  var pixel: array<vec2f, 4>;
  for (var k = 0; k < 4; k++) { pixel[k] = V.lens.xy * v[k].xy / v[k].z; }
  var area = 0.0;
  var perimeter2 = 0.0;
  var perimeter3 = 0.0;
  for (var k = 0; k < 4; k++) {
    let next = (k + 1) % 4;
    let a = pixel[k] - pixel[0];
    let b = pixel[next] - pixel[0];
    area += 0.5 * (a.x * b.y - a.y * b.x);
    perimeter2 += length(pixel[next] - pixel[k]);
    perimeter3 += length(v[next] - v[k]);
  }
  let flip = area < 0.0;
  area = abs(area);
  let sigma = V.size.z;
  let pixelScale = V.lens.x * V.lens.y * distance;
  let edges = sigma * (Pi * V.j.y * perimeter3 + 4.0 * Pi * V.j.z * sigma) / (z * z * z);
  let total = pixelScale * (face + edges / (2.0 * V.j.x));
  let focalSigma = sigma * 0.5 * (V.lens.x + V.lens.y);
  let wide = sqrt(focalSigma * focalSigma / (z * z) + V.shape.x);
  let k = select(V.j.xy, vec2f(0.5 * SmoothReach, 0.15 * SmoothReach * SmoothReach), V.size.w == 0.0);
  let peak = total / (area + perimeter2 * wide * k.x + 2.0 * Pi * k.y * wide * wide);
  o.shape = vec2f(peak * tau0, focalSigma);

  var low = vec2f(1e30);
  var high = vec2f(-1e30);
  var most = 0.0;
  var corner: array<vec3f, 4>;
  for (var k = 0; k < 4; k++) {
    let source = select(k, 3 - k, flip);
    let p = pixel[source] + V.lens.zw - 0.5;
    corner[k] = vec3f(p, 1.0 / v[source].z);
    low = min(low, p);
    high = max(high, p);
    most = max(most, 1.0 / v[source].z);
  }
  o.c0 = corner[0]; o.c1 = corner[1]; o.c2 = corner[2]; o.c3 = corner[3];
  let widest = sqrt(focalSigma * most * focalSigma * most + V.shape.x);
  var reach = widest * SmoothReach + 1.0;
  if (V.size.w != 0.0) { reach = widest * pow(2.0 * Cutoff, 1.0 / V.size.w) + 1.0; }
  low -= vec2f(reach);
  high += vec2f(reach);
  if (high.x < -0.5 || high.y < -0.5 || low.x > V.size.x || low.y > V.size.y) { return o; }
  o.position = clipAt(vec2f(select(low.x, high.x, (vertex & 1u) != 0u), select(low.y, high.y, (vertex & 2u) != 0u)), z);
  o.p0 = v[0];
  o.e0 = v[1] - v[0];
  o.e1 = v[3] - v[0];
  return o;
}

fn planeHit(i: Out, d: vec3f) -> vec3f {
  let n = cross(i.e0, i.e1);
  let q = dot(n, d);
  let h = dot(n, i.p0);
  if (q != 0.0 && h / q > 0.0) { return d * (h / q); }
  return i.p0 + (d - n * (q / dot(n, n))) * 1e6;
}
fn gridUV(i: Out, hit: vec3f, beyond: f32) -> vec2f {
  let o = hit - i.p0;
  let l0 = length(i.e0);
  let l1 = length(i.e1);
  return vec2f((dot(o, i.e0) / l0 + beyond) / (l0 + 2.0 * beyond), (dot(o, i.e1) / l1 + beyond) / (l1 + 2.0 * beyond));
}

// A cell's color, at least 0, as the trainer has it before it blends them. Past the grid it's the outer cell's.
fn cellColor(tile: vec4f, harmonic: vec3f, cell: vec2i) -> vec3f {
  let texel = vec2i(tile.zw) + 1 + clamp(cell, vec2i(0), vec2i(i32(tile.x) - 1));
  let layer = i32(tile.y);
  var color = textureLoad(atlas, texel, layer, 0).rgb;
  if (V.flags.x > 0.0) { color += vec3f(textureLoad(over, texel, layer, 0).rgb) * V.depth.w; }
  return max(color + harmonic, vec3f(0.0));
}

@fragment
fn fragmentMain(i: Out) -> @location(0) vec4f {
  let p = i.position.xy - 0.5; // from the top left, whole numbers at pixel centers, as the trainer numbers them
  let n = max(i32(i.tile.x), 1);
  let hit = planeHit(i, vec3f((p.x - (V.lens.z - 0.5)) / V.lens.x, (p.y - (V.lens.w - 0.5)) / V.lens.y, 1.0));
  let uv = gridUV(i, hit, V.shape.z) * f32(n);
  let uvWidth = fwidth(uv);
  // The hit's world distance to the rectangle's edges, in its plane (before any discard, for the derivative).
  let o = hit - i.p0;
  let l0 = length(i.e0);
  let l1 = length(i.e1);
  let s0 = dot(o, i.e0) / l0;
  let s1 = dot(o, i.e1) / l1;
  let toEdge = min(min(s0, l0 - s0), min(s1, l1 - s1));
  let edgePixel = fwidth(toEdge);

  var corners = array<vec3f, 4>(i.c0, i.c1, i.c2, i.c3);
  var best = 1e30;
  var bestT = 0.0;
  var edge = 0;
  var inside = true;
  for (var k = 0; k < 4; k++) {
    let a = corners[k];
    let b = corners[(k + 1) % 4];
    let e = b.xy - a.xy;
    let q = p - a.xy;
    let ee = dot(e, e);
    var t = 0.0;
    if (ee > 0.0) { t = clamp(dot(q, e) / ee, 0.0, 1.0); }
    let d = q - t * e;
    let d2 = dot(d, d);
    if (d2 < best) { best = d2; bestT = t; edge = k; }
    if (e.x * q.y - e.y * q.x < 0.0) { inside = false; }
  }
  var tau = i.shape.x;
  if (!inside) {
    let inverse = mix(corners[edge].z, corners[(edge + 1) % 4].z, bestT);
    let w0 = i.shape.y * inverse;
    let u2 = best / (w0 * w0 + V.shape.x);
    if (V.size.w == 0.0) {
      let x = sqrt(u2) / SmoothReach;
      if (x >= 1.0) { discard; }
      tau *= 1.0 - x * x * (3.0 - 2.0 * x);
    } else {
      var un = u2;
      if (V.size.w != 2.0) { un = pow(u2, 0.5 * V.size.w); }
      if (0.5 * un > Cutoff) { discard; }
      tau *= exp(-0.5 * un);
    }
  }
  var alpha = -expm1(-tau);

  let mode = u32(V.j.w);
  var color: vec3f;
  if (mode == 1u) { color = matcap(normalize(i.normalCamera)); }
  else if (mode == 2u) { color = 0.5 + 0.5 * normalize(i.normal); }
  else if (mode == 3u) { color = depthColor(hit.z); }
  else {
    if (i.tile.x == 0.0) { color = max(0.5 + i.harmonic, vec3f(0.0)); }
    // A page that isn't in yet is empty.
    else if (V.flags.w > 0.0 && textureLoad(atlas, vec2i(i.tile.zw) + 1, i32(i.tile.y), 0).a == 0.0) { color = matcap(normalize(i.normalCamera)); }
    else if (V.counts.w > 0u) {
      let at = clamp(uv - 0.5, vec2f(0.0), vec2f(f32(n - 1)));
      let low = floor(at);
      let cell = vec2i(low);
      let part = at - low;
      color = mix(mix(cellColor(i.tile, i.harmonic, cell), cellColor(i.tile, i.harmonic, cell + vec2i(1, 0)), part.x),
        mix(cellColor(i.tile, i.harmonic, cell + vec2i(0, 1)), cellColor(i.tile, i.harmonic, cell + vec2i(1, 1)), part.x), part.y);
    } else { color = cellColor(i.tile, i.harmonic, vec2i(floor(uv))); }
  }
  if (V.flags.y > 0.0 && i.tile.x > 0.0) {
    let f = fract(uv);
    let toEdge = min(f, 1.0 - f) / max(uvWidth, vec2f(1e-6));
    if (min(toEdge.x, toEdge.y) < 0.75 && all(uv > vec2f(0.0)) && all(uv < vec2f(f32(n)))) { color *= 0.35; }
  }
  if (V.flags.z > 0.0) {
    // A band the wireframe's width inside the rectangle's edges.
    let cover = lineCover(toEdge, edgePixel, V.line.x) * clamp(0.5 + toEdge / max(edgePixel, 1e-20), 0.0, 1.0);
    color = mix(color, WireColor, cover);
    alpha = mix(alpha, max(alpha, 0.9), cover);
  }
  if (alpha < 1.0 / 1024.0) { discard; }
  return vec4f(color * alpha, alpha);
}
`;
