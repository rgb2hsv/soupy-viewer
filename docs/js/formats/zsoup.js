// The compressed soup (.zsoup): a zip of a glTF, its buffers and its atlas pages.
"use strict";

// Drawn as it comes. A file of version 5 or later has everything in the order it's needed: the springls in chunks, the pages of their colors, then their
// harmonics and colors past 0 to 1. Version 6 is for quads whose texels have opacities (opacities.js), which come before the harmonics. Version 7 is
// for quads whose cells keep a size of their own, so that their grids have rows and columns, with or without opacities. Version 8 is for all of those, and has to say whether their edges are centered (see falloffOf()). In version 9 each
// quad has a number for how far its edges fade; before, one is for all. Versions 3 and 4 have one buffer before the pages, with all the springls first, then the rest.
const Extension = "GSOUP_springl_atlas", Versions = [3, 4, 5, 6, 7, 8, 9];

// Reads a soup from a ByteSource, giving its parts to `out` as they're ready:
//   begin(scene)          the scene with its first springls: scene.count of scene.capacity. What isn't there yet is empty: springls
//                         whose page isn't in are drawn in matcap while scene.partial is true
//   springls(from, to)    more of them, in scene.poly and scene.centers; scene.count is `to`
//   page(layer, bitmap)   an atlas page, for `out` to close
//   harmonics(row, data)  15 texels of 4 floats a side, from a side's row on
//   opacities(words)      every quad's texels' opacities (opacities.js)
//   over(layer, data)     a page's colors past 0 to 1: 4 int16s a texel of the page
// Anything it throws stops the file. Resolves to the scene once it's complete.
async function loadZsoup(source, out) {
  let soup = null;
  const early = []; // files before the glTF, which says what they are
  for await (const { name, chunks } of zipFiles(source)) {
    if (soup) { await soup.read(name, chunks); continue; }
    const bytes = await gather(chunks);
    if (!name.endsWith(".gltf")) { early.push([name, bytes]); continue; }
    soup = zsoupReader(JSON.parse(new TextDecoder().decode(bytes)), source, out);
    for (const [file, whole] of early) await soup.read(file, [whole]);
  }
  if (!soup) throw new Error("The .zsoup holds no glTF");
  return soup.finish();
}

function zsoupReader(doc, source, out) {
  const t0 = performance.now(), name = source.name, x = doc.extensions && doc.extensions[Extension];
  if (!x) throw new Error(`${name} has no compressed soup (it was written with no-extension): only its mesh, for other glTF viewers`);
  if (!Versions.includes(x.version)) throw new Error(`${name} is a compressed soup of version ${x.version}; this viewer reads versions ${Versions.slice(0, -1).join(", ")} and ${Versions.at(-1)}`);
  const info = x.info, polygons = x.polygons, sides = info.twoSided ? 2 : 1, allSides = polygons * sides, rest = ((info.shDegree + 1) ** 2 - 1) * 3;
  const border = x.version === 3 ? 1 : x.border;

  const lattice = !!info.latticeTexels;
  if (x.version >= 8) {
    if (typeof info.centeredEdges !== "boolean") throw new Error(`${name} doesn't say whether its edges are centered (centeredEdges in its info), which version ${x.version} has to`);
  } else if (lattice !== (x.version === 7)) throw new Error(`${name} has cells of a constant size or not, but its version says otherwise`);

  // Atlas pages: one layer each of a texture array as large as the largest. Cells of a constant size have them by rows.
  const layers = [], atlases = new Map();
  for (const a of x.atlases) {
    if (lattice) {
      const t = a.rows + 2 * border;
      atlases.set(a.rows, { ...a, first: layers.length, tile: t, page: 0, x: 0, shelf: 0, placed: 0 });
      a.images.forEach((image, page) => layers.push({ cells: a.rows, page, uri: doc.images[image].uri, type: doc.images[image].mimeType, width: a.width, height: Math.min(a.shelvesPerPage, a.shelves - page * a.shelvesPerPage) * t }));
      continue;
    }
    const t = a.cells + 2 * border;
    atlases.set(a.cells, { ...a, first: layers.length });
    a.images.forEach((image, page) => {
      const tiles = Math.min(a.tilesPerPage, a.tiles - page * a.tilesPerPage);
      layers.push({ cells: a.cells, page, uri: doc.images[image].uri, type: doc.images[image].mimeType, width: a.columns * t, height: Math.ceil(tiles / a.columns) * t });
    });
  }
  // A tile's layer, and the texel up and left of its first cell: its border's, if it has one.
  const place = (n, rows, tile) => {
    if (lattice) {
      // Side by side, in the order they come. One that doesn't fit begins the next shelf, or page.
      const a = atlases.get(rows), wide = n + 2 * border;
      if (!a || wide > a.width) throw new Error(`${name} has a side whose tile isn't in its atlas`);
      if (a.placed++ > 0 && a.x + wide > a.width) { a.x = 0; if (++a.shelf === a.shelvesPerPage) { a.shelf = 0; a.page++; } }
      if (a.page * a.shelvesPerPage + a.shelf >= a.shelves || a.page >= a.images.length) throw new Error(`${name} has a side whose tile isn't in its atlas`);
      a.x += wide;
      return [a.first + a.page, a.x - wide + border - 1, a.shelf * a.tile + border - 1];
    }
    const a = atlases.get(n), t = n + 2 * border, page = a ? Math.floor(tile / a.tilesPerPage) : Infinity;
    if (!a || page >= a.images.length) throw new Error(`${name} has a side whose tile isn't in its atlas`);
    const j = tile % a.tilesPerPage;
    return [a.first + page, (j % a.columns) * t + border - 1, Math.floor(j / a.columns) * t + border - 1];
  };

  // Each buffer's arrays, filled as it comes.
  const arrays = {}, buffers = new Map(doc.buffers.map(b => [b.uri, { length: b.byteLength, arrays: [], read: false }]));
  for (const [key, index] of Object.entries(x.bufferViews)) {
    const v = doc.bufferViews[index], a = { start: v.byteOffset || 0, bytes: new Uint8Array(v.byteLength), got: 0 };
    arrays[key] = a;
    buffers.get(doc.buffers[v.buffer || 0].uri).arrays.push(a);
  }
  const withHarmonics = arrays.harmonicsScales.bytes.length;
  const has = key => arrays[key].got === arrays[key].bytes.length;
  const expect = (key, length) => { if (arrays[key].bytes.length !== length) throw new Error(`The soup's ${key} has the wrong size`); };
  const perSpringl = x.version === 3 ? [["centers", 12], ["offsets", x.offsetBits <= 8 ? 6 : 12], ["opacity", 1], ["sideSizes", sides], ["sideHarmonics", sides], ["sideTiles", 4 * sides]]
    : springlArrays(info, sides, x.version), springlBytes = perSpringl.reduce((sum, [, n]) => sum + n, 0);
  if (x.version >= 5) expect("springls", polygons * springlBytes); else for (const [key, n] of perSpringl) expect(key, polygons * n);
  expect("harmonics", Math.ceil(withHarmonics * rest * x.harmonicsBits / 8));
  if (x.version < 7 && !info.texelOpacity !== (x.version < 6)) throw new Error(`${name} has opacities for its texels or not, but its version says otherwise`);
  if (info.texelOpacity && !arrays.texelOpacities) throw new Error("The soup has no texelOpacities");

  // The scene, in the file's units: COLMAP's (world = scene / sceneScale + sceneTranslation) unless saved in scene units.
  const world = info.sceneUnits === 0, scale = world ? 1 / info.sceneScale : 1, shift = world ? info.sceneTranslation : [0, 0, 0];
  const toWorld = v => v.map((c, a) => c * scale + shift[a]);
  const dataWidth = 4096, sigma = Math.exp(x.version >= 9 ? x.fadeTop : x.logSigma) * scale, exponent = info.exponent, blur = pictureBlurOf(info.pictureBlur);
  const scene = {
    kind: "soup", name, bytes: source.total, info, polygons, sides, withHarmonics, overflowCells: x.overflowCells,
    sigma, beyond: info.gridReach * sigma, blend: !!info.blendCells, pictureBlur: blur, exponent, centered: info.centeredEdges === true, j: fogMoments(exponent),
    // 6 texels a springl: center and optical depth, corners 0 and 1 from it and the rows of each side's cells, each side's columns, layer and texel, and each side's row of harmonics,
    // then its grid of opacities: the cells along it, 0 for none, and its first word.
    poly: new Float32Array(polygons * 24),
    // With cells of a constant size, 2 texels a springl more, one a side: their width and height, or 0 if they divide it evenly, and where its center is among them.
    lattice: lattice ? new Float32Array(polygons * 8) : null, centers: new Float32Array(polygons * 3), dataWidth, layers,
    atlasWidth: Math.max(1, ...layers.map(l => l.width)), atlasHeight: Math.max(1, ...layers.map(l => l.height)),
    count: 0, capacity: polygons, partial: true, shDegree: info.shDegree, hasOpacities: !!info.texelOpacity, overStep: 1 / 255,
    opacityRoom: info.texelOpacity ? Math.ceil(arrays.texelOpacities.bytes.length / 4) + polygons : 0, // words: each quad's last one can be part empty
    rows: [["File", name], ...(source.total ? [["Size", mb(source.total)]] : []), ["Format", `version ${x.version}`], ["Quads", polygons.toLocaleString()],
      ["Atlas pages", `${layers.length} (${[...new Set(layers.map(l => l.cells))].join(", ")} ${lattice ? "rows" : "cells"})`], ...pictureBlurRow(blur)],
  };
  if (x.centerSpread) {
    const [low, mid, high] = x.centerSpread.map(toWorld);
    scene.bounds = { low, mid, high, size: Math.hypot(...sub(high, low)) || 1 };
  }
  let begun = null;
  const beginning = new Promise(r => { begun = r; });
  let started = false;

  // Springls after those there are. Harmonics' rows count up over the sides that have them.
  const sideSizes = new Uint8Array(allSides), sideRows = new Uint8Array(allSides), places = new Int32Array(allSides * 3); // a tile's, as place() has it
  const opacitySides = new Uint8Array(info.texelOpacity ? polygons : 0);
  let rows = 0, words = 0, opacityTexels = 0, narrowest = 0;
  const addSpringls = ({ count, centers, offsets, opacity, ...side }) => {
    const { poly, centers: at, count: from } = scene;
    sideSizes.set(side.sideSizes, from * sides);
    sideRows.set(side.sideRows, from * sides);
    for (let i = 0, k = from * sides; i < count * sides; i++, k++) if (sideSizes[k] > 0) places.set(place(sideSizes[k], sideRows[k], side.sideTiles[i]), k * 3);
    if (info.texelOpacity) opacitySides.set(side.opacitySides, from);
    for (let i = 0; i < count; i++) {
      const p = from + i, o = p * 24;
      for (let a = 0; a < 3; a++) {
        at[p * 3 + a] = poly[o + a] = centers[i * 3 + a] * scale + shift[a];
        poly[o + 4 + a] = offsets[i * 6 + a] * scale;
        poly[o + 8 + a] = offsets[i * 6 + 3 + a] * scale;
      }
      const a0 = Math.min(Math.max(opacity[i] / 255, 0.5 / 255), 1 - 0.5 / 255);
      poly[o + 3] = -Math.log(1 - a0);
      if (info.texelOpacity && side.opacitySides[i] > 0) {
        poly[o + 22] = side.opacitySides[i];
        poly[o + 23] = words;
        words += opacityWords(side.opacitySides[i]);
        opacityTexels += side.opacitySides[i] ** 2;
      }
      const row = [-1, -1];
      for (let s = 0; s < sides; s++) if (side.sideHarmonics[i * sides + s]) row[s] = rows++;
      for (let s = 0; s < 2; s++) {
        // A side with no cells of its own (packed soups) shows the other's, without its harmonics, which only fit the directions that side was seen from;
        // one-sided soups show theirs on both.
        let from = Math.min(s, sides - 1);
        if (side.sideSizes[i * sides + from] === 0 && sides === 2) from = 1 - s;
        const j = i * sides + from, k = p * sides + from, n = side.sideSizes[j];
        if (n > 0) {
          poly[o + 7 + s * 4] = sideRows[k];
          poly[o + 12 + s * 4] = n;
          for (let a = 0; a < 3; a++) poly[o + 13 + s * 4 + a] = places[k * 3 + a];
          if (lattice && side.sideTexels[j * 2] > 0) {
            for (let a = 0; a < 2; a++) { scene.lattice[p * 8 + s * 4 + a] = side.sideTexels[j * 2 + a] * scale; scene.lattice[p * 8 + s * 4 + 2 + a] = side.sideCenters[j * 2 + a]; }
          }
        }
        poly[o + 20 + s] = row[Math.min(s, sides - 1)];
      }
      // From version 9 on, each has its own, in 16ths of a halving from the widest.
      if (side.fades) { poly[o + 7] += fadePart(side.fades[i] / 16); narrowest = Math.max(narrowest, side.fades[i]); }
    }
    scene.count = from + count;
    if (info.texelOpacity && scene.count === polygons && Math.ceil(opacityTexels / 4) !== arrays.texelOpacities.bytes.length) throw new Error("The soup's texelOpacities don't match its quads");
    if (rows > withHarmonics || scene.count === polygons && rows !== withHarmonics) throw new Error("The soup's harmonics don't match its sides");
    if (started) out.springls(from, scene.count);
    else { started = true; out.begin(scene); begun(); }
  };

  // Harmonics: each side's scale, then its coefficients, in one stream of bits.
  let harmonicsRow = 0;
  const addHarmonics = to => {
    const data = new Float32Array((to - harmonicsRow) * 60), { bytes } = arrays.harmonics, scales = arrays.harmonicsScales.bytes, bits = x.harmonicsBits, mask = (1 << bits) - 1, most = (1 << (bits - 1)) - 1;
    for (let row = harmonicsRow, at = 0, bit = row * rest * bits; row < to; row++, at += 60) {
      const s = x.harmonicsTop * Math.pow(2, -scales[row] / 16) / most;
      // rest[(b - 1) * 3 + c], and the shader wants a basis function's channels together.
      for (let j = 0; j < rest; j++, bit += bits) data[at + Math.floor(j / 3) * 4 + j % 3] = (((bytes[bit >>> 3] | bytes[(bit >>> 3) + 1] << 8) >>> (bit & 7) & mask) - most) * s;
    }
    out.harmonics(harmonicsRow, data);
    harmonicsRow = to;
  };

  // Texels' opacities: 2 bits each, quad after quad with nothing between them.
  let hasOpacities = !info.texelOpacity;
  const addOpacities = async () => {
    hasOpacities = true;
    const { bytes } = arrays.texelOpacities, data = new Uint32Array(words);
    for (let p = 0, at = 0, first = 0; p < polygons; p++) {
      const n = opacitySides[p];
      packOpacities(data, first, n, cell => bytes[at + cell >> 2] >> (at + cell & 3) * 2 & 3);
      at += n * n;
      first += opacityWords(n);
      if (p % 65536 === 65535) await breathe();
    }
    if (data.length) out.opacities(data);
  };

  // Everything that can be decoded from what's come.
  const before = beforeSpringls(), RowsAtOnce = 8192;
  let pageError = null;
  const advance = async () => {
    if (pageError) throw pageError;
    if (x.version >= 5) {
      const { bytes, got } = arrays.springls;
      while (scene.count < polygons) {
        const from = scene.count, count = Math.min(x.chunkSpringls, polygons - from), start = from * springlBytes;
        if (!(count > 0)) throw new Error("The soup has chunks of no quads");
        if (got < start + count * springlBytes) break;
        const parts = {};
        let at = start;
        for (const [key, n] of perSpringl) { parts[key] = bytes.subarray(at, at + n * count); at += n * count; }
        addSpringls(springls4(x, key => parts[key], count, sides, before));
        await breathe();
      }
    } else if (scene.count === 0 && perSpringl.every(([key]) => has(key))) {
      const bytes = key => arrays[key].bytes;
      addSpringls(x.version === 3 ? springls3(x, bytes, polygons, sides) : springls4(x, bytes, polygons, sides, before));
      await breathe();
    }
    if (!hasOpacities && scene.count === polygons && has("texelOpacities")) await addOpacities();
    // As many sides at once as make the copies worth it, or the last ones.
    while (started && rest > 0 && harmonicsRow < withHarmonics && has("harmonicsScales")) {
      const here = has("harmonics") ? withHarmonics : Math.floor(arrays.harmonics.got * 8 / (rest * x.harmonicsBits)), to = Math.min(here, harmonicsRow + RowsAtOnce);
      if (to < harmonicsRow + RowsAtOnce && to < withHarmonics) break;
      addHarmonics(to);
      await breathe();
    }
  };

  const readBuffer = async (file, chunks, buffer) => {
    let at = 0;
    for await (const chunk of chunks) {
      for (const a of buffer.arrays) {
        const from = Math.max(at, a.start), to = Math.min(at + chunk.length, a.start + a.bytes.length);
        if (from >= to) continue;
        a.bytes.set(chunk.subarray(from - at, to - at), from - a.start);
        a.got = to - a.start;
      }
      at += chunk.length;
      await advance();
    }
    if (at !== buffer.length) throw new Error(`${name}'s ${file} isn't the size the glTF says`);
    buffer.read = true;
  };

  // Pages decode on their own while the rest comes.
  const pages = new Map();
  const readPage = async (layer, bytes) => {
    const l = layers[layer];
    let bitmap;
    try { bitmap = await createImageBitmap(new Blob([bytes], { type: l.type }), { premultiplyAlpha: "none", colorSpaceConversion: "none" }); }
    catch (e) { throw new Error(`${name}'s ${l.uri} can't be read as an image (${e.message})`); }
    if (bitmap.width !== l.width || bitmap.height !== l.height) throw new Error(`${name}'s ${l.uri} is ${bitmap.width} × ${bitmap.height} texels, not ${l.width} × ${l.height}`);
    await beginning;
    out.page(layer, bitmap);
  };

  // The colors past 0 to 1, in the order the cells come: polygon, side, row, column, over sides with tiles.
  const addOverflow = async () => {
    const overflow = arrays.overflow.bytes, over = layers.map(() => null);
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
    const nextAfter = last => { if (left === 0) return Infinity; const v = varint(); mask = v % 8; return last + 1 + Math.floor(v / 8); };
    let next = nextAfter(-1);
    for (let k = 0; k < allSides && left > 0; k++) {
      const n = sideSizes[k], cells = n * sideRows[k];
      if (next < cellIndex + cells) {
        const [layer, tx, ty] = places.subarray(k * 3, k * 3 + 3), { width, height } = layers[layer], texels = over[layer] || (over[layer] = new Int16Array(width * height * 4));
        while (next < cellIndex + cells) {
          const cell = next - cellIndex, at = ((ty + 1 + Math.floor(cell / n)) * width + tx + 1 + cell % n) * 4;
          for (let ch = 0; ch < 3; ch++) {
            if (!((mask >> ch) & 1)) continue;
            const v = varint();
            texels[at + ch] = (Math.floor(v / 2) + 1) * (v & 1 ? -1 : 1);
          }
          left--;
          next = nextAfter(next);
        }
      }
      cellIndex += cells;
      if (k % 4096 === 0) await breathe();
    }
    if (left > 0) throw new Error("The soup's colors past 0 to 1 don't match its cells");
    for (const [layer, texels] of over.entries()) {
      if (!texels) continue;
      out.over(layer, texels);
      over[layer] = null;
      await breathe();
    }
  };

  return {
    async read(file, chunks) {
      const layer = layers.findIndex(l => l.uri === file);
      if (buffers.has(file)) await readBuffer(file, chunks, buffers.get(file));
      else {
        const bytes = await gather(chunks); // all of a file has to be read, even one that isn't the soup's
        if (layer < 0) return;
        const page = readPage(layer, bytes);
        page.catch(e => { pageError = pageError || e; }); // before anything waits for it
        pages.set(layer, page);
      }
      await advance();
    },
    async finish() {
      const missing = [...buffers].find(([, b]) => !b.read) || layers.map((l, layer) => [l.uri, layer]).find(([, layer]) => !pages.has(layer));
      if (missing) throw new Error(`The .zsoup has no ${missing[0]}`);
      await advance();
      await Promise.all(pages.values());
      await addOverflow();
      return Object.assign(scene, {
        partial: false, bytes: source.got, loadMs: performance.now() - t0,
        rows: [...scene.rows.filter(([k]) => k !== "Size"), ["Harmonics", `degree ${info.shDegree}`],
          ["Colors past 0–1", `${x.overflowCells.toLocaleString()} cells`],
          ...(info.texelOpacity ? [opacityRow(opacitySides)] : []),
          ["Sigma", sigmaText(sigma * 2 ** (-narrowest / 16), sigma)], ["Falloff", falloffOf(exponent, info.centeredEdges === true)], ["Training step", info.step.toLocaleString()]].toSpliced(1, 0, ["Size", mb(source.got)]),
      });
    },
  };
}
