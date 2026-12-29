// The panel: what the file says, and the settings that go with it.
"use strict";

// What the file says, and how long it took: to decode, or for one that's drawn as it comes, all of it once it's there.
function showRows(s) {
  const rows = [...s.rows, ...(s.decodeMs != null ? [["Decoded in", `${s.decodeMs.toFixed(0)} ms`]] : []), ...(s.loadMs != null ? [["Loaded in", `${(s.loadMs / 1000).toFixed(1)} s`]] : [])];
  $("info").innerHTML = rows.map(([k, v]) => { const t = String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"); return `<dt title="${k}">${k}</dt><dd title="${t}">${t}</dd>`; }).join("");
}
function showInfo(s) {
  showRows(s);
  const degree = $("degree");
  degree.innerHTML = "";
  for (let d = 0; d <= s.shDegree; d++) degree.add(new Option(d === 0 ? "0 (none)" : String(d), d));
  degree.value = settings.degree = s.shDegree;
  document.querySelectorAll("[data-for]").forEach(e => { e.style.display = e.dataset.for.split(" ").includes(s.kind) ? "" : "none"; });
  $("outlineTool").title = { soup: "Outline each springl's rectangle", splats: "Outline each Gaussian's 2σ ellipse", mesh: "Draw the polygons' edges", points: "Draw a ring around each point", meshlets: "Draw the triangles' edges" }[s.kind];
  // Meshlets' own colors are their levels', and only they have the triangles' colors.
  $("mode").options[0].textContent = s.kind === "meshlets" ? "LOD levels" : "Color";
  if (settings.mode === 4 && s.kind !== "meshlets") setMode(0);
  if (s.kind === "meshlets") {
    settings.lodLevel = Math.min(settings.lodLevel, s.levels - 1);
    lodCamera.frozen = $("lodFreeze").checked = false;
    sweepPhase = settings.lodLevel;
    showLod();
  }
}
// The panel as it was before a scene opened.
const rowsAtFirst = new Map([...document.querySelectorAll("[data-for]")].map(e => [e, e.style.display]));
function showNoInfo() {
  $("info").innerHTML = $("degree").innerHTML = "";
  for (const [e, display] of rowsAtFirst) e.style.display = display;
  $("outlineTool").title = "";
  $("mode").options[0].textContent = "Color";
  if (settings.mode === 4) setMode(0); // only meshlets have it
}
function showLod() {
  const s = scene, auto = settings.lodAuto;
  document.querySelectorAll("[data-lod]").forEach(e => { e.style.display = s.levels > 1 && (!e.dataset.lod || e.dataset.lod === (auto ? "auto" : "fixed")) ? "" : "none"; });
  $("lodMode").value = auto ? "auto" : "fixed";
  $("lodSweep").checked = settings.lodSweep;
  $("lodErrorOut").textContent = `${settings.lodError.toPrecision(2)} px`;
  $("lodLevel").max = s.levels - 1;
  $("lodLevel").value = settings.lodLevel;
  $("lodLevelOut").textContent = `${settings.lodLevel} of ${s.levels - 1}`;
  $("uvGrid").disabled = !s.hasUvs;
  $("uvGrid").parentElement.title = s.hasUvs ? "" : "This file has no texture coordinates";
  $("uvCellsRow").style.display = s.hasUvs && settings.uvGrid ? "" : "none";
  $("uvCellsOut").textContent = String(Math.round(settings.uvCells));
}
const showDrawn = s => { $("lodDrawn").textContent = `${s.cut.meshlets.toLocaleString()} meshlets, ${(s.cut.corners / 3).toLocaleString()} triangles`; };
function showStats() {
  if (!renderer) return;
  const fps = frames.length > 1 ? (frames.length - 1) * 1000 / (frames[frames.length - 1] - frames[0]) : 0;
  const ms = v => v == null ? "—" : `${v.toFixed(2)} ms`, gpu = renderer.name === "WebGPU";
  const rows = [["Renderer", renderer.name], ["Depth sort", renderer.sorting], ["Blending", renderer.blending], ["Canvas", `${canvas.width} × ${canvas.height}`],
    [gpu ? "Sort (GPU)" : "Sort (CPU)", ms(renderer.stats.sortMs)], ["Draw (GPU)", ms(renderer.stats.drawMs)],
    ["Redraws", `${fps.toFixed(0)} /s`]];
  $("stats").innerHTML = rows.map(([k, v]) => `<dt title="${k}">${k}</dt><dd title="${v}">${v}</dd>`).join("");
}
