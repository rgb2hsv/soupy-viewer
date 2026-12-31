// A .zsoup's springls, from its arrays to centers, corners, and each side's cells, harmonics and tile.
"use strict";

// Version 3's, all together: each center, corners 0 and 1 from it (3 numbers each), and the sides' cells, harmonics and tiles.
function springls3(x, bytes, count, sides) {
  const array = (key, Type) => { const b = bytes(key); return new Type(b.buffer, b.byteOffset, b.byteLength / Type.BYTES_PER_ELEMENT); };
  return { count, centers: array("centers", Float32Array), offsets: Float64Array.from(array("offsets", x.offsetBits <= 8 ? Int8Array : Int16Array), c => c * x.offsetStep), opacity: bytes("opacity"),
    sideSizes: bytes("sideSizes"), sideRows: bytes("sideSizes"), sideHarmonics: bytes("sideHarmonics"), sideTiles: array("sideTiles", Uint32Array) };
}

// Bytes a springl of versions 4 to 9 takes in each array, in the order a chunk has them.
const springlArrays = (info, sides, version) => [["centers", 12], ["rotations", 8], ["sizes", 4], ["opacity", 1], ["sideSizes", sides], ["sideHarmonics", sides], ...(info.ownGrids ? [["gridSides", 1]] : []), ...(info.texelOpacity ? [["opacitySides", 1]] : []),
  ...(info.latticeTexels ? [["sideRows", sides], ["sideTexels", 2 * sides], ["sideCenters", 4 * sides]] : []), ...(version >= 9 ? [["fades", 1]] : [])];

// Versions 4 to 9's: sorted by place, in arrays whose bytes are in planes (every row's lowest byte of the first column, then the next bytes,
// then the next column). Centers are differences of whole steps from the one before; a rectangle is a rotation and half its two sides'
// lengths. `count` of them, bytes(key) an array's; `before` is what the ones before them came to, and goes on to the next.
const beforeSpringls = () => ({ steps: new Uint32Array(3), tiles: new Uint32Array(256) });
function springls4(x, bytes, count, sides, before) {
  const planes = (key, Type, columns) => {
    const from = bytes(key), out = new Type(count * columns);
    let at = 0;
    for (let c = 0; c < columns; c++) for (let b = 0; b < Type.BYTES_PER_ELEMENT; b++) for (let i = c; i < out.length; i += columns) out[i] |= from[at++] << (8 * b);
    return out;
  };
  const steps = planes("centers", Uint32Array, 3), centers = new Float64Array(count * 3);
  for (let i = 0; i < steps.length; i++) {
    steps[i] = (steps[i] >>> 1 ^ -(steps[i] & 1)) + (i < 3 ? before.steps[i] : steps[i - 3]);
    centers[i] = x.centerOrigin[i % 3] + x.centerStep * steps[i];
  }
  before.steps = steps.slice(-3);
  const rotations = planes("rotations", Uint16Array, 4), sizes = planes("sizes", Uint16Array, 2), offsets = new Float64Array(count * 6);
  const most = (1 << (x.cornerBits - 1)) - 1, q = [0, 0, 0, 0]; // x, y, z, w: the largest is left out, and positive
  for (let p = 0; p < count; p++) {
    const largest = rotations[p * 4 + 3] & 3;
    let left = 1;
    for (let k = 0; k < 3; k++) {
      const v = (rotations[p * 4 + k] - most) / (Math.SQRT2 * most);
      q[(largest + k + 1) & 3] = v;
      left -= v * v;
    }
    q[largest] = Math.sqrt(Math.max(0, left));
    const [a, b, c, w] = q, u = 2 ** (x.sizeLow + x.sizeStep * sizes[p * 2]), v = 2 ** (x.sizeLow + x.sizeStep * sizes[p * 2 + 1]);
    const across = [1 - 2 * (b * b + c * c), 2 * (a * b + c * w), 2 * (a * c - b * w)], up = [2 * (a * b - c * w), 1 - 2 * (a * a + c * c), 2 * (b * c + a * w)];
    for (let i = 0; i < 3; i++) {
      offsets[p * 6 + i] = -u * across[i] - v * up[i];
      offsets[p * 6 + 3 + i] = u * across[i] - v * up[i];
    }
  }
  // Tiles count up for each cell size. Those of a constant size have rows too, and the sizes of their cells, in quarters of an octave from texelUnit with 0 for
  // cells that divide the springl evenly, and where its center is among them, in 1024ths of a cell from -1.
  const sideSizes = planes("sideSizes", Uint8Array, sides);
  const own = !!x.info.latticeTexels, sideRows = own ? planes("sideRows", Uint8Array, sides) : sideSizes;
  const sideTexels = own ? Float64Array.from(planes("sideTexels", Uint8Array, 2 * sides), c => c && x.texelUnit * 2 ** ((c - 128) / 4)) : null;
  const sideCenters = own ? Float64Array.from(planes("sideCenters", Uint16Array, 2 * sides), c => c / 1024 - 1) : null;
  return { count, centers, offsets, sideRows, sideTexels, sideCenters, opacity: bytes("opacity"), fades: x.version >= 9 ? bytes("fades") : null, opacitySides: x.info.texelOpacity ? bytes("opacitySides") : null, sideSizes, sideHarmonics: planes("sideHarmonics", Uint8Array, sides), sideTiles: Uint32Array.from(sideSizes, n => n > 0 ? before.tiles[n]++ : 0) };
}
