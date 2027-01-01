// What a .texgs has beside a .2dgs's splats: Texture-GS's texture, a cube map around the whole object, and how each splat lies on it.
"use strict";

const WordsEach = 14; // what a splat has before the texels, in 32-bit words: see startWrapped

// The start of what the renderers take: two words an entry, first where the texels begin and how many the cube's sides have, then 7 entries a splat, all floats: where its center is
// on the sphere that the cube is around (x y z), how that changes with the place in the world (3 x 3, by rows), how far from the center it's followed, and a 0.
// `axes` is each splat's first two axes (unit x y z each), and `sizes` its three deviations.
function startWrapped(name, { splats: n, textureSize: side }, bytes, axes, sizes, dataWidth) {
  const from = 1 + n * WordsEach / 2, texels = new Uint32Array(dataWidth * Math.ceil((from + 6 * side * side) / dataWidth) * 2), out = new Float32Array(texels.buffer);
  texels[0] = from;
  texels[1] = side;
  const two = (k, i) => bytes[k * 2 * n + i] | bytes[(k * 2 + 1) * n + i] << 8;
  for (let i = 0; i < n; i++) {
    const o = 2 + i * WordsEach;
    // A direction as an octahedron's surface, unfolded to a square.
    let x = two(0, i) / 65535 * 2 - 1, y = two(1, i) / 65535 * 2 - 1;
    const z = 1 - Math.abs(x) - Math.abs(y);
    if (z < 0) [x, y] = [(1 - Math.abs(y)) * (x < 0 ? -1 : 1), (1 - Math.abs(x)) * (y < 0 ? -1 : 1)];
    const long = Math.hypot(x, y, z);
    out.set([x / long, y / long, z / long], o);
    // The file has the change for a deviation along each axis.
    for (let k = 0; k < 2; k++) for (let row = 0; row < 3; row++) {
      const move = fromHalf(two(2 + k * 3 + row, i)) / sizes[i * 3 + k];
      for (let c = 0; c < 3; c++) out[o + 3 + row * 3 + c] += move * axes[i * 6 + k * 3 + c];
    }
    out[o + 12] = 3 * Math.max(sizes[i * 3], sizes[i * 3 + 1], sizes[i * 3 + 2]);
  }
  return { texels, texelsFrom: from, texelCount: 6 * side * side };
}

// The cube's texels after them, in half floats: red and green, and blue. Each is told from its left neighbor, and a row's first from the first of the row before, through all six faces.
function fillWrapped({ texels, texelsFrom, texelCount: count }, { textureSize: side, texelStep }, bytes) {
  const half = halvesOf(texelStep);
  for (let c = 0; c < 3; c++) {
    const low = c * 2 * count, high = low + count, o = texelsFrom * 2 + (c >> 1), shift = c % 2 * 16;
    let first = 0, at = 0;
    for (let t = 0; t < count; t++) {
      const zigzag = bytes[low + t] | bytes[high + t] << 8, move = zigzag >> 1 ^ -(zigzag & 1);
      if (t % side) at += move;
      else at = first += move;
      texels[o + t * 2] |= half(at) << shift;
    }
  }
}
