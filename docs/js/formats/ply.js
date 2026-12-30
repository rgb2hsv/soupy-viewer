// PLY: Gaussian splats, meshes and point clouds.
"use strict";

const PlyTypes = {
  char: ["Int8", 1], int8: ["Int8", 1], uchar: ["Uint8", 1], uint8: ["Uint8", 1],
  short: ["Int16", 2], int16: ["Int16", 2], ushort: ["Uint16", 2], uint16: ["Uint16", 2],
  int: ["Int32", 4], int32: ["Int32", 4], uint: ["Uint32", 4], uint32: ["Uint32", 4],
  float: ["Float32", 4], float32: ["Float32", 4], double: ["Float64", 8], float64: ["Float64", 8],
};

function plyHeader(buffer, name) {
  const bytes = new Uint8Array(buffer);
  const text = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 1 << 16)));
  const end = /end_header[ \t]*\r?\n/.exec(text);
  if (!text.startsWith("ply") || !end) throw new Error(`${name} isn't a PLY file`);
  let format = null;
  const elements = [], textures = []; // textures: the files that a mesh's are in
  for (const line of new TextDecoder().decode(bytes.subarray(0, end.index)).split(/\r?\n/)) {
    const w = line.trim().split(/\s+/);
    const texture = /^comment\s+TextureFile\s+(.*\S)/i.exec(line);
    if (texture) textures.push(texture[1]);
    else if (w[0] === "format") format = w[1];
    else if (w[0] === "element") elements.push({ name: w[1], count: Number(w[2]), props: [] });
    else if (w[0] === "property") {
      const e = elements[elements.length - 1];
      if (!e) throw new Error(`${name}: a PLY property before any element`);
      const p = w[1] === "list" ? { name: w[4], list: true, countType: w[2], type: w[3] } : { name: w[2], type: w[1] };
      for (const t of p.list ? [p.countType, p.type] : [p.type]) if (!PlyTypes[t]) throw new Error(`${name}: unknown PLY type ${t}`);
      e.props.push(p);
    }
  }
  if (!["ascii", "binary_little_endian", "binary_big_endian"].includes(format)) throw new Error(`${name}: unknown PLY format ${format}`);
  return { name, format, elements, textures, start: end.index + end[0].length, element: n => elements.find(e => e.name === n) };
}

// Reads the elements in order. One without lists becomes a table (col(name) gives a function from row to value);
// one with lists goes to onList(element, value), which must read all of it with value(type).
function plyBody(buffer, header, onList) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer), ascii = header.format === "ascii";
  const little = header.format === "binary_little_endian";
  const short = () => new Error(`${header.name} ends before its PLY header says it does`);
  let at = header.start, tokens = null, next = 0;
  if (ascii) tokens = new TextDecoder().decode(bytes.subarray(header.start)).trim().split(/\s+/);
  const value = type => {
    if (ascii) {
      if (next >= tokens.length) throw short();
      return Number(tokens[next++]);
    }
    const [fn, size] = PlyTypes[type];
    if (at + size > bytes.length) throw short();
    const v = view["get" + fn](at, little);
    at += size;
    return v;
  };
  const tables = {};
  for (const e of header.elements) {
    if (e.props.some(p => p.list)) { onList(e, value); continue; }
    const index = new Map(e.props.map((p, k) => [p.name, k]));
    const table = { count: e.count, has: n => index.has(n), type: n => e.props[index.get(n)].type };
    if (ascii) {
      const np = e.props.length, data = new Float64Array(e.count * np);
      for (let i = 0; i < data.length; i++) data[i] = value("double");
      table.col = n => { const k = index.get(n); return k === undefined ? null : i => data[i * np + k]; };
    } else {
      const offsets = [];
      let stride = 0;
      for (const p of e.props) { offsets.push(stride); stride += PlyTypes[p.type][1]; }
      const base = at;
      if (base + e.count * stride > bytes.length) throw short();
      at += e.count * stride;
      table.col = n => {
        const k = index.get(n);
        if (k === undefined) return null;
        const get = view["get" + PlyTypes[e.props[k].type][0]].bind(view), off = base + offsets[k];
        return i => get(off + i * stride, little);
      };
    }
    tables[e.name] = table;
  }
  return tables;
}
const skipList = (e, value) => {
  for (let i = 0; i < e.count; i++) for (const p of e.props) {
    if (p.list) { const n = value(p.countType); for (let k = 0; k < n; k++) value(p.type); } else value(p.type);
  }
};

// The colors of an element's rows, as bytes: row => [red, green, blue], or null if it has none.
function colorsOf(table) {
  const names = [["red", "green", "blue"], ["diffuse_red", "diffuse_green", "diffuse_blue"]].find(set => set.every(c => table.has(c)));
  if (!names) return null;
  const cols = names.map(c => table.col(c)), scale = /^(float|double)/.test(table.type(names[0])) ? 255 : 1;
  return i => cols.map(c => Math.max(0, Math.min(255, Math.round(c(i) * scale))));
}

// `find` finds the files that a mesh names as its textures (textures.js).
async function loadPly(buffer, name, find = null) {
  const t0 = performance.now();
  const header = plyHeader(buffer, name);
  if (header.element("polygon") || header.element("soup_info")) return loadSoupPly(buffer, header, t0);
  const vertex = header.element("vertex"), face = header.element("face");
  if (!vertex || vertex.count === 0) throw new Error(`${name} has no vertices`);
  const names = new Set(vertex.props.map(p => p.name));
  if (face && face.count > 0) return loadMesh(buffer, header, t0, find);
  if (["f_dc_0", "opacity", "scale_0", "rot_0"].every(n => names.has(n))) return loadSplats(buffer, header, t0);
  return loadPoints(buffer, header, t0);
}

// A point cloud: vertices with no faces and none of a Gaussian's fields (COLMAP's fused.ply, a scan), with their colors,
// normals and radii if the file has them. Those with both normals and radii are surfels, as ElasticFusion writes them.
function loadPoints(buffer, header, t0) {
  const v = plyBody(buffer, header, skipList).vertex, n = v.count;
  const need = c => { const f = v.col(c); if (!f) throw new Error(`${header.name}'s vertices have no ${c}`); return f; };
  const [x, y, z] = ["x", "y", "z"].map(need);
  const positions = new Float32Array(n * 3), color = new Uint8Array(n * 4), normal = new Int8Array(n * 4);
  for (let i = 0; i < n; i++) { positions[i * 3] = x(i); positions[i * 3 + 1] = y(i); positions[i * 3 + 2] = z(i); }
  const colors = colorsOf(v);
  if (colors) for (let i = 0; i < n; i++) color.set(colors(i), i * 4);
  for (let i = 0; i < n; i++) color[i * 4 + 3] = 255;
  const fileNormals = ["nx", "ny", "nz"].every(c => v.has(c));
  let withNormals = 0;
  if (fileNormals) {
    const [nx, ny, nz] = ["nx", "ny", "nz"].map(c => v.col(c));
    for (let i = 0; i < n; i++) {
      const a = nx(i), b = ny(i), c = nz(i), l = Math.hypot(a, b, c);
      if (!(l > 0)) continue;  // 0 (or NaN): shaded as a sphere
      normal[i * 4] = Math.round(a / l * 127); normal[i * 4 + 1] = Math.round(b / l * 127); normal[i * 4 + 2] = Math.round(c / l * 127);
      withNormals++;
    }
  }
  // The radii are kept as multiples of a typical one, their median, which a point without one has.
  const radius = ["radius", "scalar_radius", "scalar_Radius"].map(c => v.col(c)).find(f => f), isRadius = r => r > 0 && Number.isFinite(r);
  let typical = 0, radii = null, withRadii = 0;
  if (radius) {
    const some = [];
    for (let i = 0, every = Math.max(1, Math.floor(n / 200000)); i < n; i += every) if (isRadius(radius(i))) some.push(radius(i));
    typical = Float64Array.from(some).sort()[Math.floor(some.length / 2)] || 0;
  }
  if (typical) {
    radii = new Float32Array(n).fill(1);
    for (let i = 0; i < n; i++) if (isRadius(radius(i))) { radii[i] = radius(i) / typical; withRadii++; }
  }
  const rows = [["File", header.name], ["Size", mb(buffer.byteLength)], ["Points", n.toLocaleString()],
    ["Colors", colors ? "on points" : "none (matcap)"],
    ["Normals", withNormals === n ? "the file's" : withNormals > 0 ? `the file's (${withNormals.toLocaleString()}; spheres elsewhere)` : "none: shaded as spheres"],
    ...(radii ? [["Radii", `the file's${withRadii < n ? ` (${withRadii.toLocaleString()})` : ""}, typically ${typical.toPrecision(3)}`]] : [])];
  return { kind: "points", name: header.name, count: n, centers: positions, color, normal, radii, radius: typical, surfels: !!radii && withNormals > 0, hasColors: !!colors, shDegree: 0,
    rows, decodeMs: performance.now() - t0 };
}
