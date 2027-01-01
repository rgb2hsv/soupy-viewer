// Gaussians as the renderers take them, and those of a PLY.
"use strict";

// float to half (IEEE 754 binary16), rounding to nearest.
const halfBits = new Float32Array(1), halfWord = new Uint32Array(halfBits.buffer);
function fromHalf(h) {
  const e = (h >>> 10) & 0x1f, m = h & 0x3ff, sign = h & 0x8000 ? -1 : 1;
  if (e === 0) return sign * m * 2 ** -24;
  if (e === 31) return m ? NaN : sign * Infinity;
  return sign * (1 + m / 1024) * 2 ** (e - 15);
}

function toHalf(v) {
  halfBits[0] = v;
  const x = halfWord[0], sign = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 112, m = x & 0x7fffff;
  if (((x >>> 23) & 0xff) === 0xff) return sign | 0x7c00 | (m ? 0x200 : 0);
  if (e >= 31) return sign | 0x7c00;
  if (e <= 0) return e < -10 ? sign : sign | (((m | 0x800000) >>> (1 - e)) + 0x1000 >>> 13);
  return sign | ((e << 10) + ((m + 0x1000) >>> 13));
}

function loadSplats(buffer, header, t0) {
  const v = plyBody(buffer, header, skipList).vertex, n = v.count;
  const need = n => { const c = v.col(n); if (!c) throw new Error(`${header.name}'s Gaussians have no ${n}`); return c; };
  const [x, y, z, op] = ["x", "y", "z", "opacity"].map(need);
  const dc = [0, 1, 2].map(k => need(`f_dc_${k}`)), scale = (v.has("scale_2") ? [0, 1, 2] : [0, 1]).map(k => need(`scale_${k}`)), rot = [0, 1, 2, 3].map(k => need(`rot_${k}`));
  let restCount = 0;
  while (v.has(`f_rest_${restCount}`)) restCount++;
  // 3DGS stores the rest channel by channel: f_rest[c * per + b - 1].
  const per = Math.floor(restCount / 3);
  let degree = 3;
  while (degree > 0 && (degree + 1) ** 2 - 1 > per) degree--;
  const rest = Array.from({ length: per * 3 }, (_, k) => v.col(`f_rest_${k}`));
  const harmonics = `degree ${degree}${restCount && restCount !== ((degree + 1) ** 2 - 1) * 3 ? ` (of ${restCount} rest values)` : ""}`;
  return packSplats(header.name, buffer.byteLength, n, degree, {
    center: [x, y, z], alpha: i => 1 / (1 + Math.exp(-op(i))), dc, scale, rot, rest: (i, b, c) => rest[c * per + b - 1](i),
  }, [...(scale.length === 2 ? [["Format", "2D Gaussian Splatting"]] : []), ["Harmonics", harmonics]], t0);
}

// n Gaussians as the renderers take them, from functions of a Gaussian's index: center[3], alpha, dc[3], scale[3] (logs; or 2 for the
// flat ones of 2D Gaussian Splatting), rot[4] (w x y z, of any length) and rest(i, basis from 1, channel).
function packSplats(name, size, n, degree, fns, about, t0) {
  const s = packGaussians(name, size, n, fns, about, t0);
  return degree > 0 ? withHarmonics(s, degree, fns.rest, t0) : s;
}

// The harmonics' room for n Gaussians of a degree: 8 halves a texel.
function shRoom(n, degree, dataWidth) {
  const shTexels = Math.max(1, Math.ceil(((degree + 1) ** 2 - 1) * 3 / 8)), shRows = Math.max(1, Math.ceil(n * shTexels / dataWidth));
  return { shTexels, shRows, sh: new Uint32Array(dataWidth * shRows * 4) };
}

// The Gaussians without their harmonics (degree 0): each in its own base color from every side.
function packGaussians(name, size, n, { center: [x, y, z], alpha: alphaOf, dc, scale, rot, normal = null }, about, t0) {
  const dataWidth = 4096, splatRows = Math.max(1, Math.ceil(n * 4 / dataWidth));
  const splat = new Float32Array(dataWidth * splatRows * 4), centers = new Float32Array(n * 3), C0 = 0.28209479177387814;
  const flat = scale.length === 2;
  let opacitySum = 0;
  for (let i = 0; i < n; i++) {
    const px = x(i), py = y(i), pz = z(i), o = i * 16;
    centers[i * 3] = px; centers[i * 3 + 1] = py; centers[i * 3 + 2] = pz;
    const alpha = alphaOf(i);
    opacitySum += alpha;
    let qw = rot[0](i), qx = rot[1](i), qy = rot[2](i), qz = rot[3](i);
    const ql = Math.hypot(qw, qx, qy, qz) || 1;
    qw /= ql; qx /= ql; qy /= ql; qz /= ql;
    const R = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy),
      2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx),
      2 * (qx * qz - qw * qy), 2 * (qy * qz + qw * qx), 1 - 2 * (qx * qx + qy * qy)];
    const base = [0.5 + C0 * dc[0](i), 0.5 + C0 * dc[1](i), 0.5 + C0 * dc[2](i)];
    if (flat) {
      // Its two axes, each as long as its deviation: next to nothing at least, whose square is a float yet. Its normal is the third.
      const [u, w] = scale.map(c => Math.max(Math.exp(c(i)), 1e-12));
      splat.set([px, py, pz, alpha, R[0] * u, R[3] * u, R[6] * u, R[1] * w, R[4] * w, R[7] * w, R[2], R[5], ...base, R[8]], o);
      continue;
    }
    const s = scale.map(c => Math.exp(c(i))), s2 = s.map(e => e * e);
    const cov = (a, b) => R[a * 3] * R[b * 3] * s2[0] + R[a * 3 + 1] * R[b * 3 + 1] * s2[1] + R[a * 3 + 2] * R[b * 3 + 2] * s2[2];
    const thin = normal ?? (s[0] <= s[1] && s[0] <= s[2] ? 0 : s[1] <= s[2] ? 1 : 2); // its normal: the shortest axis, if it isn't given which
    splat.set([px, py, pz, alpha, cov(0, 0), cov(0, 1), cov(0, 2), cov(1, 1), cov(1, 2), cov(2, 2), R[thin], R[3 + thin], ...base, R[6 + thin]], o);
  }
  const rows = [["File", name], ["Size", mb(size)], ["Gaussians", n.toLocaleString()], ...about, ["Mean opacity", (opacitySum / n).toFixed(3)]];
  return { kind: "splats", flat, name, count: n, centers, splat, splatRows, ...shRoom(n, 0, dataWidth), dataWidth, shDegree: 0, rows,
    decodeMs: performance.now() - t0 };
}

// A Gaussian's variance along x, y or z.
const varianceOf = (s, i, axis) => s.flat ? s.splat[i * 16 + 4 + axis] ** 2 + s.splat[i * 16 + 7 + axis] ** 2 : Math.max(0, s.splat[i * 16 + [4, 7, 9][axis]]);

// The same Gaussians with their harmonics to a degree, from rest(i, basis from 1, channel).
function withHarmonics(s, degree, rest, t0) {
  const n = s.count, bases = (degree + 1) ** 2, room = shRoom(n, degree, s.dataWidth), halves = new Uint16Array(room.sh.buffer);
  for (let i = 0; i < n; i++) {
    const h = i * room.shTexels * 8;
    for (let b = 1; b < bases; b++) for (let c = 0; c < 3; c++) halves[h + (b - 1) * 3 + c] = toHalf(rest(i, b, c));
  }
  return { ...s, ...room, shDegree: degree, decodeMs: performance.now() - t0 };
}
