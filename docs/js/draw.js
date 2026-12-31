// Drawing: what each frame is drawn with, and when there is something new to draw.
"use strict";

const settings = { mode: 0, outline: false, lineWidth: -1, pointSize: 0, pointShape: 0, spin: false, spinSpeed: 5, normalize: true, fill: 4, seams: 20, frustums: true, depthFrustums: false, frustumSize: 0, orbitPath: false, cells: false, harmonics: true, degree: 3, overflow: true, opacity: 1, blur: 0.3, background: [0, 0, 0], scale: 1, adapt: true, cull: true,
  lineColor: null, environment: true, meshletOutline: true, uvGrid: false, uvCells: 16, lodAuto: true, lodError: 1, lodLevel: 0, lodSweep: false };
// `dirty` when the view has to be drawn again now, `grown` when it's only that more of its file has come.
let renderer = null, scene = null, dirty = true, grown = false, frames = [];

function resize(scale) {
  const box = $("view").getBoundingClientRect();
  if (camera.fixed && camera.fixed.active && !camera.fixed.photo) {
    const { width, height } = camera.fixed, fit = Math.min(1, box.width / width, box.height / height);
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    canvas.style.width = `${width * fit}px`;
    canvas.style.height = `${height * fit}px`;
    return;
  }
  // A phone's pixels are so small that 2 across one of the page's are enough, and 3 take more than twice the work.
  const screen = window.devicePixelRatio || 1, ratio = (PhoneLayout.matches ? Math.min(screen, 2) : screen) * settings.scale * scale;
  const w = Math.max(1, Math.round(box.width * ratio)), h = Math.max(1, Math.round(box.height * ratio));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  canvas.style.width = `${box.width}px`;
  canvas.style.height = `${box.height}px`;
}

// The view's pose and its lens (fx, fy, cx, cy) in the canvas's pixels.
function projection() {
  const W = canvas.width, H = canvas.height, fixed = camera.fixed && camera.fixed.active ? camera.fixed : null;
  if (fixed && fixed.photo) return { ...fixed, lens: photoLens(fixed.photo, W, H) };
  if (fixed) return fixed;
  const f = 0.5 * H / Math.tan(camera.fov * Math.PI / 360);
  return { ...pose(), lens: [f, f, 0.5 * W, 0.5 * H] };
}

// The wireframe's color until one is picked: black on meshlets, whose triangles have colors of their own.
const lineColorAtFirst = s => s && s.kind === "meshlets" ? [0, 0, 0] : [0.35, 0.85, 1];
const showLineColor = () => { $("lineColor").value = `#${(settings.lineColor || lineColorAtFirst(scene)).map(v => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`; };
// Whether there's an environment map to show in place of the background's color, which needs what the scene covers to be known at the end.
const hasEnvironment = s => !!(s && s.kind === "model" && s.model.environment && renderer.keepsCoverage);
function showBackground() {
  $("environmentRow").style.display = hasEnvironment(scene) ? "" : "none";
  $("background").disabled = settings.environment && hasEnvironment(scene);
}

const DitherBlur = 1; // the least blur of a dithered picture, in the canvas's pixels: less leaves more grain, and more loses more detail than grain
// Gaps fill once the view has been the same for this long, in milliseconds, unless they fill in every frame.
const SeamReach = 48, SeamHold = 1; // how far a seam's blend reaches away from edges, and at one, in the page's pixels
let seamsLeft = false; // whether the last draw left them for when the camera is still
let inView = null; // how many quads or Gaussians the last draw had left, of those that a tree was made for
// `still`: whether the view has been the same for a while, and so its quads' seams are blended.
function draw(quality = FullQuality, still = true) {
  if (!renderer) return;
  resize(quality.scale);
  const W = canvas.width, H = canvas.height;
  const { R, T, eye, lens } = projection();
  const s = scene, soup = s && s.kind === "soup", meshlets = s && s.kind === "meshlets";
  if (meshlets) {
    if (!lodCamera.frozen) Object.assign(lodCamera, { eye: [...eye], scale: lens[1] });
    chooseMeshlets(s, settings.lodAuto ? { eye: lodCamera.eye, scale: lodCamera.scale, near: s.bounds.size * 2.5e-4, threshold: settings.lodError } : { level: settings.lodLevel });
    showDrawn(s);
  }
  // The radius in the canvas's pixels: the slider's is in the page's.
  const fills = soup && renderer.keepsCoverage && settings.fill > 0 && !settings.outline && !settings.cells;
  // Only a soup's own colors: its shading isn't what it was trained to look like, and lines would blur with it. In the canvas's
  // pixels, as it was in the photos'.
  const mode = settings.mode;
  showLegend();
  showAttribution();
  const dithers = quality.opaque && s && (soup || s.kind === "splats" || mode === 0 && seesThrough(s));
  const blurs = soup && renderer.keepsCoverage && mode === 0 && !settings.outline && !settings.cells;
  // Quads' own colors, sorted: without all of what they're trained with, there's more between them than seams.
  const seams = soup && renderer.blendsSeams && settings.seams > 0 && mode === 0 && !settings.outline && !settings.cells && !quality.opaque && !quality.plain;
  const perPixel = W / (canvas.clientWidth || W);
  seamsLeft = seams && !still;
  const view = {
    seams: seams && still ? settings.seams / 255 : 0, seamReach: SeamReach * perPixel, seamHold: SeamHold * perPixel,
    normalize: soup && settings.normalize,
    opaque: dithers,
    pictureBlur: dithers && renderer.keepsCoverage && !settings.outline && !settings.cells ? Math.max(blurs ? s.pictureBlur : 0, DitherBlur) : blurs ? s.pictureBlur * quality.scale : 0,
    fill: fills ? Math.max(1, Math.round(settings.fill * W / (canvas.clientWidth || W))) : 0,
    cut: meshlets ? s.cut : null, meshletWidth: meshlets && settings.meshletOutline ? OutlineRatio * lineWidthOf(s) : 0,
    uvCells: meshlets && s.hasUvs && settings.uvGrid ? settings.uvCells : 0,
    R, T, eye, lens, W, H, background: settings.background, mode, outline: settings.outline && !(meshlets && s.hasUvs && settings.uvGrid),
    partial: soup && s.partial, cells: soup && settings.cells, blend: soup && s.blend && !quality.plain, overflow: settings.overflow && !quality.plain, opacity: settings.opacity, blur: settings.blur,
    sigma: soup ? s.sigma : 1, exponent: soup ? s.exponent : 2, centered: soup && s.centered, beyond: soup ? s.beyond : 0, j: soup ? s.j : [1, 1, 1],
    bases: s && settings.harmonics && !quality.opaque && !quality.plain ? (Math.min(settings.degree, s.shDegree) + 1) ** 2 : 1, shTexels: s && s.shTexels || 0,
    depthRange: s && mode === 3 ? depthRange(s, R, T) : soup && mode === QuadViews.area ? areaRange(s) : [0, 1],
    linePixels: 2 * W / (canvas.clientWidth || W), // 2 of the page's pixels
    lineColor: settings.lineColor || lineColorAtFirst(s), environment: settings.environment && hasEnvironment(s),
    near: s ? s.bounds.size * 1e-3 : capture ? capture.size * 1e-3 : 0.01, lineWidth: lineWidthOf(s), pointRadius: pointRadiusOf(s), pointShape: settings.pointShape, hasColors: !!(s && s.hasColors), overStep: s && s.overStep || 1 / 255,
  };
  if (s && s.kind === "model") poseIfMoved(s.model, clipOf(s), playback.time);
  view.visible = settings.cull && s && s.bvh ? visibleLeaves(s, view, view.opaque) : null; // null: all
  inView = view.visible ? view.visible.count : null;
  renderer.draw(view);
}

// The camera the meshlets are chosen for: the view's, until it's frozen.
const lodCamera = { eye: [0, 0, 0], scale: 1, frozen: false };
// Sweeping: the levels from the finest to the coarsest and back, a second each. The phase is in levels, up to 2 (levels - 1).
let sweepPhase = 0;
function sweep(dt) {
  if (!settings.lodSweep || !scene || scene.kind !== "meshlets" || scene.levels < 2) return;
  const top = scene.levels - 1;
  sweepPhase = (sweepPhase + dt) % (2 * top);
  const step = Math.floor(sweepPhase), level = step <= top ? step : 2 * top - step;
  if (level !== settings.lodLevel) { settings.lodLevel = level; showLod(); dirty = true; }
}

let drawnWith = FullQuality, doneAt = 0; // the last draw's quality, and when the last that's done was
// What the last frame looked from and how large it was, and when that last changed.
const looked = { was: "", changedAt: -Infinity };
function stillSince(now) {
  const { R, T, eye } = projection(), box = $("view").getBoundingClientRect(), is = [...R, ...T, ...eye, camera.fov, box.width, box.height, window.devicePixelRatio, settings.scale].join();
  if (is !== looked.was) { looked.was = is; looked.changedAt = now; }
  return looked.changedAt;
}
let lastFrame = null, drewAt = 0, busyAt = 0; // the last draw's start, and when the GPU was last seen at it
function loop(now) {
  const dt = lastFrame == null ? 0 : Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  if (settings.spin && (scene || capture) && !drag) {
    // Around the up axis, as dragging turns it; it leaves the URL's camera for the orbit.
    if (camera.fixed) camera.fixed.active = false;
    camera.yaw -= settings.spinSpeed * Math.PI / 180 * dt;
    dirty = true;
  }
  move(dt);
  sweep(dt);
  play(dt);
  // More of a file that's still coming shows every 100 ms, or once the GPU has been free twice as long as the last draw took, so that
  // a slow one doesn't hold up the file.
  if (renderer.busy) busyAt = now;
  if (grown && now - drewAt > 100 && now - busyAt > 2 * (busyAt - drewAt)) dirty = true;
  // Once the camera stops, all that was left out while it moved is drawn.
  const moving = adapts(now), quality = moving ? adapter.quality : FullQuality;
  if (quality === FullQuality && drawnWith !== FullQuality) dirty = true;
  const still = now - stillSince(now) >= Settled;
  if (still && seamsLeft) dirty = true;
  // At most one draw waits for another: more would only fall behind the camera.
  if (dirty && renderer.waiting < 2) {
    dirty = grown = false;
    drewAt = busyAt = now;
    drawnWith = quality;
    const from = performance.now();
    try { draw(quality, still); } catch (e) { console.error(e); $("error").textContent = e.message; }
    renderer.done().then(() => {
      const end = performance.now();
      if (moving) adapter.took(quality, end - Math.max(from, doneAt), end);
      doneAt = end;
    });
    frames.push(now);
    while (frames.length && frames[0] < now - 1000) frames.shift();
    showStats();
  }
  requestAnimationFrame(loop);
}
