// The pictures on a mesh: which ones its PLY names ("comment TextureFile"), and finding them.
"use strict";

const TextureName = /\.(png|jpe?g|webp|avif|gif|bmp)$/i;

// Looks for a texture among files that came with the mesh, [path, blob]s: by its path from the mesh's folder, or else by its name alone, as
// exporters may write where it was on their disk. For a mesh that names none, it's the only one there is.
function texturesAmong(files, folder = "") {
  const plain = path => path.replace(/\\/g, "/").replace(/^(\.\/)+/, "").toLowerCase(), end = path => plain(path).split("/").pop();
  return async name => {
    const found = name ? files.find(([path]) => plain(path) === plain(folder + name)) || files.find(([path]) => end(path) === end(name)) : files.length === 1 && files[0];
    return found ? { name: found[0].split(/[\\/]/).pop(), blob: found[1] } : null;
  };
}
// The same beside a URL. A path that leads out of its folder is only its name.
const texturesBeside = url => async name => {
  if (!name) return null;
  const parts = name.replace(/\\/g, "/").split("/").filter(p => p && p !== "."), inside = !/^([\\/]|\w:)/.test(name) && !parts.includes("..");
  const r = await fetch(url((inside ? parts : parts.slice(-1)).map(encodeURIComponent).join("/")));
  return r.ok ? { name: parts[parts.length - 1], blob: await r.blob() } : null;
};

// Decodes those of a mesh's textures, { name }s, that it doesn't have yet and that `find` finds. One that can't be read says so in `problem`.
async function findTextures(textures, find) {
  await Promise.all(textures.filter(t => !t.bitmap).map(async t => {
    try {
      const found = find && await find(t.name);
      if (!found) return;
      const as = { premultiplyAlpha: "none", colorSpaceConversion: "none" };
      let bitmap = await createImageBitmap(found.blob, as);
      const size = [bitmap.width, bitmap.height], over = Math.max(...size) / renderer.maxTexture;
      if (over > 1) { // more than the graphics card takes
        const [resizeWidth, resizeHeight] = size.map(n => Math.max(1, Math.floor(n / over)));
        bitmap.close();
        bitmap = await createImageBitmap(found.blob, { ...as, resizeWidth, resizeHeight, resizeQuality: "high" });
      }
      Object.assign(t, { name: found.name, bitmap, size, problem: null });
    } catch (e) { t.problem = "can't be read"; console.warn(`${t.name}:`, e); }
  }));
}

// What the panel says about a mesh's textures, and what's missing, if anything is. A mesh without them has no `textures`.
function describeTextures(s) {
  const named = s.textures.filter(t => t.name), missing = named.filter(t => !t.bitmap), lost = t => t.problem || "not found";
  s.textured = s.textures.some(t => t.bitmap);
  const text = !named.length ? "none named, but it has coordinates" : named.length > 4 ? `${named.length}${missing.length ? `, ${missing.length} of them missing` : ""}`
    : named.map(t => `${t.name}${t.bitmap ? `, ${t.size.join(" × ")}` : ` (${lost(t)})`}`).join("; ");
  const row = s.rows.find(([k]) => k === "Texture") || (s.rows.push(["Texture", text]), s.rows[s.rows.length - 1]);
  row[1] = text;
  s.warning = missing.length ? `${s.name}'s texture, ${missing[0].name}, ${missing[0].problem || "wasn't found: open it too, or put both in a .zply"}` : "";
}
