// Opening files: from the menu, a disk or a URL, with how far they are.
"use strict";

// Everything but a .zsoup, by its first bytes, once it's all here: a .ply, an .spz, a .mlod or cameras. An .spz calls show(scene, what's
// next, fraction) with what it has so far, before it's done.
async function load(buffer, name, show) {
  const head = new TextDecoder("latin1").decode(new Uint8Array(buffer, 0, Math.min(5, buffer.byteLength)));
  if (head.startsWith("ply")) return loadPly(buffer, name);
  const [b0, b1] = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  if ((b0 === 0x1f && b1 === 0x8b) || head.startsWith("NGSP")) return loadSpz(buffer, name, show); // gzip, or unzipped already (or version 4)
  if (head.slice(1) === "MLOD" || head.slice(1) === "DOLM") return loadMlod(buffer, name); // after a byte for the byte order
  if (/^\s*[[{]/.test(head.replace("\u00ef\u00bb\u00bf", ""))) return loadCameras(buffer, name); // after a byte order mark, if any
  if (head.replace("\u00ef\u00bb\u00bf", "").startsWith("%YAM") || /\.ya?ml$/i.test(name)) return loadCalibration(buffer, name);
  throw new Error(`${name} isn't a .zsoup (a zip), a .ply, an .spz, a .mlod, a cameras.json or an OpenCV calibration .yml`);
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

// Several files at once: a scene and its capture's cameras.
async function openFiles(files) {
  const cameras = files.filter(f => CamerasName.test(f.name)), scenes = files.filter(f => !cameras.includes(f));
  if (scenes.length) await openFile(scenes[0]);
  if (cameras.length && !(scenes.length && $("error").textContent)) await openFile(cameras[0]);
}

const openFile = f => open(() => new ByteSource(f.stream(), { name: f.name, total: f.size }), f.name);

async function openUrl(url) {
  const name = decodeURIComponent(url.split("/").pop().split("?")[0]);
  const example = new URL(url, location.href).href === new URL(`examples/${encodeURIComponent(name)}`, location.href).href;
  await open(async () => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status} ${r.statusText}`);
    return new ByteSource(r.body, { name, total: Number(r.headers.get("Content-Length")) || 0, verb: "Downloading" });
  }, name, example);
}

// The files in examples/, beside the page, as examples/index.json lists them (a page can't list a folder itself). Without
// the list, as when the page is opened from disk or served alone, there's no menu.
async function listExamples() {
  if (location.protocol === "file:") return;
  try {
    const r = await fetch("examples/index.json");
    if (!r.ok) return;
    const names = await r.json();
    if (!Array.isArray(names) || !names.length) return;
    for (const name of names) $("example").add(new Option(name, name));
    $("examples").hidden = false;
    showExample();
  } catch (e) { console.warn("No examples:", e); }
}

// The menu names the open scene if it's an example, and says None for any other file.
function showExample() {
  const name = scene && scene.example ? scene.name : "";
  $("example").value = [...$("example").options].some(o => o.value === name) ? name : "";
}

// The open in progress: opening another file, or closing this one, makes it stop, and its download with it. Cameras go with a scene, so they
// don't stop one that's still coming.
let opening = 0;
const Superseded = new Error("another file was opened");
const CamerasName = /\.(json|ya?ml)$/i;

// Opens a file's bytes: an ArrayBuffer, or a function that gives a ByteSource.
async function open(from, name, example = false) {
  const ticket = CamerasName.test(name) ? opening : ++opening, current = () => { if (ticket !== opening) throw Superseded; };
  let source = null;
  $("error").textContent = "";
  showProgress(name, "Opening", null);
  let first = null; // the first of this file's scenes that was drawn: the camera is framed on it, and only once
  // A scene in place of the one before it. The first takes the camera; the rest keep it as it is, moved or not.
  const place = s => {
    if (first) Object.assign(s, { bounds: first.bounds, feature: first.feature });
    else { s.bounds = s.bounds || bounds(s); s.feature = featureSize(s); }
    renderer.upload(s);
    s.example = example;
    scene = s;
    if (!first) {
      first = s;
      showExample();
      camera.fixed = null;
      // A capture's cameras stay for the next scene, which may be another of the same capture; not for an example.
      if (example && capture) setCapture(null);
      camera.up = upOf($("up").value);
      frame();
      if (capture) showCapture();
      const params = new URLSearchParams(location.search);
      if (params.has("camera")) {
        const values = params.get("camera").split(",").map(Number);
        if (values.length !== 13 || values.some(v => !Number.isFinite(v))) throw new Error("camera= takes 13 numbers: qw,qx,qy,qz,tx,ty,tz,fx,fy,cx,cy,width,height");
        useColmap(values);
      }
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
    springls(from, to) { current(); renderer.addSpringls(scene, from, to); grown = true; },
    page(layer, bitmap) { current(); renderer.addPage(layer, bitmap); bitmap.close(); grown = true; },
    harmonics(row, data) { current(); renderer.addHarmonics(row, data); grown = true; },
    over(layer, texels) { current(); const { width, height } = scene.layers[layer]; renderer.addOver(layer, texels, width, height); grown = true; },
  };
  try {
    source = typeof from === "function" ? await from() : new ByteSource(new Blob([from]).stream(), { name, total: from.byteLength });
    current();
    source.progress = () => { current(); showComing(source); };
    if (new TextDecoder("latin1").decode(await source.peek(2)) === "PK") {
      const s = await loadZsoup(source, out);
      current();
      s.feature = featureSize(s); // now of all its springls
      showRows(s);
      showLineWidth();
      dirty = true;
      hideProgress();
      return;
    }
    const buffer = await source.all();
    current();
    showProgress(name, `Decoding ${mb(buffer.byteLength)}`, null);
    await painted();
    const s = await load(buffer, name, show);
    current();
    if (s.kind === "cameras") {
      setCapture(s);
      hideProgress();
      return;
    }
    showProgress(name, "Uploading to the GPU", first ? 0.95 : null);
    await painted();
    current();
    place(s);
    hideProgress();
  } catch (e) {
    if (e === Superseded || ticket !== opening) return; // the newer one shows its own progress
    console.error(e);
    $("error").textContent = e.message;
    hideProgress();
    showExample(); // the menu may have been at the one that didn't open
  } finally {
    if (source && !source.ended) source.cancel();
  }
}

// Back to the empty page: no scene, and no cameras, as opening an example takes them away too.
function clearScene() {
  opening++; // a file still opening stops
  renderer.upload(null);
  scene = null;
  if (capture) setCapture(null);
  camera.fixed = null;
  $("error").textContent = "";
  showExample();
  showNoInfo();
  showLineWidth();
  showPointSize();
  hideProgress(); // shows how to open a file
  dirty = true;
}
