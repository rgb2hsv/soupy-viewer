// The shading modes that show what each quad of a qsoup stores (5 to 9 in its shaders), and what their colors mean.
"use strict";

const QuadViews = { doubleSided: 5, viewDependent: 6, gridSize: 7, texelOpacity: 8, area: 9 };
// The modes that only some kinds of scenes have: 4 is the meshlets' triangles.
const modeFits = (mode, kind) => mode === 4 ? kind === "meshlets" : mode < 5 || kind === "soup";

// The middle 96% of the quads' areas, as natural logarithms, which the area's colors span. Kept until more quads are in.
function areaRange(s) {
  if (s.areas && s.areas.count === s.count) return s.areas.range;
  const every = Math.max(1, Math.floor(s.count / 65536)), logs = [];
  for (let p = 0; p < s.count; p += every) {
    // Corners 0 and 1 from the center: the diagonals are twice those, so the area is twice their cross product.
    const [ax, ay, az, , bx, by, bz] = s.poly.subarray(p * 24 + 4, p * 24 + 11);
    const area = 2 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    if (area > 0) logs.push(Math.log(area));
  }
  logs.sort((a, b) => a - b);
  const at = share => logs[Math.floor((logs.length - 1) * share)], range = logs.length ? [at(0.02), at(0.98)] : [0, 1];
  s.areas = { count: s.count, range };
  return range;
}

// Turbo from its blue on, as the shaders have it (scaleColor), for the legend's bar.
const TurboBar = "linear-gradient(90deg, #4662d7, #36aaf9, #1ae4b6, #72fe5e, #c8ef34, #faba39, #f66b19, #ca2a04, #7a0403)";
let legendOf = null;
function showLegend() {
  const s = scene, box = $("legend"), mode = s && s.kind === "soup" ? settings.mode : 0;
  const key = mode >= 5 ? `${mode} ${mode === QuadViews.area ? areaRange(s) : ""}` : "";
  if (key === legendOf) return;
  legendOf = key;
  box.hidden = !key;
  const swatch = (color, text) => `<span><i style="background: ${color}"></i>${text}</span>`;
  const bar = (title, colors, marks) => `<b>${title}</b><i class="bar" style="background: ${colors}"></i><span class="marks">${marks.map(m => `<span>${m}</span>`).join("")}</span>`;
  // The colors are the shaders' (quadView).
  box.innerHTML = mode === QuadViews.doubleSided ? swatch("#f28c26", "Each side has its own colors") + swatch("#4073b3", "Both sides show the same colors")
    : mode === QuadViews.viewDependent ? swatch("#f2598c", "Color changes with the view") + swatch("#4d5966", "Same color from everywhere")
    : mode === QuadViews.gridSize ? bar("Color cells along a side", TurboBar, [1, 2, 4, 8, 16, 32])
    : mode === QuadViews.texelOpacity ? bar("Share of the quad's opacity", "linear-gradient(90deg, #d91a1a, #ffd94d, #ffffff)", ["0", "½", "1"]) + swatch("#335980", "No opacity grid")
    : mode === QuadViews.area ? bar("Quad area, in square scene units", TurboBar, areaRange(s).map(a => Math.exp(a).toExponential(1))) : "";
}
