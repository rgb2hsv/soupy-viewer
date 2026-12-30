// Checks that a scene is drawn with less while the camera moves if that's too slow, and in full once it stops, in Chrome, with WebGL2 and WebGPU: node tests/adapt.mjs
import { runChecks } from "./chrome.mjs";

// Runs in the page.
async function checks(webgl) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (is, ms = 3000) => { for (let t = 0; t < ms && !is(); t += 10) await wait(10); return is(); };
  const W = 400, H = 300, C0 = 0.28209479177387814;
  const names = [..."0123"].flatMap(k => ["x" + k, "y" + k, "z" + k]).concat("log_sigma", "opacity", "f_dc_0", "f_dc_1", "f_dc_2");
  const quad = (corners, color, opacity = 50) => [...corners.flat(), Math.log(0.002), opacity, ...color.map(c => (c - 0.5) / C0)];
  const upright = (z, size = 2) => [[-size, -size, z], [size, -size, z], [size, size, z], [-size, size, z]];
  const fixed = () => { camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [0, 0, 0], eye: [0, 0, 0], lens: [500, 500, W / 2, H / 2], width: W, height: H, active: true }; };
  const show = async quads => {
    const infos = { grid: 1, grid_sides: 1, sh_degree: 0, exponent: 2, grid_reach: 0, scene_units: 1, step: 0 };
    const ply = ["ply", "format ascii 1.0", "element soup_info 1", ...Object.keys(infos).map(n => `property float ${n}`), `element polygon ${quads.length}`,
      ...names.map(n => `property float ${n}`), "end_header", Object.values(infos).join(" "), ...quads.map(q => q.join(" "))].join("\n") + "\n";
    await open(new TextEncoder().encode(ply).buffer, "quads.ply");
    if ($("error").textContent) throw new Error($("error").textContent);
    setSpin(false);
    settings.fill = 0;
    fixed();
  };
  const read = quality => {
    draw(quality);
    const c = document.createElement("canvas");
    c.width = canvas.width; c.height = canvas.height;
    c.getContext("2d").drawImage(canvas, 0, 0);
    return c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  };
  const at = (d, x, y) => [...d.slice((y * W + x) * 4, (y * W + x) * 4 + 3)].map(v => v / 255), like = (a, b) => a.every((v, k) => Math.abs(v - b[k]) < 0.02);
  const unsorted = { ...FullQuality, opaque: true };

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  if (!webgl) {
    const adapter = await navigator.gpu.requestAdapter();
    if (adapter.info.isFallbackAdapter) check("WebGPU on the CPU is only used if it's asked for", await createGpuRenderer(false) === null);
  }

  // The depth buffer: the nearer shows, whichever comes first in the file.
  const red = [0.9, 0.1, 0.1], green = [0.1, 0.8, 0.1];
  for (const nearFirst of [true, false]) {
    const near = quad(upright(4), red), far = quad(upright(6, 4), green);
    await show(nearFirst ? [near, far] : [far, near]);
    check(`the nearer shows (${nearFirst ? "first" : "last"} in the file)`, like(at(read(unsorted), 200, 150), red), at(read(unsorted), 200, 150));
  }
  // One that crosses another shows where it's nearer, not where its center is.
  await show([quad(upright(5), green), quad([[-2, -2, 3], [2, -2, 7.4], [2, 2, 7.4], [-2, 2, 3]], red)]);
  let d = read(unsorted);
  check("where two cross, each shows on its side", like(at(d, 100, 150), red) && like(at(d, 300, 150), green), `${at(d, 100, 150)} ${at(d, 300, 150)}`);
  // See-through ones are dithered: on average they look as they do when they're blended.
  await show([quad(upright(4), [1, 1, 1], -0.8), quad(upright(6, 4), green)]);
  const average = d => { const sum = [0, 0, 0]; for (let y = 100; y < 200; y++) for (let x = 150; x < 250; x++) at(d, x, y).forEach((v, k) => { sum[k] += v / 1e4; }); return sum; };
  const blended = average(read(FullQuality)), dithered = average(read(unsorted));
  check("a see-through one shows as much as when it's blended", blended.every((v, k) => Math.abs(v - dithered[k]) < 0.03), `${dithered} for ${blended}`);

  // Gsplats: the same, at their centers' depths.
  const splat = (z, size, color, opacity) => [0, 0, z, Math.log(size), Math.log(size), Math.log(0.01), 1, 0, 0, 0, opacity, ...color.map(c => (c - 0.5) / C0)];
  const showSplats = async splats => {
    const names = ["x", "y", "z", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3", "opacity", "f_dc_0", "f_dc_1", "f_dc_2"];
    await open(new TextEncoder().encode(["ply", "format ascii 1.0", `element vertex ${splats.length}`, ...names.map(n => `property float ${n}`), "end_header", ...splats.map(s => s.join(" "))].join("\n") + "\n").buffer, "splats.ply");
    if ($("error").textContent) throw new Error($("error").textContent);
    setSpin(false);
    fixed();
  };
  for (const nearFirst of [true, false]) {
    const near = splat(4, 3, red, 12), far = splat(6, 5, green, 12);
    await showSplats(nearFirst ? [near, far] : [far, near]);
    const got = average(read(unsorted));
    check(`gsplats: the nearer shows (${nearFirst ? "first" : "last"} in the file)`, scene.kind === "splats" && got[0] > 0.8 && got[1] < 0.2, got);
  }
  await showSplats([splat(4, 3, [0.9, 0.9, 0.9], -0.5), splat(5, 4, red, 0.3), splat(6, 5, green, 12)]);
  const over = average(read(FullQuality)), speckled = average(read(unsorted));
  check("see-through gsplats show as much as when they're blended", over.every((v, k) => Math.abs(v - speckled[k]) < 0.03), `${speckled} for ${over}`);
  for (const mode of [1, 2, 3]) {
    settings.mode = mode;
    const was = average(read(FullQuality)), is = average(read(unsorted));
    check(`and in shading ${mode}`, was.every((v, k) => Math.abs(v - is[k]) < 0.05), `${is} for ${was}`);
  }
  settings.mode = 0;
  await show([quad(upright(4), red)]);

  // Dithered, there are no harmonics.
  const drawIt = renderer.draw, bases = [];
  Object.assign(scene, { shDegree: 3 });
  settings.degree = 3;
  renderer.draw = v => { bases.push(v.bases); };
  draw(FullQuality);
  draw(unsorted);
  renderer.draw = drawIt;
  scene.shDegree = 0;
  check("dithered ones have no harmonics", bases[0] === 16 && bases[1] === 1, bases);

  // What the adapter does on made-up cards: cost gives what a frame of a quality takes.
  const run = (a, cost, frames, t = 0) => { for (let k = 0; k < frames; k++) { const ms = cost(a.quality); t += Math.max(ms, 16); a.took(a.quality, ms, t); } return t; };
  const a = createAdapter();
  run(a, () => 10, 100);
  check("a fast card draws everything", a.quality === FullQuality, a.quality.says);
  const pixels = q => (q.opaque ? 5 : 15) + 60 * q.scale ** 2;
  let t = run(a, pixels, 100);
  check("a slow one sorts nothing and draws fewer pixels", a.quality.opaque && a.quality.scale === 0.5 && !a.quality.plain, a.quality.says);
  check("as many as there's time for", pixels(a.quality) < Budget);
  t = run(a, q => pixels(q) / 10, 400, t);
  check("and everything again once there's time", a.quality === FullQuality, a.quality.says);
  const b = createAdapter();
  run(b, () => 80, 60);
  check("what doesn't help isn't left out", b.quality === FullQuality, b.quality.says);
  const c = createAdapter();
  run(c, q => 100 * q.scale ** 2, 100);
  check("only what helps is", !c.quality.opaque && !c.quality.plain && c.quality.scale === 0.5, c.quality.says);
  const m = createAdapter("mesh");
  run(m, q => 100 * q.scale ** 2, 100);
  check("a mesh only has fewer pixels", !m.quality.opaque && !m.quality.plain && m.quality.scale === 0.5, m.quality.says);
  const g = createAdapter("splats");
  run(g, () => 200, 1);
  run(g, q => q.opaque ? 100 * q.scale ** 2 : 200, 100);
  check("gsplats are dithered, and never plain", g.quality.opaque && !g.quality.plain && g.quality.scale === 0.5, g.quality.says);
  const e = createAdapter();
  run(e, () => 1000, 3);
  check("a very slow frame is enough to tell", e.quality !== FullQuality, e.quality.says);

  // While the camera moves, and once it stops. The adapter is made to have found this card slow.
  await show([quad(upright(4), red), quad(upright(6, 4), green)]);
  camera.fixed = null;
  const own = Object.getOwnPropertyDescriptor(adapter, "quality");
  const slow = { ...FullQuality, opaque: true, scale: 0.5, says: "less" };
  Object.defineProperty(adapter, "quality", { get: () => slow, configurable: true });
  adapter.took = () => {};
  dirty = true;
  await wait(300);
  const width = canvas.width, full = () => drawnWith === FullQuality && canvas.width === width, less = () => drawnWith === slow && Math.abs(canvas.width - width / 2) <= 1;
  check("still, everything is drawn", full(), drawnWith.says);
  let x = 400;
  const pointer = (type, more = {}) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX: x, clientY: 300, ...more }));
  view.setPointerCapture = () => {};
  const dragOn = async n => { for (let k = 0; k < n; k++) { x += 5; pointer("pointermove"); await wait(16); } };
  pointer("pointerdown");
  await dragOn(15);
  check("dragged, less is", less(), `${drawnWith.says} ${canvas.width}`);
  await until(full);
  check("everything while a drag is held still", full() && !!drag, drawnWith.says);
  await dragOn(15);
  check("and less as it goes on", less(), drawnWith.says);
  const shot = soupy.capture();
  check("a saved view has everything", shot.width === width, `${shot.width} ${width}`);
  await dragOn(5);
  pointer("pointerup");
  await until(full, 120);
  check("everything as soon as it's let go", full(), drawnWith.says);
  settings.spinSpeed = 30;
  setSpin(true);
  await until(less);
  check("Orbit draws less", less(), drawnWith.says);
  setSpin(false);
  await until(full, 120);
  check("and everything as soon as it's off", full(), drawnWith.says);
  settings.spinSpeed = 0;
  canvas.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 40 }));
  await until(less, 120);
  check("the wheel draws less", less(), drawnWith.says);
  await until(full);
  check("and everything after it", full(), drawnWith.says);
  settings.adapt = false;
  pointer("pointerdown");
  await dragOn(10);
  check("nothing is left out if it's turned off", full(), drawnWith.says);
  pointer("pointerup");
  settings.adapt = true;
  Object.defineProperty(adapter, "quality", own);

  // Meshes adapt too: fewer pixels as they move, and all of them after.
  await open(new TextEncoder().encode("ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n-1 -1 5\n1 -1 5\n0 1 5\n3 0 1 2\n").buffer, "mesh.ply");
  setSpin(false);
  camera.fixed = null;
  const half = { ...FullQuality, scale: 0.5, says: "half" };
  Object.defineProperty(adapter, "quality", { get: () => half, configurable: true });
  await wait(300);
  const across = canvas.width;
  settings.spinSpeed = 30;
  setSpin(true);
  await until(() => drawnWith === half);
  check("a moving mesh has fewer pixels", scene.kind === "mesh" && drawnWith === half && Math.abs(canvas.width - across / 2) <= 1, `${scene.kind} ${canvas.width} ${across}`);
  setSpin(false);
  await until(() => drawnWith === FullQuality, 120);
  check("and all of them once it stops", drawnWith === FullQuality && canvas.width === across, `${canvas.width} ${across}`);
  settings.spinSpeed = 0;
  Object.defineProperty(adapter, "quality", own);

  // Draws don't pile up behind a slow card.
  const real = Object.getOwnPropertyDescriptor(renderer, "waiting");
  Object.defineProperty(renderer, "waiting", { get: () => 2, configurable: true });
  let drew = 0;
  const drawReal = renderer.draw;
  renderer.draw = v => { drew++; drawReal.call(renderer, v); };
  dirty = true;
  await wait(200);
  check("no more than two at once", drew === 0, drew);
  Object.defineProperty(renderer, "waiting", real);
  await until(() => drew > 0);
  check("the next when one's done", drew > 0);
  return { done: done.length, failures };
}

await runChecks(checks);
