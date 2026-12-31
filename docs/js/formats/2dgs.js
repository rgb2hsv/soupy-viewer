// Flat Gaussians, which antsy-library writes: .2dgs, 2D Gaussian Splatting's, and .gstex, GStex's, each of which has a texture.
"use strict";

const FlatFormats = { "2dgs": "2D Gaussian Splatting", gstex: "GStex" };

// Which of them a zip is, by its name or by its first file's, or null.
async function flatFormatOf(source) {
  const first = await firstFileOf(source);
  return Object.keys(FlatFormats).find(f => source.name.toLowerCase().endsWith("." + f)) || Object.keys(FlatFormats).find(f => first === f + ".json") || null;
}

// A zip of <format>.json, which says how many there are and what the steps of their values are, splats.bin, a .gstex's textures.bin and then
// harmonics.bin (the README has the layout). show(scene, what's next, fraction) draws them in their base colors while the rest is still coming.
async function loadFlat(source, format, show) {
  const t0 = performance.now(), name = source.name, header = format + ".json", textured = format === "gstex";
  let info = null, n = 0, degree = 0, flat = null, whole = null;
  const part = async (file, chunks, each) => {
    const bytes = await gather(chunks);
    if (!info) throw new Error(`${name} has ${file} before its ${header}`);
    if (bytes.length !== n * each) throw new Error(`${name}'s ${file} has ${bytes.length} bytes, not the ${n * each} of its ${n} splats`);
    return bytes;
  };
  for await (const { name: file, chunks } of zipFiles(source)) {
    if (file === header) {
      info = headerOfFlat(name, format, new TextDecoder().decode(await gather(chunks)));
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
      }, [["Format", `${FlatFormats[format]} (.${format} version 1)`], ...(textured ? [["Texels", info.texels.toLocaleString()]] : []), ["Harmonics", `degree ${degree}`]], t0);
      if ((degree > 0 || textured) && show) await show(flat, textured ? "Adding the textures" : "Adding the colors that change with the view", 0.5);
    } else if (file === "textures.bin" && textured) {
      if (!flat) throw new Error(`${name} has textures.bin before its splats.bin`);
      const bytes = await gather(chunks);
      if (bytes.length !== n * 8 + info.texels * 6) throw new Error(`${name}'s textures.bin has ${bytes.length} bytes, not the ${n * 8 + info.texels * 6} of its ${n} splats and ${info.texels} texels`);
      whole = flat = { ...flat, ...unpackTextures(name, info, bytes, flat.dataWidth) };
    } else if (file === "harmonics.bin" && degree > 0) {
      if (!flat) throw new Error(`${name} has harmonics.bin before its splats.bin`);
      const b = await part(file, chunks, ((degree + 1) ** 2 - 1) * 3);
      whole = withHarmonics(flat, degree, (i, basis, c) => info.harmonicSteps[basis < 4 ? 0 : basis < 9 ? 1 : 2] * (b[((basis - 1) * 3 + c) * n + i] - 128), t0);
    } else for await (const chunk of chunks) void chunk;
  }
  if (!flat) throw new Error(`${name} has no ${info ? "splats.bin" : header}`);
  if (textured && !flat.texels) throw new Error(`${name} has no textures.bin`);
  if (whole.shDegree !== degree) throw new Error(`${name} has no harmonics.bin`);
  return whole;
}

// A .gstex's textures, as the renderers take them: two words an entry, which are each splat's first texel and how many it has along its first axis, one splat
// more, and then the texels, in half floats: red and green, and blue.
function unpackTextures(name, { splats: n, texels: count, texelStep }, bytes, dataWidth) {
  const texels = new Uint32Array(dataWidth * Math.ceil((n + 1 + count) / dataWidth) * 2);
  const size = (axis, i) => (bytes[axis * 4 * n + i] | bytes[(axis * 4 + 1) * n + i] << 8 | bytes[(axis * 4 + 2) * n + i] << 16 | bytes[(axis * 4 + 3) * n + i] << 24) >>> 0;
  // Colors are whole numbers of steps, few enough that each one's half float is made once.
  const Most = 1 << 16, halves = new Int32Array(Most * 2).fill(-1), steps = new Int32Array(count * 3);
  const half = v => {
    const at = Math.min(Math.max(v + Most, 0), 2 * Most - 1);
    return halves[at] < 0 ? halves[at] = toHalf((at - Most) * texelStep) : halves[at];
  };
  let first = 0, before = -1;
  for (let i = 0; i < n; i++) {
    const along = size(0, i), across = size(1, i);
    if (!along || !across || first + along * across > count) throw new Error(`${name}'s textures don't add up to its ${count} texels`);
    texels[i * 2] = n + 1 + first;
    texels[i * 2 + 1] = along;
    for (let k = 0, end = along * across; k < end; k++) {
      // Each is told from its left neighbor, else the one above it, else the first of the splat before.
      const t = first + k, from = k % across ? t - 1 : k ? t - across : before;
      for (let c = 0; c < 3; c++) {
        const at = n * 8 + c * 2 * count + t, zigzag = bytes[at] | bytes[at + count] << 8;
        steps[t * 3 + c] = (from < 0 ? 0 : steps[from * 3 + c]) + (zigzag >> 1 ^ -(zigzag & 1));
      }
      const o = (n + 1 + t) * 2;
      texels[o] = half(steps[t * 3]) | half(steps[t * 3 + 1]) << 16;
      texels[o + 1] = half(steps[t * 3 + 2]);
    }
    before = first;
    first += along * across;
  }
  if (first !== count) throw new Error(`${name}'s textures don't add up to its ${count} texels`);
  texels[n * 2] = n + 1 + count;
  return { texels, texelCount: count };
}

// What the header says, if this viewer can draw it.
function headerOfFlat(name, format, text) {
  let info;
  try { info = JSON.parse(text); } catch { throw new Error(`${name}'s ${format}.json isn't valid JSON`); }
  if (!info || info.format !== format) throw new Error(`${name} isn't a .${format}`);
  if (info.version !== 1) throw new Error(`${name} is .${format} version ${info.version}; this viewer reads version 1`);
  if (info.splats === 0) throw new Error(`${name} has no splats`);
  if (!Number.isSafeInteger(info.splats) || info.splats < 0) throw new Error(`${name}'s ${format}.json doesn't say how many splats it has`);
  if (![0, 1, 2, 3].includes(info.degree)) throw new Error(`${name} has harmonics of degree ${info.degree}; this viewer goes to 3`);
  if (format === "gstex" && !(Number.isSafeInteger(info.texels) && info.texels >= info.splats && Number.isFinite(info.texelStep))) throw new Error(`${name}'s ${format}.json doesn't say how many texels it has and their step`);
  const steps = [info.positionStep, info.colors?.low, info.colors?.step, info.sizes?.low, info.sizes?.step];
  if (!steps.every(Number.isFinite)) throw new Error(`${name}'s ${format}.json lacks the steps of its values`);
  if (!Array.isArray(info.harmonicSteps) || info.harmonicSteps.length !== info.degree || !info.harmonicSteps.every(Number.isFinite)) throw new Error(`${name}'s harmonicSteps needs a number for each degree`);
  return info;
}
