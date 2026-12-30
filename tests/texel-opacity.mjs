// Checks that quads' grids of opacities are drawn, from a PLY and a version 6 .zsoup, and the shadings that show what quads store, in
// Chrome, with WebGL2 and WebGPU: node tests/texel-opacity.mjs
import { readFileSync } from "node:fs";
import { runChecks } from "./chrome.mjs";

// The same five upright quads as gsoup saves them, 5 away and 1 apart, with their fronts to the origin. Each has a color, and opacities on
// a grid of its own, u down and v to the right: none, 4 x 4, one of a third, 3 x 3 that are all solid, and 5 x 5 on a smaller quad.
const files = Object.fromEntries(["ply", "zsoup"].map(n => [n, readFileSync(new URL(`texel-opacity/quads.${n}`, import.meta.url)).toString("base64")]));
files.v5 = readFileSync(new URL("zsoup/v5.zsoup", import.meta.url)).toString("base64");

// Runs in the page.
async function checks(webgl, files) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms)), W = 600, H = 200;
  const quads = [{ n: 0, half: 0.45, color: [204, 51, 51] }, { n: 4, half: 0.45, color: [255, 204, 102], back: [51, 102, 255] }, { n: 1, half: 0.45, color: [102, 204, 255] },
    { n: 3, half: 0.45, color: [51, 204, 51] }, { n: 5, half: 0.3, color: [255, 255, 255] }];
  const level = (p, c) => p === 3 ? 1 : p === 2 ? 1 / 3 : (c * 7 + Math.floor(c / 4)) % 4 / 3;
  // Blended between the cells' centers, and as at the outer ones beyond them.
  const shareAt = (p, u, v) => {
    const n = quads[p].n;
    if (n === 0) return 1;
    const a = Math.min(Math.max(u * n - 0.5, 0), n - 1), b = Math.min(Math.max(v * n - 0.5, 0), n - 1), i = Math.floor(a), j = Math.floor(b);
    const at = (x, y) => level(p, Math.min(y, n - 1) * n + Math.min(x, n - 1));
    return (at(i, j) * (i + 1 - a) + at(i + 1, j) * (a - i)) * (j + 1 - b) + (at(i, j + 1) * (i + 1 - a) + at(i + 1, j + 1) * (a - i)) * (b - j);
  };
  const front = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [0, 0, 0], eye: [0, 0, 0] }, behind = { R: [-1, 0, 0, 0, 1, 0, 0, 0, -1], T: [0, 0, 10], eye: [0, 0, 10] };
  const show = async (from, mode = 0) => {
    camera.fixed = { ...from, lens: [500, 500, W / 2, H / 2], width: W, height: H, active: true };
    setMode(mode);
    await wait(250);
    const c = soupy.capture();
    return c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  };
  // The most that any of the quads' pixels, but for those by their edges, is off by from want(p, share).
  const worst = (d, mirrored, want) => {
    let most = 0, count = 0;
    quads.forEach(({ half }, p) => {
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const right = (x + 0.5 - W / 2) / 100, X = (mirrored ? -right : right) - (p - 2), Y = (y + 0.5 - H / 2) / 100;
        if (Math.max(Math.abs(X), Math.abs(Y)) > half - 0.03) continue;
        const color = want(p, shareAt(p, (Y / half + 1) / 2, (X / half + 1) / 2));
        for (let ch = 0; ch < 3; ch++) most = Math.max(most, Math.abs(d[(y * W + x) * 4 + ch] - Math.min(Math.max(color[ch], 0), 255)));
        count++;
      }
    });
    return count > 20000 ? most : Infinity;
  };
  const near = (name, d, mirrored, want, most = 3) => { const off = worst(d, mirrored, want); check(name, off <= most, `${off} of 255 off`); };
  const bytesOf = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  const load = async (bytes, name) => {
    await open(bytes.buffer, name);
    Object.assign(settings, { fill: 0, normalize: false, background: [0, 0, 0] });
    setSpin(false); // on since the file opened, it would leave these cameras
    return $("error").textContent;
  };
  const row = name => (scene.rows.find(r => r[0] === name) || [])[1];
  const shades = () => [...$("mode").options].map(o => o.textContent).join();
  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);

  for (const name of ["ply", "zsoup"]) {
    const error = await load(bytesOf(files[name]), `quads.${name}`);
    if (error) { check(`${name} opens`, false, error); continue; }
    if (name === "zsoup") check("it's version 6", row("Format") === "version 6", row("Format"));
    // The .zsoup leaves out grids that are solid all over.
    check(`${name}'s panel says how many`, row("Texel opacity") === (name === "ply" ? "51 texels on 4 quads" : "42 texels on 3 quads"), row("Texel opacity"));
    near(`${name} from the front`, await show(front), false, (p, share) => quads[p].color.map(c => c * share));
    // The back's own colors, or the front's, and the same opacities.
    near(`${name} from behind`, await show(behind), true, (p, share) => (quads[p].back || quads[p].color).map(c => c * share));
    check(`${name}'s shadings`, shades() === "Color,Matcap,Normals,Depth,Double-sided,View-dependent,Grid size,Opacity,Quad area", shades());
    check("Color has no legend", $("legend").hidden);
    const seen = (yes, no) => (p, share) => yes(p) ? no.yes.map(c => c * share) : no.no.map(c => c * share);
    near(`${name}'s double-sided quads`, await show(front, 5), false, seen(p => p === 1, { yes: [242.25, 140.25, 38.25], no: [63.75, 114.75, 178.5] }));
    check("their legend", !$("legend").hidden && /own colors/.test($("legend").textContent), $("legend").textContent);
    const views = { yes: [242.25, 89.25, 140.25], no: [76.5, 89.25, 102] };
    near(`${name}'s view-dependent quads`, await show(front, 6), false, seen(p => p === 2, views));
    near(`${name}'s from behind, where none are`, await show(behind, 6), true, seen(() => false, views));
    // Turbo in these is checked by the order of its colors: blue, then green, then red.
    const middle = (d, p) => { const at = (100 * W + 300 + (p - 2) * 100) * 4; return [d[at], d[at + 1], d[at + 2]]; };
    const sizes = await show(front, 7), first = middle(sizes, 0), fourth = middle(sizes, 3), last = middle(sizes, 4);
    check(`${name}'s grid sizes`, first[2] > first[0] && first[2] > first[1] && fourth[1] > fourth[0] && last[1] > last[2], [first, fourth, last].join(" | "));
    const texels = await show(front, 8);
    near(`${name}'s texels' opacities`, texels, false, (p, share) => p === 0 || (p === 3 && name === "zsoup") ? [51, 89.25, 127.5]
      : [share < 0.5 ? 216.75 + (255 - 216.75) * share * 2 : 255, share < 0.5 ? 25.5 + (216.75 - 25.5) * share * 2 : 216.75 + (255 - 216.75) * (share * 2 - 1), share < 0.5 ? 25.5 + 51 * share * 2 : 76.5 + 178.5 * (share * 2 - 1)], 4);
    const areas = await show(front, 9), large = middle(areas, 0), small = middle(areas, 4);
    check(`${name}'s areas`, large[0] > large[2] && small[2] > small[0], [large, small].join(" | "));
    check("the areas' legend has the smallest and largest", $("legend").textContent.includes("3.6e-1") && $("legend").textContent.includes("8.1e-1"), $("legend").textContent);
  }

  // A file without them has the other shadings, and no row for them.
  check("version 5 opens", await load(bytesOf(files.v5), "v5.zsoup") === "" && row("Format") === "version 5" && row("Texel opacity") === undefined, $("error").textContent);
  check("it opens in Color, without Opacity", settings.mode === 0 && $("mode").value === "0" && !shades().includes("Opacity") && shades().includes("Quad area"), `${settings.mode} ${shades()}`);
  setMode(9);
  // Files that don't add up are refused.
  const cut = bytesOf(files.ply), text = new TextDecoder("latin1").decode(cut), at = text.indexOf("element texel_opacity 51");
  // Without the last one, which is just before soup_info's fields of 4 bytes.
  const fields = (text.slice(text.indexOf("element soup_info"), text.indexOf("end_header")).match(/property/g) || []).length * 4;
  cut.set(new TextEncoder().encode("element texel_opacity 50"), at);
  cut.copyWithin(cut.length - fields - 1, cut.length - fields);
  const log = console.error;
  console.error = () => {}; // open() logs what it can't read
  check("a PLY with too few of them is refused", /have 51 opacities, but its texel_opacity has 50/.test(await load(cut.slice(0, -1), "cut.ply")), $("error").textContent);
  console.error = log;
  const triangle = "ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n";
  await load(new TextEncoder().encode(triangle), "triangle.ply");
  check("a mesh without colors opens in Matcap", settings.mode === 1 && shades() === "Matcap,Normals,Depth", `${settings.mode} ${shades()}`);
  await wait(100);
  check("and its legend is gone", $("legend").hidden);
  return { done: done.length, failures };
}

await runChecks(checks, files);
