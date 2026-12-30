// A tree of boxes around a scene's quads or Gaussians, made once they're loaded, so that those out of view are neither sorted nor drawn.
"use strict";

// How many are in a leaf: as many as the sort takes in a block, so that a list of leaves is all it needs. The last leaf can have fewer.
const LeafSize = 256;
// How far a Gaussian shows, in sigmas: its alpha is under 1/255 from there on, even with Opacity at 2.
const SplatReach = 3.6;

// { items, blocks, boxes }: the items by leaf, how many leaves, and the nodes' boxes. A node is followed by its first half's nodes,
// then its second half's: 9 numbers each, their centers' least and most, and the most that one goes past its center, along each axis.
function buildBvh(s) {
  const n = s.count, c = s.centers, soup = s.kind === "soup", blocks = Math.ceil(n / LeafSize);
  const past = new Float32Array(n * 3), size = new Float32Array(n), items = new Uint32Array(n);
  for (let p = 0; p < n; p++) {
    items[p] = p;
    for (let k = 0; k < 3; k++) {
      // Two corners from the center, whose opposites are the other two; or a deviation, the root of the covariance's diagonal.
      const e = soup ? Math.max(Math.abs(s.poly[p * 24 + 4 + k]), Math.abs(s.poly[p * 24 + 8 + k])) : Math.sqrt(Math.max(0, s.splat[p * 16 + [4, 7, 9][k]])) * SplatReach;
      past[p * 3 + k] = e;
      size[p] = Math.max(size[p], 2 * e);
    }
  }
  const boxes = new Float32Array(Math.max(0, 2 * blocks - 1) * 9);
  const low = new Float64Array(4), high = new Float64Array(4);
  // Puts the items from a to b that come before the one at m, by `by`, before it, and the rest after (quickselect).
  const keys = new Float32Array(n);
  const part = (a, b, m, by, stride, at) => {
    for (let i = a; i < b; i++) keys[i] = by[items[i] * stride + at]; // kept beside the items: looking them up each time is slower
    let l = a, r = b - 1;
    while (l < r) {
      const pivot = keys[(l + r) >> 1];
      let i = l, j = r;
      while (i <= j) {
        while (keys[i] < pivot) i++;
        while (keys[j] > pivot) j--;
        if (i <= j) { const t = items[i], x = keys[i]; items[i] = items[j]; keys[i++] = keys[j]; items[j] = t; keys[j--] = x; }
      }
      if (m <= j) r = j; else if (m >= i) l = i; else break;
    }
  };
  const build = (node, first, last) => { // of the leaves from first to last
    const a = first * LeafSize, b = Math.min(n, last * LeafSize), o = node * 9;
    if (last - first === 1) {
      boxes.fill(Infinity, o, o + 3);
      boxes.fill(-Infinity, o + 3, o + 6);
      for (let i = a; i < b; i++) {
        const p = items[i] * 3;
        for (let k = 0; k < 3; k++) {
          boxes[o + k] = Math.min(boxes[o + k], c[p + k]);
          boxes[o + 3 + k] = Math.max(boxes[o + 3 + k], c[p + k]);
          boxes[o + 6 + k] = Math.max(boxes[o + 6 + k], past[p + k]);
        }
      }
      return;
    }
    // Halved across its longest axis, or by size if they differ by more than that: a large one would have its whole leaf drawn.
    low.fill(Infinity);
    high.fill(-Infinity);
    for (let i = a; i < b; i++) {
      const p = items[i];
      for (let k = 0; k < 4; k++) {
        const x = k < 3 ? c[p * 3 + k] : size[p];
        if (x < low[k]) low[k] = x;
        if (x > high[k]) high[k] = x;
      }
    }
    let axis = 0;
    for (let k = 1; k < 4; k++) if (high[k] - low[k] > high[axis] - low[axis]) axis = k;
    const middle = first + ((last - first + 1) >> 1);
    if (axis < 3) part(a, b, middle * LeafSize, c, 3, axis); else part(a, b, middle * LeafSize, size, 1, 0);
    const left = node + 1, right = node + 2 * (middle - first);
    build(left, first, middle);
    build(right, middle, last);
    for (let k = 0; k < 9; k++) boxes[o + k] = k < 3 ? Math.min(boxes[left * 9 + k], boxes[right * 9 + k]) : Math.max(boxes[left * 9 + k], boxes[right * 9 + k]);
  };
  if (blocks) build(0, 0, blocks);
  return { items, blocks, boxes, leaves: new Uint32Array(blocks) };
}

// The leaves with anything in view: { leaves, blocks, count }, their numbers, how many, and how many items they have. The one with fewer
// than the rest comes last. Nearer ones come first if `nearFirst`,
// but smaller ones before those several times as large, most of which they may hide. `v` is what the renderer draws with.
function visibleLeaves(s, v, nearFirst) {
  const { boxes, leaves, blocks: all } = s.bvh, { R, T, lens: [fx, fy, cx, cy] } = v, soup = s.kind === "soup", outline = v.outline ? 1 : 0;
  // Past the picture's edges, in pixels, for the blur and the pixels' own size; and past the quads' edges or the ellipses', in world units.
  const margin = 4 * Math.sqrt(v.blur) + 4 + outline * v.linePixels;
  const reach = (soup ? 1.5 * v.sigma * (v.exponent === 0 ? 2.6 : 9 ** (1 / v.exponent)) : 0) + outline * 2 * v.lineWidth;
  // Each side's plane through the eye: how far inside a center is, and by how much its reach makes up for being outside.
  const planes = [[0, 1, fx, cx, v.W], [0, -1, fx, v.W - cx, v.W], [3, 1, fy, cy, v.H], [3, -1, fy, v.H - cy, v.H]].map(([row, sign, f, edge, across]) => {
    const slope = (edge + margin) / f, n = [0, 1, 2].map(k => sign * R[row + k] + slope * R[6 + k]);
    // A Gaussian's shape on the screen is taken at its center, up to 1.3 times as far out as the edge is (the shaders' limX and limY).
    const most = 1.3 * Math.max(edge, across - edge) / f, w = n.map((x, k) => soup ? Math.abs(x) : Math.max(Math.abs(x), Math.abs(sign * R[row + k] + most * R[6 + k])));
    return [...n, sign * T[row / 3] + slope * T[2] + reach * Math.hypot(...n), ...w];
  });
  planes.push([R[6], R[7], R[8], T[2], 0, 0, 0]); // behind the eye
  let blocks = 0, short = false;
  const emit = leaf => { if (leaf === all - 1) short = true; else leaves[blocks++] = leaf; };
  const visit = (node, first, last, inside) => {
    const o = node * 9;
    if (!inside) {
      inside = true;
      for (const p of planes) {
        let most = p[3], least = p[3];
        for (let k = 0; k < 3; k++) {
          const a = p[k] * boxes[o + k], b = p[k] * boxes[o + 3 + k];
          most += Math.max(a, b) + p[4 + k] * boxes[o + 6 + k];
          least += Math.min(a, b);
        }
        if (most < 0) return;
        if (least < 0) inside = false;
      }
    }
    if (last - first === 1) { emit(first); return; }
    const middle = first + ((last - first + 1) >> 1), left = node + 1, right = node + 2 * (middle - first);
    let depth = 0; // how much farther the second half's middle is
    const sizeOf = o => boxes[o + 6] + boxes[o + 7] + boxes[o + 8];
    if (nearFirst && sizeOf(right * 9) < 3 * sizeOf(left * 9)) for (let k = 0; k < 3; k++) depth += R[6 + k] * (boxes[right * 9 + k] + boxes[right * 9 + 3 + k] - boxes[left * 9 + k] - boxes[left * 9 + 3 + k]);
    if (depth < 0) visit(right, middle, last, inside);
    visit(left, first, middle, inside);
    if (!(depth < 0)) visit(right, middle, last, inside);
  };
  if (all) visit(0, 0, all, false);
  let count = blocks * LeafSize;
  if (short) { leaves[blocks++] = all - 1; count += s.count - (all - 1) * LeafSize; }
  return { leaves, blocks, count };
}
