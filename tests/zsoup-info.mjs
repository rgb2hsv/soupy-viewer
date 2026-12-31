// For the tests: a .zsoup whose info says something else.
import { readFileSync } from "node:fs";
import { crc32, inflateRawSync } from "node:zlib";

// blended.zsoup, of version 4, in base64, with more in its info. Or another one, as a file of another version;
// from version 9 on, with a fade for each quad, in 16ths of a halving from `top` halvings above its own.
export function zsoupWith(info, file = "blended.zsoup", version = 0, fades = null, top = 0) {
  const zip = readFileSync(new URL(file, import.meta.url)), files = [];
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  for (let at = zip.readUInt32LE(end + 16), n = zip.readUInt16LE(end + 10); n > 0; n--) {
    const [size, name, extra, comment] = [zip.readUInt32LE(at + 20), ...[28, 30, 32].map(o => zip.readUInt16LE(at + o))], local = zip.readUInt32LE(at + 42);
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28), data = zip.subarray(from, from + size);
    files.push({ name: zip.toString("utf8", at + 46, at + 46 + name), data: zip.readUInt16LE(at + 10) ? inflateRawSync(data) : data });
    at += 46 + name + extra + comment;
  }
  const gltf = files.find(f => f.name.endsWith(".gltf")), json = JSON.parse(gltf.data);
  Object.assign(json.extensions.GSOUP_springl_atlas.info, info);
  if (version) json.extensions.GSOUP_springl_atlas.version = version;
  if (fades) {
    const x = json.extensions.GSOUP_springl_atlas, view = json.bufferViews[x.bufferViews.springls], buffer = json.buffers[view.buffer], bin = files.find(f => f.name === buffer.uri);
    const start = view.byteOffset || 0, end = start + view.byteLength, own = Buffer.from(Array.from({ length: x.polygons }, (_, i) => fades[i % fades.length]));
    const each = view.byteLength / x.polygons, chunks = [bin.data.subarray(0, start)]; // last in each chunk
    for (let p = 0; p < x.polygons; p += x.chunkSpringls) {
      const to = Math.min(p + x.chunkSpringls, x.polygons);
      chunks.push(bin.data.subarray(start + p * each, start + to * each), own.subarray(p, to));
    }
    bin.data = Buffer.concat([...chunks, bin.data.subarray(end)]);
    for (const v of json.bufferViews) if (v.buffer === view.buffer && (v.byteOffset || 0) >= end) v.byteOffset += own.length;
    view.byteLength += own.length;
    buffer.byteLength += own.length;
    x.fadeTop = x.logSigma + top * Math.LN2;
    delete x.logSigma;
  }
  gltf.data = Buffer.from(JSON.stringify(json));
  const parts = [], central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const both = Buffer.alloc(26); // what the two headers share
    both.writeUInt16LE(20, 0);
    both.writeUInt32LE(crc32(data), 10);
    both.writeUInt32LE(data.length, 14);
    both.writeUInt32LE(data.length, 18);
    both.writeUInt16LE(name.length, 22);
    const last = Buffer.alloc(14);
    last.writeUInt32LE(offset, 10);
    parts.push(Buffer.from([0x50, 0x4b, 3, 4]), both, Buffer.from(name), data);
    central.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), both, last, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central), tail = Buffer.alloc(22);
  tail.writeUInt32LE(0x06054b50, 0);
  tail.writeUInt16LE(files.length, 8);
  tail.writeUInt16LE(files.length, 10);
  tail.writeUInt32LE(directory.length, 12);
  tail.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, tail]).toString("base64");
}
