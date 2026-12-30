// Checks the page's layout for phones: what it shows, the menu with the examples, and fingers on the view, in Chrome, with WebGL2 and
// WebGPU: node tests/phone.mjs (Node 22 or later; CHROME names the browser).
import { runPhoneChecks } from "./chrome.mjs";

// Runs in the page.
async function checks(webgl) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${JSON.stringify(detail)}`); };
  const near = (a, b, e = 1e-6) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= e);
  const shows = e => e.checkVisibility({ visibilityProperty: true }), menuOpen = () => shows($("examples")) && $("menu").getAttribute("aria-expanded") === "true";
  const ply = "ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n1 2 3\n2 2 3\n1 3 3\n3 0 1 2\n";
  const files = { "a.ply": ply, "b.ply": ply, "index.json": JSON.stringify([{ name: "A", metadata: "a-metadata.json", encodings: ["qsoup", "mesh"], phone: "mesh" }, { name: "C", metadata: "c-metadata.json", encodings: ["qsoup"] }]),
    "a-metadata.json": JSON.stringify({ encodings: { qsoup: "a.ply", mesh: "b.ply" } }) };
  const real = window.fetch;
  window.fetch = async url => { const text = files[String(url).split("/").pop()]; return text === undefined ? new Response("", { status: 404 }) : new Response(text); };

  check("the toolbar has the menu, Shading, Polys, Orbit and Reset", [...$("tools").children].filter(shows).map(e => (e.querySelector("input, select") || e).id).join() === "menu,mode,outline,spin,reset",
    [...$("tools").children].filter(shows).map(e => e.id || e.className));
  check("their names are short", ["outlineTool", "reset"].map(id => $(id).innerText.trim()).join() === "Polys,Reset", ["outlineTool", "reset"].map(id => $(id).innerText));
  check("they fit", $("tools").scrollWidth <= $("tools").clientWidth && document.documentElement.scrollWidth <= innerWidth, [$("tools").scrollWidth, $("tools").clientWidth]);
  const bar = $("tools").getBoundingClientRect(), left = $("mode").getBoundingClientRect().left - $("menu").getBoundingClientRect().right, right = bar.right - $("reset").getBoundingClientRect().right;
  check("Shading is at the left, by the menu, and Reset at the right", left >= 0 && left < 12 && right >= 0 && right < 12, [left, right]);
  check("the panel is hidden", !shows($("panel")) && !shows($("open")));
  $("menu").click();
  check("without examples, the menu has Open", shows($("open")) && !shows($("examples")));
  $("menu").click();
  examples = listExamples();
  await examples;
  $("menu").click();
  check("the menu shows the examples alone", menuOpen() && !shows($("open")) && !shows($("info")) && !shows($("stats")) && !shows($("lineWidth")));
  const [qsoup, mesh] = $("exampleList").querySelectorAll("button");
  check("their buttons are big enough for a finger", qsoup.getBoundingClientRect().height >= 40 && $("menu").getBoundingClientRect().height >= 44, qsoup.getBoundingClientRect().height);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  check("Escape closes it", !menuOpen());
  // As at the start of the page, which had no examples then.
  check("nothing opened without examples", !scene && !opening);
  const media = window.matchMedia;
  window.matchMedia = () => ({ matches: false });
  await openPhoneExample();
  check("a narrow window with a mouse starts empty", !scene && !opening);
  window.matchMedia = media;
  await openPhoneExample();
  check("a phone starts with the example that's for phones", scene && scene.name === "b.ply" && mesh.getAttribute("aria-pressed") === "true" && qsoup.getAttribute("aria-pressed") === "false", scene && scene.name);
  const before = opening;
  await openPhoneExample();
  check("but not once something was opened", opening === before);
  clearScene();
  const pick = async b => { $("menu").click(); b.click(); for (let i = 0; i < 100 && !$("progress").hidden; i++) await new Promise(r => setTimeout(r, 20)); };
  await pick(mesh);
  check("picking one opens it and closes the menu", scene && scene.name === "b.ply" && !menuOpen(), scene && scene.name);
  await pick(mesh);
  check("picking it again leaves it open", scene && scene.name === "b.ply" && !menuOpen());

  // Fingers, by their pointer events. A made-up pointer can't be captured.
  view.setPointerCapture = () => {};
  const finger = (type, pointerId, x, y) => canvas.dispatchEvent(new PointerEvent(`pointer${type}`, { pointerId, pointerType: "touch", clientX: x, clientY: y, button: type === "move" ? -1 : 0, bubbles: true }));
  const now = () => [camera.distance, camera.yaw, camera.pitch, ...camera.target], start = now();
  $("menu").click();
  let was = now();
  finger("down", 1, 100, 400);
  finger("up", 1, 100, 400);
  check("a tap on the view closes the menu", !menuOpen() && near(now(), was));
  finger("down", 1, 100, 400);
  finger("move", 1, 140, 400);
  check("one finger orbits", near(now(), [was[0], was[1] - 0.2, ...was.slice(2)]), [was, now()]);
  was = now();
  finger("down", 2, 240, 400);
  finger("move", 1, 90, 400);
  finger("move", 2, 290, 400);
  check("two apart zoom in, and don't turn it", Math.abs(camera.distance - was[0] / 2) < 1e-6 && near(now().slice(1, 3), was.slice(1, 3)), [was, now()]);
  was = now();
  finger("move", 1, 90, 401);
  finger("move", 2, 290, 401);
  check("side by side they pan", Math.abs(camera.distance - was[0]) < 1e-4 * was[0] && !near(camera.target, was.slice(3)) && near(now().slice(1, 3), was.slice(1, 3)), [was, now()]);
  was = now();
  finger("up", 1, 90, 401);
  check("lifting one moves nothing", near(now(), was), [was, now()]);
  finger("move", 2, 310, 401);
  check("and the other orbits on from where it is", near(now(), [was[0], was[1] - 0.1, ...was.slice(2)]), [was, now()]);
  finger("up", 2, 310, 401);
  finger("move", 2, 350, 401);
  check("with none down, nothing moves", near(now(), [was[0], was[1] - 0.1, ...was.slice(2)]) && !pointers.size, now());
  $("reset").click();
  check("Reset goes back to the view it opened with", near(now(), start), [start, now()]);

  $("error").textContent = "It didn't open";
  check("an error shows with the menu closed", shows($("error")) && !shows($("info")));
  $("error").textContent = "";
  check("the canvas has 2 pixels across one of the page's at most", canvas.width === 2 * Math.round($("view").getBoundingClientRect().width), [canvas.width, devicePixelRatio]);
  window.fetch = real;
  return { done: done.length, failures };
}

await runPhoneChecks({ width: 360, height: 740 }, checks);
