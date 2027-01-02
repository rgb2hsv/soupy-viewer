// Gaussians that antsy-library writes: .2dgs, 2D Gaussian Splatting's flat ones, .gstex, GStex's, each of which has a texture, and .texgs, Texture-GS's, which have one for
// all of them, and aren't quite flat. And .bbsplat, BBSplat's billboards, whose textures have how see-through they are too, in place of a Gaussian.
"use strict";

const FlatFormats = { "2dgs": "2D Gaussian Splatting", gstex: "GStex", texgs: "Texture-GS", bbsplat: "BBSplat" };

// Which of them a zip is, by its name or by its first file's, or null.
async function flatFormatOf(source) {
  const first = await firstFileOf(source);
  return Object.keys(FlatFormats).find(f => source.name.toLowerCase().endsWith("." + f)) || Object.keys(FlatFormats).find(f => first === f + ".json") || null;
}

// A zip of <format>.json, which says how many there are and what the steps of their values are, splats.bin, a .gstex's or .bbsplat's textures.bin or a .texgs's mapping.bin and texture.bin, and then
// harmonics.bin (the README has the layout). show(scene, what's next, fraction) draws them in their base colors while the rest is still coming.
async function loadFlat(source, format, show) {
  const t0 = performance.now(), name = source.name, header = format + ".json", wrapped = format === "texgs", billboards = format === "bbsplat", textured = format === "gstex" || wrapped || billboards;
  let axes = null, sizes = null, onSphere = null; // a .texgs's, until its mapping.bin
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
      const b = await part(file, chunks, wrapped ? 26 : 25), at = (plane, i) => b[plane * n + i];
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
      const size = [i => info.sizes.low + info.sizes.step * at(19, i), i => info.sizes.low + info.sizes.step * at(20, i)];
      if (wrapped) {
        size.push(i => info.thickness.low + info.thickness.step * at(25, i));
        axes = new Float64Array(n * 6);
        sizes = new Float64Array(n * 3);
        for (let i = 0; i < n; i++) {
          const [w, x, y, z] = q.subarray(i * 4, i * 4 + 4);
          axes.set([1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y), 2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)], i * 6);
          for (let k = 0; k < 3; k++) sizes[i * 3 + k] = Math.exp(size[k](i));
        }
      }
      flat = whole = packGaussians(name, source.total || source.got, n, {
        center: places.map(p => i => p[i]), alpha: i => at(12, i) / 255,
        dc: [0, 1, 2].map(c => i => info.colors.low + info.colors.step * (at(13 + c * 2, i) | at(14 + c * 2, i) << 8)),
        scale: size, normal: wrapped ? 2 : null, rot: [0, 1, 2, 3].map(k => i => q[i * 4 + k]),
      }, [["Format", `${FlatFormats[format]} (.${format} version 1)`], ...(textured ? [["Texels", wrapped ? `6 × ${info.textureSize} × ${info.textureSize}` : billboards ? `${n.toLocaleString()} × ${info.textureSize} × ${info.textureSize}` : info.texels.toLocaleString()]] : []), ["Harmonics", `degree ${degree}`]], t0);
      if ((degree > 0 || textured) && show) await show(flat, textured ? "Adding the textures" : "Adding the colors that change with the view", 0.5);
    } else if (file === "textures.bin" && format === "gstex") {
      if (!flat) throw new Error(`${name} has textures.bin before its splats.bin`);
      const bytes = await gather(chunks);
      if (bytes.length !== n * 8 + info.texels * 6) throw new Error(`${name}'s textures.bin has ${bytes.length} bytes, not the ${n * 8 + info.texels * 6} of its ${n} splats and ${info.texels} texels`);
      whole = flat = { ...flat, ...unpackTextures(name, info, bytes, flat.dataWidth) };
    } else if (file === "textures.bin" && billboards) {
      if (!flat) throw new Error(`${name} has textures.bin before its splats.bin`);
      whole = flat = { ...flat, ...unpackBillboards(info, await part(file, chunks, info.textureSize ** 2 * 4), flat.dataWidth) };
    } else if (file === "mapping.bin" && wrapped) {
      if (!flat) throw new Error(`${name} has mapping.bin before its splats.bin`);
      onSphere = startWrapped(name, info, await part(file, chunks, 16), axes, sizes, flat.dataWidth);
      axes = sizes = null;
    } else if (file === "texture.bin" && wrapped) {
      if (!onSphere) throw new Error(`${name} has texture.bin before its mapping.bin`);
      const bytes = await gather(chunks);
      if (bytes.length !== onSphere.texelCount * 6) throw new Error(`${name}'s texture.bin has ${bytes.length} bytes, not the ${onSphere.texelCount * 6} of its 6 x ${info.textureSize} x ${info.textureSize} texels`);
      fillWrapped(onSphere, info, bytes);
      whole = flat = { ...flat, ...onSphere };
    } else if (file === "harmonics.bin" && degree > 0) {
      if (!flat) throw new Error(`${name} has harmonics.bin before its splats.bin`);
      const b = await part(file, chunks, ((degree + 1) ** 2 - 1) * 3);
      whole = withHarmonics(flat, degree, (i, basis, c) => info.harmonicSteps[basis < 4 ? 0 : basis < 9 ? 1 : 2] * (b[((basis - 1) * 3 + c) * n + i] - 128), t0);
    } else for await (const chunk of chunks) void chunk;
  }
  if (!flat) throw new Error(`${name} has no ${info ? "splats.bin" : header}`);
  if (textured && !flat.texels) throw new Error(`${name} has no ${!wrapped ? "textures.bin" : onSphere ? "texture.bin" : "mapping.bin"}`);
  if (whole.shDegree !== degree) throw new Error(`${name} has no harmonics.bin`);
  return whole;
}

// A .gstex's textures, as the renderers take them: two words an entry, which are each splat's first texel and how many it has along its first axis, one splat
// more, and then the texels, in half floats: red and green, and blue.
function unpackTextures(name, { splats: n, texels: count, texelStep }, bytes, dataWidth) {
  const texels = new Uint32Array(dataWidth * Math.ceil((n + 1 + count) / dataWidth) * 2);
  const size = (axis, i) => (bytes[axis * 4 * n + i] | bytes[(axis * 4 + 1) * n + i] << 8 | bytes[(axis * 4 + 2) * n + i] << 16 | bytes[(axis * 4 + 3) * n + i] << 24) >>> 0;
  const half = halvesOf(texelStep), steps = new Int32Array(count * 3);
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
  return { texels, texelsFrom: n + 1, texelCount: count };
}

// A .bbsplat's textures, as the renderers take them: two words an entry, first how many texels a side has, and then the texels, a word each: red, green, blue and
// alpha, from the lowest byte up. Each is told from its left neighbor, a row's first from the one above it, and a texture's first as it is.
function unpackBillboards({ splats: n, textureSize: side }, bytes, dataWidth) {
  const each = side * side, count = n * each, texels = new Uint32Array(dataWidth * Math.ceil((1 + Math.ceil(count / 2)) / dataWidth) * 2);
  texels[0] = side;
  for (let c = 0; c < 4; c++) for (let t = 0, first = 0, at = 0; t < count; t++) {
    const move = bytes[c * count + t], k = t % each;
    if (k % side) at = at + move & 255;
    else at = first = k ? first + move & 255 : move;
    texels[2 + t] |= at << c * 8;
  }
  return { billboards: true, texels, texelsFrom: 1, texelCount: count };
}

// What gives the half float of a color, in whole numbers of steps: few enough that each one's is made once.
function halvesOf(step) {
  const Most = 1 << 16, halves = new Int32Array(Most * 2).fill(-1);
  return v => {
    const at = Math.min(Math.max(v + Most, 0), 2 * Most - 1);
    return halves[at] < 0 ? halves[at] = toHalf((at - Most) * step) : halves[at];
  };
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
  if (format === "texgs" && !(Number.isSafeInteger(info.textureSize) && info.textureSize > 0 && info.textureSize <= 8192 && Number.isFinite(info.texelStep))) throw new Error(`${name}'s texgs.json doesn't say how many texels its texture has and their step`);
  if (format === "bbsplat" && !(Number.isSafeInteger(info.textureSize) && info.textureSize > 1 && info.textureSize <= 1024)) throw new Error(`${name}'s bbsplat.json doesn't say how many texels its textures have: 2 to 1024 a side`);
  const steps = [...(format === "texgs" ? [info.thickness?.low, info.thickness?.step] : []), info.positionStep, info.colors?.low, info.colors?.step, info.sizes?.low, info.sizes?.step];
  if (!steps.every(Number.isFinite)) throw new Error(`${name}'s ${format}.json lacks the steps of its values`);
  if (!Array.isArray(info.harmonicSteps) || info.harmonicSteps.length !== info.degree || !info.harmonicSteps.every(Number.isFinite)) throw new Error(`${name}'s harmonicSteps needs a number for each degree`);
  return info;
}
