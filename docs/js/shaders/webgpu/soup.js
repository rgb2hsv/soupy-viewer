// Springls.
"use strict";
Shaders["gpu-soup"] = `
@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var<storage, read> poly: array<vec4f>;  // 6 a springl, then 2 each if cells have sizes of their own, as in WebGL2's texture
@group(0) @binding(2) var<storage, read> sh: array<vec4f>;    // 15 a side with harmonics
@group(0) @binding(3) var<storage, read> order: array<u32>;   // far to near
@group(0) @binding(4) var atlas: texture_2d_array<f32>;
@group(0) @binding(5) var over: texture_2d_array<i32>;
@group(0) @binding(6) var<storage, read> opacity: array<u32>; // 16 to a word: how much of the quad's opacity each texel is missing, in thirds (opacities.js)

struct Out {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) c0: vec3f,
  @location(1) @interpolate(flat) c1: vec3f,
  @location(2) @interpolate(flat) c2: vec3f,
  @location(3) @interpolate(flat) c3: vec3f,
  @location(4) @interpolate(flat) shape: vec3f, // peak, the falloff's width in pixels times the depth, and how far the grid goes past the edges
  @location(5) @interpolate(flat) tile: vec4f,
  @location(6) @interpolate(flat) harmonic: vec3f,
  @location(7) @interpolate(flat) p0: vec3f,
  @location(8) @interpolate(flat) e0: vec3f,
  @location(9) @interpolate(flat) e1: vec3f,
  @location(10) @interpolate(flat) normal: vec3f,
  @location(11) @interpolate(flat) normalCamera: vec3f,
  @location(12) @interpolate(flat) opacities: vec3u, // the cells along the grid of opacities, 0 for none, and its first word; and the rows of cells of colors
  @location(13) @interpolate(flat) stores: vec3f, // whether each side has its own colors, whether the seen one's have harmonics, and the area's logarithm
  @location(14) @interpolate(flat) grid: vec4f, // (u, v) across the widened rectangle, times xy, plus zw, is a place among the cells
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
  let down = floor(select(poly[base + 1u].w, poly[base + 2u].w, back));
  // How far this one fades: what's past the front's whole rows says how many halvings from the most any does, 16 to 1.
  let fades = exp2(-16.0 * fract(poly[base + 1u].w));
  let beyond = V.shape.z * fades;
  o.opacities = vec3u(vec2u(rows.zw), u32(down));
  // Cells that divide the widened rectangle evenly, or have a size of their own, with the quad's center at a place among them.
  o.grid = vec4f(max(o.tile.x, 1.0), max(down, 1.0), 0.0, 0.0);
  let lattice = u32(V.meshlet.w);
  if (lattice > 0u) {
    let own = poly[lattice * 6u + order[instance] * 2u + select(0u, 1u, back)];
    if (own.x > 0.0) {
      let cells = (vec2f(length(w[1] - w[0]), length(w[3] - w[0])) + 2.0 * beyond) / own.xy;
      o.grid = vec4f(cells, own.zw - 0.5 * cells);
    }
  }
  o.stores = vec3f(select(0.0, 1.0, any(poly[base + 3u] != poly[base + 4u])), select(0.0, 1.0, row >= 0.0), log(max(2.0 * length(cross(o0, o1)), 1e-30)));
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
  let sigma = V.size.z * fades;
  let pixelScale = V.lens.x * V.lens.y * distance;
  let edges = sigma * (Pi * V.j.y * perimeter3 + 4.0 * Pi * V.j.z * sigma) / (z * z * z);
  let total = pixelScale * (face + edges / (2.0 * V.j.x));
  let focalSigma = sigma * 0.5 * (V.lens.x + V.lens.y);
  let wide = sqrt(focalSigma * focalSigma / (z * z) + V.shape.x);
  let k = select(V.j.xy, vec2f(0.5 * SmoothReach, 0.15 * SmoothReach * SmoothReach), V.size.w == 0.0);
  var covers = area + perimeter2 * wide * k.x + 2.0 * Pi * k.y * wide * wide;
  if (V.wire.w > 0.0) { covers = centeredMass(area, perimeter2, wide); }
  let peak = total / covers;
  o.shape = vec3f(peak * tau0, focalSigma, beyond);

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
  let at = vec2f(select(low.x, high.x, (vertex & 1u) != 0u), select(low.y, high.y, (vertex & 2u) != 0u));
  o.position = clipAt(at, z);
  o.p0 = v[0];
  o.e0 = v[1] - v[0];
  o.e1 = v[3] - v[0];
#ifdef OPAQUE
  // The plane's own depth instead of its center's: near / z is linear across the screen. One seen edge-on keeps its center's.
  let n = cross(o.e0, o.e1);
  let h = dot(n, o.p0);
  if (abs(h) > 1e-4 * length(n) * length(o.p0)) { o.position.z = 1.0 - V.depth.z * dot(n, vec3f((at + 0.5 - V.lens.zw) / V.lens.xy, 1.0)) / h; }
#endif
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
fn cellColor(i: Out, n: vec2i, cell: vec2i) -> vec3f {
  let texel = vec2i(i.tile.zw) + 1 + clamp(cell, vec2i(0), n - 1);
  let layer = i32(i.tile.y);
  var color = textureLoad(atlas, texel, layer, 0).rgb;
  if (V.flags.x > 0.0) { color += vec3f(textureLoad(over, texel, layer, 0).rgb) * V.depth.w; }
  return max(color + i.harmonic, vec3f(0.0));
}

// How much of the quad's opacity there is at (u, v) of its grid, blended between the centers of its cells.
fn cellOpacity(grid: vec2u, cell: vec2i) -> f32 {
  let at = u32(cell.y) * grid.x + u32(cell.x);
  return 1.0 - f32((opacity[grid.y + at / 16u] >> (at % 16u * 2u)) & 3u) / 3.0;
}
fn texelOpacity(grid: vec2u, uv: vec2f) -> f32 {
  if (grid.x == 0u) { return 1.0; }
  let most = i32(grid.x) - 1;
  let at = clamp(uv * f32(grid.x) - 0.5, vec2f(0.0), vec2f(f32(most)));
  let part = fract(at);
  let low = vec2i(at);
  let high = min(low + 1, vec2i(most));
  return mix(mix(cellOpacity(grid, low), cellOpacity(grid, vec2i(high.x, low.y)), part.x), mix(cellOpacity(grid, vec2i(low.x, high.y)), cellOpacity(grid, high), part.x), part.y);
}

// Turbo without its darkest blue, which is lost on a dark background.
fn scaleColor(x: f32) -> vec3f { return turbo((1.0 + 8.0 * clamp(x, 0.0, 1.0)) / 9.0); }
// What the quad stores, in the legend's colors (quad-views.js). share: the texels' part of its opacity here.
fn quadView(i: Out, mode: u32, share: f32) -> vec3f {
  if (mode == 5u) { return select(vec3f(0.25, 0.45, 0.70), vec3f(0.95, 0.55, 0.15), i.stores.x > 0.0); }
  if (mode == 6u) { return select(vec3f(0.30, 0.35, 0.40), vec3f(0.95, 0.35, 0.55), i.stores.y > 0.0); }
  if (mode == 7u) { return scaleColor(log2(max(max(i.tile.x, f32(i.opacities.z)), 1.0)) / 5.0); }
  if (mode == 8u) {
    if (i.opacities.x == 0u) { return vec3f(0.20, 0.35, 0.50); }
    if (share < 0.5) { return mix(vec3f(0.85, 0.10, 0.10), vec3f(1.0, 0.85, 0.30), share * 2.0); }
    return mix(vec3f(1.0, 0.85, 0.30), vec3f(1.0), share * 2.0 - 1.0);
  }
  return scaleColor((i.stores.z - V.depth.x) / max(V.depth.y - V.depth.x, 1e-9));
}

// A cell's color at uv, in cells, or what's blended between their centers.
fn gridColor(i: Out, uv: vec2f, n: vec2i) -> vec3f {
  if (V.counts.w == 0u) { return cellColor(i, n, vec2i(floor(uv))); }
  let at = clamp(uv - 0.5, vec2f(0.0), vec2f(n - 1));
  let low = floor(at);
  let cell = vec2i(low);
  let part = at - low;
  return mix(mix(cellColor(i, n, cell), cellColor(i, n, cell + vec2i(1, 0)), part.x),
    mix(cellColor(i, n, cell + vec2i(0, 1)), cellColor(i, n, cell + vec2i(1, 1)), part.x), part.y);
}
// The way from the eye through a pixel.
fn toward(p: vec2f) -> vec3f { return vec3f((p.x - (V.lens.z - 0.5)) / V.lens.x, (p.y - (V.lens.w - 0.5)) / V.lens.y, 1.0); }

#ifdef SEAMS
// For gpu-seams: how much the quad's own color changes to the next pixel to the right, and down, and the color without the harmonics.
struct Seams { @location(0) color: vec4f, @location(1) right: vec4f, @location(2) down: vec4f, @location(3) base: vec4f }
var<private> own: Seams;
@fragment
fn fragmentMain(i: Out) -> Seams {
  own.color = quadColor(i);
  return own;
}
#endif
#ifndef SEAMS
@fragment
fn fragmentMain(i: Out) -> @location(0) vec4f { return quadColor(i); }
#endif

fn quadColor(i: Out) -> vec4f {
  let p = i.position.xy - 0.5; // from the top left, whole numbers at pixel centers, as the trainer numbers them
  let n = max(vec2i(i32(i.tile.x), i32(i.opacities.z)), vec2i(1)); // columns and rows
  let hit = planeHit(i, toward(p));
  let across = gridUV(i, hit, i.shape.z);
  let uv = across * i.grid.xy + i.grid.zw;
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
  let centered = V.wire.w > 0.0; // a share of the quad's opacity falls across its edges then, half of it there: the trainer's polygonSplat
  var tau = i.shape.x;
  var covered = 1.0;
  if (centered || !inside) {
    let inverse = mix(corners[edge].z, corners[(edge + 1) % 4].z, bestT);
    let w0 = i.shape.y * inverse;
    let u2 = best / (w0 * w0 + V.shape.x);
    if (centered) {
      if (!inside && 0.5 * u2 > Cutoff) { discard; }
      covered = normalCdf(select(-sqrt(u2), sqrt(u2), inside));
    } else if (V.size.w == 0.0) {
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
  let mode = u32(V.j.w);
  let share = texelOpacity(i.opacities.xy, across);
  var alpha = -expm1(-tau) * covered * select(share, 1.0, mode == 8u); // its view shows the texels that are clear too

  var color: vec3f;
  var varies = false; // from pixel to pixel
  var harmonics = vec3f(0.0); // its part of the color
  if (mode == 1u) { color = matcap(normalize(i.normalCamera)); }
  else if (mode == 2u) { color = 0.5 + 0.5 * normalize(i.normal); }
  else if (mode == 3u) { color = depthColor(hit.z); }
  else if (mode >= 5u) { color = quadView(i, mode, share); }
  else {
    if (i.tile.x == 0.0) { color = max(0.5 + i.harmonic, vec3f(0.0)); harmonics = i.harmonic; }
    // A page that isn't in yet is empty.
    else if (V.flags.w > 0.0 && textureLoad(atlas, vec2i(i.tile.zw) + 1, i32(i.tile.y), 0).a == 0.0) { color = matcap(normalize(i.normalCamera)); }
    else {
      color = gridColor(i, uv, n);
      varies = max(n.x, n.y) > 1;
      harmonics = i.harmonic;
    }
  }
#ifdef LAYER
  color = ShadeColor;
#endif
  if (V.flags.y > 0.0 && i.tile.x > 0.0) {
    let f = fract(uv);
    var toEdge = min(f, 1.0 - f) / max(uvWidth, vec2f(1e-6));
    var within = all(uv > vec2f(0.0)) && all(uv < vec2f(n));
    // The outer ones of those with a size of their own go on to the quad's edges, so only the lines between cells are theirs.
    if (any(i.grid.zw != vec2f(0.0))) {
      let line = floor(uv + 0.5);
      toEdge = select(vec2f(1e6), toEdge, (line > vec2f(0.0)) & (line < vec2f(n)));
      within = true;
    }
    if (within && min(toEdge.x, toEdge.y) < 0.75) { color *= 0.35; }
  }
  if (V.flags.z > 0.0) {
    // A band the wireframe's width inside the rectangle's edges.
    let cover = lineCover(toEdge, edgePixel, V.line.x) * clamp(0.5 + toEdge / max(edgePixel, 1e-20), 0.0, 1.0);
    color = mix(color, lineColor(), cover);
    alpha = mix(alpha, max(alpha, 0.9), cover);
  }
#ifdef OPAQUE
  // Depth-tested, and dithered, as in WebGL2.
  let nearer = max(max(i.c0.z, i.c1.z), max(i.c2.z, i.c3.z));
  let farther = min(min(i.c0.z, i.c1.z), min(i.c2.z, i.c3.z));
  let past = 0.25 * (nearer - farther) + 0.01 * nearer;
  if (!inside && (1.0 / hit.z < farther - past || 1.0 / hit.z > nearer + past)) { discard; }
  if (alpha <= dither(p, dot(i.tile.yzw, vec3f(977.0, 1.0, 61.0)) % 4093.0)) { discard; }
#endif
  if (alpha < 1.0 / 1024.0) { discard; }
#ifdef LAYER
  return layer(vec2i(i.position.xy), normalize(i.normal), color, alpha);
#endif
#ifdef OPAQUE
  alpha = 1.0;
#endif
#ifdef SEAMS
  own.right = vec4f(0.0, 0.0, 0.0, alpha);
  own.down = own.right;
  own.base = vec4f((color - harmonics) * alpha, alpha);
  if (varies) {
    own.right = vec4f((gridColor(i, gridUV(i, planeHit(i, toward(p + vec2f(1.0, 0.0))), i.shape.z) * i.grid.xy + i.grid.zw, n) - color) * alpha, alpha);
    own.down = vec4f((gridColor(i, gridUV(i, planeHit(i, toward(p + vec2f(0.0, 1.0))), i.shape.z) * i.grid.xy + i.grid.zw, n) - color) * alpha, alpha);
  }
#endif
#ifndef LAYER
  return vec4f(color * alpha, alpha);
#endif
}
`;
