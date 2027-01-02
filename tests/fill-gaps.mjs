// Checks Ignore background and Fill gaps in Chrome, with WebGL2 and WebGPU: node tests/fill-gaps.mjs (Node 22 or later; CHROME names the browser).
import { runChecks } from "./chrome.mjs";

// Runs in the page. Three upright quads 5 away, 100 pixels a unit, in a 400 x 300 view: red, a gap of 10 pixels, blue, a gap of
// 40 pixels, green. A faint green one covers part of the narrow gap.
async function checks(webgl) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const C0 = 0.28209479177387814, W = 400, H = 300;
  const quad = (x0, x1, rgb, y0 = -0.8, y1 = 0.8, opacity = 12) => [x0, y0, 5, x1, y0, 5, x1, y1, 5, x0, y1, 5, Math.log(0.002), opacity, ...rgb.map(v => (v - 0.5) / C0)].join(" ");
  const names = [..."0123"].flatMap(k => ["x" + k, "y" + k, "z" + k]).concat("log_sigma", "opacity", "f_dc_0", "f_dc_1", "f_dc_2");
  const infos = { grid: 1, grid_sides: 1, sh_degree: 0, exponent: 2, grid_reach: 0, scene_units: 1, step: 0 };
  const ply = ["ply", "format ascii 1.0", "element soup_info 1", ...Object.keys(infos).map(n => `property float ${n}`), "element polygon 4",
    ...names.map(n => `property float ${n}`), "end_header", Object.values(infos).join(" "),
    quad(-1.05, -0.05, [0.9, 0.1, 0.1]), quad(0.05, 1.05, [0.1, 0.1, 0.9]), quad(1.45, 1.85, [0.1, 0.8, 0.1]), quad(-0.05, 0.05, [0.1, 0.9, 0.1], -0.4, -0.1, -0.2)].join("\n") + "\n";
  await open(new TextEncoder().encode(ply).buffer, "quads.ply");
  if ($("error").textContent) throw new Error($("error").textContent);
  const look = (x = 0) => {
    setSpin(false); // on since the file opened, it would leave this camera
    camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [x, 0, 0], eye: [-x, 0, 0], lens: [500, 500, W / 2, H / 2], width: W, height: H, active: true };
    dirty = true;
  };
  const shot = () => { const c = soupy.capture(); return c.getContext("2d").getImageData(0, 0, c.width, c.height).data; };
  const at = (d, x, y) => [...d.slice((y * W + x) * 4, (y * W + x) * 4 + 3)];
  const same = (a, b, where = () => true) => { let n = 0; for (let i = 0; i < W * H; i++) if (where(i % W, Math.floor(i / W)) && [0, 1, 2].some(k => Math.abs(a[i * 4 + k] - b[i * 4 + k]) > 1)) n++; return n; };
  const shots = fill => { settings.fill = 0; const off = shot(); settings.fill = fill; return [off, shot()]; };

  // How far what's filled is from what Laplace's equation has between the covered pixels, by many steps of relaxation: at most, on average, and how many there are.
  const laplace = (off, on, background) => {
    const empty = d => i => [0, 1, 2].every(k => Math.abs(d[i * 4 + k] - 255 * background[k]) < 6), before = empty(off), after = empty(on), color = Float64Array.from(off), gap = [];
    for (let i = 0; i < W * H; i++) if (before(i)) { gap.push(i); for (let k = 0; k < 3; k++) color[i * 4 + k] = 100; }
    for (let n = 0; n < 1200; n++) for (const i of gap) {
      const x = i % W, beside = [x > 0 && i - 1, x < W - 1 && i + 1, i >= W && i - W, i < W * (H - 1) && i + W].filter(q => q !== false);
      for (let k = 0; k < 3; k++) { let sum = 0; for (const q of beside) sum += color[q * 4 + k]; color[i * 4 + k] += 1.95 * (sum / beside.length - color[i * 4 + k]); }
    }
    let most = 0, sum = 0, n = 0;
    for (const i of gap) if (!after(i)) { n++; for (let k = 0; k < 3; k++) { const d = Math.abs(on[i * 4 + k] - color[i * 4 + k]); most = Math.max(most, d); sum += d / 3; } }
    return [most, sum / n, n];
  };

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  check("the slider starts at 4 and shows for soups", $("fill").value === "4" && settings.fill === 4 && $("fillOut").textContent === "4 px" && $("fill").parentElement.style.display !== "none");
  check("there's no option to fill only once the camera is still", !$("fillMoving") && !("fillMoving" in settings));
  const over = [];
  for (const [name, background] of [["black", [0, 0, 0]], ["magenta", [1, 0, 1]]]) {
    settings.background = background;
    look();
    await wait(600);
    const [off, on] = shots(8), l = at(on, 196, 150), m = at(on, 200, 150), r = at(on, 203, 150);
    check(`the gap shows ${name} without the fill`, at(off, 200, 150).every((v, k) => Math.abs(v - 255 * background[k]) < 3), at(off, 200, 150));
    check(`the gap fills over ${name}, red from the left`, l[0] > 160 && l[1] < 40 && l[2] < 100, l);
    check(`the gap fills over ${name}, blue from the right`, r[2] > 160 && r[1] < 40 && r[0] < 100, r);
    check(`and goes from one to the other over ${name}`, Math.abs(m[0] - m[2]) < 60 && Math.abs(m[0] + m[2] - 255) < 12, m);
    const faint = at(off, 200, 125);
    check(`what a springl covers a third of shows its own color over ${name}`, Math.abs(faint[0] - 25) < 4 && Math.abs(faint[1] - 230) < 4 && Math.abs(faint[2] - 25) < 4, faint);
    check(`the fill leaves what's covered over ${name}`, same(off, on, (x, y) => x > 196 && x < 203 && y > 115 && y < 135) === 0);
    settings.normalize = false;
    const trained = at(shots(8)[0], 200, 125), cover = (trained[1] - 255 * background[1]) / 230;
    settings.normalize = true;
    check(`with Ignore background off, ${name} shows through it`, cover > 0.25 && cover < 0.5 && Math.abs(trained[0] - (25 * cover + 255 * background[0] * (1 - cover))) < 5, trained);
    over.push(off);
    const gap = (x, y) => x > 190 && x < 210 && y > 65 && y < 235;
    check(`nothing else changes over ${name}`, same(off, on, (x, y) => !gap(x, y)) === 0, same(off, on, (x, y) => !gap(x, y)));
    const wide = shots(24)[1];
    check(`a larger radius closes the wide gap over ${name}`, at(wide, 312, 150)[2] > 150 && at(wide, 338, 150)[1] > 130 && at(wide, 325, 150)[1] > 80 && at(wide, 325, 150)[2] > 80, [at(wide, 315, 150), at(wide, 335, 150)]);
    const [far, mean, filled] = laplace(off, wide, background);
    check(`its colors are Laplace's over ${name}`, filled > 4000 && far <= 4 && mean <= 1.5, [far, mean, filled]);
    // Not on the right, where the 15 pixels left before the screen's edge are a gap at this radius.
    check(`the outer edges stay over ${name} at a larger radius`, same(off, wide, (x, y) => x < 90 || y < 65 || y > 235) === 0);
  }
  settings.background = [0, 0, 0];
  // Everywhere, a pixel is the springls' color whatever the background, or all background.
  let mixed = 0, own = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = at(over[0], x, y), b = at(over[1], x, y);
    if (a.every((v, k) => Math.abs(v - b[k]) <= 1)) own++;
    else if (Math.max(...a) > 5 || b[0] < 250 || b[2] < 250) mixed++;
  }
  check("no pixel mixes with the background", mixed === 0 && own > 20000, [mixed, own]);

  // A capture's camera in front of the narrow gap: its lines cross the gap, the quads and the empty space.
  const bare = shots(8)[1];
  setCapture(loadCameras(new TextEncoder().encode(JSON.stringify([{ position: [0, 0, 3], rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], width: 400, height: 300, fx: 300, fy: 300 }])).buffer, "cameras.json"));
  look();
  await wait(600);
  const [off, on] = shots(8);
  settings.frustums = false; showCapture(); settings.fill = 0;
  const none = shot();
  settings.frustums = true; showCapture();
  let lines = 0, changed = 0, smeared = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = at(off, x, y), n = at(none, x, y), b = at(on, x, y);
    if (a.some((v, k) => Math.abs(v - n[k]) > 2)) { lines++; if (a.some((v, k) => Math.abs(v - b[k]) > 1)) changed++; }
    else if (b[0] > 90 && b[1] > 90 && !at(bare, x, y).every((v, k) => Math.abs(v - b[k]) < 60)) smeared++;
  }
  check("the capture's camera shows", lines > 100, lines);
  check("the camera's lines aren't filled over", changed === 0, changed);
  check("the camera's colors don't spread", smeared === 0, smeared);
  setCapture(null);

  // When it fills: v.fill of each draw, the loop's included.
  const log = [], plain = renderer.draw;
  renderer.draw = v => { log.push(v.fill); plain.call(renderer, v); };
  const last = () => log[log.length - 1];
  const draws = async n => { const from = log.length; for (let t = 0; t < 5000 && log.length < from + n; t += 20) await wait(20); return log.length >= from + n; }; // a busy machine draws slowly
  settings.fill = 8;
  look(0.1);
  await wait(60);
  check("it fills right after the camera moves", log.length > 0 && log.every(f => f === 8), log);
  const moved = shot(), color = at(moved, 210, 150);
  check("the gap is filled in the picture while it moves", Math.max(...color) > 100, color);
  await wait(100);
  const settled = log.length;
  await wait(300);
  check("a still view isn't redrawn", log.length === settled, log.length - settled);
  log.length = 0;
  settings.opacity = 0.9; dirty = true;
  await wait(100);
  check("other settings keep the fill", log.length > 0 && log.every(f => f === 8), log);
  settings.opacity = 1;
  for (const name of ["outline", "cells"]) {
    settings[name] = true; dirty = true; await wait(100);
    check(`no fill with ${name}`, last() === 0, last());
    settings[name] = false;
  }
  settings.fill = 0; dirty = true; await wait(100);
  check("0 is off", last() === 0, last());
  settings.fill = 8;
  Object.assign(camera.fixed, { width: 480, height: 320 }); dirty = true;
  await wait(100);
  const c = soupy.capture(), middle = [...c.getContext("2d").getImageData(207, 150, 1, 1).data];
  check("it fills after a resize", c.width === 480 && last() === 8 && Math.max(...middle.slice(0, 3)) > 100, [c.width, last(), middle]);
  log.length = 0;
  settings.spin = true;
  // Orbiting leaves the fixed camera, so the canvas is the window's, at its pixel ratio: the radius is in the page's pixels.
  const orbiting = await draws(6), radius = Math.max(1, Math.round(8 * canvas.width / (canvas.clientWidth || canvas.width)));
  check("it fills while it orbits", orbiting && log.every(f => f === radius), [log.length, radius, ...new Set(log)]);
  settings.outline = true;
  await draws(2);
  check("no fill with outline while it orbits", last() === 0, last());
  settings.outline = false;
  settings.spin = false;
  return { done: done.length, failures };
}

await runChecks(checks);
