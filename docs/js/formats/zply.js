// A zipped PLY (.zply): a zip that holds a .ply of any kind this viewer draws.
"use strict";

// Whether a zip is one, by its name or by its first file's. Any other zip is a .zsoup.
async function isZply(source) {
  if (/\.zply$/i.test(source.name)) return true;
  const start = await source.peek(30);
  if (start.length < 30) return false;
  const length = start[26] | start[27] << 8;
  return /\.ply$/i.test(new TextDecoder().decode((await source.peek(30 + length)).subarray(30)));
}

// The .ply's bytes, as an ArrayBuffer: the first's, if there are several. What else is in the zip is passed over.
async function unzipPly(source) {
  let ply = null;
  for await (const { name, chunks } of zipFiles(source)) {
    if (ply || !/\.ply$/i.test(name) || name.startsWith("__MACOSX/")) for await (const chunk of chunks) void chunk;
    else ply = await gather(chunks);
  }
  if (!ply) throw new Error(`${source.name} holds no .ply`);
  return ply.length === ply.buffer.byteLength ? ply.buffer : ply.slice().buffer;
}
