// Checks Ignore background and Fill gaps in Chrome, with WebGL2 and WebGPU: node tests/fill-gaps.mjs (Node 22 or later; CHROME names the browser).
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const page = readFileSync(new URL("../docs/index.html", import.meta.url));
const server = createServer((q, r) => {
  if (q.url.startsWith("/?")) r.writeHead(200, { "content-type": "text/html" }).end(page);
  else r.writeHead(404).end();
}).listen(0, "127.0.0.1");
await new Promise(r => server.once("listening", r));
const sleep = ms => new Promise(r => setTimeout(r, ms));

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
    camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [x, 0, 0], eye: [-x, 0, 0], lens: [500, 500, W / 2, H / 2], width: W, height: H, active: true };
    dirty = true;
  };
  const shot = () => { const c = soupy.capture(); return c.getContext("2d").getImageData(0, 0, c.width, c.height).data; };
  const at = (d, x, y) => [...d.slice((y * W + x) * 4, (y * W + x) * 4 + 3)];
  const same = (a, b, where = () => true) => { let n = 0; for (let i = 0; i < W * H; i++) if (where(i % W, Math.floor(i / W)) && [0, 1, 2].some(k => Math.abs(a[i * 4 + k] - b[i * 4 + k]) > 1)) n++; return n; };
  const shots = fill => { settings.fill = 0; const off = shot(); settings.fill = fill; return [off, shot()]; };

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  check("the slider starts at 12 and shows for soups", $("fill").value === "12" && settings.fill === 12 && $("fillOut").textContent === "12 px" && $("fill").parentElement.style.display !== "none");
  const every = $("fillMoving");
  check("filling every frame starts off and shows for soups", every && !every.checked && settings.fillMoving === false && every.parentElement.style.display !== "none");
  const over = [];
  for (const [name, background] of [["black", [0, 0, 0]], ["magenta", [1, 0, 1]]]) {
    settings.background = background;
    look();
    await wait(600);
    const [off, on] = shots(8), l = at(on, 197, 150), r = at(on, 202, 150);
    check(`the gap shows ${name} without the fill`, at(off, 200, 150).every((v, k) => Math.abs(v - 255 * background[k]) < 3), at(off, 200, 150));
    check(`the gap fills over ${name}, red from the left`, l[0] > 200 && l[1] < 40 && l[2] < 60, l);
    check(`the gap fills over ${name}, blue from the right`, r[2] > 200 && r[1] < 40 && r[0] < 60, r);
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
    check(`a larger radius closes the wide gap over ${name}`, at(wide, 315, 150)[2] > 200 && at(wide, 335, 150)[1] > 180, [at(wide, 315, 150), at(wide, 335, 150)]);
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
  check("no fill right after the camera moves", log.length > 0 && log.every(f => f === 0), log);
  await wait(600);
  check("the fill comes once it stops", last() === 8, log);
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
  await wait(600);
  const c = soupy.capture(), middle = [...c.getContext("2d").getImageData(207, 150, 1, 1).data];
  check("it fills after a resize", c.width === 480 && last() === 8 && middle[0] > 200, [c.width, last(), middle]);
  log.length = 0;
  settings.spin = true;
  await wait(500);
  check("no fill while it orbits", log.length > 5 && log.every(f => f === 0), log.length);
  settings.spin = false;
  await wait(600);
  check("the fill comes once the orbit stops", last() > 0, last());

  // Filling every frame, set as a click does.
  if (every) every.click();
  look();
  await wait(600);
  log.length = 0;
  look(0.1);
  await wait(60);
  check("every frame: it fills right after the camera moves", log.length > 0 && log.every(f => f === 8), log);
  const moved = shot(), color = at(moved, 210, 150);
  check("every frame: the gap is filled in the picture", Math.max(...color) > 200, color);
  await wait(400);
  log.length = 0;
  await wait(300);
  check("every frame: a still view isn't redrawn", log.length === 0, log.length);
  settings.spin = true;
  check("every frame: it fills while it orbits", await draws(6) && log.every(f => f === 8), [log.length, ...new Set(log)]);
  settings.outline = true;
  await draws(2);
  check("every frame: no fill with outline", last() === 0, last());
  settings.outline = false;
  if (every) every.click();
  await draws(2);
  check("turned off, it waits for the camera again", last() === 0, last());
  settings.spin = false;
  return { done: done.length, failures };
}

async function run(name) {
  const profile = mkdtempSync(join(tmpdir(), "fill-gaps-"));
  const chrome = spawn(process.env.CHROME || "google-chrome", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1200,800", "--no-first-run",
    "--ignore-gpu-blocklist", "--enable-unsafe-webgpu", "--use-angle=gl-egl", "--use-webgpu-adapter=default", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  let socket;
  try {
    const port = await new Promise((resolve, reject) => {
      let text = "";
      chrome.stderr.on("data", d => { text += d; const m = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(text); if (m) resolve(m[1]); });
      chrome.once("error", reject);
      chrome.once("exit", () => reject(new Error(`Chrome didn't start: ${text}`)));
    });
    const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === "page");
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise(r => { socket.onopen = r; });
    const waiting = new Map(), errors = [];
    let id = 0;
    socket.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id) waiting.get(m.id)(m);
      else if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) errors.push(m.params.args.map(a => a.value || a.description).join(" "));
      else if (m.method === "Log.entryAdded" && m.params.entry.level !== "info" && !/404/.test(m.params.entry.text)) errors.push(m.params.entry.text);
    };
    const send = (method, params = {}) => new Promise(r => { waiting.set(++id, r); socket.send(JSON.stringify({ id, method, params })); });
    const evaluate = async expression => {
      const { result } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    await send("Runtime.enable");
    await send("Log.enable");
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/?renderer=${name}` });
    for (let i = 0; i < 100 && !await evaluate("!!window.soupy").catch(() => false); i++) await sleep(100);
    const { done, failures } = await evaluate(`(${checks})(${name === "webgl"})`);
    return { name, done, failures: [...failures, ...errors.slice(0, 5).map(e => `the console: ${e}`)] };
  } catch (e) {
    return { name, done: 0, failures: [e.stack] };
  } finally {
    if (socket) socket.close();
    const gone = new Promise(r => chrome.once("close", r));
    if (chrome.exitCode === null && chrome.kill()) await gone;
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

for (const { name, done, failures } of await Promise.all(["webgl", "webgpu"].map(run))) {
  console.log(`${name}: ${failures.length ? "FAILED" : "passed"} (${done} checks)`);
  for (const f of failures) console.log(`  ${f}`);
  if (failures.length) process.exitCode = 1;
}
server.close();
