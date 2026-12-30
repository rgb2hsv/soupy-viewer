// Checks meshes with textures or colors on their vertices, and point clouds, from .ply and .zply, in Chrome, with WebGL2 and WebGPU:
// node tests/textures.mjs (Node 22 or later; CHROME names the browser).
import { deflateSync, crc32 } from "node:zlib";
import { runChecks } from "./chrome.mjs";
import { zip } from "./zip.mjs";

// A PNG of a function of x and y that gives [red, green, blue].
function png(size, color) {
  const rows = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) rows.set(color(x, y), y * (size * 3 + 1) + 1 + x * 3);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
const red = [230, 20, 20], green = [20, 200, 20], blue = [20, 20, 230], yellow = [230, 230, 20];
// From the top left, by rows.
const quarters = png(64, (x, y) => [[red, green], [blue, yellow]][+(y >= 32)][+(x >= 32)]), checker = png(1024, (x, y) => (x + y) % 2 ? [255, 255, 255] : [0, 0, 0]), plain = png(16, () => blue);

// A square from (-1, -1) to (1, 1), 5 away, or its left and right halves. The camera's y goes down, and the coordinates' v goes up.
const ply = (comments, vertexProps, vertices, faceProps, faces) => Buffer.from(["ply", "format ascii 1.0", ...comments.map(c => `comment ${c}`), `element vertex ${vertices.length}`,
  ...["float x", "float y", "float z", ...vertexProps].map(p => `property ${p}`), ...(faces ? [`element face ${faces.length}`, ...["list uchar int vertex_indices", ...faceProps].map(p => `property ${p}`)] : []),
  "end_header", ...vertices, ...(faces || [])].join("\n") + "\n");
const square = ["-1 -1 5", "1 -1 5", "1 1 5", "-1 1 5"], uvs = ["0 1", "1 1", "1 0", "0 0"], corners = "8 0 1 1 1 1 0 0 0", onFaces = "list uchar float texcoord";
const onCorners = (name, last = corners) => ply(name ? [`TextureFile ${name}`] : [], [], square, [onFaces], [`4 0 1 2 3 ${last}`]);
const halves = ["-1 -1 5", "0 -1 5", "0 1 5", "-1 1 5", "1 -1 5", "1 1 5"], rgb = kind => ["red", "green", "blue"].map(c => `${kind} ${c}`);
// gsoup.Texture's own layout: binary, double positions, triangles, and a chart.
const gsoup = Buffer.concat([Buffer.from("ply\nformat binary_little_endian 1.0\ncomment TextureFile quarters.png\nelement vertex 4\nproperty double x\nproperty double y\nproperty double z\n"
  + "element face 2\nproperty list uchar int vertex_indices\nproperty list uchar float texcoord\nproperty int chart\nend_header\n"), Buffer.from(new Float64Array(square.join(" ").split(" ").map(Number)).buffer),
  ...[[0, 1, 2], [0, 2, 3]].map(ids => Buffer.concat([Buffer.from([3]), Buffer.from(new Int32Array(ids).buffer), Buffer.from([6]), Buffer.from(new Float32Array(ids.flatMap(i => uvs[i].split(" ").map(Number))).buffer), Buffer.alloc(4)]))]);

const files = {
  "quarters.png": quarters, "checker.png": checker, "plain.png": plain, "bad.png": Buffer.from("not a picture"),
  "corners.ply": onCorners("quarters.png"), "gsoup.ply": gsoup, "unnamed.ply": onCorners(""), "repeated.ply": onCorners("quarters.png", "8 0 2 2 2 2 0 0 0"), "far.ply": onCorners("checker.png"),
  "path.ply": onCorners("C:\\scans\\My Out\\quarters.png"), "up.ply": onCorners("../../quarters.png"), "bad.ply": onCorners("bad.png"),
  ...Object.fromEntries([["u", "v"], ["s", "t"], ["texture_u", "texture_v"]].map(names => [`${names[0]}.ply`, ply(["TextureFile quarters.png"], names.map(n => `float ${n}`), square.map((v, i) => `${v} ${uvs[i]}`), [], ["4 0 1 2 3"])])),
  // The left third has the second texture, the middle the first, and the right none, but colors.
  "several.ply": ply(["TextureFile quarters.png", "TextureFile plain.png"], rgb("uchar"), ["-1 -1 5", "-0.4 -1 5", "-0.4 1 5", "-1 1 5", "0.4 -1 5", "0.4 1 5", "1 -1 5", "1 1 5"].map(v => `${v} 250 0 250`), [onFaces, "int texnumber"],
    [`4 4 6 7 5 0 -1`, `4 1 4 5 2 ${corners} 0`, `4 0 1 2 3 ${corners} 1`]),
  "uchar.ply": ply([], rgb("uchar"), square.map((v, i) => `${v} ${i % 3 ? "0 200 0" : "200 0 0"}`), [], ["4 0 1 2 3"]),
  "double.ply": ply([], rgb("double"), square.map((v, i) => `${v} ${i % 3 ? "0 0.784 0" : "0.784 0 0"}`), [], ["4 0 1 2 3"]),
  "diffuse.ply": ply([], ["red", "green", "blue"].map(c => `uchar diffuse_${c}`), square.map((v, i) => `${v} ${i % 3 ? "0 200 0" : "200 0 0"}`), [], ["4 0 1 2 3"]),
  "faces.ply": ply([], [], halves, rgb("uchar"), ["4 0 1 2 3 200 0 0", "4 1 4 5 2 0 200 0"]),
  "points.ply": ply([], rgb("uchar"), Array.from({ length: 1600 }, (_, k) => [k % 40, Math.floor(k / 40)].map(i => i / 20 - 0.975)).map(([x, y]) => `${x} ${y} 5 ${x > 0 ? "0 200 0" : "200 0 0"}`)),
};
Object.assign(files, {
  "corners.zply": zip([["corners.ply", files["corners.ply"]], ["quarters.png", quarters]]), "first.zply": zip([["quarters.png", quarters, false], ["corners.ply", files["corners.ply"]]], { after: false }),
  "folder.zply": zip([["out/plain/quarters.png", plain], ["out/mesh.ply", onCorners("textures/quarters.png")], ["out/textures/quarters.png", quarters]]), "path.zply": zip([["a.ply", files["path.ply"]], ["Quarters.PNG", quarters]]),
  "only.zply": zip([["a.ply", files["unnamed.ply"]], ["picture.png", quarters]]), "without.zply": zip([["a.ply", files["corners.ply"]]]),
  "uchar.zply": zip([["a.ply", files["uchar.ply"]]]), "points.zply": zip([["a.ply", files["points.ply"]]]),
});

// Runs in the page.
async function checks(webgl, files) {
  const failures = [], done = [], W = 400, H = 300;
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${JSON.stringify(detail)}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const bytes = name => Uint8Array.from(atob(files[name]), c => c.charCodeAt(0));
  const row = key => (scene.rows.find(([k]) => k === key) || [])[1], error = () => $("error").textContent;
  // The square is from 100 to 300 across and 50 to 250 down.
  const look = async (given = {}) => {
    setSpin(false);
    camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [0, 0, 0], eye: [0, 0, 0], lens: [500, 500, W / 2, H / 2], width: W, height: H, active: true };
    const was = { ...settings };
    Object.assign(settings, given);
    dirty = true;
    await wait(200);
    const c = soupy.capture(), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    Object.assign(settings, was);
    return (x, y) => [...d.slice((y * W + x) * 4, (y * W + x) * 4 + 3)];
  };
  const like = (a, b, most = 3) => a.every((v, k) => Math.abs(v - b[k]) <= most);
  const red = [230, 20, 20], green = [20, 200, 20], blue = [20, 20, 230], yellow = [230, 230, 20];
  const quarters = at => like(at(130, 80), red) && like(at(270, 80), green) && like(at(130, 220), blue) && like(at(270, 220), yellow), seen = at => [at(130, 80), at(270, 80), at(130, 220), at(270, 220)];
  const give = async (...names) => { await openFiles(names.map(n => new File([bytes(n)], n))); return look(); };

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  let at;
  for (const mesh of ["corners", "gsoup", "u", "s", "texture_u", "path", "up", "unnamed"]) {
    clearScene();
    at = await give("quarters.png", `${mesh}.ply`);
    check(`${mesh}.ply has the texture that's opened with it`, !error() && scene.kind === "mesh" && settings.mode === 0 && quarters(at), [error(), seen(at)]);
  }
  check("the panel says which", row("Texture") === "quarters.png, 64 × 64", row("Texture"));
  for (const name of ["corners.zply", "first.zply", "folder.zply", "path.zply", "only.zply"]) {
    clearScene();
    at = await give(name);
    check(`${name} has its own`, !error() && settings.mode === 0 && quarters(at), [error(), seen(at)]);
  }

  // Beside a URL, and nowhere outside its folder.
  const real = window.fetch, asked = [];
  window.fetch = async url => { const path = String(url); asked.push(path); const name = path.split("/").pop(); return files[name] ? new Response(bytes(name)) : new Response("", { status: 404 }); };
  for (const mesh of ["corners", "path", "up"]) {
    clearScene();
    asked.length = 0;
    await openUrl(`scans/a/${mesh}.ply`);
    at = await look();
    check(`${mesh}.ply has the texture beside its URL`, !error() && quarters(at) && asked.length === 2 && asked[1].endsWith("/scans/a/quarters.png"), [error(), asked, seen(at)]);
  }
  window.fetch = real;

  at = await give("repeated.ply", "quarters.png");
  check("a texture repeats", [[110, 60], [210, 60], [110, 160], [210, 160]].every(([x, y]) => like(at(x, y), red)) && like(at(190, 140), yellow), at(110, 60));
  at = await give("far.ply", "checker.png");
  check("a texture that's far away is smoothed", [[130, 80], [201, 151], [270, 221]].every(([x, y]) => like(at(x, y), [128, 128, 128], 12)), at(201, 151));

  at = await give("several.ply", "quarters.png", "plain.png");
  check("several textures each have their faces", !error() && like(at(130, 80), blue) && like(at(180, 80), red) && like(at(220, 220), yellow), [error(), at(130, 80), at(180, 80), at(220, 220)]);
  check("and faces without one have their colors", like(at(270, 150), [250, 0, 250]), at(270, 150));
  at = await give("several.ply", "quarters.png");
  check("without one of them, its faces have their colors too", /plain\.png/.test(error()) && like(at(130, 80), [250, 0, 250]) && like(at(180, 80), red), [error(), at(130, 80), at(180, 80)]);
  await give("plain.png");
  at = await look();
  check("which can come later", !error() && like(at(130, 80), blue) && like(at(180, 80), red), [error(), at(130, 80), at(180, 80)]);

  // Without its texture.
  clearScene();
  const warn = console.warn;
  console.warn = () => {};
  for (const [names, says] of [[["corners.ply"], /quarters\.png, wasn't found/], [["without.zply"], /quarters\.png, wasn't found/], [["bad.ply", "bad.png"], /bad\.png, can't be read/]]) {
    await give(...names);
    check(`${names[0]} without it says so, and shows the mesh`, says.test(error()) && scene && scene.name === names[0] && settings.mode === 1 && ![...$("mode").options].some(o => o.value === "0"), [error(), settings.mode]);
  }
  console.warn = warn;
  await give("corners.ply");
  at = await give("quarters.png");
  check("a texture that's opened later goes on it", !error() && settings.mode === 0 && quarters(at) && row("Texture") === "quarters.png, 64 × 64", [error(), settings.mode, seen(at)]);
  await give("plain.png");
  check("a picture of nothing says so", /plain\.png is a picture/.test(error()) && scene.name === "corners.ply", error());

  // The other shadings, and Polys.
  await give("corners.ply", "quarters.png");
  at = await look({ mode: 2 });
  check("normals are the mesh's", like(at(130, 80), at(270, 220)) && !like(at(130, 80), red, 40), seen(at));
  at = await look({ outline: true });
  const edge = [50, 51, 52].some(y => !like(at(150, y), red, 40));
  check("Polys draws the polygon's edges over it, and no diagonal", edge && like(at(130, 80), red), [at(150, 50), at(150, 51), at(130, 80)]);

  // Colors on vertices and faces, and points.
  for (const name of ["uchar.ply", "uchar.zply", "double.ply", "diffuse.ply"]) {
    at = await give(name);
    const middle = at(200, 150);
    check(`${name} has its vertices' colors`, !error() && scene.kind === "mesh" && like(at(103, 150), [200, 0, 0], 6) && like(at(297, 150), [0, 200, 0], 6) && like(middle, [100, 100, 0], 6), [error(), at(103, 150), middle]);
  }
  at = await give("faces.ply");
  check("faces have theirs", like(at(150, 150), [200, 0, 0]) && like(at(250, 150), [0, 200, 0]), at(150, 150));
  for (const name of ["points.ply", "points.zply"]) {
    at = await give(name);
    check(`${name} has its points' colors`, !error() && scene.kind === "points" && scene.count === 1600 && like(at(152, 152), [200, 0, 0]) && like(at(252, 152), [0, 200, 0]), [error(), at(152, 152), at(252, 152)]);
  }
  check("the file button takes pictures", $("file").accept.split(",").includes(".png"), $("file").accept);
  return { done: done.length, failures };
}

await runChecks(checks, Object.fromEntries(Object.entries(files).map(([name, b]) => [name, b.toString("base64")])));
