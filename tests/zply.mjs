// Checks zipped PLYs (.zply) in Chrome, with WebGL2 and WebGPU: node tests/zply.mjs (Node 22 or later; CHROME names the browser).
import { runChecks } from "./chrome.mjs";
import { zip } from "./zip.mjs";

// A sheet of quads, and points.
const N = 40, corners = Array.from({ length: (N + 1) ** 2 }, (_, i) => [i % (N + 1), Math.floor(i / (N + 1)), Math.sin(i)]);
const header = (vertices, faces) => `ply\nformat binary_little_endian 1.0\nelement vertex ${vertices}\nproperty float x\nproperty float y\nproperty float z\n${faces ? `element face ${faces}\nproperty list uchar int vertex_indices\n` : ""}end_header\n`;
const vertices = Buffer.from(new Float32Array(corners.flat()).buffer);
const quads = Buffer.concat(Array.from({ length: N * N }, (_, f) => {
  const a = Math.floor(f / N) * (N + 1) + f % N, b = Buffer.alloc(17);
  b[0] = 4;
  [a, a + 1, a + N + 2, a + N + 1].forEach((v, i) => b.writeInt32LE(v, 1 + 4 * i));
  return b;
}));
const mesh = Buffer.concat([Buffer.from(header(corners.length, N * N)), vertices, quads]), points = Buffer.concat([Buffer.from(header(corners.length)), vertices]);
const packed = zip([["mesh.ply", mesh]]), damaged = Buffer.from(packed);
damaged.fill(0xff, 200, 400);
const files = {
  "mesh.ply": mesh, "mesh.zply": packed, "stored.zply": zip([["mesh.ply", mesh, false]]), "piped.zply": zip([["mesh.ply", mesh]], { after: true }),
  "points.zply": zip([["scan.PLY", points]]), "more.zply": zip([["read me.txt", Buffer.from("A mesh")], ["parts/mesh.ply", mesh], ["points.ply", points]]),
  "mesh.zip": packed, "none.zply": zip([["read me.txt", Buffer.from("Nothing")]]), "cut.zply": packed.subarray(0, packed.length >> 1), "damaged.zply": damaged,
  "other.zply": zip([["mesh.ply", Buffer.from("something else entirely")]]),
};

// Runs in the page.
async function checks(webgl, files) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${JSON.stringify(detail)}`); };
  const bytes = name => Uint8Array.from(atob(files[name]), c => c.charCodeAt(0)).buffer;
  const show = async name => { await open(bytes(name), name); return $("error").textContent; };
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const size = () => scene.rows.find(([k]) => k === "Size")[1];

  check("the PLY opens", await show("mesh.ply") === "", $("error").textContent);
  const ply = scene;
  for (const name of ["mesh.zply", "stored.zply", "piped.zply", "more.zply", "mesh.zip"]) {
    check(`${name} opens`, await show(name) === "" && scene.name === name, $("error").textContent);
    check(`${name} is the same mesh`, scene.kind === "mesh" && ["position", "normal", "color", "centers"].every(k => same(scene[k], ply[k])), scene.kind);
    check(`${name} says both sizes`, size() === `${mb(bytes(name).byteLength)}, ${mb(bytes("mesh.ply").byteLength)} unzipped`, size());
  }
  check("points open", await show("points.zply") === "" && scene.kind === "points" && scene.count === ply.count, $("error").textContent);

  await show("mesh.zply");
  const log = console.error;
  console.error = () => {}; // open() logs what it can't read
  for (const [name, says] of [["none.zply", /holds no \.ply/], ["cut.zply", /cut short|damaged/], ["damaged.zply", /damaged|cut short/], ["other.zply", /isn't a PLY/]]) {
    const error = await show(name);
    check(`${name} says what's wrong`, says.test(error) && error.includes(name), error);
    check(`${name} leaves the scene`, scene && scene.name === "mesh.zply");
  }

  // From metadata, as a scene and as an encoding.
  const real = window.fetch;
  window.fetch = async url => { const name = String(url).split("/").pop(); return files[name] ? new Response(bytes(name)) : new Response("", { status: 404 }); };
  for (const [metadata, encoding] of [[{ scene: "mesh.zply" }, null], [{ encodings: { mesh: "mesh.zply" } }, "mesh"]]) {
    clearScene();
    files["metadata.json"] = btoa(JSON.stringify(metadata));
    await openUrl("scans/metadata.json", null, false, encoding);
    check(`metadata opens it by its ${encoding ? "encoding" : "scene"}`, scene && scene.name === "mesh.zply" && scene.kind === "mesh", $("error").textContent);
  }
  window.fetch = real;
  console.error = log;
  check("the file button takes .zply", $("file").accept.split(",").includes(".zply"), $("file").accept);
  return { done: done.length, failures };
}

await runChecks(checks, Object.fromEntries(Object.entries(files).map(([name, b]) => [name, b.toString("base64")])));
