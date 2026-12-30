// Checks point clouds with normals and radii, drawn as surfels, in Chrome, with WebGL2 and WebGPU:
// node tests/surfels.mjs (Node 22 or later; CHROME names the browser).
import { runChecks } from "./chrome.mjs";
import { zip } from "./zip.mjs";

// Points of x y z, nx ny nz, radius and red green blue; without some of those if `props` leaves them out.
const All = ["x", "y", "z", "nx", "ny", "nz", "radius", "red", "green", "blue"], type = p => /red|green|blue/.test(p) ? "uchar" : "float";
const head = (points, props, format, names) => `ply\nformat ${format} 1.0\nelement vertex ${points.length}\n${props.map(p => `property ${type(p)} ${names[p] || p}\n`).join("")}end_header\n`;
const ply = (points, props = All, names = {}) => Buffer.from(head(points, props, "ascii", names) + points.map(p => props.map(n => p[All.indexOf(n)]).join(" ")).join("\n") + "\n");
const binary = points => Buffer.concat([Buffer.from(head(points, All, "binary_little_endian", {})), ...points.map(p => Buffer.concat([Buffer.from(new Float32Array(p.slice(0, 7)).buffer), Buffer.from(p.slice(7))]))]);
const Red = [200, 0, 0], Green = [0, 200, 0], Blue = [0, 0, 200], s60 = Math.sin(Math.PI / 3), s45 = Math.SQRT1_2;
// The camera is at the origin and looks along z, with 100 pixels to a unit at 5 away: one that faces it, one that's turned 60° around y,
// and one that faces away.
const three = [[-1, 0, 5, 0, 0, -1, 0.4, ...Red], [1, 0, 5, s60, 0, -0.5, 0.8, ...Green], [0, -0.9, 5, 0, 0, 1, 0.2, ...Blue]];
const without = (...names) => All.filter(p => !names.includes(p)), overlap = [[-0.2, 0, 5, 0, 0, -1, 0.5, ...Red], [0.2, 0, 5, 0, 0, -1, 0.5, ...Green]];
const files = {
  "three.ply": ply(three), "binary.ply": binary(three), "three.zply": zip([["a.ply", ply(three)]]), "compare.ply": ply(three, All, { radius: "scalar_Radius" }),
  "plain.ply": ply(three, without("red", "green", "blue")), "sizes.ply": ply(three, without("nx", "ny", "nz")), "normals.ply": ply(three, without("radius")),
  // Through each other: one that faces the camera and one that's turned 45°, whose left half is nearer.
  "through.ply": ply([[0, 0, 5, 0, 0, -1, 0.8, ...Red], [0, 0, 5, s45, 0, -s45, 0.8, ...Green]]),
  "overlap.ply": ply(overlap), "reversed.ply": ply([...overlap].reverse()),
  "lacking.ply": ply([[-1, 0, 5, 0, 0, -1, 0, ...Red], [0, 0, 5, 0, 0, 0, 0.4, ...Green], [1, 0, 5, 0, 0, -1, 0.4, ...Blue]]),
};

// Runs in the page.
async function checks(webgl, files) {
  const failures = [], done = [], W = 400, H = 300;
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${JSON.stringify(detail)}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const row = key => (scene.rows.find(([k]) => k === key) || [])[1], error = () => $("error").textContent, shape = () => $("pointShape").value;
  const look = async (given = {}) => {
    setSpin(false);
    camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [0, 0, 0], eye: [0, 0, 0], lens: [500, 500, W / 2, H / 2], width: W, height: H, active: true };
    const was = { ...settings };
    Object.assign(settings, given);
    dirty = true;
    await wait(150);
    const c = soupy.capture(), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    Object.assign(settings, was);
    return (x, y) => [...d.slice((y * W + x) * 4, (y * W + x) * 4 + 3)];
  };
  const like = (a, b, most = 3) => a.every((v, k) => Math.abs(v - b[k]) <= most);
  const red = [200, 0, 0], green = [0, 200, 0], blue = [0, 0, 200], none = [0, 0, 0];
  const give = async name => { await openFiles([new File([Uint8Array.from(atob(files[name]), c => c.charCodeAt(0))], name)]); return look(); };
  // Each [x, y, color].
  const has = (at, all) => all.every(([x, y, c]) => like(at(x, y), c)), seen = (at, all) => all.map(([x, y]) => at(x, y));
  const Three = [[100, 150, red], [138, 150, red], [143, 150, none], [100, 188, red], [100, 193, none], [272, 150, green], [265, 150, none], [320, 150, green], [327, 150, none], [300, 75, green], [300, 65, none],
    [200, 60, blue], [218, 60, blue], [223, 60, none]];

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  let at;
  for (const name of ["three.ply", "binary.ply", "three.zply", "compare.ply"]) {
    clearScene();
    at = await give(name);
    check(`${name} opens as surfels, across their normals, as large as they are, with their colors`, !error() && scene.kind === "points" && shape() === "surfel" && settings.pointShape === 3 && has(at, Three), [error(), shape(), seen(at, Three)]);
  }
  check("the panel says how large", row("Radii") === "the file's, typically 0.400" && $("pointSizeOut").textContent === "0.80", [row("Radii"), $("pointSizeOut").textContent]);
  at = await look({ pointSize: Math.log10(2) });
  check("Point size makes them all larger", like(at(177, 150), red) && like(at(200, 97), blue) && like(at(183, 150), none), [at(177, 150), at(200, 97), at(183, 150)]);
  at = await look({ mode: 2 });
  check("normals are the file's, turned toward the camera", like(at(300, 150), [238, 128, 64]) && like(at(100, 150), [128, 128, 0]) && like(at(200, 60), [128, 128, 0]), [at(300, 150), at(100, 150), at(200, 60)]);
  at = await look({ mode: 3 });
  check("each has its own depth all over", !like(at(272, 150), at(320, 150), 10) && like(at(70, 150), at(130, 150), 1), [at(272, 150), at(320, 150)]);
  at = await look({ outline: true });
  check("Polys draws their edges", !like(at(139, 150), red, 40) && like(at(100, 150), red), [at(139, 150), at(100, 150)]);
  at = await look({ pointShape: 0 });
  check("as discs, they face the camera", has(at, [[225, 150, green], [375, 150, green], [385, 150, none], [138, 150, red]]), [at(225, 150), at(375, 150), at(385, 150)]);

  at = await give("plain.ply");
  check("without colors, they're shaded by their normals", settings.mode === 1 && shape() === "surfel" && !like(at(100, 150), none, 20) && !like(at(300, 150), at(100, 150), 10) && like(at(265, 150), none), [settings.mode, at(100, 150), at(300, 150)]);
  at = await give("through.ply");
  check("they meet where they cross", has(at, [[170, 150, green], [195, 150, green], [205, 150, red], [230, 150, red]]), [at(170, 150), at(195, 150), at(205, 150), at(230, 150)]);
  for (const name of ["overlap.ply", "reversed.ply"]) {
    at = await give(name);
    check(`${name}: where they overlap, the one with the nearer center shows`, has(at, [[160, 150, red], [196, 150, red], [204, 150, green], [240, 150, green], [196, 180, red], [204, 120, green]]), [at(196, 150), at(204, 150)]);
  }
  at = await give("lacking.ply");
  const Lacking = [[100, 150, red], [138, 150, red], [143, 150, none], [200, 150, green], [238, 150, green], [300, 150, blue]];
  check("one without a radius has a typical one, and one without a normal faces the camera", row("Radii") === "the file's (2), typically 0.400" && has(at, Lacking), [row("Radii"), seen(at, Lacking)]);

  // The shape goes back.
  at = await give("sizes.ply");
  check("without normals they're discs, with their own radii", shape() === "disc" && settings.pointShape === 0 && has(at, [[138, 150, red], [143, 150, none], [225, 150, green], [218, 60, blue], [223, 60, none]]), [shape(), at(138, 150), at(225, 150)]);
  $("pointShape").value = "sphere";
  $("pointShape").dispatchEvent(new Event("input"));
  await give("three.ply");
  const surfels = shape();
  await give("normals.ply");
  check("without radii, the shape is what it was before the surfels", surfels === "surfel" && shape() === "sphere" && settings.pointShape === 2 && !row("Radii"), [surfels, shape(), row("Radii")]);
  at = await look({ pointShape: 3, pointSize: -0.6 });
  check("but surfels can be picked, all as large", !like(at(100, 150), none) && !like(at(300, 150), none), [at(100, 150), at(300, 150)]);
  return { done: done.length, failures };
}

await runChecks(checks, Object.fromEntries(Object.entries(files).map(([name, b]) => [name, b.toString("base64")])));
