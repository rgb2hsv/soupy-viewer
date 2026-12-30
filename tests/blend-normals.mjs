// Checks that Matcap and Normals blend the normals in a pixel by slerp, not their shades, in Chrome, with WebGL2 and WebGPU: node tests/blend-normals.mjs
import { runChecks } from "./chrome.mjs";

// Runs in the page. Quads 5 or so away that cover the middle of a 400 x 300 view, tilted about its x or y axis.
async function checks(webgl) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const W = 400, H = 300, C0 = 0.28209479177387814, white = 0.5 / C0;
  const add3 = (...v) => [0, 1, 2].map(k => v.reduce((s, a) => s + a[k], 0)), scale = (a, s) => a.map(x => x * s), inner = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unitOf = a => scale(a, 1 / Math.hypot(...a));
  // How much of a pixel a quad covers comes from its opacity and angle: read it from the picture's alpha instead, one quad at a time.
  // turned: corners the other way around, so the file's normal faces away from the camera.
  const quad = ({ z, degrees, axis = "y", tau, turned = false }) => {
    const c = Math.cos(degrees * Math.PI / 180), s = Math.sin(degrees * Math.PI / 180);
    const at = (x, y) => axis === "y" ? [x * c, y, z + x * s] : [x, y * c, z + y * s];
    const corners = [at(-2, -2), at(2, -2), at(2, 2), at(-2, 2)];
    if (turned) corners.reverse();
    return { row: [...corners.flat(), Math.log(0.002), tau, white, white, white], normal: axis === "y" ? [s, 0, -c] : [0, s, -c] };
  };
  const names = [..."0123"].flatMap(k => ["x" + k, "y" + k, "z" + k]).concat("log_sigma", "opacity", "f_dc_0", "f_dc_1", "f_dc_2");
  const infos = { grid: 1, grid_sides: 1, sh_degree: 0, exponent: 2, grid_reach: 0, scene_units: 1, step: 0 };
  const show = async quads => {
    const ply = ["ply", "format ascii 1.0", "element soup_info 1", ...Object.keys(infos).map(n => `property float ${n}`), `element polygon ${quads.length}`,
      ...names.map(n => `property float ${n}`), "end_header", Object.values(infos).join(" "), ...quads.map(q => q.row.join(" "))].join("\n") + "\n";
    await open(new TextEncoder().encode(ply).buffer, "normals.ply");
    if ($("error").textContent) throw new Error($("error").textContent);
    settings.fill = 0;
    setSpin(false);
    camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [0, 0, 0], eye: [0, 0, 0], lens: [500, 500, W / 2, H / 2], width: W, height: H, active: true };
  };
  // The middle pixel, 0 to 1.
  const pixel = async (given = {}) => {
    const was = { ...settings };
    Object.assign(settings, given);
    dirty = true;
    await wait(300);
    const c = soupy.capture(), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data, i = (H / 2 * W + W / 2) * 4;
    Object.assign(settings, was);
    return [d[i] / 255, d[i + 1] / 255, d[i + 2] / 255];
  };
  // A white quad over black, not divided by how much it covers, is as bright as that.
  const coverage = async q => { await show([q]); return (await pixel({ mode: 0, normalize: false }))[0]; };
  const off = (a, b) => Math.max(...a.map((x, k) => Math.abs(x - b[k])));
  const slerp = (a, b, t) => { const w = Math.acos(inner(a, b)); return add3(scale(a, Math.sin((1 - t) * w) / Math.sin(w)), scale(b, Math.sin(t * w) / Math.sin(w))); };
  const shadeOf = n => n.map(x => 0.5 + 0.5 * x);
  const matcapOf = n => {
    const light = unitOf([-0.45, -0.6, -0.65]), halfway = unitOf(add3(light, [0, 0, -1]));
    const s = 0.18 * (0.5 + 0.15 * n[1]) + 0.8 * Math.max(inner(n, light), 0), more = 0.3 * Math.max(inner(n, halfway), 0) ** 48 + 0.18 * (1 - Math.abs(n[2])) ** 3;
    return [0.78, 0.74, 0.70].map(c => Math.min(c * s + more, 1));
  };

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  // The far one is opaque; the near one is over it.
  const far = quad({ z: 6, degrees: -70, tau: 50 }), near = quad({ z: 4, degrees: 65, tau: -1.4 });
  const a = await coverage(near);
  check("the near quad is see-through", a > 0.15 && a < 0.6, a);
  await show([far, near]);
  const between = slerp(far.normal, near.normal, a), linear = unitOf(add3(scale(far.normal, 1 - a), scale(near.normal, a)));
  check("the checks can tell slerp from normalizing the sum", off(shadeOf(between), shadeOf(linear)) > 0.02, off(shadeOf(between), shadeOf(linear)));
  let got = await pixel({ mode: 2 });
  check("Normals: slerp by opacity", off(got, shadeOf(between)) < 0.008, `${got} for ${shadeOf(between)}`);
  got = await pixel({ mode: 1 });
  check("Matcap: the shade of the normal between", off(got, matcapOf(between)) < 0.012, `${got} for ${matcapOf(between)}`);

  // Files' normals that face away are turned around first.
  await show([quad({ z: 6, degrees: -70, tau: 50, turned: true }), near]);
  got = await pixel({ mode: 2 });
  check("one that faces away is turned to the camera", off(got, shadeOf(between)) < 0.008, `${got} for ${shadeOf(between)}`);

  // Over the background, only how much of the pixel is covered dims it.
  await show([near]);
  got = await pixel({ mode: 2, normalize: false });
  check("one quad keeps its normal, over the background", off(got, scale(shadeOf(near.normal), a)) < 0.008, `${got} for ${scale(shadeOf(near.normal), a)}`);

  // Three whose normals aren't in one plane: their weighted mean on the sphere, found here by repeating the step from mean to mean.
  const three = [quad({ z: 7, degrees: -50, tau: 50 }), quad({ z: 5, degrees: 45, axis: "x", tau: -0.5 }), near], over = [1, await coverage(three[1]), a];
  const weights = three.map((_, i) => over.slice(i + 1).reduce((w, x) => w * (1 - x), over[i]));
  let mean = unitOf(add3(...three.map((q, i) => scale(q.normal, weights[i]))));
  for (let k = 0; k < 50; k++) {
    const t = add3(...three.map((q, i) => { const c = inner(mean, q.normal), t = add3(q.normal, scale(mean, -c)), s = Math.hypot(...t); return scale(t, s > 1e-9 ? weights[i] * Math.atan2(s, c) / s : 0); }));
    const angle = Math.hypot(...t);
    if (angle > 1e-9) mean = unitOf(add3(scale(mean, Math.cos(angle)), scale(t, Math.sin(angle) / angle)));
  }
  await show(three);
  got = await pixel({ mode: 2 });
  check("three: their mean on the sphere", off(got, shadeOf(mean)) < 0.012, `${got} for ${shadeOf(mean)}`);

  // Lines are drawn over the shading in their own color.
  await show([far, near]);
  got = await pixel({ mode: 2, outline: true });
  const plain = await pixel({ mode: 2 });
  check("no lines in the middle of the quads", off(got, plain) < 0.008, `${got} for ${plain}`);
  settings.outline = true; settings.mode = 2; dirty = true;
  await wait(300);
  const c = soupy.capture(), d = c.getContext("2d").getImageData(0, 0, W, H).data;
  let wire = 0;
  for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 89) < 12 && Math.abs(d[i + 1] - 217) < 12 && d[i + 2] > 243) wire++;
  settings.outline = false; settings.mode = 0;
  check("and the wireframe's color on the edges", wire > 50, wire);
  return { done: done.length, failures };
}

await runChecks(checks);
