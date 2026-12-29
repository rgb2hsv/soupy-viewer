// Checks that a soup's picture is blurred as its file says it was trained to be, in Chrome, with WebGL2 and WebGPU: node tests/picture-blur.mjs
import { readFileSync } from "node:fs";
import { crc32, inflateRawSync } from "node:zlib";
import { runChecks } from "./chrome.mjs";

// blended.zsoup, with a pictureBlur in its info.
function zsoupWithBlur(pictureBlur) {
  const zip = readFileSync(new URL("blended.zsoup", import.meta.url)), files = [];
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  for (let at = zip.readUInt32LE(end + 16), n = zip.readUInt16LE(end + 10); n > 0; n--) {
    const [size, name, extra, comment] = [zip.readUInt32LE(at + 20), ...[28, 30, 32].map(o => zip.readUInt16LE(at + o))], local = zip.readUInt32LE(at + 42);
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28), data = zip.subarray(from, from + size);
    files.push({ name: zip.toString("utf8", at + 46, at + 46 + name), data: zip.readUInt16LE(at + 10) ? inflateRawSync(data) : data });
    at += 46 + name + extra + comment;
  }
  const gltf = files.find(f => f.name.endsWith(".gltf")), json = JSON.parse(gltf.data);
  json.extensions.GSOUP_springl_atlas.info.pictureBlur = pictureBlur;
  gltf.data = Buffer.from(JSON.stringify(json));
  const parts = [], central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const both = Buffer.alloc(26); // what the two headers share
    both.writeUInt16LE(20, 0);
    both.writeUInt32LE(crc32(data), 10);
    both.writeUInt32LE(data.length, 14);
    both.writeUInt32LE(data.length, 18);
    both.writeUInt16LE(name.length, 22);
    const last = Buffer.alloc(14);
    last.writeUInt32LE(offset, 10);
    parts.push(Buffer.from([0x50, 0x4b, 3, 4]), both, Buffer.from(name), data);
    central.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), both, last, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central), tail = Buffer.alloc(22);
  tail.writeUInt32LE(0x06054b50, 0);
  tail.writeUInt16LE(files.length, 8);
  tail.writeUInt16LE(files.length, 10);
  tail.writeUInt32LE(directory.length, 12);
  tail.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, tail]).toString("base64");
}

// Runs in the page. Upright quads 5 away, 100 pixels a unit, in a 400 x 300 view: a checkerboard of 16 x 16 cells that leaves the view on
// the left, a gap of 6 pixels, a blue quad and a faint green one.
async function checks(webgl, zsoups) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const C0 = 0.28209479177387814, W = 400, H = 300, N = 16;
  const names = [..."0123"].flatMap(k => ["x" + k, "y" + k, "z" + k]).concat("log_sigma", "opacity", Array.from({ length: N * N * 3 }, (_, i) => `f_dc_${i}`));
  const quad = (x0, x1, colorOf, opacity = 12) => [x0, -0.8, 5, x1, -0.8, 5, x1, 0.8, 5, x0, 0.8, 5, Math.log(0.002), opacity,
    ...Array.from({ length: N * N * 3 }, (_, i) => (colorOf(Math.floor(i / 3), i % 3) - 0.5) / C0)].join(" ");
  const quads = [quad(-2.4, 0, (cell, ch) => ((cell % N) + Math.floor(cell / N)) % 2 ? [0.9, 0.7, 0.2][ch] : 0.1), quad(0.06, 0.8, (_, ch) => [0.1, 0.1, 0.9][ch]), quad(1, 1.6, (_, ch) => [0.1, 0.9, 0.1][ch], -0.2)];
  const show = async (buffer, name) => {
    await open(buffer, name);
    if ($("error").textContent) throw new Error($("error").textContent);
    settings.fill = 0;
    setSpin(false); // on since the file opened, it would leave this camera
    camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [0, 0, 0], eye: [0, 0, 0], lens: [500, 500, W / 2, H / 2], width: W, height: H, active: true };
    dirty = true;
    await wait(300);
  };
  const showPly = info => {
    const infos = { grid: N, grid_sides: 1, sh_degree: 0, exponent: 2, grid_reach: 0, scene_units: 1, step: 0, ...info };
    const ply = ["ply", "format ascii 1.0", "element soup_info 1", ...Object.keys(infos).map(n => `property float ${n}`), `element polygon ${quads.length}`,
      ...names.map(n => `property float ${n}`), "end_header", Object.values(infos).join(" "), ...quads].join("\n") + "\n";
    return show(new TextEncoder().encode(ply).buffer, "blur.ply");
  };
  const shot = (given = {}) => {
    const before = Object.fromEntries(Object.keys(given).map(k => [k, settings[k]]));
    Object.assign(settings, given);
    const c = soupy.capture(), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    Object.assign(settings, before);
    return d;
  };
  const most = (a, b, where = () => true) => {
    let worst = 0;
    for (let i = 0; i < a.length; i++) if (i % 4 < 3 && where((i >> 2) % W, Math.floor((i >> 2) / W))) worst = Math.max(worst, Math.abs(a[i] - b[i]));
    return worst;
  };
  // A picture blurred by hand: at the borders, over what's in it.
  const blurred = (d, sigma) => {
    const reach = Math.ceil(4 * sigma), along = (from, length, stride) => {
      const to = new Float64Array(from.length);
      for (let i = 0; i < from.length; i++) {
        const at = Math.floor(i / stride) % length;
        let sum = 0, weights = 0;
        for (let k = Math.max(-reach, -at); k <= Math.min(reach, length - 1 - at); k++) { const w = Math.exp(-0.5 * (k / sigma) ** 2); sum += w * from[i + k * stride]; weights += w; }
        to[i] = sum / weights;
      }
      return to;
    };
    return along(along(d, W, 4), H, W * 4);
  };
  const trained = { normalize: false };

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  await showPly({});
  const views = { normalize: { normalize: true }, matcap: { mode: 1 }, normals: { mode: 2 }, depth: { mode: 3 }, outline: { outline: true }, cells: { cells: true } };
  const sharp = shot(trained), magenta = shot({ ...trained, background: [1, 0, 1] });
  const plain = Object.fromEntries(Object.entries(views).map(([name, given]) => [name, shot(given)]));
  await showPly({ picture_blur: 0 });
  check("0 is no blur", most(shot(trained), sharp) === 0, most(shot(trained), sharp));
  for (const sigma of [0.6, 2]) {
    await showPly({ picture_blur: sigma });
    const soft = shot(trained), off = most(soft, blurred(sharp, sigma));
    check(`the picture is blurred by ${sigma} pixels, at its borders over what's in it`, off < 2.5 && most(soft, sharp) > 40, [off, most(soft, sharp)]);
    const over = most(shot({ ...trained, background: [1, 0, 1] }), blurred(magenta, sigma));
    check(`and its coverage with it, by ${sigma} pixels`, over < 2.5, over);
    for (const name of ["matcap", "normals", "depth", "outline", "cells"]) check(`${name} isn't blurred by ${sigma} pixels`, most(shot(views[name]), plain[name]) === 0, most(shot(views[name]), plain[name]));
  }
  // The blue quad's right edge, with nothing within reach of it: all its own color, as far as it's blurred.
  const own = shot(views.normalize), edge = [...own.slice((150 * W + 281) * 4, (150 * W + 281) * 4 + 3)];
  check("Ignore background divides by the blurred coverage", Math.abs(edge[0] - 25.5) < 4 && Math.abs(edge[2] - 229.5) < 4, edge);
  const filled = shot({ normalize: true, fill: 8 }), gap = [...filled.slice((150 * W + 203) * 4, (150 * W + 203) * 4 + 3)];
  check("a gap still fills", Math.max(...gap) > 60, gap);
  camera.fixed = { ...camera.fixed, width: 480, height: 320 };
  dirty = true;
  await wait(100);
  const larger = soupy.capture();
  check("it's blurred after a resize", larger.width === 480 && larger.getContext("2d").getImageData(203, 150, 1, 1).data[0] > 5);

  // A capture's camera: its lines are as sharp as without the blur, and nothing near them changes.
  await showPly({ picture_blur: 2 });
  const bare = shot(trained);
  setCapture(loadCameras(new TextEncoder().encode(JSON.stringify([{ position: [0, 0, 3], rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], width: 400, height: 300, fx: 300, fy: 300 }])).buffer, "cameras.json"));
  camera.fixed.active = true;
  dirty = true;
  await wait(300);
  const drawn = shot(trained);
  await showPly({});
  const lines = shot(trained), isLine = (x, y) => { for (let k = 0, i = (y * W + x) * 4; k < 3; k++) if (Math.abs(lines[i + k] - sharp[i + k]) > 2) return true; return false; };
  let count = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) count += isLine(x, y);
  check("the capture's camera shows", count > 100, count);
  check("the camera's lines aren't blurred", most(drawn, lines, isLine) <= 2, most(drawn, lines, isLine));
  // Over empty space, where only a line's own color could change it.
  const empty = (x, y) => (y < 55 || y > 245) && !isLine(x, y);
  check("nor do they spread", most(drawn, bare, empty) <= 1, most(drawn, bare, empty));
  setCapture(null);
  settings.normalize = true;

  await showPly({});
  check("a file that doesn't say isn't blurred after one that does", most(shot(trained), sharp) === 0, most(shot(trained), sharp));
  const bytes = z => Uint8Array.from(atob(z), c => c.charCodeAt(0)).buffer;
  // Its colors past 1 are blurred before they're clamped, which the shown picture can't tell: without them.
  const within = { ...trained, overflow: false };
  await show(bytes(zsoups.plain), "plain.zsoup");
  const zSharp = shot(within);
  await show(bytes(zsoups.blurred), "blurred.zsoup");
  const zSoft = shot(within), off = most(zSoft, blurred(zSharp, 1.5));
  check("a .zsoup's picture is blurred as its info says", off < 2.5 && most(zSoft, zSharp) > 40, [off, most(zSoft, zSharp)]);
  return { done: done.length, failures };
}

await runChecks(checks, { plain: readFileSync(new URL("blended.zsoup", import.meta.url)).toString("base64"), blurred: zsoupWithBlur(1.5) });
