// Checks a scene's metadata.json (gsoup.SceneMetadata's): that it opens its scene, that its pose sets where the view opens and
// what Orbit turns around, that its settings come and go with it, and that examples bring theirs, in Chrome, with WebGL2 and WebGPU:
// node tests/metadata.mjs (Node 22 or later; CHROME names the browser).
import { runChecks } from "./chrome.mjs";

// Runs in the page.
async function checks(webgl) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${JSON.stringify(detail)}`); };
  const near = (a, b, e = 1e-6) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= e);
  const bytes = text => new TextEncoder().encode(text).buffer;
  const quiet = async f => { const e = console.error; console.error = () => {}; const out = await f(); console.error = e; return out; }; // open() logs what it can't read
  const still = () => { if (settings.spin) $("spin").click(); };
  const show = async (name, text) => { await open(bytes(text), name); still(); return $("error").textContent; }; // Orbit has checks of its own, below
  // Four cameras 4 from `at` that look at it, 1 up along z, with up along +z: a quarter turn from COLMAP's -y.
  const at = [1, 2, 3], cameras = [0, 1, 2, 3].map(k => {
    const a = k * Math.PI / 2, eye = add(at, [4 * Math.cos(a), 4 * Math.sin(a), 1]), z = unit(sub(at, eye)), x = unit(cross(z, [0, 0, 1])), y = cross(z, x);
    return { img_name: `${k}.png`, position: eye, rotation: [0, 1, 2].map(i => [x[i], y[i], z[i]]), width: 640, height: 480, fx: 500, fy: 500 };
  });
  // The pose a file says, not what the cameras would give: up along +x, around another point.
  const R = [[0, 1, 0], [-1, 0, 0], [0, 0, 1]], center = [5, 6, 7], t = R.map(row => -dot(row, center));
  const plain = JSON.stringify(cameras), posed = JSON.stringify({ pose: { rotation: R, translation: t }, cameras });
  const ply = "ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n1 2 3\n2 2 3\n1 3 3\n3 0 1 2\n";

  check("a plain array opens", await show("plain.json", plain) === "" && !soupy.cameras.pose, $("error").textContent);
  check("its center and up are the cameras'", near(soupy.cameras.center, at) && near(soupy.cameras.normal, [0, 0, 1]), [soupy.cameras.center, soupy.cameras.normal]);
  check("the pose opens", await show("posed.json", posed) === "", $("error").textContent);
  const c = soupy.cameras;
  check("the cameras are where they were", c.list.length === 4 && near(c.list[1].center, cameras[1].position), c.list[1]);
  check("the center goes to the origin", near(R.map((row, i) => dot(row, c.center) + t[i]), [0, 0, 0]) && near(c.center, center), c.center);
  check("up goes to -y", near(R.map(row => dot(row, c.normal)), [0, -1, 0]) && near(c.normal, [1, 0, 0]), c.normal);
  check("the view is around it, upright", $("up").value === "capture" && near(camera.target, center) && near(camera.up, [1, 0, 0]), [$("up").value, camera.target, camera.up]);
  const { R: V } = pose();
  check("the picture's right is level", Math.abs(dot(V.slice(0, 3), c.normal)) < 1e-9 && dot(V.slice(3, 6), c.normal) < 0, V);

  // Over an open scene: a plain array leaves the view, a pose turns it.
  setCapture(null);
  check("a mesh opens", await show("mesh.ply", ply) === "", $("error").textContent);
  const target = [...camera.target];
  await show("plain.json", plain);
  check("a plain array leaves the view", near(camera.target, target) && $("up").value === "-y", camera.target);
  await show("posed.json", posed);
  check("a pose turns it", near(camera.target, center) && near(camera.up, [1, 0, 0]), camera.target);
  await show("mesh.ply", ply);
  check("and the next scene of the capture", near(camera.target, center) && near(camera.up, [1, 0, 0]), camera.target);
  // A view opens from where the photo it names was taken, looking at the center.
  setCapture(null);
  const seen = JSON.stringify({ view: "2.png", ...JSON.parse(posed) }), fromPhoto = () => near(eyeOf(), cameras[2].position) && near(camera.target, center) && near(camera.up, [1, 0, 0]);
  check("a view opens", await show("seen.json", seen) === "" && fromPhoto(), [$("error").textContent, eyeOf()]);
  camera.yaw += 1;
  camera.distance *= 2;
  $("reset").click();
  check("Reset view goes back to it", fromPhoto(), eyeOf());
  camera.yaw += 1;
  await show("mesh.ply", ply);
  check("and the next scene opens from it", fromPhoto(), eyeOf());
  $("spin").click();
  check("Orbit goes on from its side, at the cameras' distance", Math.abs(camera.distance - soupy.cameras.distance) < 1e-6 && settings.spin, camera.distance);
  $("spin").click();
  setCapture(null);
  await show("unposed.json", JSON.stringify({ view: "2.png", cameras }));
  check("a view needs no pose", near(eyeOf(), cameras[2].position) && near(camera.target, at) && near(camera.up, [0, 0, 1]), eyeOf());
  // But not a view that the URL asks for.
  setCapture(null);
  useColmap([1, 0, 0, 0, 0, 0, 5, 500, 500, 320, 240, 640, 480]);
  await show("seen.json", seen);
  check("the URL's camera stays", camera.fixed && camera.fixed.active && near(camera.up, [0, -1, 0]), camera.up);
  setCapture(null);
  camera.fixed = null;

  // Settings: taken with the cameras, and given back with them.
  const settle = (given, name = "set.json") => show(name, JSON.stringify({ settings: given, cameras }));
  check("Fill gaps starts at 4", settings.fill === 4 && $("fill").value === "4", settings.fill);
  check("settings open", await settle({ fill: 0, normalize: false, background: "#102030", mode: 2 }) === "" && !soupy.cameras.pose, $("error").textContent);
  check("the settings are the file's", settings.fill === 0 && settings.normalize === false && settings.mode === 2 && near(settings.background, [16 / 255, 32 / 255, 48 / 255]), settings);
  check("and so are the controls", $("fill").value === "0" && $("fillOut").textContent === "0 px" && !$("normalize").checked && $("mode").value === "2" && $("background").value === "#102030", $("fill").value);
  await settle({ fill: 2 });
  check("other cameras' come in their place", settings.fill === 2 && settings.normalize === true && settings.mode === 1, settings); // Matcap, as the scene has no colors
  setCapture(null);
  check("without cameras they're as before", settings.fill === 4 && settings.normalize === true && near(settings.background, [0, 0, 0]) && $("fill").value === "4", settings);
  await settle({ fill: 0, blur: 1 });
  $("fill").value = "3";
  $("fill").dispatchEvent(new Event("input"));
  setCapture(null);
  check("what was changed by hand stays", settings.fill === 3 && settings.blur === 0.3, [settings.fill, settings.blur]);
  $("fill").value = "4";
  $("fill").dispatchEvent(new Event("input"));
  const warned = [], tell = console.warn;
  console.warn = text => warned.push(text);
  check("settings it can't take don't stop the cameras", await settle({ fill: "none", file: "x", normalize: 0, fill2: 1 }) === "" && soupy.cameras.list.length === 4, $("error").textContent);
  console.warn = tell;
  check("and are named", warned.length === 4 && /fill/.test(warned[0]) && settings.fill === 4 && settings.normalize === true, warned);
  setCapture(null);

  // What's wrong, said.
  const log = console.error;
  console.error = () => {}; // open() logs what it can't read
  const error = await show("bad.json", JSON.stringify({ pose: { rotation: R }, cameras }));
  check("half a pose says what's wrong", /bad\.json.*pose/.test(error) && !soupy.cameras, error);
  const unseen = await show("bad.json", JSON.stringify({ view: "9.png", cameras }));
  check("and so does a view from no photo", /bad\.json.*view.*9\.png/.test(unseen) && !soupy.cameras, unseen);
  console.error = log;

  // Only the scene's files, without cameras.
  check("pose without cameras says what's wrong", /bad\.json: pose needs cameras/.test(await quiet(() => show("bad.json", JSON.stringify({ scene: "a.ply", pose: { rotation: R, translation: t } })))), $("error").textContent);
  for (const bad of [{}, [], { gsplats: "/etc/a.spz" }, { mesh: "a.json" }])
    check(`encodings ${JSON.stringify(bad)} are refused`, /encodings needs names/.test(await quiet(() => show("bad.json", JSON.stringify({ encodings: bad, cameras })))), $("error").textContent);

  // Who made it: over the view, and not in what Save PNG saves.
  const credit = () => { draw(); return $("attribution").checkVisibility() ? $("attribution").textContent : ""; }, by = "Photos by Ada Lovelace\n© <b>2026</b>";
  await show("mesh.ply", ply);
  check("nothing is credited without an attribution", credit() === "", credit());
  await show("by.json", JSON.stringify({ attribution: `  ${by}\n`, cameras }));
  check("an attribution shows, as text", credit() === by && !$("attribution").children.length, credit());
  const view = $("view").getBoundingClientRect(), box = $("attribution").getBoundingClientRect(), style = getComputedStyle($("attribution"));
  check("small, close to the bottom right corner", view.right - box.right <= 6 && view.right >= box.right && view.bottom - box.bottom <= 4 && view.bottom >= box.bottom && box.left > view.left + view.width / 2 && parseFloat(style.fontSize) <= 12, [view, box]);
  check("in white, with black blurred around it", style.color === "rgb(255, 255, 255)" && /rgb\(0, 0, 0\) 0px 0px [1-9]/.test(style.textShadow), [style.color, style.textShadow]);
  const pixels = () => { const c = soupy.capture(); return c.getContext("2d").getImageData(0, 0, c.width, c.height).data; }, signed = pixels();
  capture.attribution = "";
  check("it goes with it", credit() === "", credit());
  const unsigned = pixels();
  check("the saved picture is the same with it and without", signed.length === unsigned.length && signed.every((v, i) => v === unsigned[i]));
  setCapture(null);
  check("an attribution has to be text", /bad\.json: attribution needs text/.test(await quiet(() => show("bad.json", JSON.stringify({ attribution: 3, cameras })))) && !soupy.cameras, $("error").textContent);

  // Examples: garden-* bring garden-metadata.json with the frustums hidden; one without cameras has none.
  const real = window.fetch, files = { "garden-soup.ply": ply, "garden-mesh.ply": ply, "garden-metadata.json": posed, "ball.ply": ply };
  window.fetch = async url => { const name = String(url).split("/").pop(); return files[name] ? new Response(files[name]) : new Response("", { status: 404 }); };
  examples = Promise.resolve([{ name: "Garden", metadata: "garden-metadata.json", encodings: [] }]);
  await openUrl("examples/garden-soup.ply");
  check("an example brings its metadata", soupy.cameras && soupy.cameras.name === "garden-metadata.json" && scene.name === "garden-soup.ply", $("error").textContent);
  check("and opens on them", near(camera.target, center) && near(camera.up, [1, 0, 0]) && $("up").value === "capture", [camera.target, camera.up]);
  check("with no frustums over it", !settings.frustums && !$("frustums").checked);
  $("frustums").click();
  await openUrl("examples/garden-mesh.ply");
  check("frustums that were asked for stay", settings.frustums && soupy.cameras.name === "garden-metadata.json" && scene.name === "garden-mesh.ply");
  await openUrl("examples/ball.ply");
  check("an example without cameras has none", !soupy.cameras && near(camera.up, [0, -1, 0]) && $("up").value === "-y", camera.up);
  await openUrl("examples/garden-soup.ply");
  await openUrl("examples/garden-metadata.json");
  check("cameras opened for themselves are seen", settings.frustums && $("frustums").checked);
  // By its own URL, metadata opens the scene it names, beside it.
  setCapture(null);
  clearScene();
  files["metadata.json"] = JSON.stringify({ attribution: "Ada", scene: "parts/soup.ply", settings: { fill: 0 }, ...JSON.parse(posed) });
  files["soup.ply"] = ply;
  const asked = [], answer = window.fetch;
  window.fetch = async url => { asked.push(new URL(url, location.href).pathname); return answer(url); };
  await openUrl("scans/one/metadata.json");
  check("metadata opens its scene", asked.join(" ") === "/scans/one/metadata.json /scans/one/parts/soup.ply" && scene && scene.name === "soup.ply" && $("error").textContent === "", [asked, $("error").textContent]);
  check("with its cameras, pose and settings", soupy.cameras.name === "metadata.json" && near(camera.target, center) && near(camera.up, [1, 0, 0]) && settings.fill === 0 && !settings.frustums, [camera.target, settings.fill]);
  check("and its attribution", credit() === "Ada", credit());
  asked.length = 0;
  await openUrl("scans/one/metadata.json");
  check("and not again if it's open", asked.length === 1 && soupy.cameras.name === "metadata.json" && settings.fill === 0, asked);
  clearScene();
  check("an empty page credits nobody", credit() === "", credit());
  asked.length = 0;
  await openUrl("examples/ball.ply");
  await openUrl("scans/one/metadata.json", null, true);
  check("beside a file of the URL's it's only the cameras", scene.name === "ball.ply" && soupy.cameras.name === "metadata.json" && asked.length === 2, asked);
  clearScene();
  delete files["soup.ply"];
  console.error = () => {};
  await openUrl("scans/one/metadata.json");
  console.error = log;
  check("a scene that isn't there is said, with the cameras shown", /soup\.ply: 404/.test($("error").textContent) && !scene && soupy.cameras, $("error").textContent);
  window.fetch = answer;
  // From a disk the page can't look for the scene: both at once, or it says so.
  clearScene();
  await openFiles([new File([files["metadata.json"]], "metadata.json")]);
  check("metadata alone from a disk says what it goes with", /parts\/soup\.ply/.test($("error").textContent) && soupy.cameras, $("error").textContent);
  clearScene();
  await openFiles([new File([files["metadata.json"]], "metadata.json"), new File([ply], "soup.ply")]);
  check("with its scene, both open", scene && scene.name === "soup.ply" && soupy.cameras && near(camera.target, center) && $("error").textContent === "", $("error").textContent);
  clearScene();
  console.error = () => {};
  for (const bad of ["/etc/soup.ply", "https://example.com/soup.ply", "//example.com/soup.ply", "bad.json", "", 3])
    check(`scene ${bad} is refused`, /scene needs a \.zsoup/.test(await show("bad.json", JSON.stringify({ scene: bad, cameras }))) && !soupy.cameras, $("error").textContent);
  console.error = log;

  delete files["garden-metadata.json"];
  const warn = console.warn;
  console.warn = () => {};
  await openUrl("examples/garden-soup.ply");
  console.warn = warn;
  check("an example opens without cameras that are gone", !soupy.cameras && scene.name === "garden-soup.ply" && $("error").textContent === "", $("error").textContent);

  // The box: a row for each example, with a button for each encoding, which the metadata gives the file of.
  clearScene();
  Object.assign(files, { "garden-soup.ply": ply, "g2.ply": ply, "ball.ply": ply,
    "index.json": JSON.stringify([{ name: "Garden", metadata: "garden-metadata.json", encodings: ["qsoup", "mesh", "gsplats"] }, { name: "Ball", metadata: "ball-metadata.json", encodings: ["mesh"] }]),
    "garden-metadata.json": JSON.stringify({ encodings: { qsoup: "garden-soup.ply", mesh: "g2.ply" }, ...JSON.parse(posed) }),
    "ball-metadata.json": JSON.stringify({ encodings: { mesh: "ball.ply" } }) });
  examples = listExamples();
  await examples;
  const rows = [...$("exampleList").children], buttons = [...$("exampleList").querySelectorAll("button")], [soup, mesh, splats, ball] = buttons;
  const pressed = () => buttons.filter(b => b.getAttribute("aria-pressed") === "true"), idle = async () => { for (let i = 0; i < 100 && !$("progress").hidden; i++) await new Promise(r => setTimeout(r, 20)); };
  const click = async b => { b.click(); await idle(); };
  check("the box has a row for each example", !$("examples").hidden && rows.map(r => r.textContent).join() === "Gardenqsoupmeshgsplats,Ballmesh" && !pressed().length, rows.map(r => r.textContent));
  mesh.click();
  check("a button is pressed at once", pressed().join() === [mesh].join() && pressed()[0] === mesh && rows[0].classList.contains("open"));
  await idle();
  check("and opens the file its metadata gives", scene && scene.name === "g2.ply" && pressed()[0] === mesh && pressed().length === 1 && $("error").textContent === "", [scene && scene.name, $("error").textContent]);
  check("with the cameras and pose, and no frustums over it", soupy.cameras.name === "garden-metadata.json" && near(camera.target, center) && !settings.frustums, camera.target);
  camera.yaw += 1;
  camera.distance *= 2;
  const eye = eyeOf();
  await click(soup);
  check("another encoding takes its place", scene.name === "garden-soup.ply" && pressed().length === 1 && pressed()[0] === soup, scene.name);
  check("and the view stays as it was", near(eyeOf(), eye) && soupy.cameras.name === "garden-metadata.json", [eye, eyeOf()]);
  await click(ball);
  check("another example gets a view of its own", !near(eyeOf(), eye), eyeOf());
  check("an example whose metadata has no cameras has none", scene.name === "ball.ply" && !soupy.cameras && pressed()[0] === ball && !rows[0].classList.contains("open") && rows[1].classList.contains("open"), $("error").textContent);
  soup.click();
  await click(mesh);
  await new Promise(r => setTimeout(r, 100));
  check("the last one clicked is what opens", scene.name === "g2.ply" && pressed().length === 1 && pressed()[0] === mesh, scene.name);
  await quiet(() => click(splats));
  check("an encoding the metadata doesn't have is said", /no gsplats among/.test($("error").textContent) && scene.name === "g2.ply" && pressed()[0] === mesh, $("error").textContent);
  await click(mesh);
  check("the open one's button closes it", !scene && !soupy.cameras && !pressed().length);
  await openUrl("examples/garden-soup.ply");
  check("a file opened by its URL presses its button", pressed().length === 1 && pressed()[0] === soup);
  await openUrl("examples/ball.ply");
  check("also one without a hyphen", pressed().length === 1 && pressed()[0] === ball && !soupy.cameras);
  await show("mesh.ply", ply);
  check("any other file presses none", !pressed().length);

  // Orbit: off when a scene opens, and left as it is from one encoding to another.
  clearScene();
  check("nothing turns on the empty page", !settings.spin && !$("spin").checked);
  files["garden-metadata.json"] = JSON.stringify({ encodings: { qsoup: "garden-soup.ply", mesh: "g2.ply" }, ...JSON.parse(seen) });
  await click(soup);
  check("a loaded scene stays still", !settings.spin && !$("spin").checked);
  check("in its metadata's view", fromPhoto(), eyeOf());
  $("spin").click();
  settings.spinSpeed = 90;
  const yaw = camera.yaw;
  for (let i = 0; i < 100 && camera.yaw === yaw; i++) await new Promise(requestAnimationFrame);
  settings.spinSpeed = 0;
  check("Orbit turns it", camera.yaw !== yaw);
  camera.distance *= 1.5;
  let at2 = eyeOf();
  await click(mesh);
  check("another encoding is seen from the same place, and turns on", scene.name === "g2.ply" && near(eyeOf(), at2) && settings.spin, [at2, eyeOf()]);
  $("spin").click();
  at2 = eyeOf();
  await click(soup);
  check("Orbit that was turned off stays off", scene.name === "garden-soup.ply" && near(eyeOf(), at2) && !settings.spin, [at2, eyeOf()]);
  await click(ball);
  $("spin").click();
  await click(soup);
  check("another example stays still too, in its own view", !settings.spin && fromPhoto(), eyeOf());
  files["garden-metadata.json"] = JSON.stringify({ encodings: { qsoup: "garden-soup.ply" }, settings: { spin: true }, ...JSON.parse(seen) });
  await click(ball);
  await click(soup);
  check("metadata can have it turn", settings.spin && fromPhoto(), eyeOf());

  // Files of the page's own in place of some of the encodings.
  const web = { scene: "garden-soup.ply", encodings: { qsoup: "garden-soup.ply", mesh: "g2.ply" }, web: { qsoup: "garden-soup-small.ply" } };
  Object.assign(files, { "garden-soup-small.ply": ply, "garden-metadata.json": JSON.stringify({ ...web, ...JSON.parse(seen) }) });
  clearScene();
  await click(soup);
  check("web's file opens in place of an encoding's", scene && scene.name === "garden-soup-small.ply" && pressed().length === 1 && pressed()[0] === soup && fromPhoto(), scene && scene.name);
  await click(mesh);
  check("the others open their own", scene.name === "g2.ply" && pressed()[0] === mesh, scene.name);
  clearScene();
  await openUrl("examples/garden-metadata.json");
  check("and it's what the metadata opens", scene && scene.name === "garden-soup-small.ply" && pressed()[0] === soup, scene && scene.name);
  await openUrl("examples/garden-soup.ply");
  check("the full-size one still opens by its URL", scene.name === "garden-soup.ply" && soupy.cameras.name === "garden-metadata.json", scene.name);
  clearScene();
  console.error = () => {};
  for (const bad of [{ splats: "a.spz" }, { qsoup: "https://example.com/a.ply" }, ["a.ply"], "a.ply"])
    check(`web ${JSON.stringify(bad)} is refused`, /web needs names from encodings/.test(await show("bad.json", JSON.stringify({ ...web, web: bad }))), $("error").textContent);
  console.error = log;
  files["garden-metadata.json"] = JSON.stringify({ encodings: { qsoup: "garden-soup.ply" }, ...JSON.parse(seen) });

  // On GitHub Pages, whose files in Git LFS are only pointers, an example's scene comes from GitHub's host for those.
  const pages = { hostname: "someone.github.io", pathname: "/viewer/" }, media = "https://media.githubusercontent.com/media/someone/viewer/main/docs/examples/";
  check("elsewhere, an example's scene is beside the page", exampleSource("garden-soup.ply") === exampleUrl("garden-soup.ply"), exampleSource("garden-soup.ply"));
  check("on GitHub Pages it's in Git LFS", exampleSource("a b.ply", pages) === `${media}a%20b.ply`, exampleSource("a b.ply", pages));
  check("but its metadata isn't", exampleSource("garden-metadata.json", pages) === exampleUrl("garden-metadata.json"), exampleSource("garden-metadata.json", pages));
  clearScene();
  const source = exampleSource, served = window.fetch, fetched = [];
  exampleSource = name => source(name, pages);
  window.fetch = url => { fetched.push(String(url)); return served(url); };
  await click(soup);
  check("the box's buttons open it from there", scene && scene.name === "garden-soup.ply" && fetched.join() === [exampleUrl("garden-metadata.json"), `${media}garden-soup.ply`].join(), fetched);
  check("as the example it is", scene && scene.example && scene.url === exampleUrl("garden-soup.ply") && pressed()[0] === soup && fromPhoto(), scene && scene.url);
  fetched.length = 0;
  await openUrl("https://example.com/garden-soup.ply");
  check("any other file comes from its own URL", fetched.join() === "https://example.com/garden-soup.ply", fetched);
  exampleSource = source;
  window.fetch = served;

  clearScene();
  useColmap([1, 0, 0, 0, 0, 0, 5, 500, 500, 320, 240, 640, 480]);
  check("the URL's camera stays still", !settings.spin);
  camera.fixed = null;
  window.fetch = real;
  return { done: done.length, failures };
}

await runChecks(checks);
