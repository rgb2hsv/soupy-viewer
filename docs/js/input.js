// Input: the mouse, keys, dropped files, and the controls of the panel and toolbar.
"use strict";

const view = $("view");
let drag = null;
const pointers = new Map(); // where those that are down on the view are, by id: the mouse, or fingers
const leaveFixed = () => { if (camera.fixed) camera.fixed.active = false; };
const pan = (dx, dy) => {
  const { R } = pose(), s = camera.distance * Math.tan(camera.fov * Math.PI / 360) * 2 / canvas.clientHeight;
  camera.target = add(camera.target, add(mul([R[0], R[1], R[2]], -dx * s), mul([R[3], R[4], R[5]], -dy * s)));
};
// The first two fingers' middle, and how far apart they are.
const pinch = () => { const [a, b] = pointers.values(); return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) }; };
view.addEventListener("pointerdown", e => {
  openMenu(false);
  if (e.target !== canvas) return;
  view.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size > 1) { drag.moved = true; return; }
  drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey, moved: false };
});
view.addEventListener("pointermove", e => {
  if (!drag) {
    const over = e.target === canvas ? cameraAt(e) : null;
    canvas.style.cursor = over ? "pointer" : "";
    canvas.title = over ? `${over.name}: click to see the scene as this photo does` : "";
    return;
  }
  if (!pointers.has(e.pointerId)) return;
  // Two fingers: apart and together zoom, and side by side pan.
  if (pointers.size > 1) {
    const from = pinch();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const to = pinch();
    leaveFixed();
    camera.distance *= from.apart / to.apart;
    pan(to.x - from.x, to.y - from.y);
    dirty = true;
    return;
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  // A few pixels are still a click, not a drag.
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  leaveFixed(); // moving leaves the photo's camera for the orbit
  drag.x = e.clientX;
  drag.y = e.clientY;
  if (drag.pan) pan(dx, dy);
  else {
    camera.yaw -= dx * 0.005;
    camera.pitch = Math.max(-1.55, Math.min(1.55, camera.pitch + dy * 0.005));
  }
  dirty = true;
});
// Lifting one of two fingers leaves the other to go on from where it is.
function lift(e) {
  if (!pointers.delete(e.pointerId) || !drag) return false;
  if (pointers.size) { Object.assign(drag, ...pointers.values()); return false; }
  return true;
}
view.addEventListener("pointercancel", e => { if (lift(e)) drag = null; });
view.addEventListener("pointerup", e => {
  if (!lift(e)) return;
  const over = drag && !drag.moved && e.button === 0 ? cameraAt(e) : null;
  drag = null;
  if (over) viewPhoto(over);
});
view.addEventListener("contextmenu", e => e.preventDefault());
view.addEventListener("wheel", e => {
  e.preventDefault();
  leaveFixed();
  camera.distance *= Math.exp(e.deltaY * 0.001);
  motion.wheeledAt = performance.now();
  dirty = true;
}, { passive: false });

const bind = (id, fn, event = "input") => $(id).addEventListener(event, e => { fn(e.target); dirty = true; });
const showMode = () => document.querySelectorAll(".color-only").forEach(e => e.classList.toggle("off", settings.mode !== 0));
bind("mode", t => { settings.mode = Number(t.value); showMode(); });
bind("outline", t => settings.outline = t.checked);
bind("cells", t => settings.cells = t.checked);
bind("meshletOutline", t => settings.meshletOutline = t.checked);
bind("lodMode", t => { settings.lodAuto = t.value === "auto"; if (settings.lodAuto) settings.lodSweep = false; showLod(); });
bind("lodError", t => { settings.lodError = Math.pow(10, Number(t.value)); showLod(); });
bind("lodLevel", t => { settings.lodLevel = sweepPhase = Number(t.value); showLod(); });
bind("lodSweep", t => { settings.lodSweep = t.checked; if (t.checked) { settings.lodAuto = false; sweepPhase = settings.lodLevel; } showLod(); });
bind("lodFreeze", t => lodCamera.frozen = t.checked);
bind("uvGrid", t => { settings.uvGrid = t.checked; showLod(); });
bind("uvCells", t => { settings.uvCells = Math.pow(2, Number(t.value)); showLod(); });
bind("lineWidth", t => { settings.lineWidth = Number(t.value); showLineWidth(); });
bind("pointSize", t => { settings.pointSize = Number(t.value); showPointSize(); });
bind("pointShape", t => settings.pointShape = ["disc", "cone", "sphere", "surfel"].indexOf(t.value));
bind("spin", t => {
  settings.spin = t.checked;
  if (!capture) return;
  if (t.checked) { $("up").value = "capture"; orbitCapture(); }
  showCapture();
});
bind("frustums", t => { showFrustums(t.checked); showCapture(); });
bind("depthFrustums", t => { settings.depthFrustums = t.checked; showCapture(); });
bind("frustumSize", t => { settings.frustumSize = Number(t.value); showCapture(); });
bind("orbitPath", t => { settings.orbitPath = t.checked; showCapture(); });
$("removeCapture").addEventListener("click", () => setCapture(null));
bind("spinSpeed", t => { settings.spinSpeed = Number(t.value); $("spinSpeedOut").textContent = `${settings.spinSpeed}°/s`; });
bind("harmonics", t => settings.harmonics = t.checked);
bind("degree", t => settings.degree = Number(t.value));
bind("overflow", t => settings.overflow = t.checked);
bind("opacity", t => { settings.opacity = Number(t.value); $("opacityOut").textContent = settings.opacity.toFixed(2); });
bind("blur", t => { settings.blur = Number(t.value); $("blurOut").textContent = settings.blur.toFixed(2); });
bind("normalize", t => settings.normalize = t.checked);
bind("fill", t => { settings.fill = Number(t.value); $("fillOut").textContent = `${settings.fill} px`; });
bind("seams", t => { settings.seams = Number(t.value); $("seamsOut").textContent = settings.seams || "off"; });
const colorOf = t => [1, 3, 5].map(i => parseInt(t.value.slice(i, i + 2), 16) / 255);
bind("background", t => settings.background = colorOf(t));
bind("lineColor", t => {
  // Back at the first one, it's as if none was picked.
  const color = colorOf(t), first = lineColorAtFirst(scene);
  settings.lineColor = color.every((v, k) => Math.abs(v - first[k]) < 0.5 / 255) ? null : color;
});
bind("environment", t => { settings.environment = t.checked; showBackground(); });
bind("fov", t => { camera.fov = Number(t.value); showFov(); leaveFixed(); });
bind("up", t => { upBefore = null; camera.up = upOf(t.value); leaveFixed(); if (scene || capture) frame(); });
bind("clip", t => { playback.clip = Number(t.value); playback.time = 0; showPlayback(); });
bind("clipTime", t => { playback.time = Number(t.value); playback.playing = false; showPlayback(); });
bind("clipSpeed", t => { playback.speed = Number(t.value); $("clipSpeedOut").textContent = `${playback.speed.toFixed(1)}×`; });
$("play").addEventListener("click", () => { playback.playing = !playback.playing; showPlayback(); });
bind("scale", t => { settings.scale = Number(t.value); adapter.reset(adaptsAs(scene)); });
bind("adapt", t => { settings.adapt = t.checked; adapter.reset(adaptsAs(scene)); });
const reset = () => {
  if (!scene && !capture) return;
  camera.fixed = urlCamera();
  if (camera.fixed) camera.fixed.active = true;
  else frame();
  dirty = true;
};
$("reset").addEventListener("click", reset);
// The view as an image: drawn now and read in the same task, which WebGPU's canvas needs.
function snapshot() {
  draw();
  const o = document.createElement("canvas");
  o.width = canvas.width;
  o.height = canvas.height;
  o.getContext("2d").drawImage(canvas, 0, 0);
  return o;
}
const save = () => snapshot().toBlob(blob => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = (scene ? scene.name.replace(/\.(zsoup|ply|spz|2dgs|gstex|texgs|bbsplat|mlod|glb|gltf)$/, "") : "view") + ".png";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}, "image/png");
$("save").addEventListener("click", save);
// The toggle's arrows point out while the panel shows (the view takes the window) and in once it's hidden.
function togglePanel() {
  const hidden = document.body.classList.toggle("hidden-panel"), label = hidden ? "Show the panel" : "Hide the panel";
  $("toggle").title = label;
  $("toggle").setAttribute("aria-label", label);
  dirty = true;
}
$("toggle").addEventListener("click", togglePanel);
// The phone layout's menu, with the examples in it.
function openMenu(shown) {
  document.body.classList.toggle("menu-open", shown);
  $("menu").setAttribute("aria-expanded", shown);
}
$("menu").addEventListener("click", () => openMenu(!document.body.classList.contains("menu-open")));
window.addEventListener("keydown", e => { if (e.key === "Escape") openMenu(false); });
const pickFile = () => $("file").click();
$("open").addEventListener("click", pickFile);
$("file").addEventListener("change", e => {
  const files = [...e.target.files];
  openMenu(false);
  e.target.value = ""; // so the same file can be opened again
  openFiles(files);
});
$("badge").src = $("icon").href;
$("exampleList").addEventListener("click", e => {
  const b = e.target.closest("button");
  if (!b) return;
  openMenu(false);
  // The open one's, or the one that's coming, closes it. On a phone it's too easy to tap, and stays.
  if (b.getAttribute("aria-pressed") === "true") { if (!PhoneLayout.matches) clearScene(); }
  else openExample(b.dataset.metadata, b.dataset.encoding);
});
// Shading by a mode the scene has, or by the one it starts with.
const setMode = m => { const modes = modesOf(scene); if (!modes.includes(m)) m = modes[0]; settings.mode = m; $("mode").value = String(m); showMode(); dirty = true; };
// WASD moves the camera (and the point it orbits) while held: W and S along the view, A and D across it, Q and E down
// and up; Shift is faster. Moving leaves the URL's camera for the orbit, as dragging does.
const MoveKeys = { w: [0, 0, 1], s: [0, 0, -1], a: [-1, 0, 0], d: [1, 0, 0], q: [0, -1, 0], e: [0, 1, 0] };
const held = new Set();
let fast = false;
window.addEventListener("keydown", e => {
  if (e.target.tagName === "INPUT" && e.target.type !== "checkbox" || e.target.tagName === "SELECT" || e.ctrlKey || e.metaKey || e.altKey) return;
  fast = e.shiftKey;
  const key = e.key.toLowerCase();
  if (!MoveKeys[key]) return;
  e.preventDefault();
  held.add(key);
  dirty = true;
});
window.addEventListener("keyup", e => { fast = e.shiftKey; held.delete(e.key.toLowerCase()); });
window.addEventListener("blur", () => held.clear());
function move(dt) {
  if (!held.size || !scene && !capture) return;
  const { R } = pose(), right = [R[0], R[1], R[2]], forward = [R[6], R[7], R[8]];
  let step = [0, 0, 0];
  for (const key of held) {
    const [x, y, z] = MoveKeys[key];
    step = add(step, add(add(mul(right, x), mul(camera.up, y)), mul(forward, z)));
  }
  // A distance a second like the eye's from the point it orbits, so it moves as quickly close up as far away.
  const speed = camera.distance * (fast ? 3 : 0.75) * dt;
  camera.target = add(camera.target, mul(step, speed));
  leaveFixed();
  dirty = true;
}
window.addEventListener("resize", () => { dirty = true; });
// A file dropped anywhere in the window, panel included, opens (instead of the browser opening it). Entering and leaving
// each element fires its own events, so a count says when the drag has left the window.
const dragsFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
let dragDepth = 0;
window.addEventListener("dragenter", e => { if (dragsFiles(e) && dragDepth++ === 0) document.body.classList.add("dragging"); });
window.addEventListener("dragleave", e => { if (dragsFiles(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove("dragging"); } });
window.addEventListener("dragover", e => { if (!dragsFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
window.addEventListener("drop", async e => {
  if (!dragsFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("dragging");
  const name = e.dataTransfer.files[0]?.name;
  let files;
  try { files = await droppedFiles(e.dataTransfer); } catch (error) { console.error(error); $("error").textContent = `The browser can't read ${name || "what was dropped"}: ${error.message}`; return; }
  openFiles(files);
});
