// SPZ: compressed Gaussian splats.
"use strict";

const SpzMagic = 0x5053474e; // "NGSP"

function halfToFloat(h) {
  const e = (h >> 10) & 31, m = h & 1023, s = h >> 15 ? -1 : 1;
  return e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
}

// Niantic's SPZ (github.com/nianticlabs/spz), versions 1 to 3: a gzip of a 16-byte header, then each kind of value for all the
// splats in turn (antsy-library's src/splat/SplatSpz.cpp writes version 3 and has the layout). Version 4 is zstd, which browsers
// can't be counted on to read. Its axes are x right, y up, z back: a PLY's turned half around x, so y and z change sign, and with
// them the harmonics odd in y and z together. show(scene, what's next, fraction) draws the splats in their base colors while
// their harmonics are decoded.
async function loadSpz(buffer, name, show) {
  const t0 = performance.now(), size = buffer.byteLength;
  const damaged = () => new Error(`${name} is damaged or cut short`);
  let bytes = new Uint8Array(buffer);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"));
    try { bytes = new Uint8Array(await new Response(stream).arrayBuffer()); }
    catch { throw damaged(); }
  } // else a server unzipped it on the way
  const view = new DataView(bytes.buffer);
  if (bytes.length < 16 || view.getUint32(0, true) !== SpzMagic) throw new Error(`${name} isn't an .spz: it's a gzip of something else`);
  const version = view.getUint32(4, true), n = view.getUint32(8, true), fileDegree = bytes[12], bits = bytes[13];
  if (version < 1 || version > 3) throw new Error(`${name} is SPZ version ${version}${version === 4 ? " (zstd)" : ""}; this viewer reads the gzip versions, 1 to 3`);
  if (n === 0) throw new Error(`${name} has no gsplats`);
  if (fileDegree > 4) throw new Error(`${name} has harmonics of degree ${fileDegree}; SPZ goes to 4`);
  const per = (fileDegree + 1) ** 2 - 1, degree = Math.min(fileDegree, 3);
  const centers = 16, alphas = centers + n * (version === 1 ? 6 : 9), colors = alphas + n, scales = colors + n * 3, rotations = scales + n * 3;
  const harmonics = rotations + n * (version === 3 ? 4 : 3);
  if (harmonics + n * per * 3 > bytes.length) throw damaged(); // what's after them, if anything, is extensions
  const flip = [1, -1, -1], flipSh = [1, -1, -1, 1, -1, 1, 1, -1, 1, -1, 1, -1, -1, 1, -1, 1];
  const center = flip.map((sign, a) => version === 1
    ? i => sign * halfToFloat(view.getUint16(centers + i * 6 + a * 2, true))
    : i => { const o = centers + i * 9 + a * 3; return sign * ((bytes[o] << 8 | bytes[o + 1] << 16 | bytes[o + 2] << 24) >> 8) / 2 ** bits; });
  // As w x y z. Version 3: which of x y z w is largest in the top 2 bits, then the others in order, each a sign and 9 bits of
  // size / sqrt(1/2). Before: x y z, with w positive.
  const q = new Float32Array(n * 4), of = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    let squares = 0, largest = 3;
    if (version === 3) {
      let packed = view.getUint32(rotations + i * 4, true);
      largest = packed >>> 30;
      for (let k = 3; k >= 0; k--) {
        if (k === largest) continue;
        of[k] = (packed & 512 ? -1 : 1) * Math.SQRT1_2 * (packed & 511) / 511;
        squares += of[k] ** 2;
        packed >>>= 10;
      }
    } else for (let k = 0; k < 3; k++) { of[k] = bytes[rotations + i * 3 + k] / 127.5 - 1; squares += of[k] ** 2; }
    of[largest] = Math.sqrt(Math.max(0, 1 - squares));
    q[i * 4] = of[3]; q[i * 4 + 1] = of[0]; q[i * 4 + 2] = -of[1]; q[i * 4 + 3] = -of[2];
  }
  const flat = packGaussians(name, size, n, {
    center, alpha: i => bytes[alphas + i] / 255,
    dc: [0, 1, 2].map(c => i => (bytes[colors + i * 3 + c] / 255 - 0.5) / 0.15), scale: [0, 1, 2].map(a => i => bytes[scales + i * 3 + a] / 16 - 10),
    rot: [0, 1, 2, 3].map(k => i => q[i * 4 + k]),
  }, [["Format", `SPZ version ${version}`], ["Harmonics", `degree ${degree}${fileDegree > degree ? ` (of the file's ${fileDegree})` : ""}`]], t0);
  if (degree === 0) return flat;
  if (show) await show(flat, "Adding the colors that change with the view", 0.5);
  return withHarmonics(flat, degree, (i, b, c) => flipSh[b] * (bytes[harmonics + (i * per + b - 1) * 3 + c] - 128) / 128, t0);
}
