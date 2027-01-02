// The seams between quads, blended: what's between a pixel and the next that no quad's own colors explain is taken away, by a correction d whose gradient is as
// near to that as it can be while d itself stays near 0. That's a screened Poisson equation. Two steps of conjugate gradients solve it, each led by a multigrid
// V-cycle: at half the size, and half of that, and so on, for what's left of it (docs/superpowers/specs/2026-12-30-blend-seams-design.md). The desktop program's
// is cpp/shaders/seams.comp. Each entry point is a pass, and has only the bindings that it uses.
// Where no quad covers a pixel, all of every step is to go and nothing holds d, so that d is a color with no steps of its own: Laplace's equation, between the blended
// colors around it. The quads don't give way to that, so it's solved after them, by V-cycles that go on from a first guess: the means of what's covered, at half the size,
// half of that, and so on, and back between them (docs/superpowers/specs/2027-01-01-laplace-fill-design.md). WebGL2 has this part too (webgl/screen.js).
"use strict";
{
  // d's neighbors by their weights, to the right and down, and the weights' sum. `of` is d at q, from textures d and e.
  const around = (name, of) => `
fn ${name}(d: texture_2d<f32>, e: texture_2d<f32>, weights: texture_2d<f32>, p: vec2i, size: vec2i) -> vec4f {
  var sum = vec4f(0.0);
  let weight = textureLoad(weights, p, 0).xy; // 0 past the picture
  if (p.x + 1 < size.x) { let q = p + Right; sum += vec4f(${of}, 1.0) * weight.x; }
  if (p.y + 1 < size.y) { let q = p + Down; sum += vec4f(${of}, 1.0) * weight.y; }
  if (p.x > 0) { let q = p - Right; sum += vec4f(${of}, 1.0) * textureLoad(weights, q, 0).x; }
  if (p.y > 0) { let q = p - Down; sum += vec4f(${of}, 1.0) * textureLoad(weights, q, 0).y; }
  return sum;
}`;
  const pass = (name, body) => `
@compute @workgroup_size(8, 8)
fn ${name}(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  let size = vec2i(textureDimensions(a));
  if (any(p >= vec2i(textureDimensions(next)))) { return; }
${body}
}`;
  // Adds up what each of 256 has in sums, into the first.
  const addUp = `
  for (var apart = 128u; apart > 0u; apart /= 2u) {
    workgroupBarrier();
    if (at < apart) { sums[at] += sums[at + apart]; }
  }`;
  const parts = (name, body) => `
@compute @workgroup_size(16, 16)
fn ${name}(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) at: u32, @builtin(workgroup_id) group: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let p = vec2i(id.xy);
  let size = vec2i(textureDimensions(a));
  var product = vec3f(0.0);
  if (within(p, size)) {
${body}
  }
  sums[at] = product;${addUp}
  if (at == 0u) { parts[group.y * groups.x + group.x] = vec4f(sums[0], 0.0); }
}`;
  const total = (name, body) => `
@compute @workgroup_size(256)
fn ${name}(@builtin(local_invocation_index) at: u32) {
  var own = vec3f(0.0);
  for (var k = at; k < arrayLength(&parts); k += 256u) { own += parts[k].rgb; }
  sums[at] = own;${addUp}
  if (at == 0u) {
    let sum = sums[0];
${body}
  }
}`;
  Shaders["gpu-seams"] = `
struct Seams { screen: f32, hold: f32, edge: f32, blends: f32 } // how near to 0 d stays where there are no edges, and at one; the size of a real edge; and whether seams are blended
struct Steps { rest: vec4f, share: vec4f, along: array<vec4f, 2> } // r.z; how much of the first direction the second has; and how far to go along each
@group(0) @binding(0) var a: texture_2d<f32>;
@group(0) @binding(1) var b: texture_2d<f32>;
@group(0) @binding(2) var c: texture_2d<f32>;
@group(0) @binding(3) var next: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var nextToo: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var e: texture_2d<f32>;
@group(0) @binding(6) var<storage, read_write> parts: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> steps: Steps;
@group(0) @binding(8) var<uniform> S: Seams;
var<workgroup> sums: array<vec3f, 256>;
const Covered = 0.02; // as in gpu-common
const Leak = 0.02;    // how much of a correction gets over a real edge
const Around = 2;     // how many pixels around an edge d is held
const Reach = 3;      // how many pixels each way an edge's steps are added up over
const Right = vec2i(1, 0);
const Down = vec2i(0, 1);
fn within(p: vec2i, size: vec2i) -> bool { return all(p >= vec2i(0)) && all(p < size); }
// Alpha is above 1 where the capture's cameras show.
fn quads(color: vec4f) -> bool { return color.a >= Covered && color.a <= 1.01; }
// 1 over the sum of what is d's own, within what a 16-bit float can be: where nothing's around a pixel it's the reach squared.
fn ownShare(sum: f32) -> f32 { return min(1.0 / max(sum, 1e-5), 65504.0); }
fn ratio(x: vec3f, y: vec3f, most: f32) -> vec3f { return clamp(select(vec3f(0.0), x / max(y, vec3f(1e-30)), y > vec3f(0.0)), vec3f(0.0), vec3f(most)); }
${around("aroundFirst", "0.8 * textureLoad(d, q, 0).rgb * textureLoad(e, q, 0).w")}
${around("aroundBack", "textureLoad(d, q, 0).rgb + textureLoad(e, q / 2, 0).rgb")}
${around("aroundOf", "textureLoad(d, q, 0).rgb")}

// What's to go of the step to the next pixel, times its weight, and the weight. a: the picture; e: the same without the harmonics; own: the quads' own gradients
// along the axis. An edge is some pixels wide, so its size is its steps' sum. A real one is there without the harmonics too: those are one color for each quad.
fn seam(own: texture_2d<f32>, p: vec2i, axis: vec2i, size: vec2i) -> vec4f {
  var color: array<vec4f, 2 * Reach + 2>;
  var plain: array<vec3f, 2 * Reach + 2>;
  var there: array<bool, 2 * Reach + 2>;
  var stepOf: array<vec3f, 2 * Reach + 1>;
  var baseStep: array<vec3f, 2 * Reach + 1>;
  for (var k = 0; k < 2 * Reach + 2; k++) {
    let q = p + (k - Reach) * axis;
    var x = vec4f(0.0);
    if (within(q, size)) { x = textureLoad(a, q, 0); }
    there[k] = quads(x);
    color[k] = vec4f(x.rgb / max(x.a, Covered), x.a);
    if (there[k]) { plain[k] = textureLoad(e, q, 0).rgb / x.a; }
  }
  if (!there[Reach] || !there[Reach + 1]) { return vec4f(0.0); }
  for (var k = 0; k < 2 * Reach + 1; k++) {
    if (!there[k] || !there[k + 1]) { continue; }
    let g = textureLoad(own, p + (k - Reach) * axis, 0);
    let by = g.rgb / max(g.a, Covered);
    stepOf[k] = min(color[k + 1].rgb, vec3f(1.0)) - min(color[k].rgb + by, vec3f(1.0)); // as it's shown: what's past 1 isn't
    baseStep[k] = plain[k + 1] - plain[k] - by;
  }
  let here = stepOf[Reach];
  let baseHere = baseStep[Reach];
  var after = here;
  var before = here;
  var baseAfter = baseHere;
  var baseBefore = baseHere;
  var most = length(here);
  var baseMost = length(baseHere);
  for (var k = 1; k <= Reach; k++) {
    after += stepOf[Reach + k];
    before += stepOf[Reach - k];
    baseAfter += baseStep[Reach + k];
    baseBefore += baseStep[Reach - k];
    most = max(most, max(length(after + before - here), max(length(after), length(before))));
    baseMost = max(baseMost, max(length(baseAfter + baseBefore - baseHere), max(length(baseAfter), length(baseBefore))));
  }
  let real = smoothstep(0.0, S.edge, min(most, baseMost) / sqrt(3.0));
  let weight = mix(1.0, Leak, real);
  return vec4f(here * (1.0 - real) * weight, weight);
}
${pass("edges", `  textureStore(next, p, seam(b, p, Right, size));
  textureStore(nextToo, p, seam(c, p, Down, size));`)}

// a and b: what's to go. The equation's right side, and the weights, how near to 0 d stays, and 1 over all that's d's own.
// Far from edges a blend can reach over whole quads. Near them it can't: what's kept of one side of a thing and not of the other would add up over that far.
${pass("setup", `  let right = textureLoad(a, p, 0);
  let down = textureLoad(b, p, 0);
  var left = vec4f(0.0);
  var up = vec4f(0.0);
  if (p.x > 0) { left = textureLoad(a, p - Right, 0); }
  if (p.y > 0) { up = textureLoad(b, p - Down, 0); }
  var least = 1.0;
  for (var k = -Around; k <= Around; k++) { for (var l = -Around; l <= Around; l++) {
    let q = clamp(p + vec2i(k, l), vec2i(0), size - 1);
    let x = textureLoad(a, q, 0).a;
    let y = textureLoad(b, q, 0).a;
    if (x > 0.0) { least = min(least, x); }
    if (y > 0.0) { least = min(least, y); }
  } }
  let real = (1.0 - least) / (1.0 - Leak);
  let screen = S.screen + S.hold * real * real;
  textureStore(next, p, vec4f(right.rgb + down.rgb - left.rgb - up.rgb, 0.0));
  textureStore(nextToo, p, vec4f(right.a, down.a, screen, ownShare(screen + right.a + down.a + left.a + up.a)));`)}

// a: the weights at twice the size. All of four pixels' hold on d, and two edges in one, twice as long.
fn halved(p: vec2i, axis: vec2i, size: vec2i) -> f32 {
  var weight = 0.0;
  for (var k = 0; k < 2; k++) {
    let q = 2 * p + axis + k * (vec2i(1) - axis);
    if (within(q, size)) { weight += 0.5 * dot(textureLoad(a, q, 0).xy, vec2f(axis)); }
  }
  return weight;
}
${pass("weights", `  var screen = 0.0;
  for (var k = 0; k < 4; k++) {
    let q = 2 * p + vec2i(k & 1, k >> 1);
    if (within(q, size)) { screen += textureLoad(a, q, 0).z; }
  }
  let right = halved(p, Right, size);
  let down = halved(p, Down, size);
  var before = 0.0;
  if (p.x > 0) { before += halved(p - Right, Right, size); }
  if (p.y > 0) { before += halved(p - Down, Down, size); }
  textureStore(next, p, vec4f(right, down, screen, ownShare(screen + right + down + before)));`)}

// a: the right side; b: the weights. Two damped Jacobi steps from nothing, the first of which only takes a pixel itself.
${pass("first", `  let side = textureLoad(a, p, 0).rgb;
  let own = textureLoad(b, p, 0).w;
  textureStore(next, p, vec4f(mix(0.8 * side * own, (side + aroundFirst(a, b, b, p, size).rgb) * own, 0.8), 0.0));`)}

// a: d; b: the right side; c: the weights. A damped Jacobi step.
${pass("relax", `  textureStore(next, p, vec4f(mix(textureLoad(a, p, 0).rgb, (textureLoad(b, p, 0).rgb + aroundOf(a, a, c, p, size).rgb) * textureLoad(c, p, 0).w, 0.8), 0.0));`)}

// The same, once d has its correction from half the size, e.
${pass("back", `  let d = textureLoad(a, p, 0).rgb + textureLoad(e, p / 2, 0).rgb;
  textureStore(next, p, vec4f(mix(d, (textureLoad(b, p, 0).rgb + aroundBack(a, e, c, p, size).rgb) * textureLoad(c, p, 0).w, 0.8), 0.0));`)}

// The same as for relax, at twice the size: what d leaves of the right side, for this size to solve.
${pass("rest", `  var left = vec3f(0.0);
  for (var k = 0; k < 4; k++) {
    let q = 2 * p + vec2i(k & 1, k >> 1);
    if (!within(q, size)) { continue; }
    let sum = aroundOf(a, a, c, q, size);
    left += textureLoad(b, q, 0).rgb + sum.rgb - (textureLoad(c, q, 0).z + sum.a) * textureLoad(a, q, 0).rgb;
  }
  textureStore(next, p, vec4f(left, 0.0));`)}

// a and b: their product, added up for each 16 by 16 pixels.
${parts("product", `    product = textureLoad(a, p, 0).rgb * textureLoad(b, p, 0).rgb;`)}

// a: a direction; b: the weights. The equation's left side of it, and the two's product.
${parts("across", `    let sum = aroundOf(a, a, b, p, size);
    let d = textureLoad(a, p, 0).rgb;
    let left = (textureLoad(b, p, 0).z + sum.a) * d - sum.rgb;
    textureStore(next, p, vec4f(left, 0.0));
    product = left * d;`)}

// All of a product's parts, and what follows from them. The ratios are near 1 or less, but for rounding once there's next to nothing left to do.
${total("firstRest", `    steps.rest = vec4f(sum, 0.0);`)}
${total("nextRest", `    steps.share = vec4f(ratio(sum, steps.rest.rgb, 1.0), 0.0);
    steps.rest = vec4f(sum, 0.0);`)}
${total("firstAlong", `    steps.along[0] = vec4f(ratio(steps.rest.rgb, sum, 4.0), 0.0);`)}
${total("nextAlong", `    steps.along[1] = vec4f(ratio(steps.rest.rgb, sum, 4.0), 0.0);`)}

// a: the first direction, which is kept; b: the left side of it; c: the right side, and what's left of that.
${pass("firstStep", `  let d = textureLoad(a, p, 0).rgb;
  textureStore(next, p, vec4f(d, 0.0));
  textureStore(nextToo, p, vec4f(textureLoad(c, p, 0).rgb - steps.along[0].rgb * textureLoad(b, p, 0).rgb, 0.0));`)}

// a: the V-cycle's d; b: the first direction. The second.
${pass("nextDirection", `  textureStore(next, p, vec4f(textureLoad(a, p, 0).rgb + steps.share.rgb * textureLoad(b, p, 0).rgb, 0.0));`)}

// a: the picture; b and c: the two directions, which make d.
${pass("apply", `  var color = textureLoad(a, p, 0);
  let d = steps.along[0].rgb * textureLoad(b, p, 0).rgb + steps.along[1].rgb * textureLoad(c, p, 0).rgb;
  if (quads(color)) { color = vec4f(max(color.rgb + d * color.a, vec3f(0.0)), color.a); }
  textureStore(next, p, color);`)}

// a and b: the two directions. d, for the gaps.
${pass("correction", `  textureStore(next, p, vec4f(steps.along[0].rgb * textureLoad(a, p, 0).rgb + steps.along[1].rgb * textureLoad(b, p, 0).rgb, 0.0));`)}

// a: the picture; b: its correction, if it has one. What the quads show at a pixel, and whether they do.
fn blended(p: vec2i) -> vec4f {
  let color = textureLoad(a, p, 0);
  if (!quads(color)) { return vec4f(0.0); }
  return vec4f(clamp(color.rgb / color.a + S.blends * textureLoad(b, p, 0).rgb, vec3f(0.0), vec3f(1.0)), 1.0);
}
// Of the gaps, as setup: the right side is the colors of the quads beside a pixel, and they hold it as much as there are of them.
${pass("gaps", `  var side = vec4f(0.0);
  var gap = vec4f(0.0);
  if (blended(p).a == 0.0) {
    for (var k = 0; k < 4; k++) {
      let q = p + select(Down, Right, k < 2) * (1 - 2 * (k & 1));
      if (!within(q, size)) { continue; }
      let color = blended(q);
      side += color;
      gap[k] = 1.0 - color.a;
    }
  }
  textureStore(next, p, vec4f(side.rgb, 0.0));
  textureStore(nextToo, p, vec4f(gap.x, gap.z, side.a, ownShare(side.a + dot(gap, vec4f(1.0)))));`)}

// Of twice the size: what's covered of four pixels, and whether any is. From the picture, or the last of these.
${["pictureMeans", "means"].map((name, k) => pass(name, `  var sum = vec4f(0.0);
  for (var k = 0; k < 4; k++) {
    let q = 2 * p + vec2i(k & 1, k >> 1);
    if (within(q, size)) { sum += ${k ? "textureLoad(a, q, 0)" : "blended(q)"}; }
  }
  textureStore(next, p, select(vec4f(0.0), sum / max(sum.a, 1.0), sum.a > 0.0));`)).join("")}

// a: the smallest of the means. Where there's none, those of all the others, the nearer the more.
${pass("farthest", `  var color = textureLoad(a, p, 0);
  if (color.a == 0.0) { for (var y = 0; y < size.y; y++) { for (var x = 0; x < size.x; x++) {
    let other = textureLoad(a, vec2i(x, y), 0);
    let to = vec2f(vec2i(x, y) - p);
    if (other.a > 0.0) { color += other / (dot(to, to) * dot(to, to)); }
  } } }
  textureStore(next, p, vec4f(color.rgb / max(color.a, 1e-30), 0.0));`)}

// a: the means, or at the picture's size the right side, which has none; b: the guess at half the size. This size's guess.
${pass("between", `  var color = textureLoad(a, p, 0);
  if (color.a == 0.0) {
    let q = p / 2;
    let to = clamp(q + 2 * (p & vec2i(1)) - 1, vec2i(0), vec2i(textureDimensions(b)) - 1);
    color = (9.0 * textureLoad(b, q, 0) + 3.0 * (textureLoad(b, vec2i(to.x, q.y), 0) + textureLoad(b, vec2i(q.x, to.y), 0)) + textureLoad(b, to, 0)) / 16.0;
  }
  textureStore(next, p, vec4f(color.rgb, 0.0));`)}

// a: the picture; b: d; c: the gaps' colors; e: which of them to fill. Filled ones are covered from here on.
${pass("fill", `  var color = textureLoad(a, p, 0);
  if (quads(color)) {
    color = vec4f(max(color.rgb + S.blends * textureLoad(b, p, 0).rgb * color.a, vec3f(0.0)), color.a);
  } else if (color.a < Covered && textureLoad(e, p, 0).a > 0.0) {
    color = vec4f(clamp(textureLoad(c, p, 0).rgb, vec3f(0.0), vec3f(1.0)), 1.0);
  }
  textureStore(next, p, color);`)}
`;
}
