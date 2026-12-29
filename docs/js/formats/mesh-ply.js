// A PLY's mesh: its faces as triangles.
"use strict";

function loadMesh(buffer, header, t0) {
  // Faces become triangle fans, each with which of its edges are the polygon's, and the face's color if it has one.
  let cap = 1 << 16, triangles = 0, polygons = 0;
  let tris = new Uint32Array(cap * 3), edges = new Uint8Array(cap), faceColors = null;
  const grow = () => {
    cap *= 2;
    const t = new Uint32Array(cap * 3); t.set(tris); tris = t;
    const e = new Uint8Array(cap); e.set(edges); edges = e;
    if (faceColors) { const c = new Uint8Array(cap * 3); c.set(faceColors); faceColors = c; }
  };
  const onList = (e, value) => {
    if (e.name !== "face") return skipList(e, value);
    const ids = e.props.find(p => p.list && (p.name === "vertex_indices" || p.name === "vertex_index"));
    if (!ids) throw new Error(`${header.name}'s faces have no vertex_indices`);
    const colorAt = ["red", "green", "blue"].map(c => e.props.findIndex(p => p.name === c && !p.list));
    const hasColor = colorAt.every(k => k >= 0), scale = hasColor && e.props[colorAt[0]].type.startsWith("float") ? 255 : 1;
    if (hasColor) faceColors = new Uint8Array(cap * 3);
    const corner = [], color = [0, 0, 0];
    for (let f = 0; f < e.count; f++) {
      corner.length = 0;
      for (let k = 0; k < e.props.length; k++) {
        const p = e.props[k];
        if (p === ids) { const m = value(p.countType); for (let j = 0; j < m; j++) corner.push(value(p.type)); }
        else if (p.list) { const m = value(p.countType); for (let j = 0; j < m; j++) value(p.type); }
        else {
          const val = value(p.type), c = colorAt.indexOf(k);
          if (c >= 0) color[c] = Math.max(0, Math.min(255, Math.round(val * scale)));
        }
      }
      if (corner.length < 3) continue;
      polygons++;
      for (let j = 1; j + 1 < corner.length; j++) {
        if (triangles === cap) grow();
        tris[triangles * 3] = corner[0]; tris[triangles * 3 + 1] = corner[j]; tris[triangles * 3 + 2] = corner[j + 1];
        // Bit i: the edge facing corner i is one of the polygon's own (not a diagonal of the fan).
        edges[triangles] = 1 | (j + 2 === corner.length ? 2 : 0) | (j === 1 ? 4 : 0);
        if (hasColor) faceColors.set(color, triangles * 3);
        triangles++;
      }
    }
  };
  const v = plyBody(buffer, header, onList).vertex, n = v.count;
  const need = c => { const f = v.col(c); if (!f) throw new Error(`${header.name}'s vertices have no ${c}`); return f; };
  const [x, y, z] = ["x", "y", "z"].map(need);
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { positions[i * 3] = x(i); positions[i * 3 + 1] = y(i); positions[i * 3 + 2] = z(i); }
  for (let t = 0; t < triangles * 3; t++) if (tris[t] >= n) throw new Error(`${header.name} has a face with vertex ${tris[t]}, of ${n}`);
  let normals = null, fileNormals = ["nx", "ny", "nz"].every(c => v.has(c));
  if (fileNormals) {
    const [nx, ny, nz] = ["nx", "ny", "nz"].map(c => v.col(c));
    normals = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { normals[i * 3] = nx(i); normals[i * 3 + 1] = ny(i); normals[i * 3 + 2] = nz(i); }
  } else {
    // Area-weighted face normals, summed at the vertices: smooth where faces share vertices.
    normals = new Float32Array(n * 3);
    for (let t = 0; t < triangles; t++) {
      const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
      const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
      const wx = positions[c] - positions[a], wy = positions[c + 1] - positions[a + 1], wz = positions[c + 2] - positions[a + 2];
      const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
      for (const k of [a, b, c]) { normals[k] += cx; normals[k + 1] += cy; normals[k + 2] += cz; }
    }
  }
  const vertexColor = ["red", "green", "blue"].every(c => v.has(c)) ? ["red", "green", "blue"].map(c => v.col(c)) : null;
  const vertexScale = vertexColor && v.type("red").startsWith("float") ? 255 : 1;
  // Three corners a triangle, each with its own position, color (and edges in alpha) and normal.
  const corners = triangles * 3, position = new Float32Array(corners * 3), color = new Uint8Array(corners * 4), normal = new Int8Array(corners * 4);
  const unit = new Float32Array(3);
  for (let t = 0; t < triangles; t++) {
    for (let k = 0; k < 3; k++) {
      const c = t * 3 + k, i = tris[c];
      position[c * 3] = positions[i * 3]; position[c * 3 + 1] = positions[i * 3 + 1]; position[c * 3 + 2] = positions[i * 3 + 2];
      if (faceColors) { color[c * 4] = faceColors[t * 3]; color[c * 4 + 1] = faceColors[t * 3 + 1]; color[c * 4 + 2] = faceColors[t * 3 + 2]; }
      else if (vertexColor) for (let ch = 0; ch < 3; ch++) color[c * 4 + ch] = Math.max(0, Math.min(255, Math.round(vertexColor[ch](i) * vertexScale)));
      color[c * 4 + 3] = edges[t];
      const nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2], l = Math.hypot(nx, ny, nz);
      if (l > 0) {
        unit[0] = nx / l; unit[1] = ny / l; unit[2] = nz / l;
        for (let a = 0; a < 3; a++) normal[c * 4 + a] = Math.round(unit[a] * 127);
      }
    }
  }
  const colors = faceColors ? "on faces" : vertexColor ? "on vertices" : "none (matcap)";
  const rows = [["File", header.name], ["Size", mb(buffer.byteLength)], ["Vertices", n.toLocaleString()],
    ["Polygons", polygons.toLocaleString()], ["Triangles", triangles.toLocaleString()], ["Colors", colors],
    ["Normals", fileNormals ? "the file's" : "averaged from the faces"]];
  return { kind: "mesh", name: header.name, count: n, centers: positions, corners, position, color, normal,
    hasColors: !!(faceColors || vertexColor), shDegree: 0, rows, decodeMs: performance.now() - t0 };
}
