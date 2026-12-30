// glTF models. With DEFORM defined, those with skins or morph targets.
"use strict";
// How bright colors become ones to show, and an environment map's light: the background's too (gpu-resolve).
Shaders["gpu-environment"] = `
// The file's environment map, if it has one: 12 texels of the pose from start on, as environmentTexels has them.
fn environmentTurned(way: vec3f, start: u32) -> vec3f { return vec3f(dot(pose[start].xyz, way), dot(pose[start + 1u].xyz, way), dot(pose[start + 2u].xyz, way)); }
fn environmentToward(way: vec3f, rough: f32, start: u32) -> vec3f {
  return pose[start + 1u].w * textureSampleLevel(environmentMap, environmentSampler, environmentTurned(way, start), rough * pose[start].w).rgb;
}
fn environmentDiffuse(n: vec3f, start: u32) -> vec3f {
  let d = environmentTurned(n, start);
  var parts = array<f32, 9>(1.0, d.y, d.z, d.x, d.x * d.y, d.y * d.z, 3.0 * d.z * d.z - 1.0, d.x * d.z, d.x * d.x - d.y * d.y);
  var sum = vec3f(0.0);
  for (var k = 0u; k < 9u; k++) { sum += parts[k] * pose[start + 3u + k].rgb; }
  return max(sum, vec3f(0.0));
}
// Khronos's PBR Neutral, which keeps colors as they are but for the brightest.
fn toneMap(given: vec3f) -> vec3f {
  let x = min(given.r, min(given.g, given.b));
  let color = given - select(0.04, x - 6.25 * x * x, x < 0.08);
  let peak = max(color.r, max(color.g, color.b));
  if (peak < 0.76) { return color; }
  let top = 1.0 - 0.0576 / (peak + 0.24 - 0.76);
  return mix(vec3f(top), color * (top / peak), 1.0 / (0.15 * (peak - top) + 1.0));
}
fn encode(c: vec3f) -> vec3f { return select(1.055 * pow(max(c, vec3f(0.0031308)), vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c < vec3f(0.0031308)); }
`;
Shaders["gpu-model"] = `
@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var<storage, read> pose: array<vec4f>;   // 3 a matrix, its rows, for each node and then each joint; the targets' weights; 4 a light
@group(0) @binding(2) var<storage, read> morphs: array<vec4f>; // what each target adds to each vertex: its position, normal and tangent
struct Draw { matrixAt: u32, morphAt: u32, targets: u32, weightsAt: u32, vertices: u32, topology: u32, skinned: u32, unused: u32 }
@group(0) @binding(3) var<storage, read> draws: array<Draw>;
@group(0) @binding(4) var environmentMap: texture_cube<f32>;
@group(0) @binding(5) var environmentSampler: sampler;
struct Material { row: array<vec4f, 15>, lightsAt: u32, lights: u32, environmentAt: u32 } // as formats/gltf.js has it, and where the model's lights and its environment are
@group(1) @binding(0) var<uniform> M: Material;
@group(1) @binding(1) var baseMap: texture_2d<f32>;
@group(1) @binding(2) var surfaceMap: texture_2d<f32>;
@group(1) @binding(3) var normalMap: texture_2d<f32>;
@group(1) @binding(4) var occlusionMap: texture_2d<f32>;
@group(1) @binding(5) var emissiveMap: texture_2d<f32>;
@group(1) @binding(6) var baseSampler: sampler;
@group(1) @binding(7) var surfaceSampler: sampler;
@group(1) @binding(8) var normalSampler: sampler;
@group(1) @binding(9) var occlusionSampler: sampler;
@group(1) @binding(10) var emissiveSampler: sampler;

struct In {
  @builtin(vertex_index) index: u32,
  @builtin(instance_index) draw: u32,
  @location(0) position: vec3f,
  @location(1) normal: vec4f,  // 0 where the file has none
  @location(2) tangent: vec4f, // in w which way the bitangent goes, or 0 where the file has none
  @location(3) uv: vec4f,      // both sets
  @location(4) color: vec4f,
#ifdef DEFORM
  @location(5) joints: vec4u,
  @location(6) weights: vec4f,
  @location(7) vertex: u32,
#endif
}
struct Out {
  @builtin(position) position: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) tangent: vec4f,
  @location(3) uv: vec4f,
  @location(4) color: vec4f,
  @location(5) bary: vec3f,
  @location(6) depth: f32,
  @location(7) @interpolate(flat) topology: u32,
  @location(8) @interpolate(flat) own: f32,       // the triangle's, for its dithering
}

@vertex
fn vertexMain(v: In) -> Out {
  let d = draws[v.draw];
  var p = v.position;
  var n = v.normal.xyz;
  var t = v.tangent.xyz;
  var r0 = pose[d.matrixAt];
  var r1 = pose[d.matrixAt + 1u];
  var r2 = pose[d.matrixAt + 2u];
#ifdef DEFORM
  for (var k = 0u; k < d.targets; k++) {
    let w = pose[d.weightsAt + (k >> 2u)][k & 3u];
    let source = d.morphAt + (k * d.vertices + v.vertex) * 3u;
    if (w != 0.0) { p += w * morphs[source].xyz; n += w * morphs[source + 1u].xyz; t += w * morphs[source + 2u].xyz; }
  }
  if (d.skinned != 0u) {
    r0 = vec4f(0.0); r1 = vec4f(0.0); r2 = vec4f(0.0);
    for (var k = 0u; k < 4u; k++) {
      let at = d.matrixAt + 3u * v.joints[k];
      if (v.weights[k] > 0.0) { r0 += v.weights[k] * pose[at]; r1 += v.weights[k] * pose[at + 1u]; r2 += v.weights[k] * pose[at + 2u]; }
    }
  }
#endif
  var o: Out;
  let at = vec4f(p, 1.0);
  o.world = vec3f(dot(r0, at), dot(r1, at), dot(r2, at));
  // Normals go by the inverse's transpose, which the rows' cross products are but for the determinant.
  let c0 = cross(r1.xyz, r2.xyz);
  let c1 = cross(r2.xyz, r0.xyz);
  let c2 = cross(r0.xyz, r1.xyz);
  let side = select(1.0, -1.0, dot(r0.xyz, c0) < 0.0);
  let normal = side * vec3f(dot(c0, n), dot(c1, n), dot(c2, n));
  let tangent = vec3f(dot(r0.xyz, t), dot(r1.xyz, t), dot(r2.xyz, t));
  if (dot(normal, normal) > 0.0) { o.normal = normalize(normal); }
  if (dot(tangent, tangent) > 0.0) { o.tangent = vec4f(normalize(tangent), v.tangent.w * side); }
  o.uv = v.uv;
  o.color = v.color;
  o.own = f32((v.index / 3u) & 4095u);
  let corner = v.index % 3u;
  o.bary = vec3f(f32(corner == 0u), f32(corner == 1u), f32(corner == 2u));
  o.topology = d.topology;
  let c = toCamera(o.world);
  o.depth = c.z;
  let pixel = V.lens.xy * c.xy + V.lens.zw * c.z; // as the meshes'
  o.position = vec4f(pixel.x / V.size.x * 2.0 - c.z, c.z - pixel.y / V.size.y * 2.0, c.z - V.depth.z, c.z);
  return o;
}

fn uvOf(k: u32, uv: vec4f) -> vec2f {
  let a = M.row[5u + 2u * k];
  let b = M.row[6u + 2u * k];
  let own = vec3f(select(uv.zw, uv.xy, a.w < 0.5), 1.0);
  return vec2f(dot(a.xyz, own), dot(b.xyz, own));
}
fn has(k: u32) -> bool { return M.row[6u + 2u * k].w > 0.5; }

// The studio, as in webgl/model.js: a sky and a ground that meet at the horizon, and three soft lamps, each a color * exp(sharpness * (cos - 1)).
const Middle = vec3f(0.29, 0.295, 0.305);
const Half = vec3f(0.16, 0.17, 0.185);
const Lamps = array<vec4f, 3>(vec4f(-0.476731, 0.667424, 0.572078, 30.0), vec4f(0.835505, 0.245737, 0.491473, 10.0), vec4f(0.303046, 0.505076, -0.808122, 25.0));
const LampColors = array<vec3f, 3>(vec3f(8.0, 7.7, 7.2), vec3f(1.2, 1.35, 1.6), vec3f(4.6, 4.8, 5.0));
fn studioDiffuse(n: vec3f) -> vec3f {
  var lamps = Lamps;
  var colors = LampColors;
  var sum = Middle + Half * (0.667 * n.y);
  for (var k = 0; k < 3; k++) {
    let l = length(lamps[k].w * lamps[k].xyz + 2.133 * n);
    sum += colors[k] * (2.34 * exp(l - lamps[k].w - 2.133) / l);
  }
  return sum;
}
fn studioSpecular(r: vec3f, a: f32) -> vec3f {
  var lamps = Lamps;
  var colors = LampColors;
  let own = 0.5 / (a * a);
  let wide = 0.08 + a;
  var sum = Middle + Half * (r.y / sqrt(r.y * r.y + wide * wide));
  for (var k = 0; k < 3; k++) {
    let share = own / (lamps[k].w + own);
    sum += colors[k] * (share * exp(lamps[k].w * share * (dot(r, lamps[k].xyz) - 1.0)) / (1.0 - exp(-2.0 * own)));
  }
  return sum;
}
`+ Shaders["gpu-environment"] +`
@fragment
fn fragmentMain(i: Out, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  // What needs the pixels around this one comes first.
  let wx = dpdx(i.world);
  let wy = dpdy(i.world);
  let bx = dpdx(i.bary);
  let by = dpdy(i.bary);
  let baryPixel = fwidth(i.bary);
  let normalUv = uvOf(2u, i.uv);
  let ux = dpdx(normalUv);
  let uy = dpdy(normalUv);
  var base = M.row[0] * i.color;
  if (has(0u)) { base *= textureSample(baseMap, baseSampler, uvOf(0u, i.uv)); }
  var surface = vec4f(1.0);
  if (has(1u)) { surface = textureSample(surfaceMap, surfaceSampler, uvOf(1u, i.uv)); }
  var bump = vec3f(0.5, 0.5, 1.0);
  if (has(2u)) { bump = textureSample(normalMap, normalSampler, normalUv).xyz; }
  var occlusion = 1.0;
  if (has(3u)) { occlusion = 1.0 + M.row[2].w * (textureSample(occlusionMap, occlusionSampler, uvOf(3u, i.uv)).r - 1.0); }
  var own = M.row[1].rgb;
  if (has(4u)) { own *= textureSample(emissiveMap, emissiveSampler, uvOf(4u, i.uv)).rgb; }

  let mode = u32(V.j.w);
  let alphaMode = u32(M.row[3].z + 0.5);
  if (mode != 16u && ((alphaMode == 1u && base.a < M.row[1].w) || (alphaMode == 2u && mode != 0u && base.a < 0.05))) { discard; }
  var alpha = 1.0;
  if (alphaMode == 2u && mode == 0u) { alpha = clamp(base.a, 0.0, 1.0); }

  let toEye = normalize(V.eye.xyz - i.world);
  var n = i.normal;
  if (i.topology != 0u) { if (dot(n, n) > 0.25) { n = normalize(n); } else { n = toEye; } }
  else {
    let given = dot(n, n) > 0.25;
    if (given) { n = normalize(n); }
    else { // flat, by its front as the given ones are
      n = normalize(cross(wx, wy));
      if ((dot(n, toEye) < 0.0) == front) { n = -n; }
    }
    if (has(2u)) {
      var t = i.tangent.xyz;
      var b: vec3f;
      if (given && abs(i.tangent.w) > 0.5) { t = normalize(t - n * dot(n, t)); b = cross(n, t) * sign(i.tangent.w); }
      else {
        // Along the texture's u, and against its v, from how both change on the screen.
        let d = sign(ux.x * uy.y - uy.x * ux.y);
        var u = (uy.y * wx - ux.y * wy) * d;
        let v = (uy.x * wx - ux.x * wy) * d;
        u -= n * dot(n, u);
        if (dot(u, u) > 0.0) { t = normalize(u); } else { t = normalize(cross(n, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(n.x) < 0.9))); }
        b = cross(n, t);
        if (dot(b, v) < 0.0) { b = -b; }
      }
      let m = (bump * 2.0 - 1.0) * vec3f(M.row[2].zz, 1.0);
      n = normalize(m.x * t + m.y * b + m.z * n);
    }
    if (!front) { n = -n; }
  }

  // The material here. An unlit one has only its color.
  let unlit = M.row[3].x > 0.5;
  var zero: vec3f; // what's reflected straight on
  var diffuse: vec3f;
  var rough: f32;
  var metal = 0.0;
  if (M.row[3].y > 0.5) {
    zero = M.row[4].rgb * surface.rgb;
    rough = 1.0 - M.row[2].y * surface.a;
    diffuse = base.rgb * (1.0 - max(zero.r, max(zero.g, zero.b)));
  } else {
    metal = clamp(M.row[2].x * surface.b, 0.0, 1.0);
    rough = M.row[2].y * surface.g;
    zero = mix(vec3f(0.04), base.rgb, metal);
    diffuse = base.rgb * (1.0 - metal);
  }
  if (unlit) { metal = 0.0; rough = 1.0; occlusion = 1.0; zero = vec3f(0.0); own = vec3f(0.0); }

  var color: vec3f;
  if (mode == 1u) { color = matcap(normalize(turn(n))); }
  else if (mode == 2u) { color = 0.5 + 0.5 * n; }
  else if (mode == 3u) { color = depthColor(i.depth); }
  // What the material has (ModelViews), as it is: numbers from black to white, and colors as they're shown, however bright.
  else if (mode == 10u) { color = encode(clamp(base.rgb, vec3f(0.0), vec3f(1.0))); }
  else if (mode == 11u) { color = vec3f(metal); }
  else if (mode == 12u) { color = vec3f(clamp(rough, 0.0, 1.0)); }
  else if (mode == 13u) { color = encode(clamp(zero, vec3f(0.0), vec3f(1.0))); }
  else if (mode == 14u) { color = vec3f(clamp(occlusion, 0.0, 1.0)); }
  else if (mode == 15u) { color = encode(max(own, vec3f(0.0)) / max(1.0, max(own.r, max(own.g, own.b)))); }
  else if (mode == 16u) { color = vec3f(select(clamp(base.a, 0.0, 1.0), 1.0, alphaMode == 0u)); }
  else if (mode == 17u) { color = bump; }
  else if (mode == 18u) { color = vec3f(fract(i.uv.xy), 0.0); }
  else if (unlit) { color = encode(clamp(base.rgb, vec3f(0.0), vec3f(1.0))); }
  else {
    rough = clamp(rough, 0.045, 1.0);
    let a = rough * rough;
    let facing = clamp(dot(n, toEye), 0.001, 1.0);
    // Karis's fit of how much of a rough mirror's light comes back, and what bounces more than once (Fdez-Aguera).
    let q = rough * vec4f(-1.0, -0.0275, -0.572, 0.022) + vec4f(1.0, 0.0425, 1.04, -0.04);
    let g = min(q.x * q.x, exp2(-9.28 * facing)) * q.x + q.y;
    let ab = vec2f(-1.04, 1.04) * g + q.zw;
    let single = zero * ab.x + ab.y;
    let mean = zero + (1.0 - zero) / 21.0;
    let rest = 1.0 - ab.x - ab.y;
    let more = single * mean * rest / (1.0 - mean * rest);
    let mirrored = reflect(-toEye, n);
    var shown: vec3f;
    var around: vec3f;
    if (M.environmentAt > 0u) { shown = environmentToward(mirrored, rough, M.environmentAt); around = environmentDiffuse(n, M.environmentAt); }
    else { shown = studioSpecular(mirrored, a); around = studioDiffuse(n); }
    var light = single * shown + (more + diffuse * max(1.0 - single - more, vec3f(0.0))) * around;
    light *= occlusion;
    // The file's own lights.
    for (var k = 0u; k < M.lights; k++) {
      let at = M.lightsAt + 4u * k;
      let place = pose[at];
      let way = pose[at + 1u];
      let cone = pose[at + 3u];
      var l = -way.xyz;
      var shine = pose[at + 2u].rgb;
      if (place.w > 0.5) {
        l = place.xyz - i.world;
        let d2 = max(dot(l, l), 1e-8);
        l /= sqrt(d2);
        shine /= d2;
        if (way.w > 0.0) { let s = d2 / (way.w * way.w); shine *= clamp(1.0 - s * s, 0.0, 1.0); }
        if (place.w > 1.5) { let s = clamp(-dot(way.xyz, l) * cone.x + cone.y, 0.0, 1.0); shine *= s * s; }
      }
      let nl = dot(n, l);
      if (nl <= 0.0) { continue; }
      let h = normalize(l + toEye);
      let nh = clamp(dot(n, h), 0.0, 1.0);
      let aa = a * a;
      let e = nh * nh * (aa - 1.0) + 1.0;
      let f = zero + (1.0 - zero) * pow(1.0 - clamp(dot(toEye, h), 0.0, 1.0), 5.0);
      let smith = 0.5 / max(nl * sqrt(facing * facing * (1.0 - aa) + aa) + facing * sqrt(nl * nl * (1.0 - aa) + aa), 1e-6);
      light += nl * shine * (f * (smith * aa / (Pi * e * e)) + (1.0 - f) * diffuse / Pi);
    }
    color = encode(clamp(toneMap(light + own), vec3f(0.0), vec3f(1.0)));
  }
  if (V.flags.z > 0.0 && i.topology == 0u) {
    // As the meshes' lines.
    let a = dot(wx, wx);
    let b = dot(wx, wy);
    let c = dot(wy, wy);
    let det = max(a * c - b * b, 1e-30);
    let altitude = inverseSqrt(max((c * bx * bx - 2.0 * b * bx * by + a * by * by) / det, vec3f(1e-30)));
    let toEdge = i.bary * altitude;
    let pixel = baryPixel * altitude;
    var cover = 0.0;
    for (var k = 0u; k < 3u; k++) { cover = max(cover, lineCover(toEdge[k], pixel[k], 0.5 * V.line.x)); }
    color = mix(color, V.wire.rgb, cover);
    alpha = max(alpha, cover);
  }
  if (V.meshlet.z > 0.0 && alpha < 1.0) {
    if (alpha <= randomDither(i.position.xy - 0.5, i.own)) { discard; } // how see-through it is comes from how many of its pixels are there
    alpha = 1.0;
  }
  return vec4f(color * alpha, alpha);
}
`;
// A texture's next smaller level.
Shaders["gpu-smaller"] = `
@group(0) @binding(0) var larger: texture_2d<f32>;
@group(0) @binding(1) var between: sampler;
struct Out { @builtin(position) position: vec4f, @location(0) uv: vec2f }
@vertex
fn vertexMain(@builtin(vertex_index) i: u32) -> Out {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Out(vec4f(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0), p);
}
@fragment
fn fragmentMain(i: Out) -> @location(0) vec4f { return textureSampleLevel(larger, between, i.uv, 0.0); }
`;
