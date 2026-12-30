// A PLY's mesh: its faces as triangles.
"use strict";

// Its textures' coordinates are on the faces' corners (a texcoord list, as MeshLab and gsoup.Texture write), with the texture's number if there
// are several (texnumber), or on the vertices. They count from the picture's bottom left.
async function loadMesh(buffer, header, t0, find) {
  // Faces become triangle fans, each with which of its edges are the polygon's, and the face's color, coordinates and texture if it has them.
  let cap = 1 << 16, triangles = 0, polygons = 0;
  let tris = new Uint32Array(cap * 3), edges = new Uint8Array(cap), faceColors = null, faceUvs = null, faceTextures = null;
  const grow = () => {
    cap *= 2;
    const t = new Uint32Array(cap * 3); t.set(tris); tris = t;
    const e = new Uint8Array(cap); e.set(edges); edges = e;
    if (faceColors) { const c = new Uint8Array(cap * 3); c.set(faceColors); faceColors = c; }
    if (faceUvs) { const c = new Float32Array(cap * 6); c.set(faceUvs); faceUvs = c; }
    if (faceTextures) { const c = new Int32Array(cap); c.set(faceTextures); faceTextures = c; }
  };
  const onList = (e, value) => {
    if (e.name !== "face") return skipList(e, value);
    const ids = e.props.find(p => p.list && (p.name === "vertex_indices" || p.name === "vertex_index"));
    if (!ids) throw new Error(`${header.name}'s faces have no vertex_indices`);
    const colorAt = ["red", "green", "blue"].map(c => e.props.findIndex(p => p.name === c && !p.list));
    const hasColor = colorAt.every(k => k >= 0), scale = hasColor && e.props[colorAt[0]].type.match(/^(float|double)/) ? 255 : 1;
    const coordinates = e.props.find(p => p.list && p.name === "texcoord"), number = e.props.find(p => !p.list && p.name === "texnumber");
    if (coordinates) faceUvs = new Float32Array(cap * 6);
    if (coordinates || number) faceTextures = new Int32Array(cap);
    if (hasColor) faceColors = new Uint8Array(cap * 3);
    const corner = [], uv = [], color = [0, 0, 0];
    for (let f = 0; f < e.count; f++) {
      corner.length = uv.length = 0;
      let texture = 0;
      for (let k = 0; k < e.props.length; k++) {
        const p = e.props[k];
        if (p === ids) { const m = value(p.countType); for (let j = 0; j < m; j++) corner.push(value(p.type)); }
        else if (p === coordinates) { const m = value(p.countType); for (let j = 0; j < m; j++) uv.push(value(p.type)); }
        else if (p === number) texture = value(p.type);
        else if (p.list) { const m = value(p.countType); for (let j = 0; j < m; j++) value(p.type); }
        else {
          const val = value(p.type), c = colorAt.indexOf(k);
          if (c >= 0) color[c] = Math.max(0, Math.min(255, Math.round(val * scale)));
        }
      }
      if (corner.length < 3) continue;
      polygons++;
      if (coordinates && uv.length !== corner.length * 2) texture = -1; // a face without any
      for (let j = 1; j + 1 < corner.length; j++) {
        if (triangles === cap) grow();
        tris[triangles * 3] = corner[0]; tris[triangles * 3 + 1] = corner[j]; tris[triangles * 3 + 2] = corner[j + 1];
        // Bit i: the edge facing corner i is one of the polygon's own (not a diagonal of the fan).
        edges[triangles] = 1 | (j + 2 === corner.length ? 2 : 0) | (j === 1 ? 4 : 0);
        if (hasColor) faceColors.set(color, triangles * 3);
        if (coordinates && texture >= 0) [0, j, j + 1].forEach((c, k) => { faceUvs[triangles * 6 + k * 2] = uv[c * 2]; faceUvs[triangles * 6 + k * 2 + 1] = uv[c * 2 + 1]; });
        if (faceTextures) faceTextures[triangles] = texture;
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
  const vertexColor = colorsOf(v);
  const uvNames = !faceUvs && [["u", "v"], ["s", "t"], ["texture_u", "texture_v"]].find(set => set.every(c => v.has(c))), vertexUv = uvNames && uvNames.map(c => v.col(c));
  // The triangles in the order of their textures, those without one first, and each texture's part of them.
  const textures = faceUvs || vertexUv ? (header.textures.length ? header.textures : [null]).map(name => ({ name })) : null, order = new Uint32Array(triangles), parts = [];
  const textureOf = t => { const k = !textures ? -1 : faceTextures ? faceTextures[t] : 0; return k >= 0 && k < textures.length ? k : -1; };
  const starts = new Uint32Array((textures ? textures.length : 0) + 2);
  for (let t = 0; t < triangles; t++) starts[textureOf(t) + 2]++;
  for (let k = 1; k < starts.length; k++) {
    if (starts[k]) parts.push({ texture: k - 2, first: starts[k - 1] * 3, count: starts[k] * 3 });
    starts[k] += starts[k - 1];
  }
  for (let t = 0; t < triangles; t++) order[starts[textureOf(t) + 1]++] = t;
  // Three corners a triangle, each with its own position, color (and edges in alpha) and normal.
  const corners = triangles * 3, position = new Float32Array(corners * 3), color = new Uint8Array(corners * 4), normal = new Int8Array(corners * 4);
  const uv = textures && new Float32Array(corners * 2);
  const unit = new Float32Array(3);
  for (let at = 0; at < triangles; at++) {
    const t = order[at];
    for (let k = 0; k < 3; k++) {
      const c = at * 3 + k, i = tris[t * 3 + k];
      position[c * 3] = positions[i * 3]; position[c * 3 + 1] = positions[i * 3 + 1]; position[c * 3 + 2] = positions[i * 3 + 2];
      if (faceColors) { color[c * 4] = faceColors[t * 3]; color[c * 4 + 1] = faceColors[t * 3 + 1]; color[c * 4 + 2] = faceColors[t * 3 + 2]; }
      else if (vertexColor) color.set(vertexColor(i), c * 4);
      color[c * 4 + 3] = edges[t];
      if (faceUvs) { uv[c * 2] = faceUvs[t * 6 + k * 2]; uv[c * 2 + 1] = 1 - faceUvs[t * 6 + k * 2 + 1]; }
      else if (vertexUv) { uv[c * 2] = vertexUv[0](i); uv[c * 2 + 1] = 1 - vertexUv[1](i); }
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
  const s = { kind: "mesh", name: header.name, count: n, centers: positions, corners, position, color, normal, uv, parts, textures,
    hasColors: !!(faceColors || vertexColor), shDegree: 0, rows };
  if (textures) {
    await findTextures(textures, find);
    describeTextures(s);
  }
  s.decodeMs = performance.now() - t0;
  return s;
}
