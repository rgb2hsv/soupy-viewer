// Start: WebGPU if the browser has it, else WebGL2.
"use strict";

async function start() {
  const params = new URLSearchParams(location.search);
  if (params.get("renderer") !== "webgl") {
    try { renderer = await createGpuRenderer(params.get("renderer") === "webgpu"); } catch (e) { console.warn("WebGPU didn't start:", e); renderer = null; }
    if (!renderer) {
      // A canvas that WebGPU took can't be WebGL2's.
      const fresh = document.createElement("canvas");
      fresh.id = "canvas";
      canvas.replaceWith(fresh);
      canvas = fresh;
    }
  }
  if (!renderer) {
    try { renderer = createGlRenderer(); } catch (e) { console.error(e); $("error").textContent = e.message; return; }
  }
  if (!renderer) { $("error").textContent = "This viewer needs WebGPU or WebGL2."; return; }
  window.soupy = {
    get renderer() { return renderer.name; }, get scene() { return scene; }, get soup() { return scene; },
    order: () => renderer.order && renderer.order(), pose: projection,
    capture: snapshot, get cameras() { return capture; }, projection, camera, settings, setMode, redraw: () => { dirty = true; },
  };
  showModes(null);
  showStats();
  if (!renderer.keepsCoverage) for (const id of ["normalize", "fill"]) { $(id).disabled = true; $(id).title = "This needs WebGPU, or WebGL2 with float targets"; }
  if (!renderer.blendsSeams) { $("seams").disabled = true; $("seams").title = "This needs WebGPU"; }
  requestAnimationFrame(loop); // before the file, which is drawn as it comes
  const file = params.get("file");
  examples = listExamples();
  if (file) await openUrl(file);
  else if (!params.get("cameras")) await openPhoneExample();
  if (params.get("cameras") && !$("error").textContent) await openUrl(params.get("cameras"), null, Boolean(file));
}
start();
