// Makes the files here, which the page's tests and the C++ viewer's open: node tests/gltf/make.mjs [a folder with Basis Universal's basis_encoder.js and .wasm]
// Without the encoder, the KTX2 textures stay as they are. Every material is unlit, so expected.json can say what's where: a color at a point of the
// world, in a clip at a time.
import { createRequire } from "node:module";
import { deflateSync, crc32 } from "node:zlib";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { MeshoptEncoder } from "../../cpp/external/meshoptimizer/js/meshopt_encoder.js";

const here = name => new URL(name, import.meta.url), expected = {};
const Types = { 5120: Int8Array, 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }, Sizes = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
function builder() {
  const parts = [], json = { asset: { version: "2.0", generator: "tests/gltf/make.mjs" }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [] };
  let at = 0;
  const own = {
    json, bin: () => Buffer.concat(parts),
    view(data, more = {}) {
      const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength), room = Math.ceil(bytes.length / 4) * 4;
      parts.push(bytes, Buffer.alloc(room - bytes.length));
      json.bufferViews.push({ buffer: 0, byteOffset: at, byteLength: bytes.length, ...more });
      at += room;
      return json.bufferViews.length - 1;
    },
    accessor(values, type, componentType = 5126, more = {}, viewMore = {}) {
      const data = Types[componentType].from(values.flat()), count = data.length / Sizes[type];
      json.accessors.push({ bufferView: own.view(data, viewMore), componentType, type, count, ...(type === "VEC3" && componentType === 5126 ? { min: [0, 1, 2].map(a => Math.min(...values.map(v => v[a]))), max: [0, 1, 2].map(a => Math.max(...values.map(v => v[a]))) } : {}), ...more });
      return json.accessors.length - 1;
    },
    material(baseColorFactor, more = {}, pbr = {}) { return json.materials.push({ pbrMetallicRoughness: { baseColorFactor, ...pbr }, extensions: { KHR_materials_unlit: {} }, ...more }) - 1; },
    mesh(primitive, more = {}) { return json.meshes.push({ primitives: [primitive], ...more }) - 1; },
    node(node, root = true) { const i = json.nodes.push(node) - 1; if (root) json.scenes[0].nodes.push(i); return i; },
  };
  return own;
}
function glb({ json, bin }) {
  const text = Buffer.from(JSON.stringify(json)), a = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)]), b = bin(), head = (length, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(length, 0); h.writeUInt32LE(type, 4); return h; };
  const start = Buffer.alloc(12);
  start.write("glTF"); start.writeUInt32LE(2, 4); start.writeUInt32LE(28 + a.length + b.length, 8);
  return Buffer.concat([start, head(a.length, 0x4e4f534a), a, head(b.length, 0x004e4942), b]);
}
function png(width, height, pixels) {
  const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(8 + b.length); out.writeUInt32BE(data.length, 0); b.copy(out, 4); out.writeUInt32BE(crc32(b), 4 + b.length); return out; };
  const head = Buffer.alloc(13), rows = Buffer.alloc(height * (1 + 4 * width));
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 6], 8);
  for (let y = 0; y < height; y++) Buffer.from(pixels.slice(y * width * 4, (y + 1) * width * 4)).copy(rows, y * (1 + 4 * width) + 1);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
// A square a unit wide around the origin, facing +z: its corners counterclockwise from the lower left, and its texture coordinates, down from the top.
const Square = [[-0.5, -0.5, 0], [0.5, -0.5, 0], [0.5, 0.5, 0], [-0.5, 0.5, 0]], Uvs = [[0, 1], [1, 1], [1, 0], [0, 0]], Faces = [0, 1, 2, 0, 2, 3];
const encode = v => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
const Four = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]]; // colors.png's texels: the top left, the top right, the lower two
const quarters = (x, y, [a, b, c, d] = Four) => [[x - 0.25, y + 0.25, 0, a], [x + 0.25, y + 0.25, 0, b], [x - 0.25, y - 0.25, 0, c], [x + 0.25, y - 0.25, 0, d]];

// One of everything that doesn't move, on a grid 1.5 apart, with its buffer and its image beside it.
{
  const b = builder(), points = [], { json } = b, place = (x, y, more = {}) => ({ translation: [1.5 * x, 1.5 * y, 0], ...more });
  json.extensionsUsed = ["KHR_materials_unlit", "KHR_texture_transform", "KHR_mesh_quantization"];
  json.extensionsRequired = ["KHR_mesh_quantization"];
  json.images = [{ uri: "colors%20of%20four.png" }];
  json.samplers = [{ magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071 }];
  json.textures = [{ source: 0, sampler: 0 }];
  const position = b.accessor(Square, "VEC3"), uv = b.accessor(Uvs, "VEC2"), indices = b.accessor(Faces, "SCALAR", 5123), at = (x, y, color, z = 0) => points.push([1.5 * x, 1.5 * y, z, color]);
  const textured = b.material([1, 1, 1, 1], {}, { baseColorTexture: { index: 0 } }), square = material => ({ attributes: { POSITION: position, TEXCOORD_0: uv }, indices, material });
  const picture = b.mesh(square(textured));
  b.node(place(0, 0, { mesh: picture })); points.push(...quarters(0, 0));
  // Vertex colors, linear, without alpha.
  const color = b.accessor(Square.map(() => [128, 64, 255, 0]), "VEC3", 5121, { normalized: true, count: 4 }, { byteStride: 4 });
  b.node(place(1, 0, { mesh: b.mesh({ attributes: { POSITION: position, COLOR_0: color }, indices, material: b.material([1, 1, 1, 1]) }) }));
  at(1, 0, [encode(128 / 255), encode(64 / 255), 255]);
  // Half see-through red over blue, which comes after it in the file.
  b.node(place(2, 0, { translation: [3, 0, 0.1], mesh: b.mesh(square(b.material([1, 0, 0, 0.5], { alphaMode: "BLEND" }))) }));
  b.node(place(2, 0, { mesh: b.mesh(square(b.material([0, 0, 1, 1]))) }));
  at(2, 0, [128, 0, 128], 0.1);
  // Two see-through ones, the farther last, over white.
  [[[1, 0, 0, 0.5], 0.2], [[1, 1, 1, 1], 0], [[0, 0, 1, 0.5], 0.1]].forEach(([c, z]) => b.node({ translation: [6, 0, z], mesh: b.mesh(square(b.material(c, c[3] < 1 ? { alphaMode: "BLEND" } : {}))) }));
  points.push([6, 0, 0.2, [191, 64, 128]]);
  // Mirrored, which must not turn it inside out.
  b.node(place(3, 0, { scale: [-1, 1, 1], mesh: picture })); points.push(...quarters(4.5, 0, [Four[1], Four[0], Four[3], Four[2]]));
  // Seen from behind: only what has two sides.
  const away = [0, 1, 0, 0];
  b.node(place(0, 1, { rotation: away, mesh: picture })); at(0, 1, [0, 0, 0]);
  b.node(place(1, 1, { rotation: away, mesh: b.mesh(square(b.material([0, 1, 0, 1], { doubleSided: true }))) })); at(1, 1, [0, 255, 0]);
  // Cut out, and not.
  b.node(place(2, 1, { mesh: b.mesh(square(b.material([1, 1, 1, 0.4], { alphaMode: "MASK" }))) })); at(2, 1, [0, 0, 0]);
  b.node(place(3, 1, { mesh: b.mesh(square(b.material([1, 1, 0, 0.4], { alphaMode: "MASK", alphaCutoff: 0.3 }))) })); at(3, 1, [255, 255, 0]);
  // A strip whose last corner a sparse accessor puts right.
  const strip = b.accessor([Square[0], Square[1], Square[3], [9, 9, 9]], "VEC3", 5126, { max: [0.5, 0.5, 0], min: [-0.5, -0.5, 0] });
  json.accessors[strip].sparse = { count: 1, indices: { bufferView: b.view(new Uint16Array([3])), componentType: 5123 }, values: { bufferView: b.view(new Float32Array(Square[2])) } };
  b.node(place(0, 2, { mesh: b.mesh({ attributes: { POSITION: strip }, mode: 5, material: b.material([1, 0, 1, 1]) }) })); for (const [x, y] of [[-0.4, -0.4], [0.4, 0.4]]) points.push([x, 3 + y, 0, [255, 0, 255]]);
  // A fan, all of it in the texture's upper right.
  const moved = b.material([1, 1, 1, 1], {}, { baseColorTexture: { index: 0, extensions: { KHR_texture_transform: { offset: [0.55, 0.05], scale: [0.4, 0.4] } } } });
  b.node(place(1, 2, { mesh: b.mesh({ attributes: { POSITION: position, TEXCOORD_0: uv }, mode: 6, material: moved }) })); for (const [x, y] of [[-0.4, 0.4], [0.4, -0.4], [0.4, 0.4]]) points.push([1.5 + x, 3 + y, 0, [0, 255, 0]]);
  // Whole numbers for positions, by a node's matrix.
  const bytes = b.accessor(Square.map(([x, y]) => [254 * x, 254 * y, 0, 0]), "VEC3", 5120, { normalized: true, count: 4 }, { byteStride: 4 });
  b.node({ matrix: [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, 3, 3, 0, 1], mesh: b.mesh({ attributes: { POSITION: bytes }, indices, material: b.material([0, 1, 1, 1]) }) });
  for (const [x, y] of [[-0.45, -0.45], [0.45, 0.45]]) points.push([3 + x, 3 + y, 0, [0, 255, 255]]);
  // A child of a turned parent: a quarter turn about z.
  const child = b.node({ translation: [0, -4.5, 0], mesh: picture }, false), q = Math.SQRT1_2;
  b.node({ translation: [0, 3, 0], rotation: [0, 0, q, q], children: [child] }); points.push(...quarters(4.5, 3, [Four[1], Four[3], Four[0], Four[2]]));
  // Lines and points, under it all.
  b.node({ translation: [0, -1.5, 0], mesh: b.mesh({ attributes: { POSITION: position }, mode: 2, material: b.material([1, 0.5, 0, 1]) }) });
  b.node({ translation: [1.5, -1.5, 0], mesh: b.mesh({ attributes: { POSITION: position }, mode: 0, material: b.material([1, 0.5, 0, 1]) }) });
  json.buffers = [{ byteLength: b.bin().length, uri: "still.bin" }];
  writeFileSync(here("still.gltf"), JSON.stringify(json, null, 1) + "\n");
  writeFileSync(here("still.bin"), b.bin());
  writeFileSync(here("colors of four.png"), png(2, 2, Four.flatMap(c => [...c, 255])));
  expected["still.gltf"] = [{ points }];

  // The same with its positions, texture coordinates and indices compressed by meshopt, in one file.
  await MeshoptEncoder.ready;
  const packed = [], plain = b.bin(), c = structuredClone(json);
  let from = 0, kept = 0;
  const add = data => { const start = from, room = Math.ceil(data.length / 4) * 4; packed.push(Buffer.from(data), Buffer.alloc(room - data.length)); from += room; return start; };
  c.bufferViews = json.bufferViews.map((v, k) => {
    const data = plain.subarray(v.byteOffset, v.byteOffset + v.byteLength), kind = { [position]: [12, 4, "ATTRIBUTES"], [uv]: [8, 4, "ATTRIBUTES"], [indices]: [2, 6, "TRIANGLES"] }[json.accessors.findIndex(a => a.bufferView === k)];
    if (!kind) return { ...v, byteOffset: add(data) };
    const [byteStride, count, mode] = kind, small = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(data), count, byteStride, mode), view = { buffer: 1, byteOffset: kept, byteLength: data.length, extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: add(small), byteLength: small.length, byteStride, count, mode } } };
    kept += Math.ceil(data.length / 4) * 4;
    return view;
  });
  c.extensionsUsed.push("EXT_meshopt_compression");
  c.extensionsRequired.push("EXT_meshopt_compression");
  const image = png(2, 2, Four.flatMap(c => [...c, 255]));
  c.images = [{ mimeType: "image/png", bufferView: c.bufferViews.push({ buffer: 0, byteOffset: add(image), byteLength: image.length }) - 1 }];
  c.buffers = [{ byteLength: from }, { byteLength: kept, extensions: { EXT_meshopt_compression: { fallback: true } } }];
  writeFileSync(here("meshopt.glb"), glb({ json: c, bin: () => Buffer.concat(packed) }));
  expected["meshopt.glb"] = [{ points }];
}

// What moves: by its node, by joints and by a morph target, in two clips.
{
  const b = builder(), { json } = b, solid = c => b.material([...c, 1]), position = b.accessor(Square, "VEC3"), indices = b.accessor(Faces, "SCALAR", 5121);
  json.extensionsUsed = ["KHR_materials_unlit"];
  const slider = b.node({ mesh: b.mesh({ attributes: { POSITION: position }, indices, material: solid([1, 0, 0]) }) });
  // Its lower corners go with one joint and its upper ones with the other; the skin's node itself doesn't count.
  const joints = b.accessor([[0, 0, 0, 0], [0, 0, 0, 0], [1, 0, 0, 0], [1, 0, 0, 0]], "VEC4", 5121), weights = b.accessor([[1, 0, 0, 0], [1, 0, 0, 0], [1, 0, 0, 0], [1, 0, 0, 0]], "VEC4");
  const upper = b.node({}, false), lower = b.node({ translation: [0, 3, 0], children: [upper] }), one = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  json.skins = [{ joints: [lower, upper], inverseBindMatrices: b.accessor([one, one], "MAT4") }];
  b.node({ translation: [50, 50, 50], skin: 0, mesh: b.mesh({ attributes: { POSITION: position, JOINTS_0: joints, WEIGHTS_0: weights }, indices, material: solid([0, 1, 0]) }) });
  // Its target moves it by 2, once its weight is 1.
  const target = b.accessor(Square.map(() => [2, 0, 0]), "VEC3"), morph = b.node({ translation: [0, 6, 0], mesh: b.mesh({ attributes: { POSITION: position }, targets: [{ POSITION: b.accessor(Square.map(() => [0, 9, 0]), "VEC3") }, { POSITION: target }], indices, material: solid([0, 0, 1]) }, { weights: [0, 0] }) });
  // Turned by a cubic spline: from 0 to a half turn about z, around a corner of its parent's.
  const arm = b.node({ mesh: b.mesh({ attributes: { POSITION: position }, indices, material: solid([1, 1, 0]) }), translation: [1.5, 0, 0] }, false), hub = b.node({ translation: [4, 9, 0], children: [arm] });
  const times = b.accessor([0, 2], "SCALAR"), flat = [0, 0, 0, 0], samplers = [], channels = [], move = (node, path, output, interpolation = "LINEAR", input = times) => channels.push({ sampler: samplers.push({ input, output, interpolation }) - 1, target: { node, path } });
  move(slider, "translation", b.accessor([[0, 0, 0], [4, 0, 0]], "VEC3"));
  move(upper, "translation", b.accessor([[0, 0, 0], [0, 1, 0]], "VEC3"));
  move(morph, "weights", b.accessor([0, 0, 0, 1], "SCALAR"));
  move(hub, "rotation", b.accessor([flat, [0, 0, 0, 1], flat, flat, [0, 0, 1, 0], flat], "VEC4"), "CUBICSPLINE");
  json.animations = [{ name: "Move", samplers, channels },
    { samplers: [{ input: b.accessor([0, 1, 3], "SCALAR"), output: b.accessor([[0, 0, 0], [2, 0, 0], [4, 0, 0]], "VEC3"), interpolation: "STEP" }], channels: [{ sampler: 0, target: { node: slider, path: "translation" } }] }];
  json.buffers = [{ byteLength: b.bin().length }];
  writeFileSync(here("moving.glb"), glb(b));
  const red = [255, 0, 0], green = [0, 255, 0], blue = [0, 0, 255], yellow = [255, 255, 0], none = [0, 0, 0];
  expected["moving.glb"] = [
    { clip: 0, time: 0, points: [[0, 0, 0, red], [0, 3.4, 0, green], [0, 3.6, 0, none], [0, 6, 0, blue], [5.5, 9, 0, yellow]] },
    { clip: 0, time: 1, points: [[2, 0, 0, red], [0, 0, 0, none], [0, 3.9, 0, green], [0, 4.1, 0, none], [1, 6, 0, blue], [0, 6, 0, none], [4, 10.5, 0, yellow], [5.5, 9, 0, none]] },
    { clip: 1, time: 0.9, points: [[0, 0, 0, red], [0, 6, 0, blue]] },
    { clip: 1, time: 1.5, points: [[2, 0, 0, red], [0, 0, 0, none]] },
  ];
}

// KTX2 textures: ETC1S and UASTC (with zstd), each of four flat quarters.
const encoder = process.argv[2];
if (encoder) {
  const basis = await createRequire(import.meta.url)(`${encoder}/basis_encoder.js`)({ wasmBinary: readFileSync(`${encoder}/basis_encoder.wasm`) });
  basis.initializeBasis();
  const side = 16, pixels = Uint8Array.from({ length: side * side * 4 }, (_, i) => { const p = i >> 2, x = p % side, y = Math.floor(p / side); return i % 4 === 3 ? 255 : [[200, 40, 40], [40, 180, 60], [50, 70, 200], [220, 220, 220]][(y < side / 2 ? 0 : 2) + (x < side / 2 ? 0 : 1)][i % 4]; });
  for (const uastc of [false, true]) {
    const e = new basis.BasisEncoder(), out = new Uint8Array(1 << 20);
    e.setCreateKTX2File(true);
    e.setKTX2UASTCSupercompression(uastc);
    e.setKTX2SRGBTransferFunc(true);
    e.setSliceSourceImage(0, pixels, side, side, false);
    e.setUASTC(uastc);
    e.setPerceptual(true);
    e.setMipSRGB(true);
    e.setMipGen(true);
    e.setQualityLevel(255);
    writeFileSync(here(uastc ? "uastc.ktx2" : "etc1s.ktx2"), out.subarray(0, e.encode(out)));
    e.delete();
  }
}
if (existsSync(here("uastc.ktx2"))) {
  const b = builder(), { json } = b, files = ["etc1s.ktx2", "uastc.ktx2"].map(f => new Uint8Array(readFileSync(here(f)))), points = [];
  json.extensionsUsed = ["KHR_materials_unlit", "KHR_texture_basisu"];
  json.extensionsRequired = ["KHR_texture_basisu"];
  json.images = files.map(f => ({ mimeType: "image/ktx2", bufferView: b.view(f) }));
  json.textures = files.map((_, k) => ({ extensions: { KHR_texture_basisu: { source: k } } }));
  const position = b.accessor(Square, "VEC3"), uv = b.accessor(Uvs, "VEC2"), indices = b.accessor(Faces, "SCALAR", 5123);
  files.forEach((_, k) => {
    b.node({ translation: [1.5 * k, 0, 0], mesh: b.mesh({ attributes: { POSITION: position, TEXCOORD_0: uv }, indices, material: b.material([1, 1, 1, 1], {}, { baseColorTexture: { index: k } }) }) });
    points.push(...quarters(1.5 * k, 0, [[200, 40, 40], [40, 180, 60], [50, 70, 200], [220, 220, 220]]));
  });
  json.buffers = [{ byteLength: b.bin().length }];
  writeFileSync(here("ktx2.glb"), glb(b));
  expected["ktx2.glb"] = [{ off: 12, points }]; // it's lossy
}

// What materials have, one of each kind to a square, in each shading that shows it.
{
  const b = builder(), { json } = b, linear = v => v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
  const position = b.accessor(Square, "VEC3"), normal = b.accessor(Square.map(() => [0, 0, 1]), "VEC3"), uv = b.accessor(Uvs, "VEC2"), indices = b.accessor(Faces, "SCALAR", 5123);
  const base = [100, 150, 200, 128], surface = [64, 128, 192, 255];
  json.images = [base, surface].map(c => ({ mimeType: "image/png", bufferView: b.view(png(2, 2, [c, c, c, c].flat())) }));
  json.textures = [{ source: 0 }, { source: 1 }];
  json.extensionsUsed = ["KHR_materials_pbrSpecularGlossiness", "KHR_materials_unlit", "KHR_materials_emissive_strength"];
  json.materials = [
    { pbrMetallicRoughness: { baseColorFactor: [0.5, 0.25, 1, 0.3], metallicFactor: 0.25, roughnessFactor: 0.6 }, emissiveFactor: [0.2, 0.4, 0] },
    { pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 1 }, metallicFactor: 0.5, roughnessFactor: 0.75 }, alphaMode: "BLEND", occlusionTexture: { index: 1, strength: 0.5 },
      normalTexture: { index: 1 }, emissiveTexture: { index: 0 }, emissiveFactor: [1, 0.5, 1], extensions: { KHR_materials_emissive_strength: { emissiveStrength: 4 } } },
    { extensions: { KHR_materials_pbrSpecularGlossiness: { diffuseFactor: [0.2, 0.4, 0.6, 1], specularFactor: [0.5, 0.25, 0.75], glossinessFactor: 0.7 } } },
    { pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.2] }, alphaMode: "MASK" },
    { pbrMetallicRoughness: { baseColorFactor: [1, 0.5, 0.25, 1] }, emissiveFactor: [1, 1, 1], extensions: { KHR_materials_unlit: {} } },
    { pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.02] }, alphaMode: "BLEND" },
  ];
  json.materials.forEach((_, k) => b.node({ translation: [1.5 * (k % 3), -1.5 * Math.floor(k / 3), 0], mesh: b.mesh({ attributes: { POSITION: position, NORMAL: normal, ...(k === 1 ? { TEXCOORD_0: uv } : {}) }, indices, material: k }) }));
  json.buffers = [{ byteLength: b.bin().length }];
  writeFileSync(here("materials.glb"), glb(b));
  const color = c => c.map(encode), gray = v => Array(3).fill(Math.round(255 * v)), none = [0, 0, 0], own = base.slice(0, 3).map(linear), metal = 0.5 * 192 / 255;
  const zero = (c, m) => color(c.map(v => 0.04 * (1 - m) + v * m)), given = own.map((v, a) => 4 * v * [1, 0.5, 1][a]);
  // A square's colors each, in the materials' order. The fourth and the last are too clear to be there, but for Opacity.
  const modes = {
    10: [color([0.5, 0.25, 1]), base.slice(0, 3), color([0.2, 0.4, 0.6]), none, color([1, 0.5, 0.25]), none],
    11: [gray(0.25), gray(metal), none, none, none, none],
    12: [gray(0.6), gray(0.75 * 128 / 255), gray(0.3), none, gray(1), none],
    13: [zero([0.5, 0.25, 1], 0.25), zero(own, metal), color([0.5, 0.25, 0.75]), none, none, none],
    14: [gray(1), gray(1 + 0.5 * (64 / 255 - 1)), gray(1), none, gray(1), none],
    15: [color([0.2, 0.4, 0]), color(given.map(v => v / Math.max(1, ...given))), none, none, none, none],
    16: [gray(1), gray(128 / 255), gray(1), gray(0.2), gray(1), gray(0.02)],
    17: [[128, 128, 255], surface.slice(0, 3), [128, 128, 255], none, [128, 128, 255], none],
  };
  expected["materials.glb"] = Object.entries(modes).map(([mode, colors]) => ({ mode: Number(mode), points: colors.map((c, k) => [1.5 * (k % 3) + 0.2, -1.5 * Math.floor(k / 3) - 0.1, 0, c]) }));
  expected["materials.glb"].push({ mode: 18, points: [[1.25, 0.25, 0, [64, 64, 0]], [1.75, 0.25, 0, [191, 64, 0]], [1.75, -0.25, 0, [191, 191, 0]]] });
}

// An environment map a quarter turn around y, with colors past 1, that lights smoother metal, rough metal and a matte square: what the shaders' formulas give.
{
  const b = builder(), { json } = b, position = b.accessor(Square, "VEC3"), normal = b.accessor(Square.map(() => [0, 0, 1]), "VEC3"), indices = b.accessor(Faces, "SCALAR", 5123);
  const linear = v => v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
  // Each face's color by level, its alpha last: +x, -x, +y, -y, +z, -z.
  const levels = [[[200, 120, 60, 128], [40, 160, 220, 255], [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]], [[60, 200, 120, 200], [10, 10, 10, 255], [0, 0, 0, 255], [0, 0, 0, 255], [0, 0, 0, 255], [0, 0, 0, 255]]];
  json.images = levels.flatMap((faces, k) => faces.map(c => ({ mimeType: "image/png", bufferView: b.view(png(4 >> k, 4 >> k, Array.from({ length: (4 >> k) ** 2 }, () => c).flat())) })));
  const coefficients = Array.from({ length: 9 }, () => [0, 0, 0]);
  coefficients[0] = [3, 4, 5]; coefficients[2] = [0, 9, 0]; coefficients[3] = [-2, 1, 0]; // everywhere, toward the cube's z, and away from its x
  const intensity = 0.8, light = { intensity, rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], irradianceCoefficients: coefficients, specularImages: [[0, 1, 2, 3, 4, 5], [6, 7, 8, 9, 10, 11]], specularImageSize: 4 };
  json.extensionsUsed = ["EXT_lights_image_based", "KHR_materials_pbrSpecularGlossiness"];
  json.extensions = { EXT_lights_image_based: { lights: [light] } };
  json.scenes[0].extensions = { EXT_lights_image_based: { light: 0 } };
  const material = m => json.materials.push(m) - 1, square = m => b.mesh({ attributes: { POSITION: position, NORMAL: normal }, indices, material: m });
  const metal = roughnessFactor => material({ pbrMetallicRoughness: { metallicFactor: 1, roughnessFactor } });
  [metal(0.5), metal(1), material({ extensions: { KHR_materials_pbrSpecularGlossiness: { diffuseFactor: [0.5, 0.5, 0.5, 1], specularFactor: [0, 0, 0], glossinessFactor: 0 } } })].forEach((m, k) => b.node({ translation: [1.5 * (k - 1), 0, 0], mesh: square(m) }));
  json.buffers = [{ byteLength: b.bin().length }];
  writeFileSync(here("environment.glb"), glb(b));
  const tone = given => {
    const x = Math.min(...given), c = given.map(v => v - (x < 0.08 ? x - 6.25 * x * x : 0.04)), peak = Math.max(...c);
    if (peak < 0.76) return c;
    const top = 1 - 0.0576 / (peak + 0.24 - 0.76), share = 1 / (0.15 * (peak - top) + 1);
    return c.map(v => top + (v * top / peak - top) * share);
  };
  const show = c => tone(c).map(v => encode(Math.min(1, Math.max(0, v)))), face = (k, f) => levels[k][f].slice(0, 3).map(v => intensity * linear(v) * 255 / levels[k][f][3]);
  // The world's +z is the cube's +x here, and its -z the cube's -x.
  const matte = [0, 1, 2].map(a => intensity * (0.282095 * coefficients[0][a] - 0.488603 * coefficients[3][a]) / Math.PI);
  const lit = (zero, diffuse, rough, facing) => {
    const q = [1 - rough, 0.0425 - 0.0275 * rough, 1.04 - 0.572 * rough, 0.022 * rough - 0.04], g = Math.min(q[0] ** 2, 2 ** (-9.28 * facing)) * q[0] + q[1], ab = [q[2] - 1.04 * g, q[3] + 1.04 * g];
    const single = zero * ab[0] + ab[1], mean = zero + (1 - zero) / 21, rest = 1 - ab[0] - ab[1], more = single * mean * rest / (1 - mean * rest);
    return show([0, 1, 2].map(a => single * (face(0, 0)[a] * (1 - rough) + face(1, 0)[a] * rough) + (more + diffuse * Math.max(1 - single - more, 0)) * matte[a]));
  };
  expected["environment.glb"] = [{ points: [[-1.5, 0, 0, lit(1, 0, 0.5, 0.93)], [0, 0, 0, lit(1, 0, 1, 0.99)], [1.5, 0, 0, lit(0, 0.5, 1, 0.93)], [0, 0, -1e6, show(face(0, 1))]] }];
}
writeFileSync(here("expected.json"), `{\n${Object.entries(expected).map(([k, v]) => `${JSON.stringify(k)}: [\n${v.map(e => `  ${JSON.stringify(e)}`).join(",\n")}\n]`).join(",\n")}\n}\n`);
