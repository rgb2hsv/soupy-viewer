// Checks BBSplat's billboards, each of which has a texture of colors and of how see-through it is, as .bbsplat, in Chrome, with WebGL2 and WebGPU: node tests/bbsplat.mjs
// tests/bbsplat has some, and how BBSplat's own renderer draws them; make.py there made them. tests/2dgs.mjs has what .bbsplat shares with .2dgs.
import { readFileSync } from "node:fs";
import { runChecks } from "./chrome.mjs";
import { zip } from "./zip.mjs";

const file = name => readFileSync(new URL(`bbsplat/${name}`, import.meta.url));
// A .bbsplat of two billboards that say one thing each, by the README's layout, with textures of 2 x 2 texels.
const header = more => Buffer.from(JSON.stringify({ format: "bbsplat", version: 1, splats: 2, textureSize: 2, degree: 0, positionStep: 0.25, colors: { low: -1, step: 0.01 }, sizes: { low: -3, step: 0.5 }, harmonicSteps: [], ...more }));
const planes = Buffer.from([4, 1, 0, 0, 0, 0, 0, 0, 7, 8, 0, 0, 0, 0, 0, 0, 16, 0, 0, 0, 0, 0, 0, 0, 255, 51, 100, 0, 0, 1, 200, 100, 0, 0, 44, 100, 1, 0, 2, 0, 0, 4, 0xff, 0xfe, 0xfd, 0xff, 0xf7, 0xf7, 0x1f, 0x5f]);
const textures = Buffer.from([10, 2, 255, 0, 0, 0, 0, 0, // red: 10 12 / 9 9, and black
  0, 0, 0, 0, 1, 1, 2, 1, // green: none, and 1 2 / 3 4
  0, 0, 0, 5, 255, 1, 2, 0, // blue: 0 0 / 0 5, and 255 0 / 1 1
  255, 0, 1, 128, 5, 0, 0, 1]); // alpha: 255 255 / 0 128, and 5 5 / 5 6
const own = (more, parts = [["splats.bin", planes], ["textures.bin", textures]]) => zip([["bbsplat.json", header(more)], ...parts]);
const packed = file("splats.bbsplat");
const files = {
  "splats.bbsplat": packed, "splats.zip": packed, "two.bbsplat": own(), "cut.bbsplat": packed.subarray(0, packed.length >> 1), "version.bbsplat": own({ version: 2 }), "other.bbsplat": own({ format: "gstex" }),
  "none.bbsplat": own({ textureSize: 0 }), "one.bbsplat": own({ textureSize: 1 }), "short.bbsplat": own({}, [["splats.bin", planes], ["textures.bin", textures.subarray(1)]]), "bare.bbsplat": own({}, [["splats.bin", planes]]),
  "early.bbsplat": own({}, [["textures.bin", textures], ["splats.bin", planes]]), "unlit.bbsplat": own({ degree: 1, harmonicSteps: [0.5] }),
  "flat.2dgs": readFileSync(new URL("2dgs/splats.2dgs", import.meta.url)), "textured.gstex": readFileSync(new URL("gstex/splats.gstex", import.meta.url)),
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
  check("it opens", await show("splats.bbsplat") === "", $("error").textContent);
  const s = soupy.scene;
  check("it is billboards", s.kind === "splats" && s.flat && s.billboards && s.count === 48 && s.shDegree === 3 && s.texelCount === 48 * 256, [s.kind, s.flat, s.billboards, s.count, s.shDegree, s.texelCount]);
  const ours = read(), off = apart(ours, theirs);
  check("it is drawn as BBSplat draws it", off.most <= 32 && off.mean < 0.7 && off.off < 0.0001, off);
  check("the panel says what it is", $("info").textContent.includes("BBSplat") && $("info").textContent.includes("Texels") && $("blur").parentElement.style.display === "none", $("info").textContent);
  // Dithered, it's the same picture with noise.
  const lit = d => { let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2]; return sum / (W * H * 3); };
  const rough = lit(read({ ...FullQuality, opaque: true })), full = lit(theirs);
  check("dithered, they show about as much", Math.abs(rough - full) < 0.15 * full, [rough, full]);
  // Normals don't have the textures' colors.
  setMode(2);
  const normals = read();
  setMode(0);
  check("normals are drawn", lit(normals) > 1 && apart(normals, ours).mean > 1, lit(normals));
  check("a zip with a bbsplat.json first is one by any name", await show("splats.zip") === "" && soupy.scene.billboards === true, $("error").textContent);

  // What's in a file, value by value.
  check("two billboards open", await show("two.bbsplat") === "", $("error").textContent);
  const words = soupy.scene.texels, texel = (r, g, b, a) => (r | g << 8 | b << 16 | a << 24) >>> 0;
  check("how many texels a side", String(words.slice(0, 2)) === "2,0" && soupy.scene.texelsFrom === 1 && soupy.scene.texelCount === 8, [...words.slice(0, 2), soupy.scene.texelsFrom, soupy.scene.texelCount]);
  const wanted = [texel(10, 0, 0, 255), texel(12, 0, 0, 255), texel(9, 0, 0, 0), texel(9, 0, 5, 128), texel(0, 1, 255, 5), texel(0, 2, 0, 5), texel(0, 3, 1, 5), texel(0, 4, 1, 6)];
  check("texels", String(words.slice(2, 10)) === String(wanted), Array.from(words.slice(2, 10), w => w.toString(16)));

  check("a .2dgs after it has no textures", await show("flat.2dgs") === "" && !soupy.scene.texels && lit(read()) > 1, $("error").textContent);
  check("a .gstex after it has its own", await show("textured.gstex") === "" && !soupy.scene.billboards && lit(read()) > 1, $("error").textContent);
  await show("splats.bbsplat");
  check("and it is drawn the same again", apart(read(), ours).most === 0);
  const log = console.error, logged = [];
  console.error = e => logged.push(e); // open() logs what it can't read
  const bad = [["cut.bbsplat", /cut short/], ["version.bbsplat", /\.bbsplat version 2/], ["other.bbsplat", /isn't a \.bbsplat/], ["none.bbsplat", /how many texels/], ["one.bbsplat", /how many texels/], ["short.bbsplat", /31 bytes, not the 32/],
    ["bare.bbsplat", /no textures\.bin/], ["early.bbsplat", /before its splats\.bin/], ["unlit.bbsplat", /no harmonics\.bin/]];
  for (const [name, says] of bad) {
    const error = await show(name);
    check(`${name} says what's wrong`, says.test(error) && error.includes(name), error);
  }
  console.error = log;
  check("each is logged once", logged.length === bad.length, logged.map(String));
  check("the file button takes .bbsplat", $("file").accept.split(",").includes(".bbsplat"), $("file").accept);
  return { done: done.length, failures };
}

await runChecks(checks, Object.fromEntries(Object.entries(files).map(([name, b]) => [name, b.toString("base64")])), file("expected.png").toString("base64"));
