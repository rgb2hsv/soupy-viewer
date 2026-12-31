"use strict";

// A gsoup soup PLY (gsoup.TrainSpringlSoup's soup.ply, src/soup/fog/soup_ply.cpp): separate quads, each with its corners,
// log sigma, opacity (a logit), an n x n grid of colors on each side (stored grid x grid apart; color = 0.5 + C0 f_dc)
// and harmonics on each side, or a packed soup's, whose sides keep their cells and harmonics in elements of their own. Drawn as a .zsoup is, but with nothing quantized: the colors go into a half-float atlas,
// and the parts past 0 to 1 in steps of 1/4096.
function loadSoupPly(buffer, header, t0) {
  const name = header.name, polygonElement = header.element("polygon");
  const props = new Set(polygonElement.props.map(p => p.name));
  if (!props.has("x0")) throw new Error(`${name} is a connected soup (its polygons share vertices): this viewer reads separate quads`);
  const tables = plyBody(buffer, header, e => { throw new Error(`${name}'s ${e.name} has lists, which soups don't`); });
  const infoTable = tables.soup_info, info = {};
  if (!infoTable || infoTable.count !== 1) throw new Error(`${name} has no soup_info`);
  for (const p of header.element("soup_info").props) info[p.name] = infoTable.col(p.name)(0);
  // Versions from 16 on have to say whether their edges are centered (see falloffOf()). Before it, they aren't.
  if (info.format_version >= 16 && info.centered_edges !== 0 && info.centered_edges !== 1) throw new Error(`${name} doesn't say whether its edges are centered (centered_edges in soup_info), which version ${info.format_version} has to`);
  if (info.texture_size !== undefined) throw new Error(`${name} is a textured soup: this viewer reads soups with grids of colors`);
  const t = tables.polygon, polygons = t.count, sides = info.grid_sides === 2 ? 2 : 1;
  if (polygons === 0) throw new Error(`${name} has no polygons`);
  const degree = info.sh_degree | 0, grid = Math.max(1, info.grid | 0), rest = ((degree + 1) ** 2 - 1) * 3, perSide = rest / 3;
  const col = n => { const c = t.col(n); if (!c) throw new Error(`${name}'s polygons have no ${n}`); return c; };
  const cornersOf = t.col("corners"), packed = t.has("grid_side_0");
  const xyz = [0, 1, 2, 3].map(k => ["x", "y", "z"].map(a => col(a + k))), logSigma = col("log_sigma"), logit = col("opacity");

  // Each side's cells along each side (sideN), and where its colors are: colorAt(k, cell, channel) is a cell's f_dc, and
  // restAt(k, b, channel) a harmonic's, for side k = polygon * sides + side. harmRow[k] is its row of harmonics, -1 for none.
  // A packed soup (gsoup's cell-pixels) stores only what each side uses: its cells are rows of color_cell and its harmonics
  // rows of harmonics, one side after another (raster/fog/grid_slots.hpp), as half floats when they're ushorts. A side
  // that stores nothing shows the other's cells, without harmonics (borrow[k] is the other's k, else -1).
  const allSides = polygons * sides, sideN = new Uint8Array(allSides), harmRow = new Int32Array(allSides).fill(-1);
  const borrow = new Int32Array(allSides).fill(-1);
  // From version 15 on, cells can keep a size of their own, so that a grid has rows (sideRows) and columns. lattice is as a .zsoup's (zsoup.js).
  const sideRows = new Uint8Array(allSides), own = packed && t.has("texel_u_0"), lattice = own ? new Float32Array(polygons * 8) : null;
  let colorAt, restAt, storedCells = 0;
  if (packed) {
    const cellTable = tables.color_cell, harmTable = tables.harmonics;
    if (!cellTable) throw new Error(`${name} is packed but has no color_cell`);
    const cellStart = new Int32Array(allSides);
    const stores = Array.from({ length: sides }, (_, s) => [col(`grid_side_${s}`), col(`rest_${s}`), own && col(`grid_rows_${s}`)]);
    const sizes = own ? Array.from({ length: sides }, (_, s) => ["texel_u", "texel_v", "center_u", "center_v"].map(n => col(`${n}_${s}`))) : null;
    let cells = 0, rows = 0;
    for (let p = 0; p < polygons; p++) {
      for (let s = 0; s < sides; s++) {
        const k = p * sides + s, n = stores[s][0](p);
        if (!(n >= 0 && n <= grid)) throw new Error(`${name}'s polygon ${p} has a grid_side_${s} of ${n}`);
        const down = own ? stores[s][2](p) : n;
        if (!(down >= 0 && down <= grid) || (down > 0) !== (n > 0)) throw new Error(`${name}'s polygon ${p} has a grid_rows_${s} of ${down}`);
        sideN[k] = n;
        sideRows[k] = down;
        cellStart[k] = cells;
        cells += n * down;
        if (n > 0 && stores[s][1](p) && degree > 0) harmRow[k] = rows++;
      }
    }
    if (cells !== cellTable.count) throw new Error(`${name}'s polygons store ${cells} cells, but its color_cell has ${cellTable.count}`);
    if (degree > 0 && (!harmTable || rows !== harmTable.count)) throw new Error(`${name}'s polygons store ${rows} rows of harmonics, but its harmonics has ${harmTable ? harmTable.count : 0}`);
    for (let k = 0; k < allSides; k++) {
      if (sideN[k] > 0) continue;
      const other = sides === 2 ? k ^ 1 : k;
      if (sideN[other] === 0) throw new Error(`${name}'s polygon ${Math.floor(k / sides)} stores no colors`);
      borrow[k] = other;
      sideN[k] = sideN[other];
      sideRows[k] = sideRows[other];
      cellStart[k] = cellStart[other];
    }
    for (let p = 0; own && p < polygons; p++) for (let s = 0; s < 2; s++) {
      const k = p * sides + Math.min(s, sides - 1), from = (borrow[k] >= 0 ? borrow[k] : k) % sides;
      for (let a = 0; a < 4; a++) lattice[p * 8 + s * 4 + a] = sizes[from][a](p);
    }
    const decoder = (table, n) => {
      const c = table.col(n);
      if (!c) throw new Error(`${name}'s ${table === cellTable ? "color_cell" : "harmonics"} has no ${n}`);
      return table.type(n) === "ushort" || table.type(n) === "uint16" ? i => fromHalf(c(i)) : c;
    };
    const dcCols = [0, 1, 2].map(ch => decoder(cellTable, `f_dc_${ch}`));
    const restCols = degree > 0 ? Array.from({ length: rest }, (_, i) => decoder(harmTable, `f_rest_${i}`)) : [];
    colorAt = (k, cell, ch) => dcCols[ch](cellStart[k] + cell);
    restAt = (k, b, ch) => restCols[ch * perSide + b](harmRow[k]);
    storedCells = cells;
  } else {
    const gridSide = t.col("grid_side");
    const dc = Array.from({ length: sides * grid * grid * 3 }, (_, i) => col(`f_dc_${i}`));
    const fr = Array.from({ length: rest * sides }, (_, i) => col(`f_rest_${i}`));
    for (let p = 0; p < polygons; p++) {
      const n = gridSide ? gridSide(p) : grid;
      if (!(n >= 1 && n <= grid)) throw new Error(`${name}'s polygon ${p} has a grid_side of ${n}`);
      for (let s = 0; s < sides; s++) {
        sideN[p * sides + s] = sideRows[p * sides + s] = n;
        if (degree > 0) harmRow[p * sides + s] = p * sides + s;
      }
      storedCells += n * n * sides;
    }
    colorAt = (k, cell, ch) => dc[(k % sides) * grid * grid * 3 + cell * 3 + ch](Math.floor(k / sides));
    restAt = (k, b, ch) => fr[(k % sides) * rest + ch * perSide + b](Math.floor(k / sides));
  }

  // Each quad's grid of its texels' opacities, 0 cells along it for none (texel_side and texel_opacity: a byte for each texel).
  const opacitySide = t.col("texel_side"), opacityTable = tables.texel_opacity, opacitySides = new Uint8Array(opacitySide ? polygons : 0);
  let opacities = null;
  if (opacitySide) {
    const share = opacityTable && opacityTable.col("opacity");
    if (!share) throw new Error(`${name}'s polygons have grids of opacities, but it has no texel_opacity`);
    let texels = 0, words = 0;
    for (let p = 0; p < polygons; p++) {
      const n = opacitySide(p);
      if (!(n >= 0 && n <= 32)) throw new Error(`${name}'s polygon ${p} has a texel_side of ${n}`);
      opacitySides[p] = n;
      texels += n * n;
      words += opacityWords(n);
    }
    if (texels !== opacityTable.count) throw new Error(`${name}'s polygons have ${texels} opacities, but its texel_opacity has ${opacityTable.count}`);
    opacities = new Uint32Array(words);
    for (let p = 0, at = 0, first = 0; p < polygons; p++) {
      const n = opacitySides[p];
      packOpacities(opacities, first, n, cell => Math.round(share(at + cell) / 85));
      at += n * n;
      first += opacityWords(n);
    }
  }

  // Every side's tile, of its cells with a border of one more, packed into rows of one height on layers of Page x Page. A side
  // that borrows the other's cells borrows its tile.
  const Page = 2048;
  let low = Infinity, high = -Infinity, sigmaSum = 0;
  for (let p = 0; p < polygons; p++) {
    if (cornersOf && cornersOf(p) !== 4) throw new Error(`${name}'s polygon ${p} has ${cornersOf(p)} corners: a qsoup's have 4`);
    const l = logSigma(p);
    low = Math.min(low, l); high = Math.max(high, l); sigmaSum += l;
  }
  const order = Array.from(sideN.keys()).filter(k => borrow[k] < 0).sort((a, b) => sideRows[a] - sideRows[b] || a - b);
  const place = new Int32Array(allSides * 3);
  let x = 0, y = 0, layer = 0, rowN = 0, usedHeight = 0;
  for (const k of order) {
    const size = sideRows[k] + 2, across = sideN[k] + 2;
    if (sideRows[k] !== rowN || x + across > Page) {
      if (rowN) y += rowN + 2;
      x = 0;
      rowN = sideRows[k];
    }
    if (y + size > Page) { layer++; y = 0; }
    place.set([layer, x, y], k * 3);
    usedHeight = layer ? Page : Math.max(usedHeight, y + size);
    x += across;
  }
  for (let k = 0; k < allSides; k++) if (borrow[k] >= 0) place.copyWithin(k * 3, borrow[k] * 3, borrow[k] * 3 + 3);
  const layers = layer + 1, atlasWidth = Page, atlasHeight = usedHeight;
  const atlasHalf = new Uint16Array(atlasWidth * atlasHeight * layers * 4), over = new Int16Array(atlasHalf.length), OverSteps = 4096;

  let withHarmonics = 0;
  for (let k = 0; k < allSides; k++) withHarmonics = Math.max(withHarmonics, harmRow[k] + 1);
  const dataWidth = 4096;
  const polyRows = Math.max(1, Math.ceil(polygons * 6 / dataWidth)), poly = new Float32Array(dataWidth * polyRows * 4);
  const shRows = Math.max(1, Math.ceil(withHarmonics * 15 / dataWidth)), sh = new Float32Array(dataWidth * shRows * 4);
  const centers = new Float32Array(polygons * 3), C0 = 0.28209479177387814, one = toHalf(1);
  let overflowCells = 0, opacityWord = 0;
  for (let p = 0; p < polygons; p++) {
    if (opacities) {
      poly[p * 24 + 22] = opacitySides[p];
      poly[p * 24 + 23] = opacityWord;
      opacityWord += opacityWords(opacitySides[p]);
    }
    const o = p * 24, c = xyz.map(k => k.map(f => f(p)));
    for (let a = 0; a < 3; a++) {
      const m = 0.25 * (c[0][a] + c[1][a] + c[2][a] + c[3][a]);
      centers[p * 3 + a] = poly[o + a] = m;
      poly[o + 4 + a] = c[0][a] - m;
      poly[o + 8 + a] = c[1][a] - m;
    }
    const v = logit(p);
    poly[o + 3] = v > 30 ? v : Math.log1p(Math.exp(v)); // the peak optical depth: -log(1 - sigmoid(v))
    for (let s = 0; s < 2; s++) {
      const side = Math.min(s, sides - 1), k = p * sides + side, n = sideN[k], m = sideRows[k], [l, tx, ty] = place.subarray(k * 3, k * 3 + 3);
      poly[o + 7 + s * 4] = m;
      poly.set([n, l, tx, ty], o + 12 + s * 4);
      poly[o + 20 + s] = harmRow[k];
      if (s !== side || borrow[k] >= 0) continue;
      for (let ry = 0; ry < m + 2; ry++) {
        for (let rx = 0; rx < n + 2; rx++) {
          const cell = Math.min(Math.max(ry - 1, 0), m - 1) * n + Math.min(Math.max(rx - 1, 0), n - 1), inside = rx >= 1 && rx <= n && ry >= 1 && ry <= m;
          const at = ((l * atlasHeight + ty + ry) * atlasWidth + tx + rx) * 4;
          let past = false;
          for (let ch = 0; ch < 3; ch++) {
            const value = 0.5 + C0 * colorAt(k, cell, ch), clamped = Math.min(Math.max(value, 0), 1);
            atlasHalf[at + ch] = toHalf(clamped);
            const e = Math.round((value - clamped) * OverSteps);
            over[at + ch] = Math.max(-32767, Math.min(32767, e));
            past = past || e !== 0;
          }
          atlasHalf[at + 3] = one;
          if (past && inside) overflowCells++;
        }
      }
      // The shader wants a basis function's channels together.
      if (harmRow[k] >= 0) for (let b = 0; b < perSide; b++) for (let ch = 0; ch < 3; ch++) sh[(harmRow[k] * 15 + b) * 4 + ch] = restAt(k, b, ch);
    }
  }
  const exponent = info.exponent, sigma = Math.exp(sigmaSum / polygons), gridReach = info.grid_reach || 0;
  const fileUnits = info.scene_units === 0 ? "COLMAP's" : "the scene's";
  return {
    kind: "soup", name, bytes: buffer.byteLength, polygons, sides, withHarmonics, overflowCells, sigma, beyond: gridReach * sigma, blend: info.grid_blend === 1, pictureBlur: pictureBlurOf(info.picture_blur), exponent, centered: info.centered_edges === 1,
    j: fogMoments(exponent),
    poly, lattice, polyRows, sh, shRows, dataWidth, centers, opacities, atlasHalf, atlasWidth, atlasHeight, over, overStep: 1 / OverSteps,
    layers: Array.from({ length: layers }, (_, page) => ({ cells: 0, page })),
    count: polygons, shDegree: degree, hasOpacities: opacitySides.some(n => n > 0), decodeMs: performance.now() - t0,
    rows: [["File", name], ["Size", mb(buffer.byteLength)], ["Format", packed ? "soup PLY, packed (not compressed)" : "soup PLY (not compressed)"], ["Quads", polygons.toLocaleString()],
      ["Cells", `${storedCells.toLocaleString()}, up to ${grid} × ${grid} a side${own ? ", of a constant size" : ""}`],
      ["Harmonics", degree > 0 ? `degree ${degree}` : "none"], ["Colors past 0–1", `${overflowCells.toLocaleString()} cells`], ...(opacities ? [opacityRow(opacitySides)] : []),
      ["Sigma", sigma.toPrecision(3) + (high - low > 1e-4 ? " (mean: they differ)" : "")], ["Falloff", falloffOf(exponent, info.centered_edges === 1)],
      ...pictureBlurRow(pictureBlurOf(info.picture_blur)), ["Units", fileUnits], ["Training step", (info.step | 0).toLocaleString()],
      ...(tables.vertex && tables.vertex.count ? [["Points", `${tables.vertex.count.toLocaleString()} (not drawn)`]] : [])],
  };
}
