// Checks that a soup's colors blend between its cells if its file says so, in Chrome, with WebGL2 and WebGPU: node tests/blend-texels.mjs
import { readFileSync } from "node:fs";
import { runChecks } from "./chrome.mjs";

// The same quad as gsoup.CompressSpringlSoup saves it, with blendCells.
const zsoup = readFileSync(new URL("blended.zsoup", import.meta.url)).toString("base64");

// Runs in the page. One upright quad 5 away, 100 pixels a unit, 200 x 200 pixels in the middle of a 400 x 300 view, with 4 x 4 cells.
async function checks(webgl, zsoup) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const C0 = 0.28209479177387814, W = 400, H = 300, N = 4;
  // Some are past 0 to 1: each cell's color is at least 0 before they're blended, as in training, but can be over 1.
  const colorOf = (cell, ch) => ((cell * 7 + ch * 5) % 16) / 10 - 0.3;
  const names = [..."0123"].flatMap(k => ["x" + k, "y" + k, "z" + k]).concat("log_sigma", "opacity", Array.from({ length: N * N * 3 }, (_, i) => `f_dc_${i}`));
  const row = [-1, -1, 5, 1, -1, 5, 1, 1, 5, -1, 1, 5, Math.log(0.002), 12, ...Array.from({ length: N * N * 3 }, (_, i) => (colorOf(Math.floor(i / 3), i % 3) - 0.5) / C0)];
  const show = (buffer, name) => open(buffer, name).then(async () => {
    if ($("error").textContent) throw new Error($("error").textContent);
    settings.fill = 0;
    setSpin(false); // on since the file opened, it would leave this camera
    camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [0, 0, 0], eye: [0, 0, 0], lens: [500, 500, W / 2, H / 2], width: W, height: H, active: true };
    dirty = true;
    await wait(300);
    const c = soupy.capture();
    return c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  });
  const showPly = blend => {
    const infos = { grid: N, grid_sides: 1, sh_degree: 0, exponent: 2, grid_reach: 0, scene_units: 1, step: 0, ...blend };
    const ply = ["ply", "format ascii 1.0", "element soup_info 1", ...Object.keys(infos).map(n => `property float ${n}`), "element polygon 1",
      ...names.map(n => `property float ${n}`), "end_header", Object.values(infos).join(" "), row.join(" ")].join("\n") + "\n";
    return show(new TextEncoder().encode(ply).buffer, "cells.ply");
  };
  const wrong = (d, want) => {
    let worst = 0;
    for (let y = 60; y < 240; y++) for (let x = 110; x < 290; x++) for (let ch = 0; ch < 3; ch++) {
      const color = Math.min(Math.max(want((x + 0.5 - 100) / 200 * N, (y + 0.5 - 50) / 200 * N, ch), 0), 1);
      worst = Math.max(worst, Math.abs(d[(y * W + x) * 4 + ch] - 255 * color));
    }
    return worst;
  };
  const shown = (u, v, ch) => Math.max(colorOf(Math.min(v, N - 1) * N + Math.min(u, N - 1), ch), 0);
  const square = (u, v, ch) => shown(Math.floor(u), Math.floor(v), ch);
  const blended = (u, v, ch) => {
    const a = Math.min(Math.max(u - 0.5, 0), N - 1), b = Math.min(Math.max(v - 0.5, 0), N - 1), i = Math.floor(a), j = Math.floor(b);
    const across = k => shown(i, k, ch) * (i + 1 - a) + shown(i + 1, k, ch) * (a - i);
    return across(j) * (j + 1 - b) + across(j + 1) * (b - j);
  };

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  const before = wrong(await showPly({}), square);
  check("files that don't say have a square of one color for each cell", before < 3, before);
  const on = wrong(await showPly({ grid_blend: 1 }), blended);
  check("blended between the cells' centers", on < 3, on);
  const off = wrong(await showPly({ grid_blend: 0 }), square);
  check("and not after another file is opened", off < 3, off);
  const packed = wrong(await show(Uint8Array.from(atob(zsoup), c => c.charCodeAt(0)).buffer, "blended.zsoup"), blended);
  check("a .zsoup blends them too", packed < 4, packed);
  return { done: done.length, failures };
}

await runChecks(checks, zsoup);
