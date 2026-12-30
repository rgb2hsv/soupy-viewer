// Makes zips, for the checks.
import { crc32, deflateRawSync } from "node:zlib";

// A zip of [name, bytes, packed or not]s, with their sizes in their headers, or, as when a zip is written to a pipe, after them.
export function zip(files, { after = false } = {}) {
  const parts = [], directory = [];
  let at = 0;
  for (const [name, bytes, deflate = true] of files) {
    const data = deflate ? deflateRawSync(bytes) : bytes, sizes = [crc32(bytes), data.length, bytes.length], path = Buffer.from(name);
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0); head.writeUInt16LE(after ? 8 : 0, 2); head.writeUInt16LE(deflate ? 8 : 0, 4);
    if (!after) sizes.forEach((v, i) => head.writeUInt32LE(v, 10 + 4 * i));
    head.writeUInt16LE(path.length, 22);
    const tail = Buffer.alloc(after ? 16 : 0);
    if (after) { tail.writeUInt32LE(0x08074b50, 0); sizes.forEach((v, i) => tail.writeUInt32LE(v, 4 + 4 * i)); }
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); head.copy(entry, 6); sizes.forEach((v, i) => entry.writeUInt32LE(v, 16 + 4 * i));
    entry.writeUInt32LE(at, 42);
    directory.push(entry, path);
    const local = [Buffer.from("PK\x03\x04"), head, path, data, tail];
    parts.push(...local);
    at += local.reduce((n, b) => n + b.length, 0);
  }
  const all = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(all.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, all, end]);
}
