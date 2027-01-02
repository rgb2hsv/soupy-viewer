// Gaussians. With FLAT and DISC, 2D Gaussian Splatting's, with FLAT and TEXTURED, GStex's, with FLAT and BILLBOARD, BBSplat's, and with WRAPPED, Texture-GS's, as in WebGL2.
"use strict";
Shaders["gpu-splat"] = `
@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var<storage, read> splat: array<vec4f>;  // 4 a Gaussian, as in WebGL2's texture
@group(0) @binding(2) var<storage, read> shHalf: array<vec4u>; // the rest of the harmonics: 8 half floats each, counts.z a Gaussian
@group(0) @binding(3) var<storage, read> order: array<u32>;    // far to near
#ifdef TEXTURED
@group(0) @binding(4) var<storage, read> texels: array<vec2u>; // each splat's first texel and how many it has along its first axis, one splat more, then the texels: 3 half floats each
#endif
#ifdef BILLBOARD
@group(0) @binding(4) var<storage, read> texels: array<vec2u>; // how many texels a texture's sides have, then the texels, two an entry: 8 bits each of red, green, blue and alpha
#endif
#ifdef WRAPPED
@group(0) @binding(4) var<storage, read> texels: array<vec2u>; // where the texels begin and how many the cube's sides have, then each splat's place on it, then the texels: 3 half floats each
const SplatReach = TexturedReach; // it fills 16-pixel tiles as GStex does, which goes past 3 deviations
const SplatMost = 0.99;
#endif
#ifndef WRAPPED
const SplatReach = 3.0;
const SplatMost = 0.999;
#endif

struct Out {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) mean: vec2f,
  @location(1) @interpolate(flat) conic: vec3f,
  @location(2) @interpolate(flat) opacityDepth: vec2f,
  @location(3) @interpolate(flat) color: vec3f,
  @location(4) @interpolate(flat) normal: vec3f,
  @location(5) @interpolate(flat) normalCamera: vec3f,
  @location(6) @interpolate(flat) own: f32, // for its dithering
#ifdef FLAT
  @location(7) @interpolate(flat) across: vec3f, // the axes over their lengths' squares, and the center, in the camera's space
  @location(8) @interpolate(flat) down: vec3f,
  @location(9) @interpolate(flat) center: vec3f,
#endif
#ifdef TEXTURED
  @location(10) @interpolate(flat) picture: vec3i, // the texture's first texel, and how many there are along the first axis and the second
#endif
#ifdef BILLBOARD
  @location(10) @interpolate(flat) picture: vec2i, // the texture's first texel, and how many its sides have
#endif
#ifdef WRAPPED
  @location(7) @interpolate(flat) center: vec3f, // in the camera's space
  @location(8) @interpolate(flat) start: vec4f,  // where the center is on the sphere that the texture is around, and how far from the center that's followed
  @location(9) @interpolate(flat) slopeX: vec3f, // how it changes with the place in the camera's space
  @location(10) @interpolate(flat) slopeY: vec3f,
  @location(11) @interpolate(flat) slopeZ: vec3f,
  @location(12) @interpolate(flat) picture: vec2i, // the first texel, and how many the cube's sides have
#endif
}

@vertex
fn vertexMain(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Out {
  var o: Out;
  o.position = vec4f(2.0, 2.0, 2.0, 1.0);
  let id = order[instance]; // dithered, in any order: each is tested at its center's depth
  o.own = f32(id & 4095u);
  let base = id * 4u;
  let a0 = splat[base];
  let a1 = splat[base + 1u];
  let a2 = splat[base + 2u];
  let a3 = splat[base + 3u];
  let t = toCamera(a0.xyz);
#ifdef TEXTURED
  // GStex's own way (its get_aabb_2d): the box of the texture's corners, where those that are behind the camera are brought right before it. It fills the
  // 16-pixel tiles that the box touches, so that most splats show as far out as they have an alpha of 1/255, which is how far these go.
  if (t.z <= Near) { return o; }
  let across = turn(a1.xyz);
  let down = turn(vec3f(a1.w, a2.xy));
  o.mean = t.xy / t.z * V.lens.xy + V.lens.zw - 0.5;
  var low = o.mean - TexturedReach * FlatLeast;
  var high = o.mean + TexturedReach * FlatLeast;
  for (var k = 0u; k < 4u; k++) {
    let corner = t + TexturedReach * select(-across, across, (k & 1u) != 0u) + TexturedReach * select(-down, down, (k & 2u) != 0u);
    let place = corner.xy / max(corner.z, Near) * V.lens.xy + V.lens.zw - 0.5;
    low = min(low, place);
    high = max(high, place);
  }
  let own = texels[id];
  o.picture = vec3i(vec3u(own, (texels[id + 1u].x - own.x) / max(own.y, 1u)));
#endif
#ifdef BILLBOARD
  if (t.z <= FlatNear) { return o; }
  let across = turn(a1.xyz);
  let down = turn(vec3f(a1.w, a2.xy));
  let side = texels[0].x;
  // The box of what's drawn of it: as far as its texture fades out, a texel past its sizes, and no nearer than BBSplat's near plane, where its edges are cut off.
  let right = across * f32(side + 1u) / f32(side - 1u);
  let under = down * f32(side + 1u) / f32(side - 1u);
  let corners = array<vec3f, 4>(t - right - under, t + right - under, t + right + under, t - right + under);
  var low = vec2f(1e9);
  var high = vec2f(-1e9);
  for (var k = 0u; k < 4u; k++) {
    let here = corners[k];
    let next = corners[(k + 1u) & 3u];
    if (here.z < FlatNear && next.z < FlatNear) { continue; }
    var a = here;
    var b = next;
    if (here.z < FlatNear) { a = mix(here, next, (FlatNear - here.z) / (next.z - here.z)); }
    if (next.z < FlatNear) { b = mix(here, next, (FlatNear - here.z) / (next.z - here.z)); }
    let first = a.xy / a.z * V.lens.xy + V.lens.zw - 0.5;
    let last = b.xy / b.z * V.lens.xy + V.lens.zw - 0.5;
    low = min(low, min(first, last));
    high = max(high, max(first, last));
  }
  o.mean = t.xy / t.z * V.lens.xy + V.lens.zw - 0.5;
  o.picture = vec2i(vec2u(id * side * side, side));
#endif
#ifdef DISC
  // 2DGS's own way (its rasterizer's compute_aabb), but around where the center is in the picture, which floats have more digits for: the box
  // of the disc's outline 3 deviations out, as an ellipse in the picture, whose middle isn't the center's.
  if (t.z <= FlatNear) { return o; }
  let across = turn(a1.xyz);
  let down = turn(vec3f(a1.w, a2.xy));
  let center = t.xy / t.z;
  let X = V.lens.x * vec3f(across.x - center.x * across.z, down.x - center.x * down.z, 0.0);
  let Y = V.lens.y * vec3f(across.y - center.y * across.z, down.y - center.y * down.z, 0.0);
  let Z = vec3f(across.z, down.z, t.z);
  let d = dot(vec3f(9.0, 9.0, -1.0), Z * Z);
  if (d == 0.0) { return o; }
  let outline = vec3f(9.0, 9.0, -1.0) / d;
  let middle = vec2f(dot(outline, X * Z), dot(outline, Y * Z));
  let reach = sqrt(max(vec2f(1e-4), middle * middle - vec2f(dot(outline, X * X), dot(outline, Y * Y))));
  let radius = ceil(max(max(reach.x, reach.y), 3.0 * FlatLeast));
  o.mean = center * V.lens.xy + V.lens.zw - 0.5 + middle;
  var low = o.mean - radius;
  var high = o.mean + radius;
#endif
#ifdef FLAT
  o.across = across / dot(across, across);
  o.down = down / dot(down, down);
  o.center = t;
#endif
#ifdef WRAPPED
  if (t.z <= FlatNear) { return o; }
  // Where the texture is, for the plane through the center: startWrapped (formats/texgs.js) has the layout.
  let own = 1u + id * 7u;
  let w1 = bitcast<vec2f>(texels[own + 1u]);
  let w2 = bitcast<vec2f>(texels[own + 2u]);
  let w3 = bitcast<vec2f>(texels[own + 3u]);
  let w4 = bitcast<vec2f>(texels[own + 4u]);
  let w5 = bitcast<vec2f>(texels[own + 5u]);
  let slope = transpose(mat3x3f(vec3f(w1.y, w2), vec3f(w3, w4.x), vec3f(w4.y, w5)));
  o.start = vec4f(bitcast<vec2f>(texels[own]), w1.x, bitcast<f32>(texels[own + 6u].x));
  o.slopeX = slope * V.r0.xyz;
  o.slopeY = slope * V.r1.xyz;
  o.slopeZ = slope * V.r2.xyz;
  o.center = t;
  o.picture = vec2i(texels[0]);
#endif
#ifndef FLAT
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
  let radius = ceil(SplatReach * sqrt(mid + sqrt(max(0.1, mid * mid - det))));
  o.mean = vec2f(fx * t.x / t.z + V.lens.z - 0.5, fy * t.y / t.z + V.lens.w - 0.5);
  var low = o.mean - radius;
  var high = o.mean + radius;
#endif
  if (high.x < -0.5 || high.y < -0.5 || low.x > V.size.x || low.y > V.size.y) { return o; }
  o.opacityDepth = vec2f(a0.w * V.shape.y, t.z);
#ifdef BILLBOARD
  o.opacityDepth.x = V.shape.y; // its texture has its own
#endif
  var normal = vec3f(a2.z, a2.w, a3.w);
  if (dot(normal, V.eye.xyz - a0.xyz) < 0.0) { normal = -normal; }
  o.normal = normal;
  o.normalCamera = turn(normal);
  var color = a3.rgb;
#ifdef TEXTURED
  color = vec3f(0.0); // what the view adds to the texture's
#endif
#ifdef WRAPPED
  color = vec3f(0.0);
#endif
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
#ifdef TEXTURED
  o.color = color;
#endif
#ifdef WRAPPED
  o.color = color;
#endif
#ifdef FLAT
  low = clamp(low, vec2f(-1.0), V.size.xy + 1.0); // one that reaches past the camera can have any size
  high = clamp(high, vec2f(-1.0), V.size.xy + 1.0);
#endif
  o.position = clipAt(vec2f(select(low.x, high.x, (vertex & 1u) != 0u), select(low.y, high.y, (vertex & 2u) != 0u)), t.z);
  return o;
}

#ifdef TEXTURED
fn texel(picture: vec3i, along: i32, across: i32) -> vec3f {
  let q = texels[picture.x + along * picture.z + across];
  return vec3f(unpack2x16float(q.x), unpack2x16float(q.y).x);
}
// The texture's color at a place in the splat, in deviations from its center, as in WebGL2.
fn textureAt(picture: vec3i, place: vec2f) -> vec3f {
  let most = picture.yz - 1;
  let at = clamp(0.5 + place / 6.0, vec2f(0.0), vec2f(1.0)) * vec2f(picture.yz);
  let whole = vec2i(at);
  let part = at - vec2f(whole);
  let a = min(whole, most);
  let b = min(whole + 1, most);
  return mix(mix(texel(picture, a.x, a.y), texel(picture, a.x, b.y), part.y), mix(texel(picture, b.x, a.y), texel(picture, b.x, b.y), part.y), part.x);
}
#endif

#ifdef BILLBOARD
fn texel(picture: vec2i, at: vec2i) -> vec4f {
  if (any(at < vec2i(0)) || any(at >= vec2i(picture.y))) { return vec4f(0.0); }
  let k = picture.x + at.y * picture.y + at.x;
  return unpack4x8unorm(texels[1 + (k >> 1u)][k & 1]);
}
// The texture's color and alpha at a place in the billboard, in its sizes from its center, as in WebGL2.
fn textureAt(picture: vec2i, place: vec2f) -> vec4f {
  let at = (place * 0.5 + 0.5) * f32(picture.y - 1);
  if (any(at < vec2f(-1.0)) || any(at > vec2f(f32(picture.y)))) { return vec4f(0.0); }
  let first = floor(at);
  let part = at - first;
  let a = vec2i(first);
  return mix(mix(texel(picture, a), texel(picture, a + vec2i(1, 0)), part.x), mix(texel(picture, a + vec2i(0, 1)), texel(picture, a + 1), part.x), part.y);
}
#endif

#ifdef WRAPPED
struct Face { axis: vec3f, along: vec3f, down: vec3f, number: i32 }
// The cube's face that a direction goes through, as in WebGL2.
fn faceOf(way: vec3f) -> Face {
  let far = abs(way);
  if (far.z > max(far.x, far.y)) {
    let side = select(1.0, -1.0, way.z < 0.0);
    return Face(vec3f(0.0, 0.0, side), vec3f(side, 0.0, 0.0), vec3f(0.0, -1.0, 0.0), select(4, 5, way.z < 0.0));
  }
  if (far.y > far.x) {
    let side = select(1.0, -1.0, way.y < 0.0);
    return Face(vec3f(0.0, side, 0.0), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, side), select(2, 3, way.y < 0.0));
  }
  let side = select(1.0, -1.0, way.x < 0.0);
  return Face(vec3f(side, 0.0, 0.0), vec3f(0.0, 0.0, -side), vec3f(0.0, -1.0, 0.0), select(0, 1, way.x < 0.0));
}
fn texelAt(picture: vec2i, place: vec3f) -> vec3f {
  let w = picture.y;
  let face = faceOf(place);
  let at = (vec2i(round(vec2f(dot(place, face.along), dot(place, face.down)))) + w - 1) / 2;
  let q = texels[picture.x + (face.number * w + at.y) * w + at.x];
  return vec3f(unpack2x16float(q.x), unpack2x16float(q.y).x);
}
fn textureAround(picture: vec2i, way: vec3f) -> vec3f {
  let face = faceOf(way);
  let w = f32(picture.y);
  let at = (vec2f(dot(way, face.along), dot(way, face.down)) / dot(way, face.axis) * 0.5 + 0.5) * w - 0.5;
  let first = floor(at);
  let part = at - first;
  var colors: array<vec3f, 4>;
  var sum = vec3f(0.0);
  var missing = 4;
  for (var k = 0; k < 4; k++) {
    let to = 2.0 * (first + vec2f(f32(k & 1), f32(k >> 1u))) + 1.0 - w;
    let off = abs(to) > vec2f(w);
    if (off.x && off.y) { missing = k; continue; }
    var place = face.axis * w + face.along * to.x + face.down * to.y;
    if (off.x) { place = face.axis * (w - 1.0) + face.along * sign(to.x) * w + face.down * to.y; }
    if (off.y) { place = face.axis * (w - 1.0) + face.along * to.x + face.down * sign(to.y) * w; }
    colors[k] = texelAt(picture, place);
    sum += colors[k];
  }
  if (missing < 4) { colors[missing] = sum / 3.0; }
  return mix(mix(colors[0], colors[1], part.x), mix(colors[2], colors[3], part.x), part.y);
}
#endif

@fragment
fn fragmentMain(i: Out) -> @location(0) vec4f {
  let d = i.mean - (i.position.xy - 0.5);
#ifdef FLAT
  // Where the pixel's ray crosses the disc's plane, in deviations from its center. At least one that's FlatLeast of a pixel wide shows, as 2DGS has it.
  let ray = vec3f((i.position.xy - V.lens.zw) / V.lens.xy, 1.0);
  let depth = dot(i.normalCamera, i.center) / dot(i.normalCamera, ray);
  let offset = ray * depth - i.center;
  let u = dot(offset, i.across);
  let v = dot(offset, i.down);
  let away = u * u + v * v;
  let least = dot(d, d) / (FlatLeast * FlatLeast);
  let power = -0.5 * select(least, away, away < least);
  let most = 0.99;
#endif
#ifdef DISC
  if (!(depth >= FlatNear)) { discard; }
#endif
#ifdef BILLBOARD
  if (!(depth >= FlatNear)) { discard; }
  let picture = textureAt(i.picture, vec2f(u, v));
  let sigmas = 2.0 * max(abs(u), abs(v)); // the wireframe's line, at 2, is its edge
  var alpha = min(most, i.opacityDepth.x * picture.a);
#endif
#ifdef TEXTURED
  if (!(depth >= Near)) { discard; }
#endif
#ifndef FLAT
  let power = -0.5 * (i.conic.x * d.x * d.x + i.conic.z * d.y * d.y) - i.conic.y * d.x * d.y;
  let depth = i.opacityDepth.y;
  let most = SplatMost;
#endif
#ifndef BILLBOARD
  let sigmas = sqrt(max(-2.0 * power, 0.0));
  if (power > 0.0) { discard; }
  var alpha = min(most, i.opacityDepth.x * exp(power));
#endif
  let sigmasSlope = length(vec2f(dpdx(sigmas), dpdy(sigmas)));
  let mode = u32(V.j.w);
  var color = i.color;
#ifdef TEXTURED
  if (mode == 0u) { color += textureAt(i.picture, vec2f(u, v)); }
#endif
#ifdef BILLBOARD
  if (mode == 0u) { color += picture.rgb; }
#endif
#ifdef WRAPPED
  if (mode == 0u) {
    // Where the pixel's ray crosses the plane through the center, no farther from it than Texture-GS goes, and what the texture has there.
    let ray = vec3f((i.position.xy - V.lens.zw) / V.lens.xy, 1.0);
    let facing = dot(i.normalCamera, ray);
    var offset = vec3f(0.0);
    if (abs(facing) > 1e-6) { offset = ray * (dot(i.normalCamera, i.center) / facing) - i.center; }
    let away = length(offset);
    if (away > i.start.w) { offset *= i.start.w / away; }
    color = max(color + textureAround(i.picture, i.start.xyz + i.slopeX * offset.x + i.slopeY * offset.y + i.slopeZ * offset.z), vec3f(0.0));
  }
#endif
  if (mode == 1u) { color = matcap(normalize(i.normalCamera)); }
  else if (mode == 2u) { color = 0.5 + 0.5 * normalize(i.normal); }
  else if (mode == 3u) { color = depthColor(depth); }
#ifdef LAYER
  color = ShadeColor;
#endif
  if (V.flags.z > 0.0) {
    // The 2-sigma ellipse, the wireframe's width: pixels from it, in world units at the Gaussian's depth.
    let pixel = depth / V.lens.x;
    let cover = lineCover(abs(sigmas - 2.0) / max(sigmasSlope, 1e-20) * pixel, pixel, 0.5 * V.line.x);
    color = mix(color, lineColor(), cover);
    alpha = mix(alpha, max(alpha, 0.9), cover);
  }
#ifdef OPAQUE
  if (alpha <= randomDither(i.position.xy - 0.5, i.own)) { discard; } // how see-through it is comes from how many of its pixels are there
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
