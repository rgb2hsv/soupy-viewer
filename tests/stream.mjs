// Checks that .zsoup files are drawn as they come, in Chrome, with WebGL2 and WebGPU: node tests/stream.mjs
import { readFileSync } from "node:fs";
import { runChecks } from "./chrome.mjs";

const files = Object.fromEntries(["v3", "v4", "v5"].map(n => [n, readFileSync(new URL(`zsoup/${n}.zsoup`, import.meta.url)).toString("base64")]));

// Runs in the page.
async function checks(webgl, files) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${detail}`); };
  const wait = ms => new Promise(r => setTimeout(r, ms)), W = 600, H = 200;
  const bytesOf = name => Uint8Array.from(atob(files[name]), c => c.charCodeAt(0));
  // Where each file's bytes begin and end in a zip, from its directory.
  const partsOf = bytes => {
    const v = new DataView(bytes.buffer), parts = {};
    let end = bytes.length - 22;
    while (v.getUint32(end, true) !== 0x06054b50) end--;
    for (let at = v.getUint32(end + 16, true), n = v.getUint16(end + 10, true); n > 0; n--) {
      const [size, name, extra, comment, local] = [v.getUint32(at + 20, true), v.getUint16(at + 28, true), v.getUint16(at + 30, true), v.getUint16(at + 32, true), v.getUint32(at + 42, true)];
      const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      parts[new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + name))] = [start, start + size];
      at += 46 + name + extra + comment;
    }
    return parts;
  };
  // A file that comes as it's told to.
  const comes = (bytes, name) => {
    let c, sent = 0, canceled = false;
    const stream = new ReadableStream({ start(controller) { c = controller; }, cancel() { canceled = true; } });
    return { opened: open(() => new ByteSource(stream, { name, total: bytes.length, verb: "Downloading" }), name), get canceled() { return canceled; },
      async to(end) { if (end > sent) c.enqueue(bytes.slice(sent, end)); sent = end; await wait(80); }, end() { c.close(); }, fail(e) { c.error(e); } };
  };
  const fromFront = () => {
    settings.fill = 0;
    setSpin(false); // on since the file opened, it would leave this camera
    camera.fixed = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], T: [-1.4, -0.08, 1], eye: [1.4, 0.08, -1], lens: [200, 200, W / 2, H / 2], width: W, height: H, active: true };
  };
  const picture = async () => {
    fromFront();
    dirty = true;
    await wait(webgl ? 60 : 120);
    const c = soupy.capture();
    return c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  };
  // How many pixels have something, and how many of those have a strong color: matcap is nearly gray.
  const count = d => {
    let drawn = 0, colored = 0;
    for (let i = 0; i < d.length; i += 4) { const most = Math.max(d[i], d[i + 1], d[i + 2]), least = Math.min(d[i], d[i + 1], d[i + 2]); drawn += most > 30; colored += most - least > 60; }
    return { drawn, colored };
  };
  const apart = (a, b) => { let most = 0; for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i])); return most; };
  const whole = {};
  for (const name of Object.keys(files)) {
    await open(bytesOf(name).buffer, name + ".zsoup");
    check(`${name} opens`, !$("error").textContent && !scene.partial && scene.count === 24, $("error").textContent);
    whole[name] = await picture();
  }

  // Version 5, by its parts.
  const v5 = bytesOf("v5"), parts = partsOf(v5), names = Object.keys(parts);
  clearScene();
  let c = comes(v5, "v5.zsoup");
  await c.to(parts["v4.gltf"][1]);
  check("the header alone draws nothing yet", !scene && !$("progress").hidden && $("progressText").textContent.startsWith("Downloading"), $("progressText").textContent);
  await c.to(parts["v4.bin"][1] + 40);
  check("springls come before their pages", scene && scene.count === 24 && scene.partial, scene && scene.count);
  const framedAt = JSON.stringify(scene.bounds);
  let got = count(await picture());
  const all = count(whole.v5);
  check("they're drawn in matcap", got.drawn > 0.8 * all.drawn && got.colored < 0.05 * all.colored, JSON.stringify([got, all]));
  const colored = [];
  for (const page of names.filter(n => n.startsWith("atlas"))) { await c.to(parts[page][1] + 30); colored.push(count(await picture()).colored); }
  check("each page colors more", colored.every((n, i) => i === 0 || n >= colored[i - 1] * 0.98) && colored[0] < 0.5 * all.colored && colored.at(-1) > 0.7 * all.colored, colored.join(" "));
  check("it isn't done", !$("progress").hidden && scene.partial);
  await c.to(v5.length);
  c.end();
  await c.opened;
  check("it's done", $("progress").hidden && !scene.partial && !$("error").textContent, $("error").textContent);
  check("the camera's frame stays", JSON.stringify(scene.bounds) === framedAt);
  check("it ends the same as opened at once", apart(await picture(), whole.v5) <= 1);
  const low = scene.bounds.low, exact = bounds(scene);
  check("its header's bounds are its springls'", low.every((l, a) => Math.abs(l - exact.low[a]) < 1e-5) && Math.abs(scene.bounds.size - exact.size) < 1e-4, JSON.stringify([scene.bounds, exact]));

  // The springls' chunks: 10, 10 and 4 of them. Their array is deflated, so where one ends isn't known: a byte at a time.
  clearScene();
  c = comes(v5, "v5.zsoup");
  const counts = [];
  await c.to(parts["v4.bin"][0]);
  for (let at = parts["v4.bin"][0]; at < parts["v4.bin"][1]; at += 12) { await c.to(Math.min(at + 12, parts["v4.bin"][1])); if (scene && counts.at(-1) !== scene.count) counts.push(scene.count); }
  check("springls only grow in number, by whole chunks", counts.length > 0 && counts.every((n, i) => [10, 20, 24].includes(n) && (i === 0 || n > counts[i - 1])), counts.join(" "));

  // Another file in its place stops it.
  await open(bytesOf("v4").buffer, "v4.zsoup");
  await c.to(v5.length);
  await c.opened;
  check("another file stops the download", c.canceled && scene.name === "v4.zsoup" && !scene.partial && $("progress").hidden && !$("error").textContent, `${c.canceled} ${scene.name}`);

  // Cut anywhere, in pieces of any size.
  for (const name of Object.keys(files)) for (const size of [1, 7, 1000]) {
    const bytes = bytesOf(name);
    let at = 0;
    const stream = new ReadableStream({ pull(k) { if (at >= bytes.length) k.close(); else k.enqueue(bytes.slice(at, at += size)); } });
    await open(() => new ByteSource(stream, { name: name + ".zsoup" }), name + ".zsoup");
    check(`${name} comes in pieces of ${size}`, !$("error").textContent && apart(await picture(), whole[name]) <= 1, $("error").textContent);
  }

  // The files in the zip in any order: here backward, the glTF last.
  for (const name of Object.keys(files)) {
    const bytes = bytesOf(name), v = new DataView(bytes.buffer), pieces = [];
    for (const [file, [start, end]] of Object.entries(partsOf(bytes)).reverse()) {
      const path = new TextEncoder().encode(file), head = new Uint8Array(30 + path.length), h = new DataView(head.buffer);
      let local = start - 30 - path.length;
      while (v.getUint32(local, true) !== 0x04034b50) local--; // an extra field may come after the name
      h.setUint32(0, 0x04034b50, true);
      h.setUint16(8, v.getUint16(local + 8, true), true);
      h.setUint32(18, end - start, true);
      h.setUint16(26, path.length, true);
      head.set(path, 30);
      pieces.push(head, bytes.slice(start, end));
    }
    const last = new Uint8Array(22);
    new DataView(last.buffer).setUint32(0, 0x06054b50, true);
    await open(await new Blob([...pieces, last]).arrayBuffer(), name + ".zsoup");
    check(`${name} opens with its files backward`, !$("error").textContent && !scene.partial && apart(await picture(), whole[name]) <= 1, $("error").textContent);
  }

  // Downloads that stop. What came is still there.
  const errors = console.error;
  console.error = () => {}; // open() logs what goes wrong
  for (const [what, share] of [["in the springls", 0.2], ["in the pages", 0.6]]) {
    clearScene();
    c = comes(v5, "v5.zsoup");
    await c.to(Math.floor(v5.length * share));
    c.end();
    await c.opened;
    check(`a file cut short ${what} says so`, /cut short/.test($("error").textContent) && $("progress").hidden, $("error").textContent);
  }
  check("and keeps what came", scene && scene.count === 24 && scene.partial);
  clearScene();
  c = comes(v5, "v5.zsoup");
  await c.to(1000);
  c.fail(new TypeError("network error"));
  await c.opened;
  check("a download that breaks off says so", /^Downloading v5\.zsoup stopped after .*network error/.test($("error").textContent) && $("progress").hidden, $("error").textContent);
  const damaged = v5.slice();
  damaged.fill(0xff, parts["v4.bin"][0] + 20, parts["v4.bin"][0] + 60);
  await open(damaged.buffer, "damaged.zsoup");
  check("a damaged file says so", /damaged/.test($("error").textContent), $("error").textContent);
  const page = names.find(n => n.startsWith("atlas")), broken = v5.slice();
  broken.fill(0, parts[page][0], parts[page][1]);
  await open(broken.buffer, "broken.zsoup");
  check("a damaged page says so", new RegExp(`${page.replace(".", "\\.")} can't be read`).test($("error").textContent), $("error").textContent);
  console.error = errors;
  await open(bytesOf("v5").buffer, "v5.zsoup");
  check("a file opens after those", !$("error").textContent && apart(await picture(), whole.v5) <= 1, $("error").textContent);

  // Cameras can come while a scene does.
  clearScene();
  c = comes(v5, "v5.zsoup");
  await c.to(parts["v4.bin"][1] + 40);
  const camerasJson = JSON.stringify([{ position: [0, 0, -3], rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], width: 100, height: 100, fx: 100, fy: 100 }]);
  await open(new TextEncoder().encode(camerasJson).buffer, "cameras.json");
  await c.to(v5.length);
  c.end();
  await c.opened;
  check("cameras don't stop a scene", capture && !scene.partial && scene.count === 24 && !$("error").textContent, $("error").textContent);
  return { done: done.length, failures };
}

await runChecks(checks, files);
