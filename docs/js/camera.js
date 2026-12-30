// The camera: its pose, orbiting, and framing a scene.
"use strict";

const camera = { target: [0, 0, 0], distance: 1, yaw: 0, pitch: 0, fov: 60, up: [0, -1, 0], fixed: null };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => mul(a, 1 / Math.hypot(...a));
const upOf = name => name === "capture" ? capture.normal : ({ "y": [0, 1, 0], "-y": [0, -1, 0], "z": [0, 0, 1], "-z": [0, 0, -1] })[name];

function basis(up) {
  const any = Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e0 = unit(cross(up, any)), e1 = cross(up, e0);
  return [e0, e1];
}
function eyeOf() {
  const [e0, e1] = basis(camera.up), cp = Math.cos(camera.pitch);
  const dir = add(add(mul(e0, cp * Math.cos(camera.yaw)), mul(e1, cp * Math.sin(camera.yaw))), mul(camera.up, Math.sin(camera.pitch)));
  return add(camera.target, mul(dir, camera.distance));
}
// World to camera, COLMAP's way: x right, y down, z forward.
function pose() {
  const eye = eyeOf(), z = unit(sub(camera.target, eye)), x = unit(cross(z, camera.up)), y = cross(z, x);
  return { eye, R: [...x, ...y, ...z], T: [-dot(x, eye), -dot(y, eye), -dot(z, eye)] };
}
// The middle of the centers and the box of their middle 98% (so strays don't push the view out), from at most 200,000.
// A typical springl side, Gaussian size (the root of its covariance's trace) or mesh edge: the median of up to 20,000.
// For points, the spacing they'd have spread over a surface as wide as the scene (its box's diagonal over the root of
// their number): finding neighbors would take longer than the rest of the load.
function featureSize(s) {
  if (s.kind === "meshlets" || s.kind === "model") return s.edge || 1e-3;
  if (s.kind === "points") return s.bounds.size / Math.sqrt(Math.max(1, s.count)) || 1e-3;
  const n = s.kind === "mesh" ? s.corners / 3 : s.count, every = Math.max(1, Math.floor(n / 20000)), v = [];
  for (let i = 0; i < n; i += every) {
    if (s.kind === "soup") { const o = i * 24; v.push(Math.hypot(s.poly[o + 8] - s.poly[o + 4], s.poly[o + 9] - s.poly[o + 5], s.poly[o + 10] - s.poly[o + 6])); }
    else if (s.kind === "splats") { const o = i * 16; v.push(Math.sqrt(Math.max(0, s.splat[o + 4] + s.splat[o + 7] + s.splat[o + 9]))); }
    else { const o = i * 9; v.push(Math.hypot(s.position[o + 3] - s.position[o], s.position[o + 4] - s.position[o + 1], s.position[o + 5] - s.position[o + 2])); }
  }
  v.sort((a, b) => a - b);
  return v[Math.floor(v.length / 2)] || 1e-3;
}
// The meshlets' outlines are 2.5 times the wireframe's lines: a quarter of the mean edge, as meshlet-viewer's, to begin with.
const OutlineRatio = 2.5;
const lineWidthOf = s => s ? s.feature * Math.pow(10, settings.lineWidth) : 0;
const showLineWidth = () => { $("lineWidthOut").textContent = scene ? lineWidthOf(scene).toPrecision(2) : "—"; };
// A typical point's radius in world units: the file's, or half the points' spacing, times the slider's power of 10.
const pointRadiusOf = s => s && s.kind === "points" ? (s.radius || 0.5 * s.feature) * Math.pow(10, settings.pointSize) : 0;
const showPointSize = () => { $("pointSizeOut").textContent = scene && scene.kind === "points" ? (2 * pointRadiusOf(scene)).toPrecision(2) : "—"; };
function bounds(s) {
  const n = s.count, every = Math.max(1, Math.floor(n / 200000)), m = Math.ceil(n / every), low = [], high = [], mid = [];
  for (let a = 0; a < 3; a++) {
    const v = new Float32Array(m);
    for (let k = 0; k < m; k++) v[k] = s.centers[k * every * 3 + a];
    v.sort();
    low.push(v[Math.floor(m * 0.01)]);
    high.push(v[Math.min(m - 1, Math.floor(m * 0.99))]);
    mid.push(v[Math.floor(m * 0.5)]);
  }
  return { low, high, mid, size: Math.hypot(...sub(high, low)) || 1 };
}
// How far from the middle of something `size` across it all shows.
const framed = size => 0.5 * size / Math.tan(camera.fov * Math.PI / 360) * 1.15;
// The scene, or with the capture's normal up, its metadata's view (where Orbit starts too), else the capture's orbit from its first camera's side.
function frame() {
  if ($("up").value === "capture") {
    if (capture.from) startView();
    else orbitCapture(capture.list[0].center);
    return;
  }
  const b = scene ? scene.bounds : { mid: capture.center, size: 2 * capture.size };
  camera.target = b.mid;
  camera.distance = framed(b.size);
  camera.yaw = scene && scene.kind === "model" && $("up").value === "y" ? Math.PI : -Math.PI / 2; // a glTF faces +z
  camera.pitch = 0.15;
}
// A COLMAP camera from the URL: its pose becomes the orbit's, around a point ahead of it.
function useColmap(values) {
  const [qw, qx, qy, qz, tx, ty, tz, fx, fy, cx, cy, width, height] = values;
  const R = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy),
    2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx),
    2 * (qx * qz - qw * qy), 2 * (qy * qz + qw * qx), 1 - 2 * (qx * qx + qy * qy)];
  const T = [tx, ty, tz];
  const eye = [0, 1, 2].map(i => -(R[i] * T[0] + R[3 + i] * T[1] + R[6 + i] * T[2]));
  const forward = [R[6], R[7], R[8]], down = [R[3], R[4], R[5]];
  const toMiddle = dot(sub(camera.target, eye), forward);
  camera.fixed = { R, T, eye, lens: [fx, fy, cx, cy], width, height, active: true };
  camera.up = mul(down, -1);
  if (toMiddle > 0) camera.distance = toMiddle;
  camera.target = add(eye, mul(forward, camera.distance));
  const [e0, e1] = basis(camera.up), back = mul(forward, -1);
  camera.pitch = Math.asin(Math.max(-1, Math.min(1, dot(back, camera.up))));
  camera.yaw = Math.atan2(dot(back, e1), dot(back, e0));
}
// The near and far ends of what the depth shading colors: the 2nd and 98th percentiles of the centers in front.
function depthRange(s, R, T) {
  const n = s.count, every = Math.max(1, Math.floor(n / 8192)), z = [];
  for (let p = 0; p < n; p += every) {
    const d = R[6] * s.centers[p * 3] + R[7] * s.centers[p * 3 + 1] + R[8] * s.centers[p * 3 + 2] + T[2];
    if (d > 0.01) z.push(d);
  }
  if (z.length < 2) return [0, 1];
  z.sort((a, b) => a - b);
  return [z[Math.floor(z.length * 0.02)], z[Math.floor(z.length * 0.98)]];
}
