// Meshlet hierarchies (.mlod).
"use strict";

// What meshlet-viewer and meshlet-optimizer write: a version, the builder's settings, then the mesh, its meshlets and
// each one's place in the hierarchy, as cereal's portable binary archive (a byte for the byte order, then each value as it
// is, bools in a byte, arrays after their length in 64 bits). Version 2 has texture coordinates.
const NothingCoarser = 3e38; // the coarser error of a meshlet that nothing replaces
function loadMlod(buffer, name) {
  const t0 = performance.now(), view = new DataView(buffer);
  let at = 1;
  const need = bytes => { if (at + bytes > buffer.byteLength) throw new Error(`${name} is truncated or corrupt`); const o = at; at += bytes; return o; };
  const u32 = () => view.getUint32(need(4), true), f32 = () => view.getFloat32(need(4), true);
  const u64 = () => { const o = need(8); return view.getUint32(o, true) + view.getUint32(o + 4, true) * 2 ** 32; };
  // n records of `size` bytes, copied so they're aligned.
  const array = (Type, size) => { const n = u64(), o = need(n * size); return new Type(buffer.slice(o, o + n * size)); };
  if (view.getUint8(0) !== 1) throw new Error(`${name} was written on a big-endian machine, which this viewer doesn't read`);
  u32(); // "MLOD", which load() checked
  const version = u32();
  if (version !== 1 && version !== 2) throw new Error(`${name} is version ${version} of .mlod; this viewer reads versions 1 and 2`);
  need(4 * 7 + 1 + 2 + 4 + 4); // the builder's settings
  const vertices = array(Float32Array, 24), texcoords = version >= 2 ? array(Float32Array, 8) : new Float32Array(0);
  const indices = array(Uint32Array, 4);
  const low = [f32(), f32(), f32()], high = [f32(), f32(), f32()];
  need(4 * 4); // the centroid and the radius around it
  const edge = f32();
  const meshlets = array(Uint32Array, 16), meshletVertices = array(Uint32Array, 4), meshletTriangles = array(Uint8Array, 1);
  array(Uint8Array, 32); // the bounds and normal cones culling uses
  const lods = array(Float32Array, 48), levelOf = new Uint32Array(lods.buffer);
  array(Uint8Array, 1); // which edges are each meshlet's border: found below instead
  need(8); // the build's seconds
  const hasLods = view.getUint8(need(1)) !== 0;
  need(16); // triangle counts
  array(Uint8Array, 8);  // each level's meshlets,
  array(Uint8Array, 8);  // and triangles: counted below. The rest (the coarsest cut's triangles, the tree that selects on the GPU) isn't needed.

  const n = vertices.length / 6, count = meshlets.length / 4;
  if (!count) throw new Error(`${name} has no meshlets`);
  if (hasLods && lods.length !== count * 12) throw new Error(`${name} is corrupt: its meshlets and levels of detail differ in number`);
  // Meshlet m's triangles are first[m] to first[m + 1] of those drawn.
  const first = new Uint32Array(count + 1);
  let levels = 1;
  for (let m = 0; m < count; m++) {
    const [vertexAt, triangleAt, vertexCount, triangleCount] = meshlets.subarray(m * 4, m * 4 + 4);
    if (vertexAt + vertexCount > meshletVertices.length || triangleAt + 3 * triangleCount > meshletTriangles.length) throw new Error(`${name} is corrupt: meshlet ${m} is out of range`);
    first[m + 1] = first[m] + triangleCount;
    if (hasLods) levels = Math.max(levels, levelOf[m * 12 + 10] + 1);
  }
  const triangles = first[count], corners = triangles * 3, hasUvs = n > 0 && texcoords.length === n * 2;
  // Three corners a triangle, as a mesh's, each with its level's color; bits 3 to 5 of the edges are the meshlet's own.
  const position = new Float32Array(corners * 3), color = new Uint8Array(corners * 4), normal = new Int8Array(corners * 4), uv = new Float32Array(corners * 2);
  const palette = Array.from({ length: levels }, (_, l) => levelColor(l, levels).map(c => Math.round(c * 255)));
  const levelTriangles = new Array(levels).fill(0);
  // A meshlet's border is the edges only one of its triangles has. Vertices at one place count as one: the file's own
  // marks go by vertex number, and meshlet-optimizer gives almost every triangle its own (for its texture coordinates),
  // which marks nearly every edge. `same` is each of the meshlet's vertices' first with its position, found by hashing.
  const bits = new Uint32Array(vertices.buffer), same = new Uint8Array(256), slots = new Int16Array(1024), uses = new Uint8Array(1 << 16);
  const word = i => bits[i] === 0x80000000 ? 0 : bits[i]; // -0 is 0
  const edgeOf = (triangle, k) => {
    const a = same[meshletTriangles[triangle + (k + 1) % 3]], b = same[meshletTriangles[triangle + (k + 2) % 3]];
    return a < b ? a << 8 | b : b << 8 | a;
  };
  for (let m = 0; m < count; m++) {
    const vertexAt = meshlets[m * 4], triangleAt = meshlets[m * 4 + 1], vertexCount = meshlets[m * 4 + 2];
    const level = hasLods ? levelOf[m * 12 + 10] : 0, [red, green, blue] = palette[level];
    const trianglesHere = first[m + 1] - first[m];
    levelTriangles[level] += trianglesHere;
    for (let i = 0; i < trianglesHere * 3; i++) if (meshletTriangles[triangleAt + i] >= vertexCount) throw new Error(`${name} is corrupt: meshlet ${m} names a vertex that isn't there`);
    slots.fill(-1);
    for (let i = 0; i < Math.min(vertexCount, 256); i++) {
      const v = meshletVertices[vertexAt + i] * 6;
      if (v >= n * 6) throw new Error(`${name} is corrupt: meshlet ${m} names a vertex that isn't there`);
      const x = word(v), y = word(v + 1), z = word(v + 2), h = Math.imul(x ^ Math.imul(y ^ Math.imul(z, 0x9e3779b1), 0x85ebca6b), 0xc2b2ae35);
      let slot = (h ^ h >>> 15) & 1023;
      for (;; slot = (slot + 1) & 1023) {
        if (slots[slot] < 0) { slots[slot] = same[i] = i; break; }
        const w = meshletVertices[vertexAt + slots[slot]] * 6;
        if (word(w) === x && word(w + 1) === y && word(w + 2) === z) { same[i] = slots[slot]; break; }
      }
    }
    for (let t = 0; t < trianglesHere; t++) for (let k = 0; k < 3; k++) { const e = edgeOf(triangleAt + t * 3, k); if (uses[e] < 2) uses[e]++; }
    for (let t = first[m], local = triangleAt; t < first[m + 1]; t++, local += 3) {
      const edges = 7 | (uses[edgeOf(local, 0)] === 1 ? 8 : 0) | (uses[edgeOf(local, 1)] === 1 ? 16 : 0) | (uses[edgeOf(local, 2)] === 1 ? 32 : 0);
      for (let k = 0; k < 3; k++) {
        const c = t * 3 + k, v = meshletVertices[vertexAt + meshletTriangles[local + k]];
        position[c * 3] = vertices[v * 6]; position[c * 3 + 1] = vertices[v * 6 + 1]; position[c * 3 + 2] = vertices[v * 6 + 2];
        color[c * 4] = red; color[c * 4 + 1] = green; color[c * 4 + 2] = blue; color[c * 4 + 3] = edges;
        const nx = vertices[v * 6 + 3], ny = vertices[v * 6 + 4], nz = vertices[v * 6 + 5], l = Math.hypot(nx, ny, nz);
        if (l > 0) { normal[c * 4] = Math.round(nx / l * 127); normal[c * 4 + 1] = Math.round(ny / l * 127); normal[c * 4 + 2] = Math.round(nz / l * 127); }
        if (hasUvs) { uv[c * 2] = texcoords[v * 2]; uv[c * 2 + 1] = texcoords[v * 2 + 1]; }
      }
    }
    for (let t = 0; t < trianglesHere; t++) for (let k = 0; k < 3; k++) uses[edgeOf(triangleAt + t * 3, k)] = 0;
  }
  const centers = new Float32Array(n * 3);
  for (let v = 0; v < n; v++) for (let a = 0; a < 3; a++) centers[v * 3 + a] = vertices[v * 6 + a];
  const mid = [0, 1, 2].map(a => 0.5 * (low[a] + high[a]));
  const rows = [["File", name], ["Size", mb(buffer.byteLength)], ["Vertices", n.toLocaleString()], ["Input triangles", (indices.length / 3).toLocaleString()],
    ["Meshlets", count.toLocaleString()], ["Levels", hasLods ? levels.toLocaleString() : "none (one set of meshlets)"],
    ["Finest level", `${levelTriangles[0].toLocaleString()} triangles`], ...(levels > 1 ? [["Coarsest level", `${levelTriangles[levels - 1].toLocaleString()} triangles`]] : []),
    ["Texture coordinates", hasUvs ? "yes" : "none"]];
  return { kind: "meshlets", name, count: n, centers, corners, position, color, normal, uv, hasUvs, hasColors: true, shDegree: 0, edge,
    bounds: { low, high, mid, size: Math.hypot(...sub(high, low)) || 1 },
    meshlets: count, first, lods: hasLods ? lods : null, levelOf, levels, chosen: new Uint8Array(count),
    cut: { indices: new Uint32Array(corners), corners: 0, meshlets: 0, version: 0 }, rows, decodeMs: performance.now() - t0 };
}

// meshlet-viewer's color of a level (its lod_palette.cpp): CIELAB lightness falls evenly from 92 at the finest to 62 at
// the coarsest, the hue turns from yellow through green, blue and magenta to red, and the chroma is the most sRGB shows,
// up to 55.
function levelColor(level, levels) {
  const t = levels > 1 ? level / (levels - 1) : 0, L = 92 - 30 * t, hue = (100 + 300 * t) * Math.PI / 180;
  const inverse = v => v > 6 / 29 ? v * v * v : 3 * (6 / 29) ** 2 * (v - 4 / 29);
  const linear = chroma => {
    const y = (L + 16) / 116, X = 0.95047 * inverse(y + chroma * Math.cos(hue) / 500), Y = inverse(y), Z = 1.08883 * inverse(y - chroma * Math.sin(hue) / 200);
    return [3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z, -0.969266 * X + 1.8760108 * Y + 0.041556 * Z, 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z];
  };
  const shows = chroma => linear(chroma).every(c => c >= -1e-4 && c <= 1 + 1e-4);
  let low = 0, high = 55;
  if (shows(high)) low = high;
  else for (let i = 0; i < 24; i++) { const middle = 0.5 * (low + high); if (shows(middle)) low = middle; else high = middle; }
  return linear(low).map(v => { const c = Math.max(0, Math.min(1, v)); return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055; });
}

// Which meshlets to draw, as meshlet-viewer chooses them: { level }, or { eye, scale, near, threshold } for those whose
// own error is at most `threshold` pixels on the screen while that of the coarser ones in their place is more (scale: the
// pixels a unit of error covers at distance 1). Every meshlet of a group is tested with the same numbers as those that
// replace it, so one or the other is drawn, and there are no cracks. Their corners go to s.cut, whose version changes
// when they do.
function chooseMeshlets(s, view) {
  const d = s.lods, cut = s.cut;
  const pixels = (o, error) => {
    const x = d[o] - view.eye[0], y = d[o + 1] - view.eye[1], z = d[o + 2] - view.eye[2];
    return error / Math.max(Math.sqrt(x * x + y * y + z * z) - d[o + 3], view.near) * view.scale;
  };
  let changed = cut.version === 0;
  for (let m = 0; m < s.meshlets; m++) {
    let draw = 1;
    if (d) {
      const o = m * 12, error = d[o + 8], coarser = d[o + 9], last = coarser >= NothingCoarser, level = s.levelOf[o + 10];
      if (view.level != null) draw = level === view.level || level < view.level && last ? 1 : 0;
      else draw = (last || pixels(o + 4, coarser) > view.threshold) && (error === 0 || pixels(o, error) <= view.threshold) ? 1 : 0;
    }
    if (s.chosen[m] !== draw) { s.chosen[m] = draw; changed = true; }
  }
  if (!changed) return cut;
  cut.corners = cut.meshlets = 0;
  for (let m = 0; m < s.meshlets; m++) {
    if (!s.chosen[m]) continue;
    cut.meshlets++;
    for (let c = s.first[m] * 3, end = s.first[m + 1] * 3; c < end; c++) cut.indices[cut.corners++] = c;
  }
  cut.version++;
  return cut;
}
