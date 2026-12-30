// Models (glTF): their nodes' matrices at a time of a clip, the order their parts are drawn in, and playing them.
"use strict";

// a times b, 4 x 4, by columns, as glTF has them.
function timesInto(out, a, b, bAt = 0) {
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r] * b[bAt + c * 4] + a[4 + r] * b[bAt + c * 4 + 1] + a[8 + r] * b[bAt + c * 4 + 2] + a[12 + r] * b[bAt + c * 4 + 3];
}
function matrixOf(out, [x, y, z], [qx, qy, qz, qw], [sx, sy, sz]) {
  out[0] = (1 - 2 * (qy * qy + qz * qz)) * sx; out[1] = 2 * (qx * qy + qz * qw) * sx; out[2] = 2 * (qx * qz - qy * qw) * sx; out[3] = 0;
  out[4] = 2 * (qx * qy - qz * qw) * sy; out[5] = (1 - 2 * (qx * qx + qz * qz)) * sy; out[6] = 2 * (qy * qz + qx * qw) * sy; out[7] = 0;
  out[8] = 2 * (qx * qz + qy * qw) * sz; out[9] = 2 * (qy * qz - qx * qw) * sz; out[10] = (1 - 2 * (qx * qx + qy * qy)) * sz; out[11] = 0;
  out[12] = x; out[13] = y; out[14] = z; out[15] = 1;
}
// A channel's value at a time, held before its first and after its last.
function sampleChannel({ times, values, size, kind, path }, time) {
  const last = times.length - 1, cubic = kind === "CUBICSPLINE", each = cubic ? 3 * size : size, middle = cubic ? size : 0;
  const at = k => Array.from(values.subarray(k * each + middle, k * each + middle + size));
  if (time <= times[0]) return at(0);
  if (time >= times[last]) return at(last);
  let low = 0, high = last;
  while (high - low > 1) { const k = (low + high) >> 1; if (times[k] <= time) low = k; else high = k; }
  if (kind === "STEP") return at(low);
  const span = times[high] - times[low], u = span > 0 ? (time - times[low]) / span : 0, a = at(low), b = at(high);
  let out;
  if (cubic) {
    const uu = u * u, uuu = uu * u;
    out = a.map((v, k) => (2 * uuu - 3 * uu + 1) * v + (uuu - 2 * uu + u) * span * values[low * each + 2 * size + k] + (3 * uu - 2 * uuu) * b[k] + (uuu - uu) * span * values[high * each + k]);
  } else if (path === "rotation") {
    let c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    const turn = c < 0 ? -1 : 1; // the short way around
    c = Math.min(1, Math.abs(c));
    const angle = Math.acos(c), s = Math.sin(angle), from = s > 1e-4 ? Math.sin((1 - u) * angle) / s : 1 - u, to = turn * (s > 1e-4 ? Math.sin(u * angle) / s : u);
    out = a.map((v, k) => from * v + to * b[k]);
  } else out = a.map((v, k) => v + (b[k] - v) * u);
  if (path === "rotation") { const l = Math.hypot(...out) || 1; out = out.map(v => v / l); }
  return out;
}

// Writes the model's `pose` for a time of one of its clips, or as it stands without one (null): 3 rows of a matrix for each node, then for each
// joint of each skin; the weights of the nodes' targets; and 4 texels a light.
function poseModel(model, clip, time) {
  const moved = new Map();
  if (clip) for (const c of clip.channels) {
    let own = moved.get(c.node);
    if (!own) moved.set(c.node, own = {});
    own[c.path] = sampleChannel(c, time);
  }
  const { pose, nodes, order, parents } = model, world = model.world || (model.world = nodes.map(() => new Float64Array(16))), local = new Float64Array(16);
  const rows = (at, m) => { for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) pose[at * 4 + r * 4 + c] = m[c * 4 + r]; };
  for (const i of order) {
    const n = nodes[i], own = moved.get(i) || {};
    if (n.matrix && !(own.translation || own.rotation || own.scale)) for (let k = 0; k < 16; k++) local[k] = n.matrix[k];
    else matrixOf(local, own.translation || n.t, own.rotation || n.r, own.scale || n.s);
    if (parents[i] >= 0) timesInto(world[i], world[parents[i]], local); else world[i].set(local);
    rows(i * 3, world[i]);
    if (n.weights) pose.set(own.weights || n.weights, (model.lightsAt - model.weightTexels + n.weightsAt) * 4);
  }
  for (const { joints, inverse, matrixAt } of model.skins) joints.forEach((j, k) => {
    if (inverse) timesInto(local, world[j], inverse, k * 16); else local.set(world[j]);
    rows(matrixAt + k * 3, local);
  });
  model.lights.forEach(({ node, type, color, range, cone }, k) => {
    // They shine along their nodes' -z.
    const m = world[node], z = Math.hypot(m[8], m[9], m[10]) || 1;
    pose.set([m[12], m[13], m[14], type, -m[8] / z, -m[9] / z, -m[10] / z, range, ...color, 0, ...cone, 0, 0], (model.lightsAt + 4 * k) * 4);
  });
  model.version++;
}

// The same for drawing, only if anything has moved since.
function poseIfMoved(model, clip, time) {
  if (model.version && model.posedClip === clip && (!clip || model.posedTime === time)) return;
  poseModel(model, clip, time);
  Object.assign(model, { posedClip: clip, posedTime: time });
}

// Where a corner of a draw is in the pose, as the vertex shaders have it.
function placeCorner(model, d, corner, out) {
  const { pose, morphs } = model, f = model.floats || (model.floats = new Float32Array(model.corners)), o = corner * 13, p = [f[o], f[o + 1], f[o + 2]];
  if (d.targets) {
    const v = new Uint32Array(model.deform, corner * DeformBytes + 16, 1)[0];
    for (let t = 0; t < d.targets; t++) {
      const w = pose[d.weightsAt * 4 + t], from = (d.morphAt + (t * d.vertices + v) * 3) * 4;
      if (w) for (let a = 0; a < 3; a++) p[a] += w * morphs[from + a];
    }
  }
  const add = (at, w) => { for (let r = 0; r < 3; r++) { const m = (at + r) * 4; out[r] += w * (pose[m] * p[0] + pose[m + 1] * p[1] + pose[m + 2] * p[2] + pose[m + 3]); } };
  out[0] = out[1] = out[2] = 0;
  if (!d.skinned) return add(d.matrixAt, 1);
  const e = new Uint16Array(model.deform, corner * DeformBytes, 8);
  for (let k = 0; k < 4; k++) if (e[4 + k]) add(d.matrixAt + 3 * e[k], e[4 + k] / 65535);
}

// A skin moves its corners by its joints, and not by its node. So the mean of a draw's corners, for sorting it, is a sum over the joints: for each, the
// mean of the corners' places times their weights for it, and of the weights.
function findPulls(model) {
  const f = new Float32Array(model.corners);
  for (const d of model.draws) if (d.skinned) {
    const every = Math.max(1, Math.floor(d.count / 3000)), n = Math.ceil(d.count / every), pulls = new Map();
    for (let k = 0; k < d.count; k += every) {
      const o = (d.first + k) * 13, e = new Uint16Array(model.deform, (d.first + k) * DeformBytes, 8);
      for (let j = 0; j < 4; j++) if (e[4 + j]) {
        const w = e[4 + j] / 65535 / n, sum = pulls.get(e[j]) || [0, 0, 0, 0];
        pulls.set(e[j], [sum[0] + w * f[o], sum[1] + w * f[o + 1], sum[2] + w * f[o + 2], sum[3] + w]);
      }
    }
    d.pulls = [...pulls].map(([joint, sum]) => [d.matrixAt + 3 * joint, ...sum]);
  }
}

// The size of a model's box, by some of its corners as it's posed.
function sizeOf(model) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity], p = [0, 0, 0], every = Math.max(1, Math.floor(model.draws.reduce((n, d) => n + d.count, 0) / 20000));
  for (const d of model.draws) for (let k = 0; k < d.count; k += every) {
    placeCorner(model, d, d.first + k, p);
    if (p.every(Number.isFinite)) for (let a = 0; a < 3; a++) { low[a] = Math.min(low[a], p[a]); high[a] = Math.max(high[a], p[a]); }
  }
  return low[0] <= high[0] ? Math.hypot(...sub(high, low)) : 0;
}

// What framing it, its lines' width and the depth shading go by, as it is when its first clip starts: its box, a typical edge, and some of its corners.
// If it's tiny then, as one that grows from nothing is, as it is at its largest.
function measureModel(s) {
  const { model } = s, low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity], p = [0, 0, 0], q = [0, 0, 0], edges = [], centers = [], clip = model.clips[0] || null;
  findPulls(model);
  let at = 0;
  if (clip && clip.duration > 0) {
    const sizes = Array.from({ length: 9 }, (_, k) => { poseModel(model, clip, clip.duration * k / 8); return sizeOf(model); }), most = Math.max(...sizes);
    if (sizes[0] < 0.1 * most) at = clip.duration * sizes.indexOf(most) / 8;
  }
  poseModel(model, clip, at);
  const total = model.draws.reduce((n, d) => n + d.count, 0), every = 3 * Math.max(1, Math.floor(total / 600000)), some = Math.max(1, Math.floor(total / every / 20000));
  let seen = 0;
  for (const d of model.draws) for (let k = 0; k < d.count; k += every) for (let c = 0; c < Math.min(3, d.count - k); c++) {
    placeCorner(model, d, d.first + k + c, p);
    if (!p.every(Number.isFinite)) continue;
    for (let a = 0; a < 3; a++) { if (p[a] < low[a]) low[a] = p[a]; if (p[a] > high[a]) high[a] = p[a]; }
    if (c === 0 && seen++ % some === 0) centers.push(...p);
    if (c === 1 && d.topology === 0) edges.push(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
    [q[0], q[1], q[2]] = p;
  }
  if (!centers.length) throw new Error(`${s.name} has no corner that's anywhere`);
  edges.sort((a, b) => a - b);
  s.centers = new Float32Array(centers);
  s.count = centers.length / 3;
  s.bounds = { low, high, mid: low.map((v, a) => (v + high[a]) / 2), size: Math.hypot(...sub(high, low)) || 1 };
  s.edge = edges[edges.length >> 1] || s.bounds.size / 100;
}

// The draws of a view: those that are opaque or cut out, by material, then the see-through ones, far to near. Shadings but
// Color are opaque, and so are the see-through ones that are dithered.
function orderDraws(model, v) {
  const blends = v.mode === 0 && !v.opaque, through = d => blends && model.materials[d.material].mode === 2, m = model.pose;
  if (!model.solid || model.solidMode !== blends) {
    model.solidMode = blends;
    model.solid = model.draws.filter(d => !through(d)).sort((a, b) => a.material - b.material);
    model.through = model.draws.filter(through);
  }
  const depth = d => {
    let z = v.T[2];
    for (const [matrix, x, y, zz, w] of d.pulls || [[d.matrixAt, ...d.center, 1]])
      for (let r = 0, at = matrix * 4; r < 3; r++, at += 4) z += v.R[6 + r] * (m[at] * x + m[at + 1] * y + m[at + 2] * zz + m[at + 3] * w);
    return z;
  };
  const far = model.through.map(d => [depth(d), d]).sort((a, b) => b[0] - a[0]).map(([, d]) => d);
  return { solid: model.solid, through: far };
}
// Whether a draw's matrix turns it inside out, which turns its triangles around. A skin's joints say it for all of it.
function mirrored(model, d) {
  const m = model.pose, a = d.matrixAt * 4;
  return m[a] * (m[a + 5] * m[a + 10] - m[a + 6] * m[a + 9]) - m[a + 1] * (m[a + 4] * m[a + 10] - m[a + 6] * m[a + 8]) + m[a + 2] * (m[a + 4] * m[a + 9] - m[a + 5] * m[a + 8]) < 0;
}

// Playing: which clip, how far in it is in seconds, and how fast it goes.
const playback = { clip: 0, time: 0, playing: true, speed: 1 };
const clipOf = s => s && s.kind === "model" && s.model.clips[playback.clip] || null;
function startPlaying(s) {
  Object.assign(playback, { clip: 0, time: 0, playing: !matchMedia("(prefers-reduced-motion: reduce)").matches });
  $("clip").replaceChildren(...(s && s.kind === "model" ? s.model.clips : []).map((c, i) => new Option(c.name, i)));
  $("animation").style.display = clipOf(s) ? "" : "none";
  showPlayback(clipOf(s));
}
function showPlayback(clip = clipOf(scene)) {
  const duration = clip ? clip.duration : 0;
  $("play").textContent = playback.playing ? "Pause" : "Play";
  $("clipTime").max = duration || 1;
  $("clipTime").value = playback.time;
  $("clipTimeOut").textContent = `${playback.time.toFixed(1)} s`;
  $("clipTimeOut").title = `of ${duration.toFixed(1)} s`;
}
const plays = () => { const clip = clipOf(scene); return Boolean(clip && playback.playing && clip.duration > 0 && playback.speed > 0); };
// On by dt seconds, around to its start at its end.
function play(dt) {
  const clip = clipOf(scene);
  if (!plays()) return;
  playback.time = (playback.time + dt * playback.speed) % clip.duration;
  if (playback.time < 0) playback.time += clip.duration;
  showPlayback();
  dirty = true;
}
