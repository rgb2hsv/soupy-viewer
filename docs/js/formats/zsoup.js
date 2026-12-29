// The compressed soup.
"use strict";

const Extension = "GSOUP_springl_atlas", Versions = [3, 4];
// The Gaussian blur, in pixels, that a soup was trained to be drawn with, from its file's info: 0 if it doesn't say.
const MostPictureBlur = 4;
const pictureBlurOf = value => value > 0 ? Math.min(value, MostPictureBlur) : 0;
const pictureBlurRow = pixels => pixels > 0 ? [["Blur", `${+pixels.toFixed(2)} px, as trained`]] : [];

function gamma(x) {
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x));
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  x -= 1;
  let a = c[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return Math.sqrt(2 * Math.PI) * Math.pow(t, x + 0.5) * Math.exp(-t) * a;
}

// The trainer's makeFogConst(): the moments of a soup's fog density, by its exponent. 0 is a smoothstep, SmoothReach (2.6) sigmas wide.
function fogMoments(n) {
  const r = 2.6;
  if (n === 0) return [r * Math.PI / 6, r * r / 6, r * r * r * Math.PI / 40];
  return [1, 2, 3].map(k => Math.pow(2, k / n) * gamma(k / n) / n);
}

// A version 3 soup's springls: each center, corners 0 and 1 from it (3 numbers each), and the sides' cells, harmonics and tiles.
function springls3(x, view, polygons, allSides) {
  const codes = view("offsets", x.offsetBits <= 8 ? Int8Array : Int16Array, polygons * 6);
  return { centers: view("centers", Float32Array, polygons * 3), offsets: Float64Array.from(codes, c => c * x.offsetStep), sideSizes: view("sideSizes", Uint8Array, allSides),
    sideHarmonics: view("sideHarmonics", Uint8Array, allSides), sideTiles: view("sideTiles", Uint32Array, allSides), border: 1 };
}

// Version 4's: sorted by place, in arrays whose bytes are in planes (every row's lowest byte of the first column, then the next bytes, then
// the next column). Centers are differences of whole steps from the one before; a rectangle is a rotation and half its two sides' lengths.
function springls4(x, view, polygons, sides) {
  const planes = (key, Type, columns) => {
    const bytes = view(key, Uint8Array, polygons * columns * Type.BYTES_PER_ELEMENT), out = new Type(polygons * columns);
    let at = 0;
    for (let c = 0; c < columns; c++) for (let b = 0; b < Type.BYTES_PER_ELEMENT; b++) for (let i = c; i < out.length; i += columns) out[i] |= bytes[at++] << (8 * b);
    return out;
  };
  const steps = planes("centers", Uint32Array, 3), centers = new Float64Array(polygons * 3);
  for (let i = 0; i < steps.length; i++) {
    steps[i] = (steps[i] >>> 1 ^ -(steps[i] & 1)) + (i < 3 ? 0 : steps[i - 3]);
    centers[i] = x.centerOrigin[i % 3] + x.centerStep * steps[i];
  }
  const rotations = planes("rotations", Uint16Array, 4), sizes = planes("sizes", Uint16Array, 2), offsets = new Float64Array(polygons * 6);
  const most = (1 << (x.cornerBits - 1)) - 1, q = [0, 0, 0, 0]; // x, y, z, w: the largest is left out, and positive
  for (let p = 0; p < polygons; p++) {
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
  // Tiles count up for each cell size.
  const sideSizes = planes("sideSizes", Uint8Array, sides), counts = new Uint32Array(256);
  return { centers, offsets, sideSizes, sideHarmonics: planes("sideHarmonics", Uint8Array, sides), sideTiles: Uint32Array.from(sideSizes, n => n > 0 ? counts[n]++ : 0), border: x.border };
}

// show(scene, what's next, fraction) draws the springls before they're all decoded: in matcap, with only their shapes, then in
// their atlas pages' colors, and they get their harmonics and their colors past 0 to 1 last.
async function loadZsoup(buffer, name, show) {
  const t0 = performance.now();
  const zip = readZip(buffer);
  const gltfName = zip.names.find(n => n.endsWith(".gltf"));
  if (!gltfName) throw new Error("The .zsoup holds no glTF");
  const doc = JSON.parse(new TextDecoder().decode(await zip.read(gltfName)));
  const x = doc.extensions && doc.extensions[Extension];
  if (!x) throw new Error(`${name} has no compressed soup (it was written with no-extension): only its mesh, for other glTF viewers`);
  if (!Versions.includes(x.version)) throw new Error(`${name} is a compressed soup of version ${x.version}; this viewer reads versions ${Versions.join(" and ")}`);

  // Atlas pages: one layer each of a texture array as large as the largest. They decode on their own while the springls do.
  const layers = [], layerOf = new Map();
  for (const a of x.atlases) {
    a.images.forEach((image, page) => {
      layerOf.set(`${a.cells}/${page}`, layers.length);
      layers.push({ cells: a.cells, page, uri: doc.images[image].uri, type: doc.images[image].mimeType });
    });
  }
  const bitmapsReady = Promise.all(layers.map(async l => createImageBitmap(new Blob([await zip.read(l.uri)], { type: l.type }),
    { premultiplyAlpha: "none", colorSpaceConversion: "none" })));
  bitmapsReady.catch(() => {}); // awaited below, unless the springls fail first

  const bin = await zip.read(doc.buffers[0].uri);
  if (bin.length !== doc.buffers[0].byteLength) throw new Error("The glTF's buffer isn't the size it says");
  const view = (key, Type, count) => {
    const v = doc.bufferViews[x.bufferViews[key]];
    if (v.byteLength !== count * Type.BYTES_PER_ELEMENT) throw new Error(`The soup's ${key} has the wrong size`);
    return new Type(bin.buffer, v.byteOffset || 0, count);
  };
  const info = x.info, polygons = x.polygons, sides = info.twoSided ? 2 : 1, allSides = polygons * sides;
  const rest = ((info.shDegree + 1) ** 2 - 1) * 3;
  const opacity = view("opacity", Uint8Array, polygons);
  const { centers, offsets, sideSizes, sideHarmonics, sideTiles, border } = x.version === 3 ? springls3(x, view, polygons, allSides) : springls4(x, view, polygons, sides);
  const atlases = new Map(x.atlases.map(a => [a.cells, a]));
  // A tile's layer, and the texel up and left of its first cell: its border's, if it has one.
  const place = (n, tile) => {
    const a = atlases.get(n), t = n + 2 * border, page = Math.floor(tile / a.tilesPerPage), j = tile % a.tilesPerPage;
    return [layerOf.get(`${n}/${page}`), (j % a.columns) * t + border - 1, Math.floor(j / a.columns) * t + border - 1];
  };

  // Springls, in the file's units: COLMAP's (world = scene / sceneScale + sceneTranslation) unless saved in scene units.
  const world = info.sceneUnits === 0, scale = world ? 1 / info.sceneScale : 1, shift = world ? info.sceneTranslation : [0, 0, 0];
  const dataWidth = 4096;
  const polyRows = Math.max(1, Math.ceil(polygons * 6 / dataWidth)), poly = new Float32Array(dataWidth * polyRows * 4);
  const centersWorld = new Float32Array(polygons * 3);
  // The side whose cells each springl's sides show.
  const shown = new Int32Array(polygons * 2);
  for (let p = 0; p < polygons; p++) {
    const o = p * 24;
    for (let a = 0; a < 3; a++) {
      const c = centers[p * 3 + a] * scale + shift[a];
      centersWorld[p * 3 + a] = c;
      poly[o + a] = c;
      poly[o + 4 + a] = offsets[p * 6 + a] * scale;
      poly[o + 8 + a] = offsets[p * 6 + 3 + a] * scale;
    }
    const a0 = Math.min(Math.max(opacity[p] / 255, 0.5 / 255), 1 - 0.5 / 255);
    poly[o + 3] = -Math.log(1 - a0);
    for (let s = 0; s < 2; s++) {
      // A side with no cells of its own (packed soups) shows the other's; one-sided soups show theirs on both.
      let k = p * sides + Math.min(s, sides - 1);
      if (sideSizes[k] === 0 && sides === 2) k = p * sides + (1 - s);
      const n = sideSizes[k], at = o + 12 + s * 4;
      if (n > 0) poly.set([n, ...place(n, sideTiles[k])], at);
      poly[o + 20 + s] = -1; // no harmonics, until they're in
      shown[p * 2 + s] = k;
    }
  }
  const sigma = Math.exp(x.logSigma) * scale, exponent = info.exponent;
  const base = {
    kind: "soup", name, bytes: buffer.byteLength, info, polygons, sides, withHarmonics: 0, overflowCells: x.overflowCells,
    sigma, beyond: info.gridReach * sigma, blend: !!info.blendCells, pictureBlur: pictureBlurOf(info.pictureBlur), exponent, j: fogMoments(exponent),
    poly, polyRows, sh: new Float32Array(dataWidth * 4), shRows: 1, dataWidth, centers: centersWorld, layers,
    count: polygons, shDegree: 0, overStep: 1 / 255,
    rows: [["File", name], ["Size", mb(buffer.byteLength)], ["Format", `version ${x.version}`], ["Springls", polygons.toLocaleString()],
      ["Sides", `${(polygons * sides).toLocaleString()}${sides === 2 ? " (two-sided)" : ""}`],
      ["Atlas pages", `${layers.length} (${[...new Set(layers.map(l => l.cells))].join(", ")} cells)`], ...pictureBlurRow(pictureBlurOf(info.pictureBlur))],
  };
  const none = (width, height) => new Int16Array(width * height * layers.length * 4); // no colors past 0 to 1
  if (show) await show({ ...base, matcap: true, bitmaps: [], atlasWidth: 1, atlasHeight: 1, over: none(1, 1), decodeMs: performance.now() - t0 }, "Coloring the springls", 0.4);

  const bitmaps = await bitmapsReady;
  const atlasWidth = Math.max(...bitmaps.map(b => b.width)), atlasHeight = Math.max(...bitmaps.map(b => b.height));
  const colored = { ...base, bitmaps, atlasWidth, atlasHeight };
  if (show) await show({ ...colored, over: none(atlasWidth, atlasHeight), decodeMs: performance.now() - t0 }, "Adding the colors that change with the view", 0.7);

  // Harmonics, for the sides that have them.
  let withHarmonics = 0;
  for (let k = 0; k < allSides; k++) withHarmonics += sideHarmonics[k] !== 0;
  const scales = view("harmonicsScales", Uint8Array, withHarmonics);
  const harmonicBytes = view("harmonics", Uint8Array, Math.ceil(withHarmonics * rest * x.harmonicsBits / 8));
  const shRows = Math.max(1, Math.ceil(withHarmonics * 15 / dataWidth)), sh = new Float32Array(dataWidth * shRows * 4);
  const most = (1 << (x.harmonicsBits - 1)) - 1;
  let bit = 0;
  const bits = count => {
    let v = 0;
    for (let b = 0; b < count; b++, bit++) v |= ((harmonicBytes[bit >> 3] >> (bit & 7)) & 1) << b;
    return v;
  };
  const sideRows = new Int32Array(allSides).fill(-1);
  for (let k = 0, row = 0; k < allSides; k++) {
    if (!sideHarmonics[k]) continue;
    const s = x.harmonicsTop * Math.pow(2, -scales[row] / 16) / most;
    for (let j = 0; j < rest; j++) sh[(row * 15 + Math.floor(j / 3)) * 4 + j % 3] = (bits(x.harmonicsBits) - most) * s; // rest[(b - 1) * 3 + c]
    sideRows[k] = row++;
  }
  // The renderers copied the springls when they were shown, so they can take their rows now.
  for (let p = 0; p < polygons; p++) for (let s = 0; s < 2; s++) poly[p * 24 + 20 + s] = sideRows[shown[p * 2 + s]];
  const overflowView = doc.bufferViews[x.bufferViews.overflow];
  const overflow = new Uint8Array(bin.buffer, overflowView.byteOffset || 0, overflowView.byteLength);

  // The colors past 0 to 1, in the order the cells come: polygon, side, row, column, over sides with tiles.
  const over = new Int16Array(atlasWidth * atlasHeight * layers.length * 4);
  let read = 0;
  const varint = () => {
    let v = 0, weight = 1;
    for (;;) {
      if (read >= overflow.length) throw new Error("The soup's colors past 0 to 1 are cut short");
      const b = overflow[read++];
      v += (b & 0x7f) * weight;
      if (!(b & 0x80)) return v;
      weight *= 128;
    }
  };
  let left = x.overflowCells, cellIndex = 0, mask = 0;
  const nextAfter = last => { if (left === 0) return -1; const v = varint(); mask = v % 8; return last + 1 + Math.floor(v / 8); };
  let next = nextAfter(-1);
  for (let k = 0; k < allSides && left > 0; k++) {
    const n = sideSizes[k];
    if (n === 0) continue;
    if (next >= cellIndex + n * n) { cellIndex += n * n; continue; }
    const [layer, tx, ty] = place(n, sideTiles[k]);
    for (let cell = 0; cell < n * n; cell++, cellIndex++) {
      if (cellIndex !== next) continue;
      const at = ((layer * atlasHeight + ty + 1 + Math.floor(cell / n)) * atlasWidth + tx + 1 + cell % n) * 4;
      for (let ch = 0; ch < 3; ch++) {
        if (!((mask >> ch) & 1)) continue;
        const v = varint();
        over[at + ch] = (Math.floor(v / 2) + 1) * (v & 1 ? -1 : 1);
      }
      left--;
      next = nextAfter(cellIndex);
    }
  }
  if (left > 0) throw new Error("The soup's colors past 0 to 1 don't match its cells");

  return {
    ...colored, withHarmonics, sh, shRows, over, shDegree: info.shDegree, decodeMs: performance.now() - t0,
    rows: [...base.rows,
      ["Harmonics", `degree ${info.shDegree}, ${withHarmonics.toLocaleString()} sides`],
      ["Colors past 0–1", `${x.overflowCells.toLocaleString()} cells`],
      ["Sigma", sigma.toPrecision(3)], ["Falloff", exponent === 0 ? "smoothstep" : `exponent ${exponent}`], ["Training step", info.step.toLocaleString()]],
  };
}
