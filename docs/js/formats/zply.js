// A zipped PLY (.zply): a zip that holds a .ply of any kind this viewer draws, and a mesh's textures.
"use strict";

// Whether a zip is one, by its name or by its first file's. Any other zip is a .zsoup.
async function isZply(source) {
  if (/\.zply$/i.test(source.name)) return true;
  const start = await source.peek(30);
  if (start.length < 30) return false;
  const length = start[26] | start[27] << 8;
  return /\.ply$/i.test(new TextDecoder().decode((await source.peek(30 + length)).subarray(30)));
}

// The .ply's bytes, as an ArrayBuffer: the first's, if there are several. And what finds its textures among the zip's pictures. What else is
// in the zip is passed over.
async function unzipPly(source) {
  let ply = null, folder = "";
  const pictures = [];
  for await (const { name, chunks } of zipFiles(source)) {
    const own = !name.startsWith("__MACOSX/");
    if (own && !ply && /\.ply$/i.test(name)) { ply = await gather(chunks); folder = name.slice(0, name.lastIndexOf("/") + 1); }
    else if (own && TextureName.test(name)) pictures.push([name, new Blob([await gather(chunks)])]);
    else for await (const chunk of chunks) void chunk;
  }
  if (!ply) throw new Error(`${source.name} holds no .ply`);
  return { buffer: ply.length === ply.buffer.byteLength ? ply.buffer : ply.slice().buffer, find: texturesAmong(pictures, folder) };
}
