// Checks that quads fade across their edges where their file says they were trained to, and from there on where it doesn't, as the trainer
// draws them, in Chrome, with WebGL2 and WebGPU: node tests/centered-edges.mjs
import { runChecks } from "./chrome.mjs";
import { zsoupWith } from "./zsoup-info.mjs";

// Runs in the page. Upright white quads 5 away, 100 pixels a unit, in a 400 x 300 view over black: a solid one, a faint one and a narrow one.
async function checks(webgl, { zsoups, newest, refused, faded }) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const C0 = 0.28209479177387814, W = 400, H = 300, Wide = Math.sqrt(0.3);
  const quads = [{ x: [-1.7, 0.2], y: [-0.803, 0.8], logit: 12 }, { x: [0.5, 0.9], y: [-0.5, 0.204], logit: -0.2 }, { x: [1.2, 1.213], y: [-0.9, 0.9], logit: 1 }];
  const names = [..."0123"].flatMap(k => ["x" + k, "y" + k, "z" + k]).concat("log_sigma", "opacity", "f_dc_0", "f_dc_1", "f_dc_2");
  const show = async (buffer, name, T = [0, 0, 0]) => {
    await open(buffer, name);
    if ($("error").textContent) throw new Error($("error").textContent);
    Object.assign(settings, { fill: 0, seams: 0, normalize: false });
    setSpin(false);
    camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T, eye: T.map(t => -t), lens: [500, 500, W / 2, H / 2], width: W, height: H, active: true };
    dirty = true;
    await wait(300);
    const c = soupy.capture();
    return c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  };
  const plyOf = (more, drawn = quads) => {
    const infos = { grid: 1, grid_sides: 1, sh_degree: 0, exponent: 2, grid_reach: 0, scene_units: 1, step: 0, ...more };
    const rows = drawn.map(({ x: [x0, x1], y: [y0, y1], logit, sigma = 1e-5 }) => [x0, y0, 5, x1, y0, 5, x1, y1, 5, x0, y1, 5, Math.log(sigma), logit, ...Array(3).fill(0.5 / C0)].join(" "));
    const ply = ["ply", "format ascii 1.0", "element soup_info 1", ...Object.keys(infos).map(n => `property float ${n}`), `element polygon ${drawn.length}`,
      ...names.map(n => `property float ${n}`), "end_header", Object.values(infos).join(" "), ...rows].join("\n") + "\n";
    return new TextEncoder().encode(ply).buffer;
  };
  const showPly = more => show(plyOf(more), "edges.ply");

  // By sums over the normal density, which nothing in the shaders does.
  const pdf = x => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
  const cdf = x => {
    if (x < -8 || x > 8) return x > 0 ? 1 : 0;
    let sum = 0;
    for (let i = 0; i < 400; i++) sum += pdf(x * (i + 0.5) / 400);
    return 0.5 + sum * x / 400;
  };
  // What a quad's fade adds up to in pixels: within its edges, whose lines get shorter inward by 2 P / (2 r) a pixel, and past them, round its corners.
  const mass = (area, perimeter, centered) => {
    const r = 2 * area / perimeter, n = 4000;
    let sum = centered ? 0 : area;
    for (let i = 0; i < n; i++) {
      const out = 9 * Wide * (i + 0.5) / n, inward = r * (i + 0.5) / n;
      sum += (perimeter + 2 * Math.PI * out) * (centered ? cdf(-out / Wide) : Math.exp(-0.5 * (out / Wide) ** 2)) * 9 * Wide / n;
      if (centered) sum += (perimeter - perimeter / r * inward) * cdf(inward / Wide) * r / n;
    }
    return sum;
  };
  const expected = centered => quads.map(({ x, y, logit }) => {
    const edges = [W / 2 + x[0] * 100, W / 2 + x[1] * 100, H / 2 + y[0] * 100, H / 2 + y[1] * 100], w = edges[1] - edges[0], h = edges[3] - edges[2];
    const slant = Math.hypot((x[0] + x[1]) / 2, (y[0] + y[1]) / 2, 5) / 5; // a ray at a slant goes through more of it
    const tau = slant * Math.log1p(Math.exp(logit)) * w * h / mass(w * h, 2 * (w + h), centered), kept = new Map();
    return (px, py) => {
      const [l, r, t, b] = [px + 0.5 - edges[0], edges[1] - px - 0.5, py + 0.5 - edges[2], edges[3] - py - 0.5], inside = Math.min(l, r, t, b) >= 0;
      const d = inside ? Math.min(l, r, t, b) : -Math.hypot(Math.min(l, r, 0), Math.min(t, b, 0)), key = d.toFixed(4);
      if (!kept.has(key)) {
        const u = d / Wide, past = !inside && 0.5 * u * u > 4.5;
        kept.set(key, past ? 0 : centered ? -Math.expm1(-tau) * cdf(u) : -Math.expm1(-tau * (inside ? 1 : Math.exp(-0.5 * u * u))));
      }
      return kept.get(key);
    };
  });
  const regions = [[0, 235], [235, 300], [305, 340]];
  const compare = (picture, centered) => expected(centered).map((alphaAt, q) => {
    let worst = 0, sum = 0;
    for (let y = 0; y < H; y++) for (let x = regions[q][0]; x < regions[q][1]; x++) {
      const shown = picture[(y * W + x) * 4];
      worst = Math.max(worst, Math.abs(shown - 255 * alphaAt(x, y)));
      sum += shown / 255;
    }
    const { x, y } = quads[q];
    return { worst, share: sum / ((x[1] - x[0]) * (y[1] - y[0]) * 1e4) };
  });

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  const plain = await showPly({}), off = await showPly({ centered_edges: 0 }), on = await showPly({ centered_edges: 1 });
  check("0 is as before", plain.every((v, i) => v === off[i]));
  const before = compare(plain, false), centered = compare(on, true), text = r => r.map(({ worst, share }) => `${worst.toFixed(2)} of 255 off, covers ${share.toFixed(3)}`).join("; ");
  ["solid", "faint", "narrow"].forEach((name, q) => {
    check(`a ${name} quad fades across its edges as in the trainer`, centered[q].worst < 1.6, text(centered));
    check(`and from its edges on without it, ${name}`, before[q].worst < 1.6, text(before));
  });
  check("a solid quad covers its own area", Math.abs(centered[0].share - 1) < 0.003 && before[0].share > 1.02, `${text(centered)} | ${text(before)}`);
  // A .zsoup says it too.
  const pictures = [];
  for (const data of zsoups) pictures.push(await show(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer, "edges.zsoup"));
  const most = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);
  check("a .zsoup without it is as before", pictures[0].some((v, i) => i % 4 < 3 && v > 0) && most(pictures[0], pictures[1]) === 0);
  check("a .zsoup's quads fade across their edges", most(pictures[0], pictures[2]) > 20, most(pictures[0], pictures[2]));
  const newer = [];
  for (const data of newest) newer.push(await show(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer, "newest.zsoup", [-1.4, -0.08, 5]));
  check("version 8 of the .zsoup without them looks as version 5", newer[0].some((v, i) => i % 4 < 3 && v > 0) && most(newer[0], newer[1]) === 0);
  check("and fades across its edges with them", most(newer[0], newer[2]) > 20, most(newer[0], newer[2]));
  // Each quad fades as far as its own sigma says, next to others as by itself.
  const own = quads.map((q, i) => ({ ...q, sigma: [0.01, 0.04, 0.003][i] })), says = { format_version: 16, centered_edges: 1, grid_reach: 1.6 };
  const together = await show(plyOf(says, own), "own.ply"), part = (a, [from, to]) => a.filter((v, i) => (i >> 2) % W >= from && (i >> 2) % W < to);
  const parts = [[0, 225], [225, 305], [305, 340]];
  for (const [q, name] of ["solid", "faint", "narrow"].entries()) {
    const alone = part(await show(plyOf(says, [own[q]]), "alone.ply"), parts[q]), off = most(part(together, parts[q]), alone);
    check(`a ${name} quad has its own fade`, off <= 1 && most(alone, part(on, parts[q])) > 10, `${off} of 255 off, and ${most(alone, part(on, parts[q]))} from a sharp one`);
  }
  // So do a .zsoup's: the same drawn as without them if they come to the same, all or each.
  const fadings = [];
  for (const data of faded) fadings.push(await show(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer, "faded.zsoup", [-1.4, -0.08, 5]));
  check("version 9 of the .zsoup with one fade looks as version 8", most(newer[2], fadings[0]) === 0, most(newer[2], fadings[0]));
  check("and with fades a halving below a wider one", most(newer[2], fadings[1]) <= 1, most(newer[2], fadings[1]));
  check("and wider and narrower ones show", most(newer[2], fadings[2]) > 5 && most(newer[2], fadings[3]) > 5 && most(fadings[2], fadings[3]) > 5, [most(newer[2], fadings[2]), most(newer[2], fadings[3])]);
  // The newest versions have to say which.
  const refusal = async (read, says) => { const why = await read.then(() => "opened", e => e.message); return [says.test(why), why]; };
  for (const says of [{ format_version: 16 }, { format_version: 16, centered_edges: 2 }]) {
    check("version 16 of the PLY without it is refused", ...await refusal(loadPly(plyOf(says), "refused.ply"), /centered_edges/));
  }
  check("version 16 of the PLY with it opens", most(on, await showPly({ format_version: 16, centered_edges: 1 })) === 0 && most(off, await showPly({ format_version: 16, centered_edges: 0 })) === 0);
  for (const data of refused) {
    const from = new ByteSource(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))]).stream(), { name: "refused.zsoup" });
    check("version 8 of the .zsoup without it is refused", ...await refusal(loadZsoup(from, {}), /centeredEdges/));
  }
  return { done: done.length, failures };
}

const V5 = "zsoup/v5.zsoup"; // laid out as version 8
await runChecks(checks, {
  zsoups: [zsoupWith({}), zsoupWith({ centeredEdges: false }), zsoupWith({ centeredEdges: true })],
  newest: [zsoupWith({}, V5), ...[false, true].map(centeredEdges => zsoupWith({ centeredEdges }, V5, 8))],
  faded: [[[0], 0], [[16], 1], [[0], 3], [[0, 48], 3]].map(([fades, top]) => zsoupWith({ centeredEdges: true }, V5, 9, fades, top)),
  refused: [{}, { centeredEdges: 1 }].map(info => zsoupWith(info, V5, 8)),
});
