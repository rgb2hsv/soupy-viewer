// The depth sort: its keys, then a radix sort of them.
"use strict";
Shaders["gpu-keys"] = `
// Each springl's or Gaussian's sort key: its center's camera depth, as bits that sort far to near. Those of the leaves in view, a
// workgroup each: 256 centers from 256 times the leaf's number, with their own numbers, as bits, in w.
@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var<storage, read> centers: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> keys: array<u32>;
@group(0) @binding(3) var<storage, read_write> values: array<u32>;
@group(0) @binding(4) var<storage, read> leaves: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) t: u32) {
  let block = group.y * V.counts.y + group.x;
  let i = block * 256u + t;
  if (i >= V.counts.x) { return; }
  let center = centers[leaves[block] * 256u + t];
  let bits = bitcast<u32>(dot(V.r2.xyz, center.xyz) + V.t.z);
  let ordered = select(bits | 0x80000000u, ~bits, (bits & 0x80000000u) != 0u); // ascending like the floats
  keys[i] = ~ordered;                                                         // so ascending keys go far to near
  values[i] = bitcast<u32>(center.w);
}
`;
Shaders["gpu-radix"] = `
// One 4-bit pass of an LSD radix sort, in three steps over blocks of 256 keys: count each block's digits; scan the counts
// (digit by digit, block by block) into where each block's keys of each digit go; scatter the keys there, in order.
struct Pass { count: u32, shift: u32, blocks: u32, across: u32 }
@group(0) @binding(0) var<uniform> P: Pass;
@group(0) @binding(1) var<storage, read_write> counts: array<u32>; // [digit * blocks + block]

#ifdef COUNT
@group(0) @binding(2) var<storage, read> keys: array<u32>;
var<workgroup> tally: array<atomic<u32>, 16>;
@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) t: u32) {
  let block = group.y * P.across + group.x;
  if (t < 16u) { atomicStore(&tally[t], 0u); }
  workgroupBarrier();
  let i = block * 256u + t;
  if (block < P.blocks && i < P.count) { atomicAdd(&tally[(keys[i] >> P.shift) & 15u], 1u); }
  workgroupBarrier();
  if (t < 16u && block < P.blocks) { counts[t * P.blocks + block] = atomicLoad(&tally[t]); }
}
#endif

#ifdef SCAN
var<workgroup> sums: array<u32, 256>;
@compute @workgroup_size(256)
fn main(@builtin(local_invocation_index) t: u32) {
  let total = P.blocks * 16u;
  let each = (total + 255u) / 256u;
  let first = min(t * each, total);
  let last = min(first + each, total);
  var sum = 0u;
  for (var i = first; i < last; i++) { sum += counts[i]; }
  sums[t] = sum;
  workgroupBarrier();
  for (var step = 1u; step < 256u; step <<= 1u) {
    var add = 0u;
    if (t >= step) { add = sums[t - step]; }
    workgroupBarrier();
    sums[t] += add;
    workgroupBarrier();
  }
  var run = sums[t] - sum;
  for (var i = first; i < last; i++) { let v = counts[i]; counts[i] = run; run += v; }
}
#endif

#ifdef SCATTER
@group(0) @binding(2) var<storage, read> keysIn: array<u32>;
@group(0) @binding(3) var<storage, read> valuesIn: array<u32>;
@group(0) @binding(4) var<storage, read_write> keysOut: array<u32>;
@group(0) @binding(5) var<storage, read_write> valuesOut: array<u32>;
// Each key's rank among the block's keys of its digit: how many earlier keys in the block share it (a stable order).
var<workgroup> digits: array<u32, 256>;
@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) t: u32) {
  let block = group.y * P.across + group.x;
  let i = block * 256u + t;
  let valid = block < P.blocks && i < P.count;
  var key = 0u;
  var value = 0u;
  var digit = 16u; // none: past the end
  if (valid) {
    key = keysIn[i];
    value = valuesIn[i];
    digit = (key >> P.shift) & 15u;
  }
  digits[t] = digit;
  workgroupBarrier();
  if (valid) {
    var rank = 0u;
    for (var j = 0u; j < t; j++) { rank += u32(digits[j] == digit); }
    let at = counts[digit * P.blocks + block] + rank;
    keysOut[at] = key;
    valuesOut[at] = value;
  }
}
#endif
`;
