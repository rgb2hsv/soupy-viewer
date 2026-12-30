// Checks that quads whose cells keep a size of their own are drawn with their cells in place, from a PLY and a version 7 .zsoup, with and
// without opacities, in Chrome, with WebGL2 and WebGPU: node tests/cells.mjs
import { readFileSync } from "node:fs";
import { runChecks } from "./chrome.mjs";

// The same five upright quads as gsoup saves them, 5 away and 1 apart, with their fronts to the origin, u down and v to the right. "opacities"
// has grids of opacities too, and small atlas pages.
const files = Object.fromEntries(["quads.ply", "quads.zsoup", "opacities.ply", "opacities.zsoup"].map(n => [n, readFileSync(new URL(`cells/${n}`, import.meta.url)).toString("base64")]));

// Runs in the page.
async function checks(webgl, files) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms)), W = 600, H = 200, Beyond = 1.6 * 0.01, q = 2 ** 0.25;
  // Half of each one's size down and to the right, and its sides' cells: columns down, rows to the right, their size (null: they divide the quad
  // evenly) and where the quad's center is among them. A side of null shows the front's.
  const quads = [
    { half: [0.45, 0.45], sides: [[3, 3], null], n: 0 },
    { half: [0.45, 0.45], sides: [[5, 3, 0.25, 0.5, 2.25, 1.375], [2, 8, 0.5, 0.125, 1, 4]], n: 2 },
    { half: [0.45, 0.3], sides: [[1, 6, 1, 0.125, 0.5, 3], null], n: 0 },
    { half: [0.3, 0.45], sides: [[4, 1, 0.125 * q, 1, 1.75, 0.25], [3, 3]], n: 1 },
    { half: [0.2, 0.45], sides: [[6, 3, 0.0625 * q, 0.5, 3.125, 1.5], [4, 3, 0.125, 0.5, 2, 1]], n: 3 }];
  const colorOf = (k, x, y, ch) => (x * 7 + y * 11 + k * 5 + ch * 13) % 16 / 15 * 255;
  const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
  // A place among the cells at (d, r) down and to the right from the quad's center.
  const cellsAt = ({ half }, [columns, rows, u, v, cu, cv], d, r) => u ? [d / u + cu, r / v + cv] : [(d / (2 * (half[0] + Beyond)) + 0.5) * columns, (r / (2 * (half[1] + Beyond)) + 0.5) * rows];
  // Blended between the cells' centers, or the cell's own, as at the outer ones beyond them.
  const sample = (nx, ny, x, y, blend, at) => {
    if (!blend) return at(clamp(Math.floor(x), 0, nx - 1), clamp(Math.floor(y), 0, ny - 1));
    const a = clamp(x - 0.5, 0, nx - 1), b = clamp(y - 0.5, 0, ny - 1), i = Math.floor(a), j = Math.floor(b), i1 = Math.min(i + 1, nx - 1), j1 = Math.min(j + 1, ny - 1);
    return (at(i, j) * (i + 1 - a) + at(i1, j) * (a - i)) * (j + 1 - b) + (at(i, j1) * (i + 1 - a) + at(i1, j1) * (a - i)) * (b - j);
  };
  const front = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [0, 0, 0], eye: [0, 0, 0] }, behind = { R: [-1, 0, 0, 0, 1, 0, 0, 0, -1], T: [0, 0, 10], eye: [0, 0, 10] };
  const show = async from => {
    camera.fixed = { ...from, lens: [500, 500, W / 2, H / 2], width: W, height: H, active: true };
    setMode(0);
    await wait(250);
    const c = soupy.capture();
    return c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  };
  // Each quad's most off by, but for the pixels by its edges and, for cells that aren't blended, by theirs.
  const worst = (d, back, blend, opacities) => quads.map((quad, p) => {
    const own = back && quad.sides[1], side = own || quad.sides[0], k = p * 2 + (own ? 1 : 0);
    let most = 0, count = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const right = (x + 0.5 - W / 2) / 100, r = (back ? -right : right) - (p - 2), down = (y + 0.5 - H / 2) / 100;
      if (Math.abs(down) > quad.half[0] - 0.03 || Math.abs(r) > quad.half[1] - 0.03) continue;
      const [cx, cy] = cellsAt(quad, side, down, r), near = (c, n) => Math.round(c) > 0 && Math.round(c) < n && Math.abs(c - Math.round(c));
      if (!blend && [[cx, side[0], down], [cy, side[1], r]].some(([c, n], a) => { const e = near(c, n); return e !== false && e < 0.02 / (side[2 + a] || 0.31); })) continue;
      const share = opacities && quad.n ? sample(quad.n, quad.n, (down / (2 * (quad.half[0] + Beyond)) + 0.5) * quad.n, (r / (2 * (quad.half[1] + Beyond)) + 0.5) * quad.n, true, (i, j) => ((j * quad.n + i) % 3 + 1) / 3) : 1;
      for (let ch = 0; ch < 3; ch++) most = Math.max(most, Math.abs(d[(y * W + x) * 4 + ch] - share * sample(side[0], side[1], cx, cy, blend, (i, j) => colorOf(k, i, j, ch))));
      count++;
    }
    return count > 500 ? most : Infinity;
  });
  const bytesOf = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  const load = async (bytes, name) => {
    await open(bytes.buffer, name);
    Object.assign(settings, { fill: 0, normalize: false, background: [0, 0, 0] });
    return $("error").textContent;
  };
  const row = name => (scene.rows.find(r => r[0] === name) || [])[1];
  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  for (const [name, text] of Object.entries(files)) {
    const error = await load(bytesOf(text), name), opacities = name.startsWith("opacities");
    if (error) { check(`${name} opens`, false, error); continue; }
    if (name.endsWith(".zsoup")) check(`${name} is version 7`, row("Format") === "version 7", row("Format"));
    else check(`${name} says that its cells keep their size`, /of a constant size/.test(row("Cells")), row("Cells"));
    for (const [way, from] of [["the front", front], ["behind", behind]]) {
      const off = worst(await show(from), from === behind, true, opacities);
      check(`${name} from ${way}`, Math.max(...off) <= 4, `${off.map(x => x.toFixed(1))} of 255 off`);
    }
  }
  // Blending the seams between quads knows what changes inside one, cells of a constant size too: with none that touch, nothing is left to blend.
  if (!webgl && !await load(bytesOf(files["quads.ply"]), "quads.ply")) {
    const before = settings.seams, pictures = [];
    for (const seams of [0, 64]) { settings.seams = seams; pictures.push(await show(front)); }
    settings.seams = before;
    const off = quads.map(({ half }, p) => {
      let most = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (Math.abs((x + 0.5 - W / 2) / 100 - (p - 2)) > half[1] - 0.03 || Math.abs((y + 0.5 - H / 2) / 100) > half[0] - 0.03) continue;
        for (let ch = 0; ch < 3; ch++) most = Math.max(most, Math.abs(pictures[0][(y * W + x) * 4 + ch] - pictures[1][(y * W + x) * 4 + ch]));
      }
      return most;
    });
    check("blending seams leaves the colors inside a quad", Math.max(...off) <= 2, `${off} of 255 off`);
  }
  // The same without blending: grid_blend is soup_info's last field but those after it, by its place in the header.
  const flat = bytesOf(files["quads.ply"]), header = new TextDecoder("latin1").decode(flat), fields = header.slice(header.indexOf("element soup_info"), header.indexOf("end_header")).match(/property \w+ \w+/g).map(f => f.split(" ")[2]);
  const at = flat.length - 4 * (fields.length - fields.indexOf("grid_blend"));
  check("grid_blend is where it should be", new DataView(flat.buffer).getInt32(at, true) === 1);
  new DataView(flat.buffer).setInt32(at, 0, true);
  if (await load(flat, "flat.ply")) check("flat.ply opens", false, $("error").textContent);
  else for (const [way, from] of [["the front", front], ["behind", behind]]) {
    const off = worst(await show(from), from === behind, false, false);
    check(`cells that aren't blended, from ${way}`, Math.max(...off) <= 3, `${off.map(x => x.toFixed(1))} of 255 off`);
  }
  setMode(7);
  await wait(100);
  check("Grid size has a legend", !$("legend").hidden);
  setMode(0);
  return { done: done.length, failures };
}

await runChecks(checks, files);
