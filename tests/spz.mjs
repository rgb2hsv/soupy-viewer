// Checks .spz files (Niantic's compressed splats) in Chrome, with WebGL2 and WebGPU: node tests/spz.mjs (Node 22 or later; CHROME
// names the browser). tests/spz: splats.ply, and that file encoded by Niantic's encoder (github.com/nianticlabs/spz) as each version.
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { runChecks } from "./chrome.mjs";

const file = name => readFileSync(new URL(`spz/${name}`, import.meta.url));
const v3 = file("niantic_v3.spz"), raw = gunzipSync(v3);
const changed = (at, value) => { const b = Buffer.from(raw); b[at] = value; return gzipSync(b); };
// Degree 4, whose last 9 harmonics are left out, and bytes after the splats (extensions): two splats, k over and under 128.
const degree4 = Buffer.concat([Buffer.from([0x4e, 0x47, 0x53, 0x50, 3, 0, 0, 0, 2, 0, 0, 0, 4, 12, 2, 0]), Buffer.alloc(2 * 20),
  Buffer.from([1, -1].flatMap(s => Array.from({ length: 72 }, (_, i) => 128 + s * Math.floor(i / 3)))), Buffer.from([1, 2, 3, 4, 5])]);
const version1 = Buffer.from([0x4e, 0x47, 0x53, 0x50, 1, 0, 0, 0, 1, 0, 0, 0, 0, 12, 0, 0, 0x00, 0x3c, 0x00, 0xc0, 0x00, 0x38, 255, 128, 128, 128, 160, 128, 96, 128, 128, 128]);
const files = {
  "splats.ply": file("splats.ply"), "v2.spz": file("niantic_v2.spz"), "v3.spz": v3, "v4.spz": file("niantic_v4.spz"), "unzipped.spz": raw,
  "v1.spz": gzipSync(version1), "degree4.spz": gzipSync(degree4), "cut.spz": v3.subarray(0, v3.length - 20), "short.spz": gzipSync(raw.subarray(0, raw.length - 1)),
  "many.spz": changed(11, 0x7f), "none.spz": changed(8, 0), "version9.spz": changed(4, 9), "degree5.spz": changed(12, 5), "other.spz": gzipSync(Buffer.from("something else entirely")),
};

// Runs in the page.
async function checks(webgl, files) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${JSON.stringify(detail)}`); };
  const bytes = name => Uint8Array.from(atob(files[name]), c => c.charCodeAt(0)).buffer;
  const show = async name => { await open(bytes(name), name); return $("error").textContent; };
  const half = h => { const e = (h >> 10) & 31, m = h & 1023; return (h >> 15 ? -1 : 1) * (e ? 2 ** (e - 15) * (1 + m / 1024) : 2 ** -14 * m / 1024); };
  const harmonics = s => Array.from(new Uint16Array(s.sh.buffer, 0, s.count * s.shTexels * 8), half);
  const far = (a, b) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0);
  // What a splat's 16 values are, apart: SPZ rounds each kind its own way.
  const kind = (s, from, to) => Array.from({ length: s.count }, (_, i) => [...s.splat.subarray(i * 16 + from, i * 16 + to)]).flat();

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  check("the PLY opens", await show("splats.ply") === "", $("error").textContent);
  const ply = soupy.scene;
  for (const name of ["v2.spz", "v3.spz", "unzipped.spz"]) {
    check(`${name} opens`, await show(name) === "", $("error").textContent);
    const s = soupy.scene;
    check(`${name} is splats`, s.kind === "splats" && s.name === name && s.count === 6 && s.shDegree === 3 && s.shTexels === ply.shTexels, [s.kind, s.name, s.count, s.shDegree]);
    check(`${name}'s positions`, far(kind(s, 0, 3), kind(ply, 0, 3)) <= 0.5 / 4096 + 1e-5 && far([...s.centers], [...ply.centers]) <= 0.5 / 4096 + 1e-5);
    check(`${name}'s opacities`, far(kind(s, 3, 4), kind(ply, 3, 4)) <= 0.5 / 255 + 1e-5);
    // A log scale is off by at most 1/32, so a variance by at most e^(1/16) - 1, 6.5%, of the splat's largest, and more for the rotation.
    const largest = Array.from({ length: 6 }, (_, i) => Math.max(ply.splat[i * 16 + 4], ply.splat[i * 16 + 7], ply.splat[i * 16 + 9]));
    const off = Array.from({ length: 6 }, (_, i) => far([...s.splat.subarray(i * 16 + 4, i * 16 + 10)], [...ply.splat.subarray(i * 16 + 4, i * 16 + 10)]) / largest[i]);
    check(`${name}'s sizes and rotations`, Math.max(...off) < (name === "v2.spz" ? 0.09 : 0.07), off);
    check(`${name}'s colors`, far(kind(s, 12, 15), kind(ply, 12, 15)) <= 0.2820948 * 0.5 / (255 * 0.15) + 1e-5);
    check(`${name}'s harmonics`, far(harmonics(s), harmonics(ply)) <= 8.5 / 128 + 1e-3, far(harmonics(s), harmonics(ply)));
    check(`${name} fills the panel`, /6/.test($("info").textContent) && $("info").textContent.includes("SPZ") && $("degree").options.length === 4, $("info").textContent);
  }
  check("version 1 opens", await show("v1.spz") === "", $("error").textContent);
  const one = soupy.scene, value = one.splat;
  check("version 1's half floats", value[0] === 1 && value[1] === 2 && value[2] === -0.5, [...value.subarray(0, 3)]);
  check("version 1's sizes", Math.abs(value[4] - 1) < 0.02 && Math.abs(value[7] - Math.exp(-4)) < 0.02 && Math.abs(value[9] - Math.exp(-12)) < 0.02, [...value.subarray(4, 10)]);
  check("degree 4 opens", await show("degree4.spz") === "", $("error").textContent);
  const four = soupy.scene, sh = harmonics(four), stride = four.shTexels * 8;
  check("degree 4 is shown as 3", four.shDegree === 3 && Math.abs(sh[14 * 3]) === 14 / 128 && sh[14 * 3] === -sh[stride + 14 * 3], [four.shDegree, sh[14 * 3], sh[stride + 14 * 3]]);

  await show("v3.spz");
  const log = console.error, logged = [];
  console.error = e => logged.push(e); // open() logs what it can't read
  for (const [name, says] of [["v4.spz", /version 4.*zstd/], ["cut.spz", /damaged|cut short/], ["short.spz", /damaged|cut short/], ["many.spz", /damaged|cut short/], ["none.spz", /no gsplats/],
    ["version9.spz", /version 9/], ["degree5.spz", /degree 5/], ["other.spz", /isn't/]]) {
    const error = await show(name);
    check(`${name} says what's wrong`, says.test(error) && error.includes(name), error);
    check(`${name} leaves the scene`, soupy.scene && soupy.scene.name === "v3.spz");
  }
  console.error = log;
  check("each is logged once", logged.length === 8, logged.map(String));
  check("the file button takes .spz", $("file").accept.split(",").includes(".spz"), $("file").accept);
  return { done: done.length, failures };
}

await runChecks(checks, Object.fromEntries(Object.entries(files).map(([name, b]) => [name, b.toString("base64")])));
