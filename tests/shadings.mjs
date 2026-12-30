// Checks that Shading lists only what a scene has something to show for, and starts over with each scene, in Chrome, with WebGL2 and WebGPU: node tests/shadings.mjs
import { runChecks } from "./chrome.mjs";

// Runs in the page.
async function checks(webgl) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const show = async (text, name, options) => { await open(new TextEncoder().encode(text).buffer, name, options); setSpin(false); return $("error").textContent; };
  const shades = () => [...$("mode").options].map(o => o.textContent).join();
  const is = mode => settings.mode === mode && $("mode").value === String(mode);
  const pick = mode => { $("mode").value = String(mode); $("mode").dispatchEvent(new Event("input")); };
  const ply = (elements, rows) => `ply\nformat ascii 1.0\n${elements.map(([name, count, fields]) => `element ${name} ${count}\n${fields.map(f => `property ${f}\n`).join("")}`).join("")}end_header\n${rows.join("\n")}\n`;
  const floats = names => names.map(n => `float ${n}`);
  // A quad with `sides` sides of one cell, and harmonics of `degree`.
  const soup = (sides, degree) => {
    const rest = ((degree + 1) ** 2 - 1) * 3 * sides, info = { grid: 1, grid_sides: sides, sh_degree: degree, exponent: 2, grid_reach: 0, scene_units: 1, step: 0 };
    const names = [..."0123"].flatMap(k => ["x" + k, "y" + k, "z" + k]).concat("log_sigma", "opacity", Array.from({ length: 3 * sides }, (_, k) => `f_dc_${k}`), Array.from({ length: rest }, (_, k) => `f_rest_${k}`));
    return ply([["soup_info", 1, floats(Object.keys(info))], ["polygon", 1, floats(names)]],
      [Object.values(info).join(" "), [-1, -1, 5, 1, -1, 5, 1, 1, 5, -1, 1, 5, -5, 3, ...Array(3 * sides).fill(0.5), ...Array(rest).fill(0.1)].join(" ")]);
  };
  const mesh = colors => ply([["vertex", 3, [...floats(["x", "y", "z"]), ...(colors ? ["uchar red", "uchar green", "uchar blue"] : [])]], ["face", 1, ["list uchar int vertex_indices"]]],
    ["-1 -1 5", "1 -1 5", "0 1 5"].map(v => colors ? `${v} 200 100 50` : v).concat("3 0 1 2"));
  const points = colors => ply([["vertex", 3, [...floats(["x", "y", "z"]), ...(colors ? ["uchar red", "uchar green", "uchar blue"] : [])]]], ["-1 -1 5", "1 -1 5", "0 1 5"].map(v => colors ? `${v} 200 100 50` : v));
  const splats = ply([["vertex", 1, floats(["x", "y", "z", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3", "opacity", "f_dc_0", "f_dc_1", "f_dc_2"])]], ["0 0 5 0 0 0 1 0 0 0 3 0.5 0.5 0.5"]);

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  check("before a scene", shades() === "Color,Matcap,Normals,Depth", shades());
  for (const [what, file, want, first] of [
    ["one side, no harmonics", soup(1, 0), "Color,Matcap,Normals,Depth,Grid size,Quad area", 0],
    ["two sides", soup(2, 0), "Color,Matcap,Normals,Depth,Double-sided,Grid size,Quad area", 0],
    ["harmonics", soup(1, 1), "Color,Matcap,Normals,Depth,View-dependent,Grid size,Quad area", 0],
    ["gsplats", splats, "Color,Matcap,Normals,Depth", 0],
    ["a mesh with colors", mesh(true), "Color,Matcap,Normals,Depth", 0],
    ["a mesh without", mesh(false), "Matcap,Normals,Depth", 1],
    ["points with colors", points(true), "Color,Matcap,Normals,Depth", 0],
    ["points without", points(false), "Matcap,Normals,Depth", 1],
  ]) {
    const error = await show(file, "scene.ply");
    check(`${what}: what's listed`, !error && shades() === want, error || shades());
    check(`${what}: what it starts with`, is(first), `${settings.mode} ${$("mode").value}`);
    pick(2);
    check(`${what}: another can be picked`, is(2), settings.mode); // and the next scene starts over
  }
  setMode(QuadViews.area);
  check("one that the scene doesn't have isn't set", is(1), settings.mode);

  // The same example in another encoding keeps it, if it has it.
  const own = { name: "room.json" }, other = { name: "yard.json" }, as = metadata => ({ example: true, metadata });
  await show(soup(2, 0), "a.ply", as(own));
  pick(3);
  await show(splats, "b.ply", as(own));
  check("another encoding keeps the shading", is(3), settings.mode);
  await show(soup(2, 0), "a.ply", as(own));
  pick(QuadViews.doubleSided);
  await show(splats, "b.ply", as(own));
  check("unless it doesn't have it", is(0), settings.mode);
  pick(3);
  await show(soup(2, 0), "c.ply", as(other));
  check("another example starts over", is(0), settings.mode);

  // Metadata's settings.
  const cameras = [0, 1, 2].map(k => ({ id: k, img_name: `${k}.png`, width: 640, height: 480, position: [k - 1, k % 2, 0], rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], fx: 500, fy: 500 }));
  pick(3);
  const error = await show(JSON.stringify({ settings: { mode: 2 }, cameras }), "set.json");
  check("cameras say which", !error && is(2), error || settings.mode);
  await show(splats, "d.ply");
  check("and still do for the next scene", is(2), settings.mode);
  clearScene();
  check("without a scene it's Color", is(0) && shades() === "Color,Matcap,Normals,Depth", `${settings.mode} ${shades()}`);
  return { done: done.length, failures };
}

await runChecks(checks);
