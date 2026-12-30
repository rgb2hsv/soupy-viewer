// Runs checks in the page, in headless Chrome with WebGL2 and WebGPU (Node 22 or later; CHROME names the browser).
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const types = { html: "text/html", css: "text/css", js: "text/javascript" };
// The page and its files, but no examples.
const server = createServer((q, r) => {
  const path = q.url.split("?")[0].slice(1) || "index.html";
  if (!/^(index\.html|(css|js)\/[\w/-]+\.(css|js))$/.test(path)) { r.writeHead(404).end(); return; }
  r.writeHead(200, { "content-type": types[path.split(".").pop()] }).end(readFileSync(new URL(`../docs/${path}`, import.meta.url)));
}).listen(0, "127.0.0.1");
await new Promise(r => server.once("listening", r));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function run(checks, name, given, phone) {
  const profile = mkdtempSync(join(tmpdir(), "soupy-"));
  const chrome = spawn(process.env.CHROME || "google-chrome", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1200,800", "--no-first-run",
    "--ignore-gpu-blocklist", "--enable-unsafe-webgpu", ...(process.platform === "win32" ? [] : ["--use-angle=gl-egl", "--use-webgpu-adapter=default"]), "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  let socket;
  try {
    const port = await new Promise((resolve, reject) => {
      let text = "";
      chrome.stderr.on("data", d => { text += d; const m = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(text); if (m) resolve(m[1]); });
      chrome.once("error", reject);
      chrome.once("exit", () => reject(new Error(`Chrome didn't start: ${text}`)));
    });
    const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === "page");
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise(r => { socket.onopen = r; });
    const waiting = new Map(), errors = [];
    let id = 0;
    socket.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id) waiting.get(m.id)(m);
      else if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) errors.push(m.params.args.map(a => a.value || a.description).join(" "));
      else if (m.method === "Log.entryAdded" && m.params.entry.level !== "info" && !/404|powerPreference option is currently ignored/.test(m.params.entry.text)) errors.push(m.params.entry.text);
    };
    const send = (method, params = {}) => new Promise(r => { waiting.set(++id, r); socket.send(JSON.stringify({ id, method, params })); });
    const evaluate = async expression => {
      const { result } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    await send("Runtime.enable");
    await send("Log.enable");
    if (phone) {
      await send("Emulation.setDeviceMetricsOverride", { ...phone, deviceScaleFactor: 3, mobile: true });
      await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    }
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/?renderer=${name}` });
    for (let i = 0; i < 100 && !await evaluate("!!window.soupy").catch(() => false); i++) await sleep(100);
    await evaluate("settings.spinSpeed = 0"); // so that Orbit doesn't turn the checks' views
    const { done, failures } = await evaluate(`(${checks})(${name === "webgl"}, ...${JSON.stringify(given)})`);
    return { name, done, failures: [...failures, ...errors.slice(0, 5).map(e => `the console: ${e}`)] };
  } catch (e) {
    return { name, done: 0, failures: [e.stack] };
  } finally {
    if (socket) socket.close();
    const gone = new Promise(r => chrome.once("close", r));
    if (chrome.exitCode === null && chrome.kill()) await gone;
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

// `checks` is run in the page with whether it's WebGL2, and what else is given, and gives { done, failures }.
export const runChecks = (checks, ...given) => runAll(checks, given);
// The same on a phone whose screen is { width, height }.
export const runPhoneChecks = (phone, checks, ...given) => runAll(checks, given, phone);
async function runAll(checks, given, phone = null) {
  for (const { name, done, failures } of await Promise.all(["webgl", "webgpu"].map(name => run(checks, name, given, phone)))) {
    console.log(`${name}: ${failures.length ? "FAILED" : "passed"} (${done} checks)`);
    for (const f of failures) console.log(`  ${f}`);
    if (failures.length) process.exitCode = 1;
  }
  server.close();
}
