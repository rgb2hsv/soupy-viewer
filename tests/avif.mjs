// Checks that a .zsoup with AVIF pages opens and looks as one with the same texels in WebPs, in Chrome, with WebGL2 and WebGPU: node tests/avif.mjs
import { readFileSync } from "node:fs";
import { runChecks } from "./chrome.mjs";

// zsoup/v5.zsoup's 24 springls, with its pages as lossy AVIFs, and with the texels that libavif reads from those as WebPs.
const files = Object.fromEntries(["avif", "webp"].map(n => [n, readFileSync(new URL(`avif/${n}.zsoup`, import.meta.url)).toString("base64")]));

// Runs in the page.
async function checks(webgl, files) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const W = 600, H = 200, got = {};
  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  for (const [name, text] of Object.entries(files)) {
    await open(Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer, name + ".zsoup");
    if ($("error").textContent) { check(`${name} opens`, false, $("error").textContent); continue; }
    settings.fill = 0;
    camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [-1.4, -0.08, 1], eye: [1.4, 0.08, -1], lens: [200, 200, W / 2, H / 2], width: W, height: H, active: true };
    dirty = true;
    await new Promise(r => setTimeout(r, 300));
    const c = soupy.capture();
    got[name] = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  }
  if (got.avif && got.webp) {
    let drawn = 0, most = 0;
    for (let i = 0; i < got.webp.length; i++) {
      drawn += i % 4 === 0 && Math.max(got.webp[i], got.webp[i + 1], got.webp[i + 2]) > 30;
      most = Math.max(most, Math.abs(got.avif[i] - got.webp[i]));
    }
    check("they draw something", drawn > 2000, drawn);
    check("they look the same", most <= 3, `${most} of 255 off`);
  }
  return { done: done.length, failures };
}

await runChecks(checks, files);
