// A capture's cameras in the view: where they are together, their frustums, and the view from one.
"use strict";

const middleOf = v => { v.sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
function medianSpacing(list) {
  const some = list.length > 2000 ? list.filter((c, i) => i % Math.ceil(list.length / 2000) === 0) : list;
  if (some.length < 2) return 0;
  return middleOf(some.map(a => { let least = Infinity; for (const b of some) if (a !== b) least = Math.min(least, Math.hypot(...sub(a.center, b.center))); return least; }));
}
// A symmetric 3 x 3 matrix's eigenvalues, ascending, and their unit eigenvectors, by Jacobi rotations.
function symmetricEigen(M) {
  const A = M.map(row => [...row]), E = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let step = 0; step < 60; step++) {
    const [p, q] = [[0, 1], [0, 2], [1, 2]].reduce((most, at) => Math.abs(A[at[0]][at[1]]) > Math.abs(A[most[0]][most[1]]) ? at : most);
    if (Math.abs(A[p][q]) <= 1e-15 * (Math.abs(A[0][0]) + Math.abs(A[1][1]) + Math.abs(A[2][2]))) break;
    const theta = (A[q][q] - A[p][p]) / (2 * A[p][q]), t = (theta < 0 ? -1 : 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
    const c = 1 / Math.sqrt(t * t + 1), s = t * c;
    for (let k = 0; k < 3; k++) { const a = A[k][p], b = A[k][q]; A[k][p] = c * a - s * b; A[k][q] = s * a + c * b; }
    for (let k = 0; k < 3; k++) { const a = A[p][k], b = A[q][k]; A[p][k] = c * a - s * b; A[q][k] = s * a + c * b; }
    for (let k = 0; k < 3; k++) { const a = E[k][p], b = E[k][q]; E[k][p] = c * a - s * b; E[k][q] = s * a + c * b; }
  }
  const at = [0, 1, 2].sort((a, b) => A[a][a] - A[b][b]);
  return { values: at.map(k => A[k][k]), vectors: at.map(k => [E[0][k], E[1][k], E[2][k]]) };
}
// What gsoup.FrustumGrid lays its grid on (antsy-library's src/grid/RadialGrid.cpp, cameraFrame): the point nearest to
// every camera's viewing axis, in least squares, and the normal of the plane they look along, the direction most nearly
// across all of the views, on the side of the cameras' up. Then the cameras' median distance from that point and pitch
// above the plane, which the orbit keeps. A pose from the file gives the point and the normal instead.
function cameraFrame(list, pose = null) {
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], views = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], n = list.length;
  let b = [0, 0, 0], middle = [0, 0, 0], up = [0, 0, 0];
  for (const c of list) {
    const v = unit(c.forward), along = dot(v, c.center);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { views[i][j] += v[i] * v[j]; A[i][j] += (i === j ? 1 : 0) - v[i] * v[j]; }
    b = add(b, sub(c.center, mul(v, along)));
    middle = add(middle, mul(c.center, 1 / n));
    up = sub(up, c.down);
  }
  // Parallel axes meet nowhere: a small ridge toward the centers' mean picks the middle along them.
  const ridge = 1e-9 * (A[0][0] + A[1][1] + A[2][2]);
  for (let i = 0; i < 3; i++) A[i][i] += ridge;
  b = add(b, mul(middle, ridge));
  const across = [cross(A[1], A[2]), cross(A[2], A[0]), cross(A[0], A[1])], det = dot(A[0], across[0]);
  const center = pose ? pose.center : [0, 1, 2].map(i => (across[0][i] * b[0] + across[1][i] * b[1] + across[2][i] * b[2]) / det);
  // Views that all point about one way leave the normal open (the two least spreads tie, within 10% of the total): then
  // it's the cameras' up, taken across the views.
  const { values, vectors } = symmetricEigen(views);
  let normal = vectors[0];
  if (values[1] - values[0] < 0.1 * (values[0] + values[1] + values[2])) {
    const flat = add(mul(vectors[0], dot(vectors[0], up)), mul(vectors[1], dot(vectors[1], up)));
    if (Math.hypot(...flat) > 1e-6 * Math.hypot(...up)) normal = unit(flat);
  }
  if (dot(normal, up) < 0) normal = mul(normal, -1);
  if (pose) normal = pose.up;
  const from = list.map(c => sub(c.center, center)), distances = from.map(d => Math.hypot(...d)), typical = middleOf([...distances]);
  // One camera, or several that look out from one point, have the center at their own, but for rounding: no distance.
  const apart = typical > 1e-6 * Math.max(Math.hypot(...middle), ...distances);
  return { center, normal, distance: apart ? typical : 0,
    pitch: middleOf(from.map((d, i) => apart && distances[i] > 0 ? Math.asin(Math.max(-1, Math.min(1, dot(d, normal) / distances[i]))) : 0)) };
}

let capture = null; // the open cameras.json
const OverlayFloats = 10; // a line's or a ball's: from (or center), radius (0 for a line), to, color
// The image's distance from its camera's center: a quarter of the scene's radius, as gsoup's viewer has it, but at most a
// tenth of the way to what the cameras look at (a scene's background makes its radius many times that), times the slider's
// power of 10.
const frustumDepthOf = c => Math.min(scene ? 0.125 * scene.bounds.size : Infinity, 0.1 * (c.distance || c.size)) * Math.pow(10, settings.frustumSize);
function captureOverlay(c) {
  const out = [], line = (a, b, color) => out.push(...a, 0, ...b, ...color), ball = (at, radius, color) => out.push(...at, radius, ...at, ...color);
  const Frustum = [1, 0.8, 0.2], Center = [0.15, 0.45, 1], Orbit = [0.3, 0.9, 0.5];
  if (settings.frustums) {
    const depth = frustumDepthOf(c), radius = 0.08 * Math.min(depth, 1.5 * c.spacing || depth);
    for (const cam of c.list) {
      const at = (u, v, d) => add(cam.center, add(add(mul(cam.right, (u - cam.cx) / cam.fx * d), mul(cam.down, (v - cam.cy) / cam.fy * d)), mul(cam.forward, d)));
      const w = cam.width, h = cam.height, image = d => [at(0, 0, d), at(w, 0, d), at(w, h, d), at(0, h, d)];
      const ranged = settings.depthFrustums && cam.near != null && cam.far != null, top = ranged ? cam.near : depth;
      const near = image(top), far = ranged ? image(cam.far) : null;
      ball(cam.center, radius, Center);
      for (let k = 0; k < 4; k++) {
        line(near[k], near[(k + 1) % 4], Frustum);
        if (ranged) line(far[k], far[(k + 1) % 4], Frustum);
        line(near[k], ranged ? far[k] : cam.center, Frustum);
      }
      // Up: a triangle over the image's top edge.
      const left = at(0.3 * w, -0.06 * h, top), right = at(0.7 * w, -0.06 * h, top), tip = at(0.5 * w, -0.3 * h, top);
      line(left, right, Frustum); line(right, tip, Frustum); line(tip, left, Frustum);
    }
  }
  if (settings.orbitPath && c.distance && !settings.spin) {
    // Where Orbit goes; while it does, the eye is on this circle.
    const [e0, e1] = basis(c.normal);
    const around = k => add(c.center, mul(add(mul(add(mul(e0, Math.cos(k * Math.PI / 64)), mul(e1, Math.sin(k * Math.PI / 64))), Math.cos(c.pitch)), mul(c.normal, Math.sin(c.pitch))), c.distance));
    for (let k = 0; k < 128; k++) line(around(k), around(k + 1), Orbit);
  }
  return new Float32Array(out);
}
function showCapture() {
  renderer.setOverlay(capture && captureOverlay(capture));
  $("frustumSizeOut").textContent = capture ? frustumDepthOf(capture).toPrecision(2) : "—";
  dirty = true;
}
function setCapture(c) {
  useSettings(null); // back to what they were before the last ones'
  capture = c;
  camera.fixed = urlCamera(); // a photo of the cameras before it
  $("capture").style.display = $("frustumsTool").style.display = c ? "" : "none";
  $("upCapture").hidden = $("upCapture").disabled = !c;
  $("upCapture").textContent = c && c.pose ? "Scene's up (metadata)" : "Capture's normal";
  if (!c) {
    if ($("up").value === "capture") { $("up").value = "-y"; if (scene && scene.kind === "model") { upBefore ??= "-y"; $("up").value = "y"; } camera.up = upOf($("up").value); if (scene) frame(); }
    showCapture();
    if (!scene) $("drop").style.display = "";
    return;
  }
  const rows = [["File", c.name, c.name], ...(c.scene ? [["Scene", c.scene, "The file it's the metadata of"]] : []), ["Cameras", c.list.length.toLocaleString(), `${c.ranges.toLocaleString()} with near and far planes`],
    ["Distance", c.distance.toPrecision(4), "The cameras' median distance from the point they look at, which Orbit keeps"],
    ["Pitch", `${(c.pitch * 180 / Math.PI).toFixed(1)}°`, "The cameras' median angle above the plane they look along, which Orbit keeps"]];
  $("captureInfo").replaceChildren(...rows.flatMap(([k, v, title]) => [["dt", k], ["dd", v]].map(([tag, text]) => Object.assign(document.createElement(tag), { textContent: text, title }))));
  $("depthFrustumsRow").style.display = c.ranges ? "" : "none";
  showCapture();
  // Turning already, with nothing else to look at, or with the scene's pose or view: go to the cameras' orbit or that view, unless
  // the URL says where to look from. Otherwise the view stays.
  if (settings.spin || !scene || ((c.pose || c.from) && !(camera.fixed && camera.fixed.active))) {
    $("up").value = "capture";
    if (c.from) startView();
    else orbitCapture();
  }
  else if ($("up").value === "capture") orbitCapture();
  useSettings(c.given);
}
// Who made what's open, by the scene's metadata or else its cameras'. It's over the canvas, not in it, so Save PNG leaves it out.
function showAttribution() {
  const text = scene && scene.metadata && scene.metadata.attribution || capture && capture.attribution || "", box = $("attribution");
  if (box.textContent === text) return;
  box.textContent = text;
  box.hidden = !text;
}
// The settings that a metadata.json may give its scene: the panel's controls by their names, each with a value as the control has
// it (true or false, a number, one of a menu's values, or a color as #rrggbb). They last as long as the cameras do: then each goes
// back to what it was, unless it was changed by hand meanwhile.
const Given = ["mode", "outline", "lineWidth", "lineColor", "cells", "meshletOutline", "pointShape", "pointSize", "harmonics", "overflow", "opacity", "blur", "normalize", "fill", "seams", "background",
  "depthFrustums", "frustumSize", "orbitPath", "fov", "spin", "spinSpeed"];
let replaced = []; // [control, its value before (null for a line color that wasn't picked), the value given]
function useSettings(given) {
  const valueOf = e => e.type === "checkbox" ? e.checked : e.value;
  const set = (e, value) => { e[e.type === "checkbox" ? "checked" : "value"] = value; e.dispatchEvent(new Event("input")); };
  for (const [e, before, now] of replaced) if (valueOf(e) === now) { if (before === null) { settings.lineColor = null; showLineColor(); dirty = true; } else set(e, before); }
  replaced = [];
  for (const [name, value] of Object.entries(given || {})) {
    const e = Given.includes(name) ? $(name) : null;
    const fits = e && (e.type === "checkbox" ? typeof value === "boolean" : e.type === "range" ? Number.isFinite(value)
      : e.type === "color" ? /^#[0-9a-f]{6}$/i.test(value) : [...e.options].some(o => o.value === String(value)));
    if (!fits) { console.warn(`${capture.name}: settings has ${name}: ${JSON.stringify(value)}, which ${e ? "isn't a value for it" : "isn't a setting"}`); continue; }
    if ((name === "fov" || name === "spin") && camera.fixed && camera.fixed.active) continue; // the URL's camera says how to look
    const before = name === "lineColor" && !settings.lineColor ? null : valueOf(e);
    set(e, typeof value === "boolean" ? value : String(value));
    replaced.push([e, before, valueOf(e)]); // as the control took it: a number out of its range is brought into it
  }
}
// A control that starts over doesn't go back to what it was.
const forgetGiven = name => { replaced = replaced.filter(([e]) => e !== $(name)); };
// Cameras that come with a scene are there to stand it upright: their frustums start hidden, as they would cover it. The
// Cameras button shows them, and they're back for the next cameras that are opened for themselves.
let frustumsHidden = false;
function showFrustums(on, hidden = false) {
  frustumsHidden = hidden;
  settings.frustums = $("frustums").checked = on;
}

// Orbit on or off, from where the camera is.
function setSpin(on) {
  if (settings.spin === on) return;
  settings.spin = $("spin").checked = on;
  if (capture) showCapture();
  dirty = true;
}
// The orbit the capture's cameras are about on, from the side the eye is on now (or that of `eye`).
function orbitCapture(eye = camera.fixed && camera.fixed.active ? camera.fixed.eye : eyeOf()) {
  const c = capture, [e0, e1] = basis(c.normal), from = sub(eye, c.center);
  camera.up = c.normal;
  camera.target = c.center;
  camera.distance = c.distance || framed(scene ? scene.bounds.size : c.size); // the whole scene's, for cameras that have none
  camera.pitch = Math.max(-1.55, Math.min(1.55, c.pitch));
  camera.yaw = Math.atan2(dot(from, e1), dot(from, e0));
  leaveFixed();
  dirty = true;
}

// Where the metadata's view has the scene open: where that photo was taken, upright, looking at the center.
function startView() {
  const c = capture, from = sub(c.from.center, c.center), distance = Math.hypot(...from);
  orbitCapture(c.from.center);
  if (!(distance > 0)) return;
  camera.distance = distance;
  camera.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(Math.max(-1, Math.min(1, dot(from, c.normal) / distance)))));
}

// A photo's lens in a canvas of W x H pixels, the whole photo as large as fits in its middle.
function photoLens(cam, W, H) {
  const k = Math.min(W / cam.width, H / cam.height);
  return [cam.fx * k, cam.fy * k, 0.5 * W + (cam.cx - 0.5 * cam.width) * k, 0.5 * H + (cam.cy - 0.5 * cam.height) * k];
}
// Sees the scene as one of the capture's photos does: its pose, field of view and principal point. Its own frustum's image
// is then the photo's edge. Dragging goes on from there, orbiting a point ahead around the plane's normal (upright, so a
// tilted photo levels).
function viewPhoto(cam) {
  setSpin(false);
  const { center: eye, right, down, forward } = cam, back = mul(unit(forward), -1), [e0, e1] = basis(capture.normal);
  $("up").value = "capture";
  camera.up = capture.normal;
  const ahead = dot(sub(capture.center, eye), forward);
  camera.distance = ahead > 1e-3 * capture.size ? ahead : capture.distance || capture.size;
  camera.target = sub(eye, mul(back, camera.distance));
  camera.pitch = Math.max(-1.55, Math.min(1.55, Math.asin(Math.max(-1, Math.min(1, dot(back, camera.up))))));
  camera.yaw = Math.atan2(dot(back, e1), dot(back, e0));
  camera.fov = 2 * Math.atan(0.5 * canvas.height / photoLens(cam, canvas.width, canvas.height)[1]) * 180 / Math.PI;
  showFov();
  camera.fixed = { R: [...right, ...down, ...forward], T: [-dot(right, eye), -dot(down, eye), -dot(forward, eye)], eye, photo: cam, active: true, url: urlCamera() };
  dirty = true;
}
// The URL's camera, which Reset view goes back to, whatever photo was looked at since.
const urlCamera = () => camera.fixed && camera.fixed.photo ? camera.fixed.url : camera.fixed;
const showFov = () => { $("fov").value = camera.fov; $("fovOut").textContent = `${Math.round(camera.fov)}°`; };
// The capture's camera whose center is under the pointer, or within 8 of the page's pixels of it (a ball's largest radius); the nearest to it.
function cameraAt(e) {
  if (!capture || !settings.frustums) return null;
  const box = canvas.getBoundingClientRect(), scale = canvas.width / box.width, x = (e.clientX - box.left) * scale, y = (e.clientY - box.top) * scale;
  const { R, T, lens } = projection();
  let best = null, least = Infinity;
  for (const cam of capture.list) {
    const [X, Y, Z] = [0, 3, 6].map((k, i) => R[k] * cam.center[0] + R[k + 1] * cam.center[1] + R[k + 2] * cam.center[2] + T[i]);
    if (Z < 1e-3 * capture.size) continue;
    const away = Math.hypot(lens[0] * X / Z + lens[2] - x, lens[1] * Y / Z + lens[3] - y);
    if (away <= 8 * scale && away < least) { least = away; best = cam; }
  }
  return best;
}
