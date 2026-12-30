// glTF 2.0 (.gltf and .glb): a scene of kind "model", whose `model` has its corners, materials, textures, nodes and clips. The C++ viewer's
// cpp/src/formats/gltf.cpp makes the same arrays.
"use strict";

// What a file may require. Others that it only uses are left out, as glTF means them to be.
const GltfExtensions = ["KHR_lights_punctual", "KHR_materials_emissive_strength", "KHR_materials_pbrSpecularGlossiness", "KHR_materials_unlit", "KHR_mesh_quantization",
  "KHR_texture_basisu", "KHR_texture_transform", "EXT_lights_image_based", "EXT_meshopt_compression", "KHR_meshopt_compression", "EXT_texture_webp"];
const CornerBytes = 52, DeformBytes = 20; // a corner's position, normal, tangent, texture coordinates and color; its joints, weights and vertex
const MaterialTexels = 15;

// The glTF in a file, and a .glb's own buffer: { json, bin }, or null if it isn't one.
function gltfOf(buffer, name) {
  const view = new DataView(buffer);
  const parse = bytes => { try { return JSON.parse(new TextDecoder().decode(bytes)); } catch (e) { throw new Error(`${name}'s glTF can't be read: ${e.message}`); } };
  if (buffer.byteLength >= 12 && view.getUint32(0, true) === 0x46546c67) {
    if (view.getUint32(4, true) !== 2) throw new Error(`${name} is version ${view.getUint32(4, true)} of .glb: this viewer opens version 2`);
    const end = view.getUint32(8, true);
    if (end > buffer.byteLength) throw new Error(`${name} is cut off: ${mb(buffer.byteLength)} of ${mb(end)}`);
    let json = null, bin = null;
    for (let at = 12; at + 8 <= end;) {
      const length = view.getUint32(at, true), type = view.getUint32(at + 4, true);
      if (at + 8 + length > end) throw new Error(`${name} has a part that reaches past its end`);
      const bytes = new Uint8Array(buffer, at + 8, length);
      if (type === 0x4e4f534a && !json) json = parse(bytes); else if (type === 0x004e4942 && !bin) bin = bytes;
      at += 8 + Math.ceil(length / 4) * 4;
    }
    if (!json) throw new Error(`${name} has no glTF in it`);
    return { json, bin };
  }
  // Cameras and metadata are JSON too.
  if (!/^(\u00ef\u00bb\u00bf)?\s*\{/.test(new TextDecoder("latin1").decode(new Uint8Array(buffer, 0, Math.min(64, buffer.byteLength))))) return null;
  const named = /\.gltf$/i.test(name);
  if (!named && !new TextDecoder().decode(buffer).includes('"asset"')) return null;
  const json = parse(buffer);
  return named || json.asset && typeof json.asset.version === "string" ? { json, bin: null } : null;
}

// A JPEG's or PNG's bytes, in parts, without its Exif: browsers would turn it upright by that, and texture coordinates are for the pixels as stored.
function asStored(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), parts = [];
  let from = 0;
  const leave = (at, end) => { parts.push(bytes.subarray(from, at)); from = end; };
  if (bytes.length > 4 && view.getUint16(0) === 0xffd8) {
    for (let at = 2; at + 10 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda;) {
      if (bytes[at + 1] === 0xff) { at++; continue; } // padding
      const end = at + 2 + view.getUint16(at + 2);
      if (bytes[at + 1] === 0xe1 && view.getUint32(at + 4) === 0x45786966) leave(at, end);
      at = end;
    }
  } else if (bytes.length > 8 && view.getUint32(0) === 0x89504e47) {
    for (let at = 8; at + 12 <= bytes.length;) {
      const end = at + 12 + view.getUint32(at);
      if (view.getUint32(at + 4) === 0x65584966) leave(at, end);
      at = end;
    }
  }
  parts.push(bytes.subarray(from));
  return parts;
}

const ComponentArrays = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const ComponentCounts = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const NormalizedMost = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };

// An image's pixels as they are, which a 2D canvas doesn't keep where there's alpha.
function pixelsOf(bitmap) {
  const { width, height } = bitmap, gl = new OffscreenCanvas(1, 1).getContext("webgl2");
  if (!gl) throw new Error("this browser has no WebGL2 to read it with");
  const out = new Uint8Array(width * height * 4), t = gl.createTexture();
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
  gl.getExtension("WEBGL_lose_context").loseContext();
  return out;
}
// What the real spherical harmonics of degrees 0 to 2 are times, over pi: irradiance's coefficients to what a white matte surface gives back.
const EnvironmentScales = [0.282095, -0.488603, 0.488603, -0.488603, 1.092548, -1.092548, 0.315392, -1.092548, 0.546274].map(v => v / Math.PI);
const EnvironmentTexels = 12;
// An environment map's part of the pose: 3 rows that turn a direction of the world into one of the cube's, with its last level and its brightness at the
// ends of the first two, then the harmonics, brightness and all. The cube's faces are as seen from inside, which mirrors x (as three.js and Babylon.js have it).
function environmentTexels({ rotation: [x, y, z, w] = [0, 0, 0, 1], intensity = 1, irradianceCoefficients }, levels) {
  const turn = new Float64Array(16), out = new Float32Array(EnvironmentTexels * 4);
  matrixOf(turn, [0, 0, 0], [x, y, z, w], [1, 1, 1]);
  out.set([-turn[0], -turn[1], -turn[2], levels - 1, turn[4], turn[5], turn[6], intensity, turn[8], turn[9], turn[10], 0]);
  irradianceCoefficients.forEach((c, k) => out.set(c.map(v => v * intensity * EnvironmentScales[k]), 12 + 4 * k));
  return out;
}

// `resolve(uri)` gives the bytes of a file beside this one. An image that's missing is left out, and the panel says so; a buffer can't be.
async function loadGltf({ json, bin }, name, bytes, resolve) {
  const t0 = performance.now(), fail = text => { throw new Error(`${name} ${text}`); };
  const list = key => Array.isArray(json[key]) ? json[key] : [], extension = (o, key) => o && o.extensions && o.extensions[key];
  const item = (key, i) => { const o = list(key)[i]; if (!o) fail(`has no ${key}[${i}], which it uses`); return o; };
  const [major, minor] = String(json.asset && (json.asset.minVersion || json.asset.version)).split(".").map(Number);
  if (major !== 2 || json.asset.minVersion && minor > 0) fail(`is glTF ${json.asset ? json.asset.minVersion || json.asset.version : "without a version"}: this viewer opens 2.0`);
  const unknown = list("extensionsRequired").filter(e => !GltfExtensions.includes(e));
  if (unknown.length) fail(`needs ${unknown.join(" and ")}, which this viewer doesn't have`);

  const compressionOf = v => extension(v, "EXT_meshopt_compression") || extension(v, "KHR_meshopt_compression");
  const buffers = await Promise.all(list("buffers").map(async (b, i) => {
    if (b.uri === undefined) return i === 0 && bin ? bin : null; // null: only there for viewers without meshopt's decoder
    return new Uint8Array(await resolve(b.uri));
  }));
  const partOf = (i, offset = 0, length = 0) => {
    const b = buffers[i];
    if (!b) fail(`has no bytes for buffers[${i}]`);
    if (!(offset >= 0 && length >= 0 && offset + length <= b.length)) fail(`has a part that reaches past the end of buffers[${i}]`);
    return b.subarray(offset, offset + length);
  };
  if (list("bufferViews").some(compressionOf)) { await vendor("vendor-meshopt"); await MeshoptDecoder.ready; }
  const views = [];
  const viewOf = i => {
    if (views[i]) return views[i];
    const v = item("bufferViews", i), packed = compressionOf(v);
    if (!packed) return views[i] = { bytes: partOf(v.buffer, v.byteOffset, v.byteLength), stride: v.byteStride || 0 };
    const out = new Uint8Array(packed.count * packed.byteStride);
    try { MeshoptDecoder.decodeGltfBuffer(out, packed.count, packed.byteStride, partOf(packed.buffer, packed.byteOffset, packed.byteLength), packed.mode, packed.filter); }
    catch (e) { fail(`has compressed data that can't be read (bufferViews[${i}]: ${e.message})`); }
    return views[i] = { bytes: out, stride: v.byteStride || 0 };
  };
  // An accessor's numbers, close together: as they are in the file, or as floats, with integers that stand for -1 to 1 or 0 to 1 turned into those.
  const packedOf = (Type, size, count, view, offset, stride) => {
    const each = Type.BYTES_PER_ELEMENT * size, { bytes } = view, step = stride || each;
    if (count > 0 && !(offset >= 0 && offset + step * (count - 1) + each <= bytes.length)) fail("has an accessor that reaches past its data");
    if (step === each && (bytes.byteOffset + offset) % Type.BYTES_PER_ELEMENT === 0) return new Type(bytes.buffer, bytes.byteOffset + offset, count * size);
    const out = new Uint8Array(count * each);
    for (let i = 0; i < count; i++) out.set(bytes.subarray(offset + i * step, offset + i * step + each), i * each);
    return new Type(out.buffer);
  };
  const read = new Map();
  const accessor = (i, floats = true) => {
    const key = `${i} ${floats}`;
    if (read.has(key)) return read.get(key);
    const a = item("accessors", i), Type = ComponentArrays[a.componentType], size = ComponentCounts[a.type], count = a.count;
    if (!Type || !size || !(count >= 0)) fail(`has an accessor of a kind it can't have (accessors[${i}])`);
    let data = a.bufferView === undefined ? new Type(count * size) : packedOf(Type, size, count, viewOf(a.bufferView), a.byteOffset || 0, viewOf(a.bufferView).stride);
    if (a.sparse) {
      const { indices, values, count: n } = a.sparse, at = packedOf(ComponentArrays[indices.componentType] || fail("has sparse indices of a kind they can't be"), 1, n, viewOf(indices.bufferView), indices.byteOffset || 0, 0);
      const to = packedOf(Type, size, n, viewOf(values.bufferView), values.byteOffset || 0, 0);
      data = data.slice();
      for (let k = 0; k < n; k++) { if (at[k] >= count) fail(`has a sparse index past its accessor (accessors[${i}])`); data.set(to.subarray(k * size, (k + 1) * size), at[k] * size); }
    }
    if (floats && Type !== Float32Array) {
      const most = a.normalized && NormalizedMost[a.componentType], out = Float32Array.from(data);
      if (most) for (let k = 0; k < out.length; k++) out[k] = Math.max(-1, out[k] / most);
      data = out;
    }
    const result = { data, size, count };
    read.set(key, result);
    return result;
  };
  const expect = (a, size, count, what) => { if (a.size !== size && !(what === "COLOR_0" && a.size === 3) || a.count !== count) fail(`has ${what} that don't go with the positions`); return a; };

  // Images and what they're sampled with: a texture each for every way that materials use one.
  const missing = [], images = new Map(), textures = [], textureOf = new Map();
  const imageOf = i => { // as it is, for use as a texture
    if (!images.has(i)) images.set(i, (async () => {
      const g = item("images", i), called = g.uri && !g.uri.startsWith("data:") ? decodeURIComponent(g.uri.split("/").pop()) : g.name || `images[${i}]`;
      let data;
      try { data = g.uri === undefined ? viewOf(g.bufferView).bytes : new Uint8Array(await resolve(g.uri)); }
      catch (e) { if (g.uri === undefined || g.uri.startsWith("data:")) throw e; missing.push(called); return null; }
      if (isKtx2(data)) return decodeKtx2(data, renderer ? renderer.compressed : [], renderer ? renderer.largestTexture : 8192, `${name}'s ${called}`);
      // As the file has it: colors as they are, whatever profile it says, and alpha apart.
      try {
        const plainly = { colorSpaceConversion: "none", premultiplyAlpha: "none" }, bitmap = await createImageBitmap(new Blob(asStored(data)), plainly), over = Math.max(bitmap.width, bitmap.height) / (renderer ? renderer.largestTexture : 8192);
        if (over <= 1) return { bitmap };
        const smaller = await createImageBitmap(bitmap, { ...plainly, resizeWidth: Math.max(1, Math.floor(bitmap.width / over)), resizeHeight: Math.max(1, Math.floor(bitmap.height / over)) });
        bitmap.close();
        return { bitmap: smaller };
      }
      catch (e) { fail(`has an image that can't be read (${called}: ${e.message})`); }
    })());
    return images.get(i);
  };
  // A texture's place in the model's list, or -1 for none.
  const useTexture = (info, srgb) => {
    if (!info) return -1;
    const t = item("textures", info.index), basis = extension(t, "KHR_texture_basisu"), webp = extension(t, "EXT_texture_webp"), source = basis ? basis.source : webp ? webp.source : t.source;
    if (source === undefined) return -1;
    const { wrapS = 10497, wrapT = 10497, magFilter = 9729, minFilter = 9987 } = t.sampler === undefined ? {} : item("samplers", t.sampler), key = [source, srgb, wrapS, wrapT, magFilter, minFilter].join();
    if (!textureOf.has(key)) { textureOf.set(key, textures.length); textures.push({ source, srgb, wrapS, wrapT, magFilter, minFilter, image: null }); }
    return textureOf.get(key);
  };
  // 15 texels: the base color; the light it gives and the alpha cutoff; metallic, roughness, the normal map's and the occlusion's strength; whether it's
  // unlit, is by specular and glossiness, and its alpha mode (0 opaque, 1 mask, 2 blend); the specular color; then for each of its textures (base color,
  // metallic and roughness or specular and glossiness, normals, occlusion, light) two rows that turn texture coordinates into its own, with the set it
  // takes at the end of the first, and whether it has one at the end of the second.
  const materialOf = m => {
    const data = new Float32Array(MaterialTexels * 4), pbr = m.pbrMetallicRoughness || {}, sg = extension(m, "KHR_materials_pbrSpecularGlossiness"), strength = extension(m, "KHR_materials_emissive_strength");
    const mode = Math.max(0, ["OPAQUE", "MASK", "BLEND"].indexOf(m.alphaMode || "OPAQUE")), light = m.emissiveFactor || [0, 0, 0], times = strength && strength.emissiveStrength !== undefined ? strength.emissiveStrength : 1;
    const or = (v, other) => v === undefined ? other : v;
    data.set((sg ? sg.diffuseFactor : pbr.baseColorFactor) || [1, 1, 1, 1], 0);
    data.set([...light.map(v => v * times), or(m.alphaCutoff, 0.5)], 4);
    data.set([or(pbr.metallicFactor, 1), sg ? or(sg.glossinessFactor, 1) : or(pbr.roughnessFactor, 1), or(m.normalTexture && m.normalTexture.scale, 1), or(m.occlusionTexture && m.occlusionTexture.strength, 1)], 8);
    data.set([extension(m, "KHR_materials_unlit") ? 1 : 0, sg ? 1 : 0, mode, 0], 12);
    data.set([...(sg && sg.specularFactor || [1, 1, 1]), 0], 16);
    const infos = [sg ? sg.diffuseTexture : pbr.baseColorTexture, sg ? sg.specularGlossinessTexture : pbr.metallicRoughnessTexture, m.normalTexture, m.occlusionTexture, m.emissiveTexture];
    const own = infos.map((info, k) => useTexture(info, k === 0 || k === 4 || k === 1 && Boolean(sg)));
    infos.forEach((info, k) => {
      const { offset = [0, 0], rotation = 0, scale = [1, 1], texCoord } = extension(info, "KHR_texture_transform") || {}, c = Math.cos(rotation), s = Math.sin(rotation);
      const set = or(texCoord, info && info.texCoord || 0);
      if (own[k] >= 0 && set > 1) fail(`has a texture with TEXCOORD_${set}: this viewer has 0 and 1`);
      data.set([c * scale[0], s * scale[1], offset[0], set, -s * scale[0], c * scale[1], offset[1], own[k] >= 0 ? 1 : 0], 20 + 8 * k);
    });
    return { data, mode, doubleSided: Boolean(m.doubleSided), textures: own };
  };

  // Nodes, parents before children, from the scene's roots.
  const nodes = list("nodes"), order = [], parents = new Int32Array(nodes.length).fill(-1), seen = new Uint8Array(nodes.length);
  const shown = json.scenes && json.scenes.length ? item("scenes", json.scene || 0).nodes || [] : nodes.map((_, i) => i).filter(i => !nodes.some(n => (n.children || []).includes(i)));
  for (const stack = [...shown].reverse(); stack.length;) {
    const i = stack.pop(), n = item("nodes", i);
    if (seen[i]) fail(`has nodes[${i}] in more than one place`);
    seen[i] = 1;
    order.push(i);
    for (const c of [...(n.children || [])].reverse()) { item("nodes", c); if (seen[c]) fail(`has nodes[${c}] in more than one place`); parents[c] = i; stack.push(c); }
  }
  const model = { nodes: nodes.map(n => ({ matrix: n.matrix || null, t: n.translation || [0, 0, 0], r: n.rotation || [0, 0, 0, 1], s: n.scale || [1, 1, 1], weights: null, weightsAt: 0 })), order, parents, skins: [], draws: [], materials: list("materials").map(materialOf), textures, clips: [], lights: [] };

  // Each mesh's primitives, once for all the nodes that have it, as corners: triangles, then lines, then points.
  let vertices = 0, morphTexels = 0;
  const primitives = new Map(), morphParts = [];
  const primitivesOf = i => {
    if (primitives.has(i)) return primitives.get(i);
    const made = (item("meshes", i).primitives || []).flatMap(p => {
      const has = p.attributes || {};
      if (has.POSITION === undefined) return [];
      const position = accessor(has.POSITION), count = position.count, part = (key, size) => has[key] === undefined ? null : expect(accessor(has[key]), size, count, key);
      if (position.size !== 3) fail("has POSITION that isn't in 3 dimensions");
      const mode = p.mode === undefined ? 4 : p.mode, given = p.indices === undefined ? null : accessor(p.indices, false).data, n = given ? given.length : count, at = given ? k => given[k] : k => k;
      if (given) for (let k = 0; k < n; k++) if (given[k] >= count) fail("has indices past its vertices");
      const corners = [];
      if (mode === 0) for (let k = 0; k < n; k++) corners.push(at(k));
      else if (mode === 1) for (let k = 0; k + 1 < n; k += 2) corners.push(at(k), at(k + 1));
      else if (mode === 2 || mode === 3) { for (let k = 0; k + 1 < n; k++) corners.push(at(k), at(k + 1)); if (mode === 2 && n > 1) corners.push(at(n - 1), at(0)); }
      else if (mode === 4) for (let k = 0; k + 2 < n; k += 3) corners.push(at(k), at(k + 1), at(k + 2));
      else if (mode === 5) for (let k = 0; k + 2 < n; k++) corners.push(at(k), at(k + 1 + k % 2), at(k + 2 - k % 2));
      else if (mode === 6) for (let k = 1; k + 1 < n; k++) corners.push(at(k), at(k + 1), at(0));
      else fail(`has a primitive of mode ${mode}`);
      if (!corners.length) return [];
      // Without normals, faces are flat, and tangents don't count.
      const normal = part("NORMAL", 3), color = part("COLOR_0", 4), joints = [], weights = [];
      for (let k = 0; has[`JOINTS_${k}`] !== undefined && has[`WEIGHTS_${k}`] !== undefined; k++) {
        joints.push(expect(accessor(has[`JOINTS_${k}`], false), 4, count, `JOINTS_${k}`));
        weights.push(part(`WEIGHTS_${k}`, 4));
      }
      const targets = (p.targets || []).map(t => ["POSITION", "NORMAL", "TANGENT"].map(key => t[key] === undefined ? null : expect(accessor(t[key]), 3, count, `${key} targets`).data));
      const made = { corners, topology: mode === 0 ? 2 : mode < 4 ? 1 : 0, position: position.data, normal, tangent: normal && part("TANGENT", 4), uvs: [part("TEXCOORD_0", 2), part("TEXCOORD_1", 2)], color, joints, weights, count, targets: targets.length,
        material: p.material === undefined ? -1 : (item("materials", p.material), p.material), first: 0, morphAt: morphTexels };
      if (targets.length) { morphParts.push({ at: morphTexels, count, targets }); morphTexels += 3 * count * targets.length; }
      vertices += count;
      return [made];
    });
    primitives.set(i, made);
    return made;
  };
  let plain = -1; // the material of what has none
  const defaultMaterial = () => plain < 0 ? plain = model.materials.push(materialOf({})) - 1 : plain;
  let weightTexels = 0;
  for (const i of order) {
    const n = nodes[i], light = extension(n, "KHR_lights_punctual");
    if (light) {
      const l = ((extension(json, "KHR_lights_punctual") || {}).lights || [])[light.light];
      if (!l) fail(`has no light ${light.light}, which it uses`);
      const { innerConeAngle = 0, outerConeAngle = Math.PI / 4 } = l.spot || {}, color = l.color || [1, 1, 1], intensity = l.intensity === undefined ? 1 : l.intensity;
      const steep = 1 / Math.max(0.001, Math.cos(innerConeAngle) - Math.cos(outerConeAngle));
      model.lights.push({ node: i, type: Math.max(0, ["directional", "point", "spot"].indexOf(l.type)), color: color.map(v => v * intensity), range: l.range || 0, cone: [steep, -Math.cos(outerConeAngle) * steep] });
    }
    if (n.mesh === undefined) continue;
    const own = primitivesOf(n.mesh), targets = Math.max(0, ...own.map(p => p.targets));
    if (targets) {
      const weights = n.weights || item("meshes", n.mesh).weights || [];
      Object.assign(model.nodes[i], { weights: Array.from({ length: targets }, (_, k) => weights[k] || 0), weightsAt: weightTexels });
      weightTexels += Math.ceil(targets / 4);
    }
    for (const p of own) {
      const skinned = n.skin !== undefined && p.joints.length > 0;
      model.draws.push({ node: i, primitive: p, skin: skinned ? n.skin : -1, material: p.material < 0 ? defaultMaterial() : p.material });
    }
  }
  if (!model.draws.length) fail("has nothing to draw in its scene");

  // Skins: a matrix for each joint, after the nodes'.
  let matrices = nodes.length;
  model.skins = list("skins").map(k => {
    const joints = k.joints || [], inverse = k.inverseBindMatrices === undefined ? null : accessor(k.inverseBindMatrices);
    joints.forEach(j => item("nodes", j));
    if (inverse && (inverse.size !== 16 || inverse.count < joints.length)) fail("has a skin with too few matrices");
    const skin = { joints, inverse: inverse && inverse.data, matrixAt: matrices * 3 };
    matrices += joints.length;
    return skin;
  });
  // The corners, by topology, so that a triangle's first is a multiple of 3.
  const all = [...primitives.values()].flat().sort((a, b) => a.topology - b.topology), corners = all.reduce((n, p) => { p.first = n; return n + p.corners.length; }, 0);
  const deforms = morphTexels > 0 || model.draws.some(d => d.skin >= 0);
  const data = new ArrayBuffer(corners * CornerBytes), f = new Float32Array(data), i16 = new Int16Array(data), u16 = new Uint16Array(data);
  const deform = new ArrayBuffer(deforms ? corners * DeformBytes : 0), d16 = new Uint16Array(deform), d32 = new Uint32Array(deform);
  const snorm = v => Math.round(Math.max(-1, Math.min(1, v)) * 32767), unorm = v => Math.round(Math.max(0, Math.min(1, v)) * 65535);
 
  for (const p of all) {
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity], four = [0, 0, 0, 0], shares = [0, 0, 0, 0];
    let most = 0;
    for (const [k, v] of p.corners.entries()) {
      const c = p.first + k, o = c * 13, h = c * 26;
      for (let a = 0; a < 3; a++) {
        const x = f[o + a] = p.position[v * 3 + a];
        if (x < low[a]) low[a] = x;
        if (x > high[a]) high[a] = x;
      }
      if (p.normal) for (let a = 0; a < 3; a++) i16[h + 6 + a] = snorm(p.normal.data[v * 3 + a]);
      if (p.tangent) for (let a = 0; a < 4; a++) i16[h + 10 + a] = snorm(p.tangent.data[v * 4 + a]);
      p.uvs.forEach((uv, s) => { if (uv) { f[o + 7 + 2 * s] = uv.data[v * 2]; f[o + 8 + 2 * s] = uv.data[v * 2 + 1]; } });
      for (let a = 0; a < 4; a++) u16[h + 22 + a] = p.color && a < p.color.size ? unorm(p.color.data[v * p.color.size + a]) : 65535;
      if (!deforms) continue;
      four.fill(0);
      shares.fill(0);
      if (p.joints.length) {
        // The four largest shares, of all its sets, made to add up to 1.
        for (let s = 0; s < p.joints.length; s++) for (let a = 0; a < 4; a++) {
          const share = p.weights[s].data[v * 4 + a], joint = p.joints[s].data[v * 4 + a];
          if (!(share > 0)) continue;
          if (joint > most) most = joint;
          let to = 0;
          for (let b = 1; b < 4; b++) if (shares[b] < shares[to]) to = b;
          if (share > shares[to]) { shares[to] = share; four[to] = joint; }
        }
      }
      const sum = shares[0] + shares[1] + shares[2] + shares[3], e = c * 10;
      if (!sum) shares[0] = 1;
      for (let a = 0; a < 4; a++) { d16[e + a] = four[a]; d16[e + 4 + a] = unorm(shares[a] / (sum || 1)); }
      d32[c * 5 + 4] = v;
    }
    p.center = low.map((v, a) => (v + high[a]) / 2);
    p.most = most;
  }
  const pose = matrices * 3; // texels
  for (const d of model.draws) {
    const p = d.primitive, node = model.nodes[d.node];
    if (d.skin >= 0 && p.most >= (model.skins[d.skin] || fail(`has no skins[${d.skin}], which it uses`)).joints.length) fail("has joints past its skin's");
    Object.assign(d, { first: p.first, count: p.corners.length, topology: p.topology, center: p.center, skinned: d.skin >= 0, matrixAt: d.skin >= 0 ? model.skins[d.skin].matrixAt : d.node * 3, morphAt: p.morphAt, vertices: p.count, targets: p.targets, weightsAt: node.weights ? pose + node.weightsAt : 0 });
  }
  const morphs = new Float32Array(morphTexels * 4);
  for (const { at, count, targets } of morphParts) targets.forEach((parts, t) => parts.forEach((part, k) => {
    if (part) for (let v = 0, o = (at + (t * count + v) * 3 + k) * 4; v < count; v++, o += 12) { morphs[o] = part[v * 3]; morphs[o + 1] = part[v * 3 + 1]; morphs[o + 2] = part[v * 3 + 2]; }
  }));
  Object.assign(model, { weightTexels, lightsAt: pose + weightTexels, environment: null, environmentAt: 0 });
  // The scene's environment map: a cube's faces by level, the rougher the smaller, as half floats.
  const around = json.scenes && json.scenes.length ? extension(item("scenes", json.scene || 0), "EXT_lights_image_based") : null;
  if (around) {
    const light = ((extension(json, "EXT_lights_image_based") || {}).lights || [])[around.light], faces = light && light.specularImages, given = light && light.irradianceCoefficients;
    if (!light) fail(`has no environment map ${around.light}, which it uses`);
    if (!Array.isArray(faces) || !faces.length || faces.some(f => !Array.isArray(f) || f.length !== 6) || !Array.isArray(given) || given.length !== 9 || given.some(c => !Array.isArray(c) || c.length !== 3)) fail("has an environment map without all of its faces or irradiance");
    const linear = Float64Array.from({ length: 256 }, (_, v) => v <= 10.31475 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4), levels = [];
    let size = 0;
    for (const [k, level] of faces.entries()) {
      const found = [];
      for (const i of level) found.push(await imageOf(i));
      if (found.includes(null)) break; // missing, and said so
      const width = f => (f.bitmap || f).width, own = width(found[0]);
      if (k === 0) size = own;
      if (own !== size / 2 ** k || found.some(f => width(f) !== own || (f.bitmap || f).height !== own)) fail("has an environment map whose faces aren't square, or each half as wide as the ones before");
      const halves = new Uint16Array(own * own * 24);
      found.forEach((f, face) => {
        if (f.levels && f.format !== "rgba") fail("has an environment map in KTX2: this viewer reads those in PNG and JPEG");
        // Colors are over alpha, for those past 1.
        const pixels = f.levels ? f.levels[0] : pixelsOf(f.bitmap), to = own * own * 4 * face;
        for (let o = 0; o < pixels.length; o += 4) {
          for (let a = 0; a < 3; a++) halves[to + o + a] = toHalf(Math.min(65504, linear[pixels[o + a]] * 255 / Math.max(1, pixels[o + 3])));
          halves[to + o + 3] = 0x3c00;
        }
      });
      levels.push(halves);
    }
    if (levels.length === faces.length) Object.assign(model, { environment: { size, levels, texels: environmentTexels(light, levels.length) }, environmentAt: model.lightsAt + 4 * model.lights.length });
  }
  Object.assign(model, { corners: data, cornerCount: corners, deform: deforms ? deform : null, morphs, pose: new Float32Array((model.lightsAt + 4 * model.lights.length + (model.environment ? EnvironmentTexels : 0)) * 4), version: 0 });
  if (model.environment) model.pose.set(model.environment.texels, model.environmentAt * 4);

  // Clips: each channel's times and values, by the node and what of it they move.
  model.clips = list("animations").map((a, i) => {
    const channels = (a.channels || []).filter(c => c.target && c.target.node !== undefined && ["translation", "rotation", "scale", "weights"].includes(c.target.path)).map(c => {
      const s = (a.samplers || [])[c.sampler] || fail(`has no sampler ${c.sampler}, which animations[${i}] uses`), times = accessor(s.input), values = accessor(s.output), kind = s.interpolation || "LINEAR", path = c.target.path;
      item("nodes", c.target.node);
      const size = path === "weights" ? (model.nodes[c.target.node].weights || []).length : path === "rotation" ? 4 : 3;
      if (!times.count || size && values.data.length < times.count * size * (kind === "CUBICSPLINE" ? 3 : 1)) fail(`has fewer values than times in animations[${i}]`);
      return { node: c.target.node, path, size, kind, times: times.data, values: values.data };
    }).filter(c => c.size);
    return { name: a.name || `Animation ${i + 1}`, channels, duration: Math.max(0, ...channels.map(c => c.times[c.times.length - 1])) };
  }).filter(c => c.channels.length);

  for (const t of textures) t.image = await imageOf(t.source);
  const triangles = model.draws.reduce((n, d) => n + (d.topology ? 0 : d.count / 3), 0), used = list("extensionsUsed"), count = (n, one) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;
  const rows = [["File", name], ["Size", mb(bytes)], ["Format", `glTF ${json.asset.version}${bin ? ", binary" : ""}`], ...(json.asset.generator ? [["Made by", json.asset.generator]] : []), ["Triangles", triangles.toLocaleString()], ["Vertices", vertices.toLocaleString()],
    ["Drawn as", count(model.draws.length, "part")], ["Materials", model.materials.length.toLocaleString()], ...(textures.length ? [["Images", `${count(images.size, "image")}${[...new Set(textures.map(t => t.image && t.image.compressed).filter(Boolean))].map(k => `, ${k}`).join("")}`]] : []),
    ...(missing.length ? [["Missing", missing.join(", ")]] : []), ...(model.skins.length ? [["Joints", model.skins.reduce((n, k) => n + k.joints.length, 0).toLocaleString()]] : []), ...(model.clips.length ? [["Animations", model.clips.length.toLocaleString()]] : []),
    ...(model.lights.length ? [["Lights", model.lights.length.toLocaleString()]] : []), ...(model.environment ? [["Environment", `${model.environment.size} × ${model.environment.size} cube`]] : []), ...(used.length ? [["Extensions", used.join(", ")]] : []), ...(json.asset.copyright ? [["Copyright", json.asset.copyright]] : [])];
  const s = { kind: "model", name, rows, model, shDegree: 0, hasColors: true, decodeMs: performance.now() - t0, missing };
  measureModel(s);
  return s;
}
