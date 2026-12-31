// Checks 2D Gaussian Splatting's splats, as its .ply and as .2dgs, in Chrome, with WebGL2 and WebGPU: node tests/2dgs.mjs
// tests/2dgs has some, and how 2DGS's own renderer draws them; make.py there made them.
import { readFileSync } from "node:fs";
import { runChecks } from "./chrome.mjs";
import { zip } from "./zip.mjs";

const file = name => readFileSync(new URL(`2dgs/${name}`, import.meta.url));
// A .2dgs of two splats that say one thing each, by the README's layout: at (0.5, -1, 2) and (0.25, 0, 2), 1/4 a step.
const header = more => Buffer.from(JSON.stringify({ format: "2dgs", version: 1, splats: 2, degree: 0, positionStep: 0.25, colors: { low: -1, step: 0.01 }, sizes: { low: -3, step: 0.5 }, harmonicSteps: [], ...more }));
const planes = Buffer.from([4, 1, 0, 0, 0, 0, 0, 0, 7, 8, 0, 0, 0, 0, 0, 0, 16, 0, 0, 0, 0, 0, 0, 0, // x: +2, -1; y: -4, +4; z: +8, 0; each zigzag-coded
  255, 51, 100, 0, 0, 1, 200, 100, 0, 0, 44, 100, 1, 0, 2, 0, 0, 4, // opacity; red 100, 256; green 200, 100; blue 300, 100; sizes 2, 0 and 0, 4
  // w alone, but for what stands for 0; and x the largest, with z at sqrt(1/2): 511 << 20 | 511 << 10 | 511 and 1 << 30 | 511 << 20 | 511 << 10 | 1022
  0xff, 0xfe, 0xfd, 0xff, 0xf7, 0xf7, 0x1f, 0x5f]);
const own = (more, parts = [["splats.bin", planes]]) => zip([["2dgs.json", header(more)], ...parts]);
const packed = file("splats.2dgs");
const files = {
  "splats.ply": file("splats.ply"), "splats.2dgs": packed, "splats.zip": packed, "two.2dgs": own(), "cut.2dgs": packed.subarray(0, packed.length >> 1),
  "more.2dgs": own({}, [["read me.txt", Buffer.from("More")], ["splats.bin", planes]]), "one.2dgs": own({ degree: 1, harmonicSteps: [0.5] }, [["splats.bin", planes], ["harmonics.bin", Buffer.from(Array.from({ length: 18 }, (_, k) => 120 + k))]]),
  "version.2dgs": own({ version: 2 }), "none.2dgs": own({ splats: 0 }), "degree.2dgs": own({ degree: 4 }), "steps.2dgs": own({ degree: 1 }), "other.2dgs": own({ format: "3dgs" }), "short.2dgs": own({}, [["splats.bin", planes.subarray(1)]]),
  "bare.2dgs": own({}, []), "unlit.2dgs": own({ degree: 1, harmonicSteps: [0.5] }), "early.2dgs": zip([["splats.bin", planes], ["2dgs.json", header()]]), "empty.2dgs": zip([["read me.txt", Buffer.from("Nothing")]]),
  "usual.ply": readFileSync(new URL("spz/splats.ply", import.meta.url)),
};

// Runs in the page.
async function checks(webgl, files, expected) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${JSON.stringify(detail)}`); };
  const W = 400, H = 300;
  const bytesOf = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  const show = async name => { await open(bytesOf(files[name]).buffer, name); return $("error").textContent; };
  const pixelsOf = image => {
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    c.getContext("2d").drawImage(image, 0, 0);
    return c.getContext("2d").getImageData(0, 0, W, H).data;
  };
  const read = (quality = FullQuality) => {
    setSpin(false);
    camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [0, 0, 0], eye: [0, 0, 0], lens: [500, 500, W / 2, H / 2], width: W, height: H, active: true };
    draw(quality); // the first one gives the canvas its size
    draw(quality);
    return pixelsOf(canvas);
  };
  const apart = (a, b) => {
    let sum = 0, most = 0;
    for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); sum += d; most = Math.max(most, d); }
    return { mean: sum / a.length, most };
  };
  const near = (a, b, e = 1e-6) => a.length === b.length && a.every((v, k) => Math.abs(v - b[k]) <= e);

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  const theirs = pixelsOf(await createImageBitmap(new Blob([bytesOf(expected)], { type: "image/png" })));
  for (const [name, most, mean] of [["splats.ply", 4, 0.2], ["splats.2dgs", 8, 1]]) {
    check(`${name} opens`, await show(name) === "", $("error").textContent);
    const s = soupy.scene;
    check(`${name} is flat splats`, s.kind === "splats" && s.flat && s.count === 69 && s.shDegree === 3, [s.kind, s.flat, s.count, s.shDegree]);
    const off = apart(read(), theirs);
    check(`${name} is drawn as 2DGS draws it`, off.most <= most && off.mean < mean, off);
    check(`${name} fills the panel`, $("info").textContent.includes("2D Gaussian Splatting") && $("degree").options.length === 4 && $("blur").parentElement.style.display === "none", $("info").textContent);
  }
  // Dithered, it's the same picture with noise.
  const lit = d => { let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2]; return sum / (W * H * 3); };
  const rough = lit(read({ ...FullQuality, opaque: true })), full = lit(theirs);
  check("dithered, they show about as much", Math.abs(rough - full) < 0.15 * full, [rough, full]);
  check("a zip with a 2dgs.json first is one by any name", await show("splats.zip") === "" && soupy.scene.flat, $("error").textContent);

  // What's in a file, value by value.
  check("two splats open", await show("two.2dgs") === "", $("error").textContent);
  const two = [...soupy.scene.splat.subarray(0, 32)], C0 = 0.28209479177387814, color = v => 0.5 + C0 * (-1 + 0.01 * v);
  check("positions add up", near(two.slice(0, 3), [0.5, -1, 2]) && near(two.slice(16, 19), [0.25, 0, 2]), two);
  check("opacities", near([two[3], two[19]], [1, 0.2]), [two[3], two[19]]);
  check("colors", near([...two.slice(12, 15), ...two.slice(28, 31)], [100, 200, 300, 256, 100, 100].map(color)), [two.slice(12, 15), two.slice(28, 31)]);
  check("axes and a normal without a turn", near(two.slice(4, 12), [Math.exp(-2), 0, 0, 0, Math.exp(-3), 0, 0, 0]) && near([two[15]], [1]), two.slice(4, 16));
  // x and z, each sqrt(1/2): half a turn around the diagonal between them, which swaps them and turns y around.
  check("and with one", near(two.slice(20, 28), [0, 0, Math.exp(-3), 0, -Math.exp(-1), 0, 1, 0], 2e-6) && near([two[31]], [0], 2e-6), two.slice(20, 32));
  check("without harmonics", soupy.scene.shDegree === 0);
  check("what else is in the zip is passed over", await show("more.2dgs") === "" && near([...soupy.scene.splat.subarray(0, 32)], two), $("error").textContent);
  check("harmonics open", await show("one.2dgs") === "" && soupy.scene.shDegree === 1, $("error").textContent);
  const halves = new Uint16Array(soupy.scene.sh.buffer), stride = soupy.scene.shTexels * 8;
  check("harmonics are by basis, channel and splat", near(Array.from({ length: 18 }, (_, k) => fromHalf(halves[k % 2 * stride + (k >> 1)])), Array.from({ length: 18 }, (_, k) => (k - 8) * 0.5)));

  // A disc turned 60 degrees around y: its normal and its depths. Two more, out of view, are nearer and farther.
  const s = ["ply", "format ascii 1.0", "element vertex 3", ...["x", "y", "z", "scale_0", "scale_1", "rot_0", "rot_1", "rot_2", "rot_3", "opacity", "f_dc_0", "f_dc_1", "f_dc_2"].map(n => `property float ${n}`), "end_header",
    ...[[0, 5], [30, 4], [-30, 6]].map(([x, z]) => [x, 0, z, Math.log(0.5), Math.log(0.5), Math.cos(Math.PI / 6), 0, Math.sin(Math.PI / 6), 0, 12, 1.7, 1.7, 1.7].join(" "))].join("\n") + "\n";
  await open(new TextEncoder().encode(s).buffer, "one.ply");
  check("one alone opens", $("error").textContent === "", $("error").textContent);
  const at = (d, x, y) => [...d.slice((y * W + x) * 4, (y * W + x) * 4 + 3)];
  setMode(2);
  const normal = at(read(), 200, 150), bright = [0.5 - 0.5 * Math.sin(Math.PI / 3), 0.5, 0.25].map(v => 255 * 0.99 * v);
  check("its normal is toward the camera", near(normal, bright, 3), [normal, bright]);
  setMode(3);
  const deep = read();
  check("it has its own depth all over", apart(at(deep, 190, 150), at(deep, 210, 150)).most > 20, [at(deep, 190, 150), at(deep, 210, 150)]);
  setMode(0);
  settings.outline = true;
  const ringed = read();
  settings.outline = false;
  const plain = read();
  // 2 deviations up and down are 1 unit, 100 pixels, away.
  check("its outline is at 2 deviations", apart(at(ringed, 200, 50), at(plain, 200, 50)).most > 20 && apart(at(ringed, 200, 90), at(plain, 200, 90)).most < 3, [at(ringed, 200, 50), at(plain, 200, 50), at(ringed, 200, 90), at(plain, 200, 90)]);

  check("3DGS's splats aren't flat", await show("usual.ply") === "" && soupy.scene.flat === false && $("blur").parentElement.style.display === "", $("error").textContent);
  await show("splats.2dgs");
  const log = console.error, logged = [];
  console.error = e => logged.push(e); // open() logs what it can't read
  const bad = [["cut.2dgs", /cut short/], ["version.2dgs", /version 2/], ["none.2dgs", /no splats/], ["degree.2dgs", /degree 4/], ["steps.2dgs", /harmonicSteps/], ["other.2dgs", /isn't a \.2dgs/], ["short.2dgs", /49 bytes, not the 50/],
    ["bare.2dgs", /no splats\.bin/], ["unlit.2dgs", /no harmonics\.bin/], ["early.2dgs", /before its 2dgs\.json/], ["empty.2dgs", /no 2dgs\.json/]];
  for (const [name, says] of bad) {
    const error = await show(name);
    check(`${name} says what's wrong`, says.test(error) && error.includes(name), error);
  }
  console.error = log;
  check("each is logged once", logged.length === bad.length, logged.map(String));
  check("the file button takes .2dgs", $("file").accept.split(",").includes(".2dgs"), $("file").accept);
  return { done: done.length, failures };
}

await runChecks(checks, Object.fromEntries(Object.entries(files).map(([name, b]) => [name, b.toString("base64")])), file("expected.png").toString("base64"));
