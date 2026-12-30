// Checks glTF models in Chrome, with WebGL2 and WebGPU: node tests/gltf.mjs (Node 22 or later; CHROME names the browser). tests/gltf/make.mjs makes the files.
import { readFileSync } from "node:fs";
import { runChecks } from "./chrome.mjs";

const read = name => readFileSync(new URL(`gltf/${name}`, import.meta.url)), files = Object.fromEntries(["still.gltf", "still.bin", "colors of four.png", "meshopt.glb", "moving.glb", "ktx2.glb", "environment.glb", "materials.glb", "etc1s.ktx2"].map(n => [n, read(n).toString("base64")]));
const mesh = `ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n`;

// Runs in the page.
async function checks(webgl, files, expected, mesh) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${JSON.stringify(detail)}`); return ok; };
  const bytes = name => Uint8Array.from(atob(files[name]), c => c.charCodeAt(0)), file = (name, data = bytes(name), path) => { const f = new File([data], name); if (path) f.path_ = path; return f; };
  const text = name => new TextDecoder().decode(bytes(name)), say = () => $("error").textContent, row = key => (scene.rows.find(([k]) => k === key) || [])[1];
  const quietly = async f => { const error = console.error; console.error = () => {}; try { await f(); } finally { console.error = error; } }; // what isn't to open
  // The picture's color at points of the world.
  const picture = () => { const c = soupy.capture(), pixels = c.getContext("2d").getImageData(0, 0, c.width, c.height); return { pixels, at: p => {
    const { R, T, lens } = projection(), [x, y, z] = [0, 3, 6].map((r, k) => R[r] * p[0] + R[r + 1] * p[1] + R[r + 2] * p[2] + T[k]);
    const i = 4 * (Math.floor(lens[1] * y / z + lens[3]) * c.width + Math.floor(lens[0] * x / z + lens[2]));
    return [...pixels.data.slice(i, i + 3)];
  } }; };
  const pause = () => { playback.playing = false; };
  const matches = (name, list) => {
    for (const { clip = 0, time = 0, off = 3, mode = null, points } of list) {
      if (mode !== null) setMode(mode);
      Object.assign(playback, { clip, time, playing: false });
      const { at } = picture(), wrong = points.filter(p => at(p).some((v, k) => Math.abs(v - p[3][k]) > off)).map(p => [...p, "is", at(p)]);
      check(`${name}, ${mode === null ? `clip ${clip} at ${time} s` : modeOptions[mode].textContent}, has its colors where they belong`, !wrong.length, wrong);
    }
  };

  await openFiles([file("still.gltf"), file("still.bin"), file("colors of four.png")]);
  if (!check("a glTF opens with its files", !say(), say())) return { done: done.length, failures };
  matches("still.gltf", expected["still.gltf"]);
  check("a glTF's up is +y", $("up").value === "y" && camera.up[1] === 1);
  check("what doesn't move has no Animation section", $("animation").style.display === "none");
  check("its rows say what it is", row("Triangles") === "32" && row("Format") === "glTF 2.0", scene.rows);
  const shaded = [0, 1, 2, 3].map(m => { setMode(m); return picture().pixels.data; });
  check("every shading differs", shaded.every((a, i) => shaded.slice(i + 1).every(b => a.some((v, k) => v !== b[k]))));
  setMode(2);
  check("Normals of what faces +z are blue", picture().at([1.5, 0, 0]).every((v, k) => Math.abs(v - [128, 128, 255][k]) <= 2), picture().at([1.5, 0, 0]));
  setMode(0);
  const before = picture().pixels.data;
  settings.outline = true;
  check("Polys draws the triangles' edges", picture().pixels.data.some((v, k) => v !== before[k]));
  check("on a square's diagonal", Math.abs(picture().at([4.6, 1.6, 0])[2] - 255) < 60, picture().at([4.6, 1.6, 0]));
  settings.outline = false;

  // On a slow GPU, what's see-through is dithered: on average as it is blended, whichever comes first, and only that.
  const over = (quality, x, y) => {
    Object.assign(camera, { fixed: null });
    draw(quality);
    const c = document.createElement("canvas"), g = c.getContext("2d"), sum = [0, 0, 0], { R, T, lens } = projection(), z = R[6] * x + R[7] * y + T[2];
    [c.width, c.height] = [canvas.width, canvas.height];
    g.drawImage(canvas, 0, 0);
    const half = Math.floor(0.35 * lens[0] / z), u = Math.floor(lens[0] * (R[0] * x + R[1] * y + T[0]) / z + lens[2]), v = Math.floor(lens[1] * (R[3] * x + R[4] * y + T[1]) / z + lens[3]), d = g.getImageData(u - half, v - half, 2 * half, 2 * half).data;
    for (let i = 0; i < d.length; i++) if (i % 4 < 3) sum[i % 4] += d[i];
    return { mean: sum.map(s => s / (4 * half * half)), data: d };
  };
  const dithered = { ...FullQuality, opaque: true }, near = (a, b, by) => a.every((v, k) => Math.abs(v - b[k]) < by), one = [over(FullQuality, 3, 0), over(dithered, 3, 0)], two = [over(FullQuality, 6, 0), over(dithered, 6, 0)], solid = [over(FullQuality, 0, 0), over(dithered, 0, 0)];
  check("see-through parts are dithered as much as they'd be blended", near(one[0].mean, one[1].mean, 6) && near(two[0].mean, two[1].mean, 8), [one, two].map(p => p.map(({ mean }) => mean)));
  check("and not blended", one[0].data.some((v, k) => Math.abs(v - one[1].data[k]) > 20));
  check("solid ones are as they were", near(solid[0].mean, solid[1].mean, 1), solid.map(({ mean }) => mean));
  check("a model with see-through parts can be dithered, and one without can't", adaptsAs(scene) === "see-through model" && adaptsAs({ kind: "model", model: { draws: [{ material: 0 }], materials: [{ mode: 1 }] } }) === "model");
  const slow = createAdapter(adaptsAs(scene));
  for (let k = 0, t = 0; k < 100; k++) { const ms = slow.quality.opaque ? 20 : 60; t += ms; slow.took(slow.quality, ms, t); }
  check("when it's too slow it is, before anything else", slow.quality.opaque && slow.quality.scale === 1, slow.quality.says);

  // From a folder, whose other files may have the same names; and without what it needs.
  await openFiles([file("still.bin", new Uint8Array(4), "a/other/still.bin"), file("colors of four.png", undefined, "a/b/colors of four.png"), file("still.bin", undefined, "a/b/still.bin"), file("still.gltf", undefined, "a/b/still.gltf")]);
  check("a folder's own file is taken", !say(), say());
  // Framing by what a clip grows it to, sorting skins by their joints, and normal maps without normals.
  const floats = [[-5, -5, 0, 5, -5, 0, 5, 5, 0, -5, -5, 0, 5, 5, 0, -5, 5, 0], [0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0], Array(24).fill(0), Array(6).fill([1, 0, 0, 0]).flat(), [0, 1, 0, 0, 0, 10, 10, 10]].flat();
  const quads = (name, more, ...beside) => openFiles([file(name, new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" }, scene: 0, buffers: [{ byteLength: 344, uri: "b.bin" }], bufferViews: [{ buffer: 0, byteLength: 344 }],
    accessors: [[0, 5126, 6, "VEC3"], [72, 5126, 6, "VEC2"], [120, 5121, 6, "VEC4"], [216, 5126, 6, "VEC4"], [312, 5126, 2, "SCALAR"], [320, 5126, 2, "VEC3"]].map(([byteOffset, componentType, count, type]) => ({ bufferView: 0, byteOffset, componentType, count, type })), ...more }))),
    file("b.bin", new Float32Array(floats)), ...beside]);
  await quads("grows.gltf", { nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], animations: [{ channels: [{ sampler: 0, target: { node: 0, path: "scale" } }], samplers: [{ input: 4, output: 5 }] }] });
  check("a model that grows from nothing is framed by what it becomes", !say() && Math.abs(scene.bounds.size - 100 * Math.SQRT2) < 1, [say(), scene && scene.bounds]);
  const skins = [];
  for (const translation of [[0, 0, 0], [0, 0, -5]]) {
    const unlit = (r, g, b) => ({ alphaMode: "BLEND", pbrMetallicRoughness: { baseColorFactor: [r, g, b, 0.5] }, extensions: { KHR_materials_unlit: {} } }), part = material => ({ primitives: [{ material, attributes: { POSITION: 0, JOINTS_0: 2, WEIGHTS_0: 3 } }] });
    await quads("skins.gltf", { nodes: [{ mesh: 0, skin: 0, translation }, { mesh: 1, skin: 1 }, {}, { translation: [0, 0, -1] }], scenes: [{ nodes: [0, 1, 2, 3] }], skins: [{ joints: [2] }, { joints: [3] }], materials: [unlit(1, 0, 0), unlit(0, 0, 1)], meshes: [part(0), part(1)] });
    skins.push(picture().at([0, 0, 0]));
  }
  check("see-through skins are in order by their joints, wherever their nodes are", skins[0][0] > skins[0][2] && skins[0].join() === skins[1].join(), skins);
  const flat = [], mapped = { materials: [{ normalTexture: { index: 0 } }], textures: [{ source: 0 }], images: [{ uri: "colors of four.png" }] };
  for (const material of [undefined, 0]) {
    await quads("flat.gltf", { nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], ...mapped, meshes: [{ primitives: [{ material, attributes: { POSITION: 0, TEXCOORD_0: 1 } }] }] }, file("colors of four.png"));
    settings.mode = 2;
    flat.push(picture().at([1, 1, 0]));
    settings.mode = 0;
  }
  check("a part without normals has its normal map", Math.abs(flat[0][0] - 128) <= 2 && flat[0][2] >= 253 && flat[1].some((v, k) => Math.abs(v - flat[0][k]) > 20), flat);

  // Pixels as they're stored, whichever way up a picture says it is; and KTX2 no larger than the card takes.
  const black = new OffscreenCanvas(64, 32);
  black.getContext("2d").fillRect(0, 0, 64, 32);
  const jpeg = new Uint8Array(await (await black.convertToBlob({ type: "image/jpeg" })).arrayBuffer());
  const exif = [0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0], turned = new Uint8Array([...jpeg.slice(0, 2), ...exif, ...jpeg.slice(2)]);
  const sizeOfBlob = async parts => { const b = await createImageBitmap(new Blob(parts)); return `${b.width} × ${b.height}`; };
  check("a photo's orientation doesn't turn a texture", await sizeOfBlob([turned]) === "32 × 64" && await sizeOfBlob(asStored(turned)) === "64 × 32", [await sizeOfBlob([turned]), await sizeOfBlob(asStored(turned))]);
  const ktx2 = await decodeKtx2(bytes("etc1s.ktx2"), [], 4, "etc1s.ktx2");
  check("KTX2 is no larger than the card takes", ktx2.width <= 4 && ktx2.height <= 4 && ktx2.levels[0].length === ktx2.width * ktx2.height * 4, [ktx2.width, ktx2.height]);

  // A line color that cameras bring goes when they do, to none picked, whatever is open by then.
  useSettings({ lineColor: "#ff0000" });
  check("metadata brings a line color", settings.lineColor && settings.lineColor[0] === 1, settings.lineColor);
  useSettings(null);
  check("and takes it along", settings.lineColor === null && $("lineColor").value === "#59d9ff", [settings.lineColor, $("lineColor").value]);

  // Dropped: by entries, or by handles for a page from a disk. The browser's own private folder has handles; the entries are made up.
  const top = await (await navigator.storage.getDirectory()).getDirectoryHandle("a", { create: true });
  const tree = { other: { "still.bin": new Uint8Array(4) }, b: Object.fromEntries(["colors of four.png", "still.bin", "still.gltf"].map(n => [n, bytes(n)])) };
  for (const [folder, inIt] of Object.entries(tree)) for (const [n, data] of Object.entries(inIt)) {
    const w = await (await (await top.getDirectoryHandle(folder, { create: true })).getFileHandle(n, { create: true })).createWritable();
    await w.write(data); await w.close();
  }
  const entry = (name, v) => v instanceof Uint8Array ? { name, isFile: true, file: y => y(file(name, v)) } : { name, isDirectory: true, createReader() { let left = Object.entries(v).map(e => entry(...e)); return { readEntries: y => y(left.splice(0, 1)) }; } };
  const dropped = { items: [{ webkitGetAsEntry: () => entry("a", tree), getAsFileSystemHandle: async () => top }], files: [] };
  for (const onDisk of [false, true]) {
    const got = await droppedFiles(dropped, onDisk);
    check("a dropped folder's files are found", got.map(pathOf).sort().join() === "a/b/colors of four.png,a/b/still.bin,a/b/still.gltf,a/other/still.bin", got.map(pathOf));
    await openFiles(got);
    check("and its model opens", !say() && !row("Missing"), say());
  }
  await quietly(async () => {
    const drop = new Event("drop"), bad = { name: "a", isDirectory: true, createReader: () => ({ readEntries: (y, n) => n(new Error("no")) }) };
    drop.dataTransfer = { types: ["Files"], items: [{ webkitGetAsEntry: () => bad }], files: [new File([], "a")] };
    window.dispatchEvent(drop);
    await new Promise(r => setTimeout(r, 50));
  });
  check("one that can't be read says so", say() === "The browser can't read a: no", say());
  await openFiles([file("still.gltf"), file("still.bin")]);
  check("without an image, it opens and says so", !say() && row("Missing") === "colors of four.png", [say(), row("Missing")]);
  await quietly(() => openFiles([file("still.gltf")]));
  check("without its buffer, it says what's needed", /still\.gltf needs still\.bin/.test(say()), say());

  for (const name of ["meshopt.glb", "ktx2.glb", "moving.glb"]) {
    await openFiles([file(name)]);
    if (check(`${name} opens`, !say(), say())) matches(name, expected[name]);
  }

  // What its materials have.
  const shadings = () => modesOf(scene).slice(4).join(), legend = () => $("legend").hidden ? "" : $("legend").textContent;
  await openFiles([file("materials.glb")]);
  check("Shading has all that materials have", !say() && shadings() === "10,11,12,13,14,15,16,17,18" && $("mode").options.length === 13, [say(), shadings()]);
  matches("materials.glb", expected["materials.glb"]);
  check("UVs says which color is which", legend().includes("v, from 0 to 1"), legend());
  setMode(ModelViews.roughness);
  picture();
  const [bar, marks] = ["bar", "marks"].map(c => $("legend").querySelector(`.${c}`).getBoundingClientRect());
  check("Roughness has a legend, with its numbers under the bar", legend().includes("a mirror") && marks.top >= bar.bottom && Math.abs(marks.left - bar.left) < 1 && Math.abs(marks.right - bar.right) < 1, [legend(), bar, marks]);
  setMode(ModelViews.specular);
  picture();
  check("Specular's colors are its own", legend() === "", legend());
  await openFiles([file("environment.glb")]);
  check("a model without textures has no more than it has", shadings() === "10,11,12,13", shadings());
  await openFiles([file("still.gltf"), file("still.bin"), file("colors of four.png")]);
  check("an unlit model has only its color, opacity and UVs, and starts with Color", shadings() === "10,16,18" && settings.mode === 0, [shadings(), settings.mode]);

  // The environment map behind the model, and the color once it's off or there's none.
  const shows = id => $(id).style.display !== "none", corner = () => [...picture().pixels.data.slice(0, 3)], put = (id, value) => { const e = $(id); e[e.type === "checkbox" ? "checked" : "value"] = value; e.dispatchEvent(new Event("input")); };
  check("without an environment map there's no switch for one", !shows("environmentRow") && !$("background").disabled);
  await openFiles([file("environment.glb")]);
  if (check("environment.glb opens", !say(), say())) matches("environment.glb", expected["environment.glb"]);
  check("its environment map is the background, and has a switch", shows("environmentRow") && $("environment").checked && $("background").disabled && row("Environment") === "4 × 4 cube", scene.rows);
  put("background", "#102030");
  put("environment", false);
  check("off, the background's color shows, and the map still lights the model", corner().join() === "16,32,48" && !$("background").disabled, corner());
  matches("environment.glb with its background off", [{ points: expected["environment.glb"][0].points.slice(0, 3) }]);
  put("environment", true);
  check("on again, it's back", corner().join() !== "16,32,48", corner());
  put("background", "#000000");

  // The lines' color.
  settings.mode = 0;
  await openFiles([file("still.gltf"), file("still.bin"), file("colors of four.png")]);
  settings.outline = true;
  const between = p => picture().at(p), line = [4.6, 1.6, 0];
  put("lineColor", "#ff0000");
  check("Line color colors the lines", between(line).every((v, k) => Math.abs(v - [255, 0, 0][k]) < 60), between(line));
  put("lineColor", "#59d9ff");
  check("the first one is none picked", settings.lineColor === null);
  settings.outline = false;
  await openFiles([file("moving.glb")]);

  // Playing.
  check("clips are listed by name", [...$("clip").options].map(o => o.text).join() === "Move,Animation 2" && $("animation").style.display === "", $("clip").textContent);
  Object.assign(playback, { clip: 0, time: 0, playing: true, speed: 1 });
  play(0.5);
  check("it plays", Math.abs(playback.time - 0.5) < 1e-9, playback.time);
  play(1.75);
  check("and starts over at its end", Math.abs(playback.time - 0.25) < 1e-9, playback.time);
  $("clipSpeed").value = 2; $("clipSpeed").dispatchEvent(new Event("input"));
  play(0.5);
  check("faster with Speed", Math.abs(playback.time - 1.25) < 1e-9, playback.time);
  $("play").click();
  play(0.5);
  check("Pause holds it", Math.abs(playback.time - 1.25) < 1e-9 && $("play").textContent === "Play", playback.time);
  $("play").click();
  $("clipTime").value = 1; $("clipTime").dispatchEvent(new Event("input"));
  check("the time slider goes there and pauses", Math.abs(playback.time - 1) < 1e-6 && !playback.playing, playback);
  matches("moving.glb after the controls", [expected["moving.glb"][1]]);
  $("clip").value = 1; $("clip").dispatchEvent(new Event("input"));
  check("another clip starts at 0", playback.clip === 1 && playback.time === 0);
  $("clipSpeed").value = 1; $("clipSpeed").dispatchEvent(new Event("input"));

  // Other files after it.
  $("up").value = "capture";
  setCapture(null);
  check("without the cameras it was up by, it's upright again", $("up").value === "y" && camera.up[1] === 1, $("up").value);
  await open(new TextEncoder().encode(mesh).buffer, "mesh.ply");
  check("Up goes back for a mesh, and Animation away", !say() && $("up").value === "-y" && camera.up[1] === -1 && $("animation").style.display === "none", [say(), $("up").value]);
  await openFiles([file("moving.glb")]);
  clearScene();
  check("closing it does too", $("up").value === "-y" && $("animation").style.display === "none" && !scene);

  // What can't be opened says why.
  const changed = change => { const json = JSON.parse(text("still.gltf")); change(json); return file("still.gltf", JSON.stringify(json)); }, bin = file("still.bin");
  const moving = bytes("moving.glb"), old = moving.slice();
  old[4] = 1;
  for (const [what, list, says] of [
    ["an extension it hasn't", [changed(j => j.extensionsRequired.push("KHR_draco_mesh_compression")), bin], /needs KHR_draco_mesh_compression/],
    ["glTF 1", [changed(j => { j.asset.version = "1.0"; }), bin], /is glTF 1\.0/],
    ["a .glb of version 1", [file("moving.glb", old)], /version 1/],
    ["a .glb that's cut off", [file("moving.glb", moving.slice(0, 2000))], /cut off/],
    ["a buffer that's too short", [changed(() => {}), file("still.bin", bytes("still.bin").slice(0, 40))], /past the end of buffers\[0\]/],
    ["an accessor past its data", [changed(j => { j.accessors[0].count = 400; }), bin], /past its data/],
    ["indices past the vertices", [changed(j => { j.accessors[0].count = 2; delete j.meshes[0].primitives[0].attributes.TEXCOORD_0; }), bin], /indices past its vertices/],
    ["a node under itself", [changed(j => { j.nodes[0].children = [0]; }), bin], /more than one place/],
    ["a mesh that isn't there", [changed(j => { j.nodes[0].mesh = 99; }), bin], /no meshes\[99\]/],
    ["an empty scene", [changed(j => { j.scenes[0].nodes = []; }), bin], /nothing to draw/],
    ["an image that isn't one", [changed(() => {}), bin, file("colors of four.png", new Uint8Array([1, 2, 3]))], /image that can't be read/],
    ["broken JSON", [file("still.gltf", "{\"asset\": ")], /can't be read/],
  ]) {
    await quietly(() => openFiles(list));
    check(`${what} is an error that says so`, says.test(say()) && $("progress").hidden, say());
  }
  // A damaged texture or compressed part, wherever it's cut, is an error and not a page that hangs.
  for (const name of ["ktx2.glb", "meshopt.glb"]) for (const at of [0.2, 0.5, 0.8]) {
    const data = bytes(name), jsonEnd = 20 + new DataView(data.buffer).getUint32(12, true), from = Math.floor(jsonEnd + 8 + at * (data.length - jsonEnd - 8));
    data.fill(0xff, from, from + 40);
    await quietly(() => openFiles([file(name, data)]));
    check(`${name} damaged at ${at} opens or says why`, $("progress").hidden, say());
  }
  await openFiles([file("moving.glb")]);
  check("and a good one opens after them", !say() && scene.name === "moving.glb", say());
  pause();
  return { done: done.length, failures };
}
await runChecks(checks, files, JSON.parse(read("expected.json")), mesh);
