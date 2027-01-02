// Opening files: from the menu, a disk or a URL, with how far they are.
"use strict";

// Everything but a zip (a .zsoup, .2dgs, .gstex, .texgs, .bbsplat or .zply), by its first bytes, once it's all here: a .ply, an .spz, a .mlod, a glTF or cameras. An .spz calls show(scene, what's
// next, fraction) with what it has so far, before it's done. `beside(uri)` gives a file that goes with it, and `find` finds a mesh's textures.
async function load(buffer, name, show, find, beside) {
  const head = new TextDecoder("latin1").decode(new Uint8Array(buffer, 0, Math.min(5, buffer.byteLength)));
  if (head.startsWith("ply")) return loadPly(buffer, name, find);
  const [b0, b1] = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  if ((b0 === 0x1f && b1 === 0x8b) || head.startsWith("NGSP")) return loadSpz(buffer, name, show); // gzip, or unzipped already (or version 4)
  if (head.slice(1) === "MLOD" || head.slice(1) === "DOLM") return loadMlod(buffer, name); // after a byte for the byte order
  const gltf = gltfOf(buffer, name);
  if (gltf) return loadGltf(gltf, name, buffer.byteLength, uri => besideOf(uri, name, beside));
  if (/^\s*[[{]/.test(head.replace("\u00ef\u00bb\u00bf", ""))) return loadCameras(buffer, name); // after a byte order mark, if any
  if (head.replace("\u00ef\u00bb\u00bf", "").startsWith("%YAM") || /\.ya?ml$/i.test(name)) return loadCalibration(buffer, name);
  throw new Error(`${name} isn't a .zsoup, .2dgs, .gstex, .texgs, .bbsplat or .zply (a zip), a .ply, an .spz, a .mlod, a .glb or .gltf, a cameras.json or an OpenCV calibration .yml`);
}

// The bytes that a glTF's URI stands for: those in it, or a file's beside it.
async function besideOf(uri, name, beside) {
  const own = /^data:[^,]*?(;base64)?,/i.exec(uri);
  if (own) {
    const text = decodeURIComponent(uri.slice(own[0].length));
    return own[1] ? Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer : Uint8Array.from(text, c => c.charCodeAt(0)).buffer;
  }
  const bytes = beside && await beside(uri);
  if (!bytes) throw new Error(`${name} needs ${decodeURIComponent(uri)}: open them together, or drop their folder`);
  return bytes;
}

// name, then the stage; fraction 0..1, or null for a stage that can't say how far it is (the bar slides).
function showProgress(name, text, fraction) {
  const p = $("progress"), fill = $("progressFill");
  p.hidden = false;
  $("drop").style.display = "none";
  $("progressName").textContent = name;
  $("progressName").title = name;
  $("progressText").textContent = text;
  fill.classList.toggle("sliding", fraction == null);
  if (fraction == null) { p.removeAttribute("aria-valuenow"); fill.style.width = ""; }
  else {
    const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
    p.setAttribute("aria-valuenow", percent);
    fill.style.width = `${percent}%`;
  }
  p.setAttribute("aria-valuetext", `${name}: ${text}`);
}
function hideProgress() {
  $("progress").hidden = true;
  if (!scene && !capture) $("drop").style.display = "";
}
// Lets the page draw (the progress) before a long step that holds it.
const painted = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

// A source's bytes so far, of all of them if that's known.
function showComing(source) {
  if (source.ended) { showProgress(source.name, "Finishing", 1); return; }
  const now = performance.now();
  if (source.got > 0 && now - (source.shown || 0) < 50) return;
  source.shown = now;
  showProgress(source.name, `${source.verb} ${source.soFar()}`, source.total > 0 ? source.got / source.total : null);
}

// Several files at once: a scene, its capture's cameras, and a mesh's textures; or a glTF and the files that go with it. Textures alone go on the open mesh, if it hasn't all of its own.
async function openFiles(files) {
  const model = files.find(f => ModelName.test(f.name));
  if (model) { await openFile(model, { beside: besideIn(files, model) }); return; }
  const cameras = files.filter(f => CamerasName.test(f.name)), pictures = files.filter(f => TextureName.test(f.name)), scenes = files.filter(f => !cameras.includes(f) && !pictures.includes(f));
  const find = texturesAmong(pictures.map(f => [f.name, f]));
  if (scenes.length) await openFile(scenes[0], { find });
  else if (pictures.length) await addTextures(pictures[0].name, find);
  if (cameras.length && !(scenes.length && $("error").textContent && !(scene && scene.warning))) await openFile(cameras[0]);
}
async function addTextures(name, find) {
  const s = scene, missing = s && s.textures ? s.textures.filter(t => !t.bitmap).length : 0;
  if (missing) await findTextures(s.textures, find);
  if (scene !== s) return;
  if (!missing || s.textures.filter(t => !t.bitmap).length === missing) { $("error").textContent = missing && s.warning || `${name} is a picture: open it with the mesh that it's on`; return; }
  const first = !s.textured;
  describeTextures(s);
  uploadScene(s);
  $("error").textContent = s.warning;
  showRows(s);
  showModes(s);
  if (first) setMode(0);
}
// To the graphics card. A mesh's textures are let go of once all of them are there, and a glTF's at once.
function uploadScene(s) {
  renderer.upload(s);
  if (s.model) for (const t of s.model.textures) if (t.image) { if (t.image.bitmap) t.image.bitmap.close(); t.image = null; }
  if (s.textures && s.textures.every(t => t.bitmap)) s.textures.forEach(t => t.bitmap.close());
}

const openFile = (f, given = {}) => open(() => new ByteSource(f.stream(), { name: f.name, total: f.size }), f.name, given);
// Where a file was in the folder it was dropped or picked with.
const pathOf = f => f.path_ || f.webkitRelativePath || f.name;
// Finds what a glTF names among the files it came with: by where that is from the glTF, or, as a page isn't always told, by name.
const besideIn = (files, model) => async uri => {
  const path = [];
  for (const part of [...pathOf(model).split("/").slice(0, -1), ...decodeURIComponent(uri).split("/")]) { if (part === "..") path.pop(); else if (part && part !== ".") path.push(part); }
  const found = files.find(f => pathOf(f) === path.join("/")) || files.find(f => f.name === path[path.length - 1]);
  return found ? found.arrayBuffer() : null;
};
// The files of a drop, with those in the folders that were dropped.
async function droppedFiles(data, onDisk = location.protocol === "file:") {
  // All now: later they're gone. For a page from a disk, Chrome reads folders only by their handles; it refuses those of more places, so
  // other pages go by the entries.
  const items = [...data.items], files = [...data.files], entries = items.map(i => i.webkitGetAsEntry && i.webkitGetAsEntry());
  if (!entries.some(e => e && e.isDirectory)) return files;
  const all = [], from = f => new Promise((resolve, reject) => f(resolve, reject));
  if (onDisk && items[0].getAsFileSystemHandle) {
    const walk = async (handle, path) => {
      if (all.length >= 4096) return; // not all of a disk
      if (handle.kind === "file") all.push(Object.assign(await handle.getFile(), { path_: path + handle.name }));
      else for await (const h of handle.values()) await walk(h, `${path}${handle.name}/`);
    };
    for (const h of await Promise.all(items.map(i => i.getAsFileSystemHandle()))) if (h) await walk(h, "");
    return all;
  }
  const walk = async (entry, path) => {
    if (all.length >= 4096) return; // not all of a disk
    if (entry.isFile) { all.push(Object.assign(await from((y, n) => entry.file(y, n)), { path_: path + entry.name })); return; }
    const reader = entry.createReader();
    for (let some; (some = await from((y, n) => reader.readEntries(y, n))).length;) for (const e of some) await walk(e, `${path}${entry.name}/`);
  };
  for (const e of entries) if (e) await walk(e, "");
  return all;
}

// `own`: the scene's metadata, if it's what named the file. Metadata opens the scene it names, or the one it has as `encoding`,
// unless `alone`.
async function openUrl(url, own = null, alone = false, encoding = null) {
  const at = new URL(url, location.href).href, name = decodeURIComponent(at.split("/").pop().split(/[?#]/)[0]);
  const example = at === exampleUrl(name);
  await open(async () => {
    const r = await fetch(example ? exampleSource(name) : url);
    if (!r.ok) throw new Error(`${url}: ${r.status} ${r.statusText}`);
    return new ByteSource(r.body, { name, total: Number(r.headers.get("Content-Length")) || 0, verb: "Downloading" });
  }, name, { find: texturesBeside(path => example ? exampleSource(decodeURIComponent(path)) : new URL(path, at).href), url: at, example, alone, encoding, beside: async uri => {
    const r = await fetch(new URL(uri, at));
    if (!r.ok) throw new Error(`${uri}, which ${name} needs: ${r.status} ${r.statusText}`);
    return r.arrayBuffer();
  }, metadata: own || (example && !CamerasName.test(name) ? exampleMetadata(name) : null) }); // at the same time
}

const exampleUrl = file => new URL(`examples/${encodeURIComponent(file)}`, location.href).href;
// Where an example is downloaded from. Their scenes are in Git LFS, which GitHub Pages doesn't read: it has only a pointer to each. So there
// they come from GitHub's host for LFS files, of the main branch that Pages is built from. Their JSON is in Git itself.
function exampleSource(file, page = location) {
  const owner = /^([\w-]+)\.github\.io$/i.exec(page.hostname), repository = page.pathname.split("/")[1];
  if (!owner || !repository || CamerasName.test(file)) return exampleUrl(file);
  return `https://media.githubusercontent.com/media/${owner[1]}/${repository}/main/docs/examples/${encodeURIComponent(file)}`;
}
// An example's scene in one of its encodings, in place of one that's still coming, if any: its metadata says which file that is.
function openExample(metadata, encoding) {
  showExample({ metadata, encoding });
  return openUrl(`examples/${encodeURIComponent(metadata)}`, null, false, encoding);
}
// What a phone starts with, which has no file to drop: the example whose row in the list has a `phone`, in that encoding. Not if
// anything else was opened before the list was in.
async function openPhoneExample() {
  if (!PhoneLayout.matches || !matchMedia("(pointer: coarse)").matches) return; // a narrow window isn't one
  const e = (await examples).find(e => e.encodings.includes(e.phone));
  if (e && !opening) await openExample(e.metadata, e.phone);
}
// The metadata of an example that's opened by its own URL, if there is any: garden-metadata.json for garden-soup.zsoup and every
// other garden-*, or garden.*. An example opens without it if it can't be read.
async function exampleMetadata(name) {
  const own = (await examples).map(e => e.metadata).filter(m => {
    const start = m.replace(/-metadata\.json$/, "");
    return name.startsWith(start) && /^[-.]/.test(name.slice(start.length));
  }).sort((a, b) => b.length - a.length)[0]; // the nearest
  if (!own) return null;
  try {
    const r = await fetch(`examples/${encodeURIComponent(own)}`);
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return loadCameras(await r.arrayBuffer(), own);
  } catch (e) { console.warn(`No ${own}:`, e); return null; }
}

// The examples beside the page, as examples/index.json lists them (a page can't list a folder itself): each a name, its metadata's
// file and the encodings that has. Without the list, as when the page is opened from disk or served alone, there's no box of them.
let examples = Promise.resolve([]);
async function listExamples() {
  if (location.protocol === "file:") return [];
  try {
    const r = await fetch("examples/index.json");
    if (!r.ok) return [];
    const list = await r.json();
    if (!Array.isArray(list) || !list.length) return [];
    if (!list.every(e => e && typeof e.name === "string" && typeof e.metadata === "string" && Array.isArray(e.encodings))) throw new Error("each needs a name, metadata and encodings");
    const make = (tag, given, ...inside) => { const e = Object.assign(document.createElement(tag), given); e.append(...inside); return e; };
    $("exampleList").replaceChildren(...list.map(({ name, metadata, encodings }) => make("div", { className: "example" }, make("span", { textContent: name, title: name }),
      make("div", { role: "group", ariaLabel: name }, ...encodings.map(encoding => {
        const b = make("button", { type: "button", textContent: encoding, title: `Open ${name} as ${encoding}. Click again to close it` });
        b.setAttribute("aria-label", `${name}, ${encoding}`);
        Object.assign(b.dataset, { metadata, encoding });
        return b;
      })))));
    $("examples").hidden = false;
    showExample();
    return list;
  } catch (e) { console.warn("No examples:", e); return []; }
}

// The pressed button is the open scene's, if it's an example (or that of `coming`, which is about to open).
function showExample(coming = null) {
  const own = scene && scene.example && scene.metadata;
  if (!coming && own) coming = { metadata: own.name, encoding: Object.keys(own.encodings || {}).find(k => exampleUrl(own.encodings[k]) === scene.url) };
  for (const b of $("exampleList").querySelectorAll("button")) {
    const on = Boolean(coming) && b.dataset.metadata === coming.metadata && b.dataset.encoding === coming.encoding;
    b.setAttribute("aria-pressed", on);
    if (on || b === b.parentNode.firstChild) b.closest(".example").classList.toggle("open", on);
  }
}

// The open in progress: opening another file, or closing this one, makes it stop, and its download with it. Cameras go with a scene, so they
// don't stop one that's still coming, unless they're to open another.
let opening = 0;
const Superseded = new Error("another file was opened");
const CamerasName = /\.(json|ya?ml)$/i, ModelName = /\.(gltf|glb)$/i;
// A glTF's up is +y. What the menu said before one was opened comes back with the next file that isn't, unless it was changed since.
let upBefore = null;
function setUpFor(s) {
  const up = $("up");
  if (s && s.kind === "model") { if (upBefore === null && up.value !== "y" && up.value !== "capture") { upBefore = up.value; up.value = "y"; } }
  else if (upBefore !== null) { if (up.value !== "capture") up.value = upBefore; upBefore = null; }
}

// The tree that what's in view is found by, once all of the quads or Gaussians are in.
function makeTree(s) {
  if (s.kind !== "soup" && s.kind !== "splats" || s.capacity && s.count < s.capacity) return;
  s.bvh = s.bvh || buildBvh(s);
  renderer.setLeaves(s.bvh.items);
}

// Opens a file's bytes: an ArrayBuffer, or a function that gives a ByteSource; with its URL if it has one, and the metadata that
// goes with it (or a promise of that). `find` finds a mesh's textures, if they aren't in the file, and `beside(uri)` gives a file that a glTF names.
async function open(from, name, { url = null, example = false, alone = false, metadata = null, encoding = null, find = null, beside = null } = {}) {
  const ticket = CamerasName.test(name) && !encoding ? opening : ++opening, current = () => { if (ticket !== opening) throw Superseded; };
  let source = null, own = null; // own: the metadata
  $("error").textContent = "";
  showProgress(name, "Opening", null);
  let first = null; // the first of this file's scenes that was drawn: the camera is framed on it, and only once
  // A scene in place of the one before it. The first takes the camera; the rest keep it as it is, moved or not.
  const place = s => {
    // The same example in another encoding takes its place in the view: the camera and the settings stay as they are, to compare them.
    const before = scene && scene.example && example && scene.metadata, swaps = Boolean(before && own && before.name === own.name && (!own.list || capture && capture.name === own.name));
    const opens = !first;
    if (first) Object.assign(s, { bounds: first.bounds, feature: first.feature });
    else { s.bounds = s.bounds || bounds(s); s.feature = featureSize(s); }
    uploadScene(s);
    if (first && first.bvh && first.centers === s.centers) s.bvh = first.bvh;
    makeTree(s);
    s.example = example;
    s.metadata = own;
    s.url = url;
    scene = s;
    showModes(s);
    if (!first) {
      first = s;
      adapter.reset(adaptsAs(s));
      showExample();
    }
    if (opens && !swaps) {
      // Cameras that stay for this scene may have said whether it turns.
      if (example || own || !(capture && capture.given && "spin" in capture.given)) setSpin(false);
      // Shading starts over too, unless those cameras say what it is.
      if (example || own || !(capture && capture.given && "mode" in capture.given)) { forgetGiven("mode"); setMode(modesOf(s)[0]); }
      if (example || own || !(capture && capture.given && "pointShape" in capture.given)) { if (s.surfels) forgetGiven("pointShape"); startShape(s); }
      camera.fixed = null;
      // A capture's cameras stay for the next scene, which may be another of the same capture. A scene with metadata has its own,
      // and an example those or none.
      if (example || own) {
        const cameras = own && own.list ? own : null, same = cameras && capture && capture.name === own.name; // another scene of the capture: its frustums stay as they are
        if (cameras && !same) showFrustums(false, true);
        if (cameras || capture) setCapture(cameras);
      }
      setUpFor(s);
      camera.up = upOf($("up").value);
      frame();
      startPlaying(s);
      if (capture) showCapture();
      const params = new URLSearchParams(location.search);
      if (params.has("camera")) {
        const values = params.get("camera").split(",").map(Number);
        if (values.length !== 13 || values.some(v => !Number.isFinite(v))) throw new Error("camera= takes 13 numbers: qw,qx,qy,qz,tx,ty,tz,fx,fy,cx,cy,width,height");
        useColmap(values);
      }
    }
    if (opens) {
      showLineWidth();
      showPointSize();
    }
    showInfo(s);
    dirty = true;
  };
  // What a loader has so far, drawn while it goes on with the rest.
  const show = async (s, next, fraction) => {
    current();
    place(s);
    showProgress(name, next, fraction);
    await painted();
    current();
  };
  // A .zsoup's parts, as they come.
  const out = {
    begin(s) { current(); place(s); },
    springls(from, to) { current(); renderer.addSpringls(scene, from, to); makeTree(scene); grown = true; },
    page(layer, bitmap) { current(); renderer.addPage(layer, bitmap); bitmap.close(); grown = true; },
    harmonics(row, data) { current(); renderer.addHarmonics(row, data); grown = true; },
    opacities(words) { current(); renderer.addOpacities(words); grown = true; },
    over(layer, texels) { current(); const { width, height } = scene.layers[layer]; renderer.addOver(layer, texels, width, height); grown = true; },
  };
  try {
    source = typeof from === "function" ? await from() : new ByteSource(new Blob([from]).stream(), { name, total: from.byteLength });
    own = await metadata;
    current();
    source.progress = () => { current(); showComing(source); };
    const zip = new TextDecoder("latin1").decode(await source.peek(2)) === "PK", zply = zip && await isZply(source), flat = zip && !zply ? await flatFormatOf(source) : null;
    if (zip && !zply && !flat) {
      const s = await loadZsoup(source, out);
      current();
      s.feature = featureSize(s); // now of all its springls
      showRows(s);
      showLineWidth();
      dirty = true;
      hideProgress();
      return;
    }
    let s;
    if (flat) s = await loadFlat(source, flat, show);
    else {
      const { buffer, find: within } = zply ? await unzipPly(source) : { buffer: await source.all() };
      current();
      showProgress(name, `Decoding ${mb(buffer.byteLength)}`, null);
      await painted();
      s = await (zply ? loadPly(buffer, name, within) : load(buffer, name, show, find, beside));
      if (zply) s.rows = s.rows.map(([k, v]) => k === "Size" ? [k, `${mb(source.got)}, ${mb(buffer.byteLength)} unzipped`] : [k, v]);
    }
    current();
    if (s.kind === "cameras" || s.kind === "metadata") {
      if (encoding && !(s.encodings && Object.hasOwn(s.encodings, encoding))) throw new Error(`${name} has no ${encoding} among its encodings`);
      const file = encoding ? s.encodings[encoding] : s.scene, at = file && url && !alone ? new URL(file, url).href : null;
      if (at && (encoding || !(scene && scene.url === at))) {
        await openUrl(at, s);
        if (!scene && $("error").textContent && s.list) setCapture(s); // the cameras alone, then
        return;
      }
      if (!s.list) {
        hideProgress();
        if (!url && !scene) $("error").textContent = `${name} goes with ${s.scene}: open that instead, or serve them and open ?file=${name}`;
        return;
      }
      if (frustumsHidden) showFrustums(true); // these were opened to be seen
      setCapture(s);
      hideProgress();
      // A page can't look for a file on a disk itself.
      if (s.scene && !url && !scene) $("error").textContent = `${name} goes with ${s.scene}: open both at once, or serve them and open ?file=${name}`;
      return;
    }
    showProgress(name, "Uploading to the GPU", first ? 0.95 : null);
    await painted();
    current();
    place(s);
    hideProgress();
    if (s.warning) $("error").textContent = s.warning;
  } catch (e) {
    if (e === Superseded || ticket !== opening) return; // the newer one shows its own progress
    console.error(e);
    $("error").textContent = e.message;
    hideProgress();
    showExample(); // the button of the one that didn't open may be pressed
  } finally {
    if (source && !source.ended) source.cancel();
  }
}

// Back to the empty page: no scene, and no cameras, as opening an example takes them away too.
function clearScene() {
  opening++; // a file still opening stops
  renderer.upload(null);
  scene = null;
  setSpin(false);
  if (capture) setCapture(null);
  setUpFor(null);
  startPlaying(null);
  camera.fixed = null;
  $("error").textContent = "";
  showExample();
  showNoInfo();
  showLineWidth();
  showPointSize();
  hideProgress(); // shows how to open a file
  dirty = true;
}
