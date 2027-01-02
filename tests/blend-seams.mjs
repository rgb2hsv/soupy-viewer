// Checks that the seams between quads blend, and only them, once the camera is still, in Chrome with WebGPU, and that WebGL2 leaves them: node tests/blend-seams.mjs
import { runChecks } from "./chrome.mjs";

// Runs in the page. Upright quads 4 away that fill a 240 x 180 view.
async function checks(webgl) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const C0 = 0.28209479177387814, C1 = 0.4886025119029199, W = 240, H = 180;
  const look = (width, height) => { camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [0, 0, 4], eye: [0, 0, -4], lens: [200, 200, width / 2, height / 2], width, height, active: true }; dirty = true; };
  // Quads from x0 to x1, each with its colors, and its harmonics' part along z.
  const show = async (quads, info = {}) => {
    const infos = { grid: 1, grid_sides: 1, sh_degree: 0, exponent: 2, grid_reach: 0, scene_units: 1, step: 0, ...info }, cells = infos.grid ** 2;
    const names = [..."0123"].flatMap(k => ["x" + k, "y" + k, "z" + k]).concat("log_sigma", "opacity", Array.from({ length: cells * 3 }, (_, i) => `f_dc_${i}`), Array.from({ length: infos.sh_degree ? 9 : 0 }, (_, i) => `f_rest_${i}`));
    const rows = quads.map(({ x0, x1, colors, along = 0 }) => [x0, -8, 0, x1, -8, 0, x1, 8, 0, x0, 8, 0, -4, 12, ...colors.map(c => (c - 0.5) / C0), ...(infos.sh_degree ? [0, 1, 2].flatMap(() => [0, along / C1, 0]) : [])].join(" "));
    const ply = ["ply", "format ascii 1.0", "element soup_info 1", ...Object.keys(infos).map(n => `property float ${n}`), `element polygon ${quads.length}`,
      ...names.map(n => `property float ${n}`), "end_header", Object.values(infos).join(" "), ...rows].join("\n") + "\n";
    await open(new TextEncoder().encode(ply).buffer, "seams.ply");
    if ($("error").textContent) throw new Error($("error").textContent);
    settings.fill = 0;
    setSpin(false);
    look(W, H);
    await wait(100);
  };
  const pair = step => show([{ x0: -8, x1: 0, colors: [0.5, 0.5, 0.5] }, { x0: 0, x1: 8, colors: [0, 0, 0].map(() => 0.5 + step / 255) }]);
  const shot = (seams, given = {}) => {
    const all = { ...given, seams }, before = Object.fromEntries(Object.keys(all).map(k => [k, settings[k]]));
    Object.assign(settings, all);
    const c = soupy.capture(), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    Object.assign(settings, before);
    return d;
  };
  const most = (a, b) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), a.length === b.length ? 0 : 255);
  const red = (d, x) => d[(90 * W + x) * 4];
  const steepest = d => { let s = 0; for (let x = 1; x < W; x++) s = Math.max(s, Math.abs(red(d, x) - red(d, x - 1))); return s; };

  check("Blend seams starts at 20", settings.seams === 20 && $("seams").value === "20", settings.seams);
  await pair(8);
  if (webgl) {
    check("its slider is off", $("seams").disabled && $("seams").title.includes("WebGPU"));
    check("nothing blends", most(shot(0), shot(64)) === 0);
    await wait(400);
    check("nor is a blend waited for", !seamsLeft && !dirty);
    return { done: done.length, failures };
  }
  check("its slider is on", !$("seams").disabled);
  const seam = shot(0), blended = shot(64);
  check("a small step between quads goes", steepest(seam) >= 3 && steepest(blended) * 2 <= steepest(seam), [steepest(seam), steepest(blended)]);
  check("the quads keep their colors far away from it", Math.abs(red(blended, 5) - red(seam, 5)) <= 1 && Math.abs(red(blended, 234) - red(seam, 234)) <= 1);
  check("but not 20 pixels away, so that no patch is left", red(blended, 100) - red(seam, 100) >= 2 && red(seam, 140) - red(blended, 140) >= 2, [red(blended, 100) - red(seam, 100), red(seam, 140) - red(blended, 140)]);
  for (const given of [{ mode: 1 }, { mode: 2 }, { mode: 3 }, { outline: true }, { cells: true }]) check(`${JSON.stringify(given)} doesn't blend`, most(shot(0, given), shot(64, given)) === 0);
  const fills = shot(64, { fill: 8 });
  check("the gaps' fill changes nothing where there are none, but for rounding", most(fills, blended) <= 1, most(fills, blended));
  // Sizes with one level, a few and all of them, one after the other. The quads cover all of each.
  for (const [width, height] of [[1, 1], [3, 200], [200, 5], [241, 179]]) {
    look(width, height);
    const d = shot(64);
    let covered = d.length === width * height * 4;
    for (let i = 0; i < d.length; i += 4) covered = covered && d[i] >= 124 && d[i] <= 140;
    check(`it draws at ${width} by ${height}`, covered);
  }
  // Fewer of the page's pixels than the canvas has make the reach longer than a 16-bit float has room for, squared.
  look(W, H);
  await wait(50);
  await show([{ x0: -1, x1: 0, colors: [0.5, 0.5, 0.5] }, { x0: 0, x1: 1, colors: [0.53, 0.53, 0.53] }]);
  Object.defineProperty(canvas, "clientWidth", { value: W / 8, configurable: true });
  const wide = shot(64);
  delete canvas.clientWidth;
  check("quads with nothing around them stay when the reach is very long", Math.abs(red(wide, 100) - 128) < 12 && Math.abs(red(wide, 140) - 128) < 12 && red(wide, 5) === 0, [red(wide, 100), red(wide, 140), red(wide, 5)]);
  await pair(60);
  check("a large step stays", most(shot(0), shot(20)) <= 1, most(shot(0), shot(20)));
  for (const bright of [0.5, 0.95]) {
    const cells = [{ x0: -8, x1: 8, colors: Array.from({ length: 48 }, (_, i) => bright + ((Math.floor(i / 3) * 7 + i % 3) % 5 - 2) * 0.03) }];
    await show(cells, { grid: 4 });
    const sharp = shot(0), kept = shot(64);
    check(`a quad's own colors stay, around ${bright}`, new Set(sharp).size >= 5 && most(sharp, kept) <= 1, most(sharp, kept));
    await show(cells, { grid: 4, picture_blur: 2 });
    check("a blended picture is blurred too, as its file says", most(shot(64), kept) > 1 && most(shot(0), shot(64)) <= 1, [most(shot(64), kept), most(shot(0), shot(64))]);
  }
  await show([-1, 1].map(side => ({ x0: side < 0 ? -8 : 0, x1: side < 0 ? 0 : 8, colors: [0.5, 0.5, 0.5], along: side * 30 / 255 })), { sh_degree: 1 });
  const apart = shot(0), together = shot(20);
  check("a step of the harmonics' goes, however large", steepest(apart) >= 20 && steepest(together) * 4 <= steepest(apart), [steepest(apart), steepest(together)]);

  // It waits until the camera is still. What the loop draws with is all that's looked at.
  await pair(8);
  camera.fixed = null;
  frame();
  dirty = true;
  await wait(500);
  const drawnWith = [], drawView = renderer.draw;
  renderer.draw = v => { drawnWith.push(v.seams > 0); drawView.call(renderer, v); };
  const over = async change => { drawnWith.length = 0; await change(); return [...drawnWith]; };
  let seen = await over(() => wait(300));
  check("a still view isn't drawn again", seen.length === 0, seen);
  const turn = async () => { for (let k = 0; k < 6; k++) { camera.yaw += 0.02; dirty = true; await wait(30); } };
  seen = await over(turn);
  check("it isn't blended while the camera moves", seen.length > 1 && !seen.some(Boolean), seen);
  seen = await over(() => wait(500));
  check("it is once, after that", seen.length >= 1 && seen.filter(Boolean).length === 1 && seen[seen.length - 1], seen);
  seen = await over(async () => { camera.fov += 5; dirty = true; await wait(60); });
  check("nor while the field of view changes", seen.length > 0 && !seen.some(Boolean), seen);
  await wait(400);
  setSpin(true);
  settings.spinSpeed = 5;
  seen = await over(() => wait(400));
  check("nor while Orbit turns", seen.length > 1 && !seen.some(Boolean), seen);
  setSpin(false);
  settings.spinSpeed = 0;
  seen = await over(() => wait(500));
  check("and is once that stops", seen[seen.length - 1] === true && seen.filter(Boolean).length === 1, seen);
  $("seams").value = 0;
  $("seams").dispatchEvent(new Event("input"));
  seen = await over(() => wait(300));
  check("0 turns it off, at once", $("seamsOut").textContent === "off" && seen.length >= 1 && !seen.some(Boolean), seen);
  return { done: done.length, failures };
}
await runChecks(checks);
