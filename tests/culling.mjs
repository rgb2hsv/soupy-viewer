// Checks that quads and gsplats out of view are left out, and that the picture is the same without them, in Chrome, with WebGL2 and WebGPU: node tests/culling.mjs
import { runChecks } from "./chrome.mjs";

// Runs in the page.
async function checks(webgl) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const spread = size => [0, 1, 2].map(() => (random() - 0.5) * 2 * size);
  const W = 240, H = 180, N = 5000;
  const write = (name, count, names, rows, before = "", first = "") => new TextEncoder().encode(`ply\nformat ascii 1.0\n${before}element ${name} ${count}\n${names.map(n => `property float ${n}\n`).join("")}end_header\n${first}${rows.map(r => r.map(x => x.toPrecision(7)).join(" ")).join("\n")}\n`).buffer;
  // Mostly small ones, and a few that are as large as the scene.
  const sizeOf = k => k % 500 === 0 ? 4 : k % 40 === 0 ? 1 : 0.08;
  const soup = (n, exponent) => {
    const info = { grid: 1, grid_sides: 1, sh_degree: 0, exponent, grid_reach: 0, scene_units: 1, step: 0 };
    return write("polygon", n, [..."0123"].flatMap(k => ["x" + k, "y" + k, "z" + k]).concat("log_sigma", "opacity", "f_dc_0", "f_dc_1", "f_dc_2"), Array.from({ length: n }, (_, k) => {
      const c = spread(10), a = spread(sizeOf(k)), b = spread(sizeOf(k)), corner = (i, j) => c.map((x, q) => x + i * a[q] + j * b[q]);
      return [...corner(-1, -1), ...corner(1, -1), ...corner(1, 1), ...corner(-1, 1), Math.log(0.03), 1, ...spread(1.5)];
    }), `element soup_info 1\n${Object.keys(info).map(k => `property float ${k}\n`).join("")}`, Object.values(info).join(" ") + "\n");
  };
  const splats = n => write("vertex", n, ["x", "y", "z", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3", "opacity", "f_dc_0", "f_dc_1", "f_dc_2"],
    Array.from({ length: n }, (_, k) => [...spread(10), ...[1, 0.4, 0.05].map(x => Math.log(sizeOf(k) * x)), 1, ...spread(1), 1.5, ...spread(1.5)]));
  const load = async (buffer, name) => {
    await open(buffer, name);
    if ($("error").textContent) throw new Error($("error").textContent);
    setSpin(false);
    settings.fill = 0;
    settings.adapt = false;
  };
  // From `eye`, turned by yaw and pitch.
  const look = (eye, yaw, pitch, focal = 180) => {
    const [a, b, c, d] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)], R = [a, 0, -b, b * d, c, a * d, b * c, -d, a * c];
    camera.fixed = { R, T: [0, 3, 6].map(k => -(R[k] * eye[0] + R[k + 1] * eye[1] + R[k + 2] * eye[2])), eye, lens: [focal, focal * 1.1, W * 0.45, H * 0.55], width: W, height: H, active: true };
  };
  const read = (cull, quality) => {
    settings.cull = cull;
    draw(quality);
    const c = document.createElement("canvas");
    c.width = canvas.width; c.height = canvas.height;
    c.getContext("2d").drawImage(canvas, 0, 0);
    return c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  };
  const apart = (a, b) => { let most = 0; for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i])); return most; };
  const differ = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) n += [0, 1, 2].some(c => Math.abs(a[i + c] - b[i + c]) > 1); return n; };
  const unsorted = { ...FullQuality, opaque: true };
  // Dithered, before its blur, which spreads a pixel that's off over those around it.
  const readDithered = cull => {
    const whole = renderer.draw;
    renderer.draw = v => whole({ ...v, pictureBlur: 0 });
    try { return read(cull, unsorted); } finally { renderer.draw = whole; }
  };
  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);

  for (const [what, buffer, name] of [["quads", soup(N, 2), "a.ply"], ["smoothstep quads", soup(N, 0), "b.ply"], ["gsplats", splats(N), "c.ply"]]) {
    await load(buffer, name);
    const { items, blocks } = scene.bvh;
    check(`${what}: each is in the tree once`, items.length === N && new Set(items).size === N && blocks === Math.ceil(N / 256), `${items.length} ${blocks}`);
    let worst = 0, dithered = 0, least = N, some = 0, lit = 0;
    for (let k = 0; k < 14; k++) {
      look(spread(k % 2 ? 9 : 14), random() * 6.28, random() - 0.5, k % 3 ? 180 : 500);
      settings.blur = k % 4 === 3 ? 2 : 0.3;
      settings.mode = k % 5 === 4 ? 2 : 0;
      settings.outline = k % 7 === 6;
      const all = read(false), left = read(true);
      least = Math.min(least, inView);
      some += inView > 0 && inView < N;
      lit += all.some((x, i) => i % 4 < 3 && x > 60);
      worst = Math.max(worst, apart(all, left));
      dithered = Math.max(dithered, differ(readDithered(false), readDithered(true)));
    }
    Object.assign(settings, { blur: 0.3, mode: 0, outline: false });
    check(`${what}: some are left out`, some > 7 && least < N / 2 && lit > 7, `in ${some} views, down to ${least}; ${lit} show some`);
    check(`${what}: the picture's the same`, worst <= 1, `${worst} of 255 off`);
    // But for a few pixels where two cross at the same depth, as the depth buffer has it: the first drawn shows, and the order isn't the same.
    check(`${what}: and dithered`, dithered <= 5, `${dithered} of ${W * H} pixels off`);
    // The order has those in view, far to near.
    look([0, 0, 0], 1, 0);
    read(true);
    const order = webgl ? null : [...(await renderer.order())], { R, T } = projection(), depth = p => R[6] * scene.centers[p * 3] + R[7] * scene.centers[p * 3 + 1] + R[8] * scene.centers[p * 3 + 2] + T[2];
    if (order) check(`${what}: in order, once each`, order.length === inView && new Set(order).size === inView && order.every((p, i) => !i || depth(order[i - 1]) >= depth(p) - 1e-4), `${order.length} ${inView}`);
    // All behind the eye.
    look([0, 0, 60], 0, 0);
    const dark = read(true);
    check(`${what}: none with all of them behind`, inView === 0 && !dark.some((x, i) => i % 4 < 3 && x > 0), inView);
    read(true, unsorted);
    settings.mode = 1;
    read(true);
    settings.mode = 0;
    look([0, 0, -60], 0, 0);
    read(true);
    check(`${what}: all from far off`, inView === N, inView);
  }

  // Fewer than a leaf's, and just as many.
  for (const n of [1, 256, 257]) {
    await load(splats(n), "few.ply");
    look([0, 0, -40], 0, 0);
    const all = read(false), left = read(true);
    check(`${n} of them`, scene.bvh.blocks === Math.ceil(n / 256) && inView === n && apart(all, left) <= 1, inView);
  }
  // All in one place.
  const same = write("vertex", 1000, ["x", "y", "z", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3", "opacity", "f_dc_0", "f_dc_1", "f_dc_2"], Array.from({ length: 1000 }, () => [1, 1, 1, -2, -2, -2, 1, 0, 0, 0, 0, 1, 1, 1]));
  await load(same, "same.ply");
  check("all in one place", new Set(scene.bvh.items).size === 1000);
  showStats();
  check("Stats says how many are drawn", /Drawn.*of 1,000/.test($("stats").textContent), $("stats").textContent);
  return { done: done.length, failures };
}

await runChecks(checks);
