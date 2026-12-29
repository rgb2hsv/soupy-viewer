// Input.
"use strict";

const view = $("view");
let drag = null;
const leaveFixed = () => { if (camera.fixed) camera.fixed.active = false; };
view.addEventListener("pointerdown", e => {
  if (e.target !== canvas) return;
  view.setPointerCapture(e.pointerId);
  drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey, moved: false };
});
view.addEventListener("pointermove", e => {
  if (!drag) {
    const over = e.target === canvas ? cameraAt(e) : null;
    canvas.style.cursor = over ? "pointer" : "";
    canvas.title = over ? `${over.name}: click to see the scene as this photo does` : "";
    return;
  }
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  // A few pixels are still a click, not a drag.
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  leaveFixed(); // moving leaves the photo's camera for the orbit
  drag.x = e.clientX;
  drag.y = e.clientY;
  if (drag.pan) {
    const { R } = pose(), s = camera.distance * Math.tan(camera.fov * Math.PI / 360) * 2 / canvas.clientHeight;
    camera.target = add(camera.target, add(mul([R[0], R[1], R[2]], -dx * s), mul([R[3], R[4], R[5]], -dy * s)));
  } else {
    camera.yaw -= dx * 0.005;
    camera.pitch = Math.max(-1.55, Math.min(1.55, camera.pitch + dy * 0.005));
  }
  dirty = true;
});
view.addEventListener("pointerup", e => {
  const over = drag && !drag.moved && e.button === 0 ? cameraAt(e) : null;
  drag = null;
  if (over) viewPhoto(over);
});
view.addEventListener("contextmenu", e => e.preventDefault());
view.addEventListener("wheel", e => {
  e.preventDefault();
  leaveFixed();
  camera.distance *= Math.exp(e.deltaY * 0.001);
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
bind("pointShape", t => settings.pointShape = ["disc", "cone", "sphere"].indexOf(t.value));
bind("spin", t => {
  settings.spin = t.checked;
  if (!capture) return;
  if (t.checked) { $("up").value = "capture"; orbitCapture(); }
  showCapture();
});
bind("frustums", t => { settings.frustums = t.checked; showCapture(); });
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
bind("background", t => settings.background = [1, 3, 5].map(i => parseInt(t.value.slice(i, i + 2), 16) / 255));
bind("fov", t => { camera.fov = Number(t.value); showFov(); leaveFixed(); });
bind("up", t => { camera.up = upOf(t.value); leaveFixed(); if (scene || capture) frame(); });
bind("scale", t => settings.scale = Number(t.value));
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
  a.download = (scene ? scene.name.replace(/\.(zsoup|ply|spz|mlod)$/, "") : "view") + ".png";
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
const pickFile = () => $("file").click();
$("open").addEventListener("click", pickFile);
$("file").addEventListener("change", e => {
  const files = [...e.target.files];
  e.target.value = ""; // so the same file can be opened again
  openFiles(files);
});
$("badge").src = $("icon").href;
$("example").addEventListener("change", async e => {
  const menu = e.target, name = menu.value;
  if (!name) { clearScene(); return; } // None, with an example open
  menu.disabled = true; // one download at a time
  await openUrl(`examples/${encodeURIComponent(name)}`);
  menu.disabled = false;
  showExample(); // if it didn't open, the scene before it is still there
});
const setMode = m => { settings.mode = m; $("mode").value = String(m); showMode(); dirty = true; };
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
  openFiles([...e.dataTransfer.files]);
});
