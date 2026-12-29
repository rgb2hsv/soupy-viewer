// Checks that .zsoup files of each version open and look alike, in Chrome, with WebGL2 and WebGPU: node tests/zsoup.mjs
import { readFileSync } from "node:fs";
import { runChecks } from "./chrome.mjs";

// The same 24 springls as gsoup.CompressSpringlSoup saves them: version 3; version 4, whose pages are WebPs of the cells alone; version 4
// with the mesh for other programs, whose pages are PNGs with borders and alpha; and version 5, in chunks of 10.
const files = Object.fromEntries(["v3", "v4", "v4-mesh", "v5"].map(n => [n, readFileSync(new URL(`zsoup/${n}.zsoup`, import.meta.url)).toString("base64")]));

// Runs in the page.
async function checks(webgl, files) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms)), W = 600, H = 200;
  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  const got = {};
  // Everything a springl shows but its place: for each side its cells' colors, how far they're past 0 to 1, and its harmonics.
  const shownBy = (s, texels, p) => [0, 1].map(side => {
    const [n, layer, x, y] = s.poly.subarray(p * 24 + 12 + side * 4), row = s.poly[p * 24 + 20 + side], out = [n];
    for (let j = 1; j <= n; j++) for (let i = 1; i <= n; i++) {
      const at = ((y + j) * s.bitmaps[layer].width + x + i) * 4, past = s.over[layer];
      out.push(...texels[layer].subarray(at, at + 3), ...(past ? past.subarray(at, at + 3) : [0, 0, 0]));
    }
    return out.concat(row < 0 ? "none" : Array.from(s.sh.subarray(row * 60, row * 60 + 60)));
  });
  // A page's texels, by WebGL, as a 2D canvas rounds colors under a partial alpha.
  const gl = new OffscreenCanvas(1, 1).getContext("webgl2");
  const texelsOf = b => {
    const out = new Uint8Array(b.width * b.height * 4), t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, b);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.readPixels(0, 0, b.width, b.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  };
  for (const [name, text] of Object.entries(files)) {
    const buffer = Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer;
    // Read apart from the one that's drawn, whose parts go to the GPU.
    const parts = { bitmaps: [], over: [], sh: null };
    const s = await loadZsoup(new ByteSource(new Blob([buffer]).stream(), { name: name + ".zsoup" }), {
      begin(scene) { parts.sh = new Float32Array(scene.withHarmonics * 60); }, springls() {}, page(layer, bitmap) { parts.bitmaps[layer] = bitmap; },
      harmonics(row, data) { parts.sh.set(data, row * 60); }, over(layer, texels) { parts.over[layer] = texels; } });
    Object.assign(s, parts);
    const texels = s.bitmaps.map(texelsOf);
    await open(buffer, name + ".zsoup");
    if ($("error").textContent) { check(`${name} opens`, false, $("error").textContent); continue; }
    settings.fill = 0;
    setSpin(false); // on since the file opened, it would leave this camera
    camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [-1.4, -0.08, 1], eye: [1.4, 0.08, -1], lens: [200, 200, W / 2, H / 2], width: W, height: H, active: true };
    dirty = true;
    await wait(300);
    const c = soupy.capture(), springls = [];
    for (let p = 0; p < s.polygons; p++) springls.push(Object.assign(Array.from(s.poly.subarray(p * 24, p * 24 + 12)), { shown: shownBy(s, texels, p) }));
    got[name] = { pixels: c.getContext("2d").getImageData(0, 0, c.width, c.height).data, springls, scene: s, format: s.rows.find(r => r[0] === "Format")[1] };
  }
  const old = got.v3;
  let drawn = 0;
  for (let i = 0; i < old.pixels.length; i += 4) drawn += Math.max(old.pixels[i], old.pixels[i + 1], old.pixels[i + 2]) > 30;
  check("version 3 draws something", drawn > 2000, drawn);
  check("version 3 says so", old.format === "version 3", old.format);
  const width = old.scene.info.springlWidth;
  for (const name of ["v4", "v4-mesh", "v5"]) {
    const s = got[name];
    if (!s) continue;
    check(`${name} says so`, s.format === `version ${name[1]}`, s.format);
    check(`${name} has as many springls, sides and colors past 0 to 1`, ["polygons", "sides", "withHarmonics", "overflowCells"].every(k => s.scene[k] === old.scene[k]));
    // In another order: each is near one of version 3's, with its corners. Centers are within half a step, a 256th of the width, along each axis.
    let center = 0, corner = 0, cells = 0, colors = 0, harmonics = 0;
    const left = new Set(old.springls);
    for (const a of s.springls) {
      const far = b => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), b = [...left].reduce((x, y) => far(x) <= far(y) ? x : y);
      left.delete(b);
      a.shown.forEach((side, k) => {
        const want = b.shown[k], n = side[0], first = 1 + n * n * 6;
        cells += n * n;
        if (side.length !== want.length || side.slice(0, first).some((x, i) => x !== want[i])) colors++;
        for (let i = first; i < side.length; i++) harmonics = Math.max(harmonics, side[i] === want[i] ? 0 : Math.abs(side[i] - want[i]));
      });
      for (let i = 0; i < 3; i++) { center = Math.max(center, Math.abs(a[i] - b[i])); corner = Math.max(corner, Math.abs(a[4 + i] - b[4 + i]), Math.abs(a[8 + i] - b[8 + i])); }
    }
    check(`${name}'s centers`, center <= width / 255, center / width);
    check(`${name}'s corners`, corner <= width * 0.006, corner / width);
    check(`${name}'s cells have the same colors`, cells > 100 && colors === 0, `${colors} sides of ${cells} cells differ`);
    check(`${name}'s harmonics`, harmonics < 0.005, harmonics); // rounded twice, to 1/31 of up to 0.2
    let sum = 0;
    for (let i = 0; i < s.pixels.length; i++) sum += (s.pixels[i] - old.pixels[i]) ** 2;
    const db = 10 * Math.log10(65025 / (sum / (s.pixels.length * 0.75)));
    // The cells are 3 pixels across at random colors, and move by up to a twelfth of one.
    check(`${name} looks like version 3`, db > 33, `${db.toFixed(1)} dB`);
  }
  return { done: done.length, failures };
}

await runChecks(checks, files);
