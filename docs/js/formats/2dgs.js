// .2dgs: 2D Gaussian Splatting's splats, flat Gaussians, which antsy-library writes.
"use strict";

// Whether a zip is one, by its name or by its first file's.
async function is2dgs(source) {
  return /\.2dgs$/i.test(source.name) || await firstFileOf(source) === "2dgs.json";
}

// A zip of 2dgs.json, which says how many there are and what the steps of their values are, splats.bin and then harmonics.bin (the README
// has the layout). show(scene, what's next, fraction) draws them in their base colors while their harmonics are still coming.
async function load2dgs(source, show) {
  const t0 = performance.now(), name = source.name;
  let info = null, n = 0, degree = 0, flat = null, whole = null;
  const part = async (file, chunks, each) => {
    const bytes = await gather(chunks);
    if (!info) throw new Error(`${name} has ${file} before its 2dgs.json`);
    if (bytes.length !== n * each) throw new Error(`${name}'s ${file} has ${bytes.length} bytes, not the ${n * each} of its ${n} splats`);
    return bytes;
  };
  for await (const { name: file, chunks } of zipFiles(source)) {
    if (file === "2dgs.json") {
      info = headerOf2dgs(name, new TextDecoder().decode(await gather(chunks)));
      n = info.splats;
      degree = info.degree;
    } else if (file === "splats.bin") {
      const b = await part(file, chunks, 25), at = (plane, i) => b[plane * n + i];
      // Each position is a step from the one before it.
      const places = [0, 1, 2].map(a => {
        const out = new Float64Array(n);
        for (let i = 0, sum = 0; i < n; i++) {
          const zigzag = (at(a * 4, i) | at(a * 4 + 1, i) << 8 | at(a * 4 + 2, i) << 16 | at(a * 4 + 3, i) << 24) >>> 0;
          sum += zigzag & 1 ? -(zigzag + 1) / 2 : zigzag / 2;
          out[i] = sum * info.positionStep;
        }
        return out;
      });
      // As w x y z: which is largest in the top 2 bits, then the others in order, 10 bits each.
      const q = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        let packed = (at(21, i) | at(22, i) << 8 | at(23, i) << 16 | at(24, i) << 24) >>> 0, squares = 0;
        const largest = packed >>> 30;
        for (let k = 3; k >= 0; k--) {
          if (k === largest) continue;
          const v = ((packed & 1023) - 511) / 511 * Math.SQRT1_2;
          q[i * 4 + k] = v;
          squares += v * v;
          packed >>>= 10;
        }
        q[i * 4 + largest] = Math.sqrt(Math.max(0, 1 - squares));
      }
      flat = whole = packGaussians(name, source.total || source.got, n, {
        center: places.map(p => i => p[i]), alpha: i => at(12, i) / 255,
        dc: [0, 1, 2].map(c => i => info.colors.low + info.colors.step * (at(13 + c * 2, i) | at(14 + c * 2, i) << 8)),
        scale: [0, 1].map(k => i => info.sizes.low + info.sizes.step * at(19 + k, i)), rot: [0, 1, 2, 3].map(k => i => q[i * 4 + k]),
      }, [["Format", "2D Gaussian Splatting (.2dgs version 1)"], ["Harmonics", `degree ${degree}`]], t0);
      if (degree > 0 && show) await show(flat, "Adding the colors that change with the view", 0.5);
    } else if (file === "harmonics.bin" && degree > 0) {
      if (!flat) throw new Error(`${name} has harmonics.bin before its splats.bin`);
      const b = await part(file, chunks, ((degree + 1) ** 2 - 1) * 3);
      whole = withHarmonics(flat, degree, (i, basis, c) => info.harmonicSteps[basis < 4 ? 0 : basis < 9 ? 1 : 2] * (b[((basis - 1) * 3 + c) * n + i] - 128), t0);
    } else for await (const chunk of chunks) void chunk;
  }
  if (!flat) throw new Error(`${name} has no ${info ? "splats.bin" : "2dgs.json"}`);
  if (whole.shDegree !== degree) throw new Error(`${name} has no harmonics.bin`);
  return whole;
}

// What 2dgs.json says, if this viewer can draw it.
function headerOf2dgs(name, text) {
  let info;
  try { info = JSON.parse(text); } catch { throw new Error(`${name}'s 2dgs.json isn't valid JSON`); }
  if (!info || info.format !== "2dgs") throw new Error(`${name} isn't a .2dgs`);
  if (info.version !== 1) throw new Error(`${name} is .2dgs version ${info.version}; this viewer reads version 1`);
  if (info.splats === 0) throw new Error(`${name} has no splats`);
  if (!Number.isSafeInteger(info.splats) || info.splats < 0) throw new Error(`${name}'s 2dgs.json doesn't say how many splats it has`);
  if (![0, 1, 2, 3].includes(info.degree)) throw new Error(`${name} has harmonics of degree ${info.degree}; this viewer goes to 3`);
  const steps = [info.positionStep, info.colors?.low, info.colors?.step, info.sizes?.low, info.sizes?.step];
  if (!steps.every(Number.isFinite)) throw new Error(`${name}'s 2dgs.json lacks the steps of its values`);
  if (!Array.isArray(info.harmonicSteps) || info.harmonicSteps.length !== info.degree || !info.harmonicSteps.every(Number.isFinite)) throw new Error(`${name}'s harmonicSteps needs a number for each degree`);
  return info;
}
