// Checks Texture-GS's splats, which have one texture around them all, as .texgs, in Chrome, with WebGL2 and WebGPU: node tests/texgs.mjs
// tests/texgs has some, and how Texture-GS's own rasterizer draws them; make.py there made them. tests/2dgs.mjs has what .texgs shares with .2dgs.
import { readFileSync } from "node:fs";
import { runChecks } from "./chrome.mjs";
import { zip } from "./zip.mjs";

const file = name => readFileSync(new URL(`texgs/${name}`, import.meta.url));
// A .texgs of two splats that say one thing each, by the README's layout, and a cube of 2 x 2 texels a side, whose colors are 1/4 a step.
const header = more => Buffer.from(JSON.stringify({ format: "texgs", version: 1, splats: 2, textureSize: 2, degree: 0, positionStep: 0.25, colors: { low: -1, step: 0.01 }, sizes: { low: -3, step: 0.5 }, thickness: { low: -5, step: 1 },
  texelStep: 0.25, harmonicSteps: [], ...more }));
const planes = Buffer.from([4, 1, 0, 0, 0, 0, 0, 0, 7, 8, 0, 0, 0, 0, 0, 0, 16, 0, 0, 0, 0, 0, 0, 0, 255, 51, 100, 0, 0, 1, 200, 100, 0, 0, 44, 100, 1, 0, 2, 0, 0, 4, 0xff, 0xfe, 0xfd, 0xff, 0xf7, 0xf7, 0x1f, 0x5f, 0, 2]);
const mapping = Buffer.from([0xff, 0, 0xff, 0, 0, 0, 0, 0x80, // on the sphere, at (0, 0, -1) and (-1, 0, 0)
  0, 0, 0x3c, 0, 0, 0, 0, 0, 0, 0, 0, 0xbc, // a deviation along the first axis: (1, 0, 0) and (0, 0, -1)
  0, 0, 0, 0, 0, 0, 0x40, 0, 0, 0, 0, 0]); // and along the second: (0, 2, 0) and none
const texture = Buffer.alloc(24 * 6);
texture.set([2, 4, 1, 0, 8]); // red: +1, then +2 from its left; -1 from the first of the row before, and the same again; +4 for the next face, and the same for the rest
texture[24 * 3] = 2; // green: +256
const own = (more, parts = [["splats.bin", planes], ["mapping.bin", mapping], ["texture.bin", texture]]) => zip([["texgs.json", header(more)], ...parts]);
const packed = file("splats.texgs");
const files = {
  "splats.texgs": packed, "splats.zip": packed, "two.texgs": own(), "cut.texgs": packed.subarray(0, packed.length >> 1), "version.texgs": own({ version: 2 }), "other.texgs": own({ format: "gstex" }), "none.texgs": own({ textureSize: 0 }),
  "short.texgs": own({}, [["splats.bin", planes], ["mapping.bin", mapping], ["texture.bin", texture.subarray(1)]]), "narrow.texgs": own({}, [["splats.bin", planes], ["mapping.bin", mapping.subarray(1)]]),
  "bare.texgs": own({}, [["splats.bin", planes]]), "blank.texgs": own({}, [["splats.bin", planes], ["mapping.bin", mapping]]), "early.texgs": own({}, [["mapping.bin", mapping], ["splats.bin", planes]]),
  "eager.texgs": own({}, [["splats.bin", planes], ["texture.bin", texture]]), "unlit.texgs": own({ degree: 1, harmonicSteps: [0.5] }), "flat.2dgs": readFileSync(new URL("2dgs/splats.2dgs", import.meta.url)),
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
    let sum = 0, most = 0, off = 0;
    for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); sum += d; most = Math.max(most, d); off += d > 8; }
    return { mean: sum / a.length, most, off: off / a.length };
  };

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  const theirs = pixelsOf(await createImageBitmap(new Blob([bytesOf(expected)], { type: "image/png" })));
  check("it opens", await show("splats.texgs") === "", $("error").textContent);
  const s = soupy.scene;
  check("it is splats with a texture", s.kind === "splats" && !s.flat && s.count === 48 && s.shDegree === 3 && s.texelCount === 1536 && !!s.texels, [s.kind, s.flat, s.count, s.shDegree, s.texelCount]);
  const ours = read(), off = apart(ours, theirs);
  check("it is drawn as Texture-GS draws it", off.most <= 32 && off.mean < 0.7 && off.off < 0.001, off);
  check("the panel says what it is", $("info").textContent.includes("Texture-GS") && $("info").textContent.includes("6 × 16 × 16") && $("blur").parentElement.style.display !== "none", $("info").textContent);
  // Dithered, it's the same picture with noise.
  const lit = d => { let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2]; return sum / (W * H * 3); };
  const rough = lit(read({ ...FullQuality, opaque: true })), full = lit(theirs);
  check("dithered, they show about as much", Math.abs(rough - full) < 0.15 * full, [rough, full]);
  // Normals don't have the texture's colors.
  setMode(2);
  const normals = read();
  setMode(0);
  check("normals are drawn", lit(normals) > 1 && apart(normals, ours).mean > 1, lit(normals));
  check("a zip with a texgs.json first is one by any name", await show("splats.zip") === "" && !!soupy.scene.texels, $("error").textContent);

  // What's in a file, value by value.
  check("two splats open", await show("two.texgs") === "", $("error").textContent);
  const words = soupy.scene.texels, floats = new Float32Array(words.buffer), halves = new Uint16Array(words.buffer);
  check("where the texels are, and the cube's sides", words[0] === 15 && words[1] === 2, [...words.slice(0, 2)]);
  const places = [[0, 0, -1, Math.exp(2), 0, 0, 0, 2 * Math.exp(3), 0, 0, 0, 0, 3 * Math.exp(-2), 0], [-1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -Math.exp(3), 3 * Math.exp(-1), 0]];
  check("where the splats are on the sphere", places.flat().every((v, k) => Math.abs(floats[2 + k] - v) < 1e-4 * Math.max(1, Math.abs(v))), Array.from(floats.slice(2, 30)));
  check("texels", String(Array.from({ length: 6 }, (_, t) => [0, 1, 2].map(c => fromHalf(halves[(15 + t) * 4 + c])))) === "0.25,64,0,0.75,64,0,0,64,0,0,64,0,1,64,0,1,64,0", Array.from(halves.slice(60, 84), fromHalf));
  const second = Array.from(soupy.scene.splat.slice(16, 32));
  check("the third axis is the normal", Math.abs(second[10] - 1) < 1e-6 && Math.abs(second[4] - Math.exp(-6)) < 1e-6, second);

  check("a .2dgs after it has no textures", await show("flat.2dgs") === "" && !soupy.scene.texels && lit(read()) > 1, $("error").textContent);
  await show("splats.texgs");
  check("and it is drawn the same again", apart(read(), ours).most === 0);
  const log = console.error, logged = [];
  console.error = e => logged.push(e); // open() logs what it can't read
  const bad = [["cut.texgs", /cut short/], ["version.texgs", /\.texgs version 2/], ["other.texgs", /isn't a \.texgs/], ["none.texgs", /how many texels/], ["short.texgs", /143 bytes, not the 144/], ["narrow.texgs", /31 bytes, not the 32/],
    ["bare.texgs", /no mapping\.bin/], ["blank.texgs", /no texture\.bin/], ["early.texgs", /before its splats\.bin/], ["eager.texgs", /before its mapping\.bin/], ["unlit.texgs", /no harmonics\.bin/]];
  for (const [name, says] of bad) {
    const error = await show(name);
    check(`${name} says what's wrong`, says.test(error) && error.includes(name), error);
  }
  console.error = log;
  check("each is logged once", logged.length === bad.length, logged.map(String));
  check("the file button takes .texgs", $("file").accept.split(",").includes(".texgs"), $("file").accept);
  return { done: done.length, failures };
}

await runChecks(checks, Object.fromEntries(Object.entries(files).map(([name, b]) => [name, b.toString("base64")])), file("expected.png").toString("base64"));
