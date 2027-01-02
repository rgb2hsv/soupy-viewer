// A capture's cameras (cameras.json).
"use strict";

// 3DGS's layout, which gsoup's COLMAP nodes write (antsy-library's src/splat/CameraSet.cpp): COLMAP's axes (x right, y
// down, z forward), position the center, rotation camera to world by rows. Distortion is ignored, as in gsoup.
// Or a scene's metadata.json, as gsoup.SceneMetadata writes it: an object with that array as cameras, and what to show the
// scene by. scene is the file to draw, by its path from the metadata's;
// encodings, that scene's files by what each has it as (qsoup, gsplats, mesh, ...), the first of them its scene without one; web, those of its encodings that this page opens another file for, such as a smaller one to download; pose, a rotation (by rows) and a translation that put
// what the photos were taken around at the origin, with up along -y; view, the img_name of the photo to open from; settings, values for the panel's controls by their names
// (useSettings); attribution, who made the scene, shown over the view. Each may be left out.
function loadCameras(buffer, name) {
  let data;
  try { data = JSON.parse(new TextDecoder().decode(buffer)); } catch (e) { throw new Error(`${name} isn't valid JSON: ${e.message}`); }
  let scene = null, encodings = null, pose = null, given = null, view = null, attribution = "";
  const isScene = file => typeof file === "string" && !/^([a-z][a-z\d+.-]*:|[/\\])/i.test(file) && /\.(zsoup|z?ply|spz|2dgs|gstex|texgs|bbsplat|mlod)$/i.test(file);
  if (data && !Array.isArray(data) && (Array.isArray(data.cameras) || data.scene != null || data.encodings != null)) {
    if (data.scene != null) {
      if (!isScene(data.scene)) throw new Error(`${name}: scene needs a .zsoup, .ply, .zply, .spz, .2dgs, .gstex, .texgs, .bbsplat or .mlod by its path from the metadata's folder, such as "garden-soup.zsoup"`);
      scene = data.scene;
    }
    if (data.encodings != null) {
      if (typeof data.encodings !== "object" || Array.isArray(data.encodings) || !Object.keys(data.encodings).length || !Object.values(data.encodings).every(isScene))
        throw new Error(`${name}: encodings needs names, each with a .zsoup, .ply, .zply, .spz, .2dgs, .gstex, .texgs, .bbsplat or .mlod by its path from the metadata's folder, such as {"gsplats": "garden-splats.spz"}`);
      encodings = data.encodings;
      scene = scene || Object.values(encodings)[0];
    }
    if (data.web != null) {
      if (typeof data.web !== "object" || Array.isArray(data.web) || !Object.entries(data.web).every(([key, file]) => encodings && Object.hasOwn(encodings, key) && isScene(file)))
        throw new Error(`${name}: web needs names from encodings, each with a .zsoup, .ply, .zply, .spz, .2dgs, .gstex, .texgs, .bbsplat or .mlod by its path from the metadata's folder, such as {"qsoup": "garden-soup-small.zsoup"}`);
      const own = Object.keys(data.web).find(key => encodings[key] === scene);
      if (own) scene = data.web[own];
      encodings = { ...encodings, ...data.web };
    }
    if (data.attribution != null) {
      if (typeof data.attribution !== "string") throw new Error(`${name}: attribution needs text, such as "Photos by Ada Lovelace, CC BY 4.0"`);
      attribution = data.attribution.trim();
    }
    // Only a scene's files, for one that no cameras are known of.
    if (data.cameras == null) {
      const of = ["pose", "view", "settings"].find(key => data[key] != null);
      if (of) throw new Error(`${name}: ${of} needs cameras with it`);
      return { kind: "metadata", name, scene, encodings, attribution };
    }
    if (data.pose != null) {
      const { rotation: R, translation: t } = data.pose, three = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
      if (!Array.isArray(R) || R.length !== 3 || !R.every(three) || !three(t)) throw new Error(`${name}: pose needs a rotation of 3 rows of 3 numbers and a translation of 3`);
      // Scene = R world + t. The scene stays in the world, and is looked at around the world's -R't, with -R's second row up.
      pose = { center: [0, 1, 2].map(a => -(R[0][a] * t[0] + R[1][a] * t[1] + R[2][a] * t[2])), up: unit(mul(R[1], -1)) };
    }
    if (data.view != null) view = data.view;
    if (data.settings != null) {
      if (typeof data.settings !== "object" || Array.isArray(data.settings)) throw new Error(`${name}: settings needs names and values, such as {"fill": 0}`);
      given = data.settings;
    }
    data = data.cameras;
  }
  if (!Array.isArray(data)) throw new Error(`${name} isn't an array of cameras, as a cameras.json is`);
  if (!data.length) throw new Error(`${name} has no cameras`);
  const list = data.map((c, i) => {
    const fail = what => { throw new Error(`${name}: camera ${i}${c && c.img_name ? ` (${c.img_name})` : ""} ${what}`); };
    const numbers = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
    if (!c || !numbers(c.position, 3)) fail("needs a position of 3 numbers");
    if (!Array.isArray(c.rotation) || c.rotation.length !== 3 || !c.rotation.every(row => numbers(row, 3))) fail("needs a rotation of 3 rows of 3 numbers");
    for (const key of ["width", "height", "fx", "fy"]) if (!(Number.isFinite(c[key]) && c[key] > 0)) fail(`needs ${key} above 0`);
    const [r0, r1, r2] = c.rotation, or = (v, other) => Number.isFinite(v) ? v : other;
    return { name: String(c.img_name || i), center: c.position, right: [r0[0], r1[0], r2[0]], down: [r0[1], r1[1], r2[1]], forward: [r0[2], r1[2], r2[2]],
      width: c.width, height: c.height, fx: c.fx, fy: c.fy, cx: or(c.cx, c.width / 2), cy: or(c.cy, c.height / 2), near: or(c.near, null), far: or(c.far, null) };
  });
  const from = view == null ? null : list.find(c => c.name === view);
  if (from === undefined) throw new Error(`${name}: view needs the img_name of one of its cameras, not ${JSON.stringify(view)}`);
  return { ...captureOf(list, name, pose), scene, encodings, given, from, attribution };
}

// A capture of cameras: each a name, center, right, down and forward (in the world), width, height, fx, fy, cx, cy, near, far.
// With the scene's pose, its center and up are the pose's, not found from the cameras here.
function captureOf(list, name, pose = null) {
  const at = cameraFrame(list, pose), ends = [...list.map(c => c.center), at.center];
  const size = Math.hypot(...[0, 1, 2].map(a => { let low = Infinity, high = -Infinity; for (const p of ends) { low = Math.min(low, p[a]); high = Math.max(high, p[a]); } return high - low; }));
  return { kind: "cameras", name, list, pose, ...at, size: at.distance ? size : 1, spacing: medianSpacing(list), ranges: list.filter(c => c.near != null && c.far != null).length };
}

// ---------- A camera calibration (OpenCV's .yml) ----------
// The top level of an OpenCV FileStorage YAML: each key's number, string or matrix (!!opencv-matrix: rows, cols, dt and its
// data, row by row with the channels together). Nested maps and sequences other than a matrix's data are skipped.
function readOpenCvYaml(text, name) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/), out = new Map();
  const scalar = v => {
    v = v.replace(/\s+#.*$/, "").trim();
    if (/^".*"$|^'.*'$/.test(v)) return v.slice(1, -1);
    return v !== "" && Number.isFinite(Number(v)) ? Number(v) : v;
  };
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z_][\w.-]*)\s*:\s*(.*)$/.exec(lines[i]); // a key at the top level, not indented
    if (!m) continue;
    const key = m[1], rest = m[2].trim();
    if (!rest.startsWith("!!opencv-matrix")) { if (rest && !rest.startsWith("!!") && !/^[[{]/.test(rest)) out.set(key.toLowerCase(), scalar(rest)); continue; }
    // A matrix: its fields on the indented lines after it, its data in brackets, over as many lines as it takes.
    const fields = {};
    let data = null;
    for (i++; i < lines.length && /^\s+\S|^\s*$/.test(lines[i]); i++) {
      const f = /^\s+(\w+)\s*:\s*(.*)$/.exec(lines[i]);
      if (!f) continue;
      if (f[1] !== "data") { fields[f[1]] = scalar(f[2]); continue; }
      let list = f[2];
      while (!list.includes("]") && i + 1 < lines.length) list += " " + lines[++i];
      data = list.replace(/^\s*\[|\].*$/g, "").split(",").map(v => v.trim()).filter(v => v !== "").map(Number);
    }
    i--;
    const channels = parseInt(String(fields.dt), 10) || 1;
    if (!(fields.rows >= 0 && fields.cols >= 0) || !data || data.length !== fields.rows * fields.cols * channels || !data.every(Number.isFinite))
      throw new Error(`${name}: ${key} isn't a whole matrix (rows, cols, dt and as many numbers as they say)`);
    out.set(key.toLowerCase(), { rows: fields.rows, cols: fields.cols, channels, data });
  }
  return out;
}

// A rotation vector's matrix (Rodrigues'), by rows.
function rodrigues([x, y, z]) {
  const t = Math.hypot(x, y, z);
  if (t < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const a = x / t, b = y / t, c = z / t, cos = Math.cos(t), sin = Math.sin(t), k = 1 - cos;
  return [cos + k * a * a, k * a * b - sin * c, k * a * c + sin * b,
    k * a * b + sin * c, cos + k * b * b, k * b * c - sin * a,
    k * a * c - sin * b, k * b * c + sin * a, cos + k * c * c];
}

// OpenCV's camera calibration sample (samples/cpp/calibration.cpp, tutorial_code/calib3d/camera_calibration), in its
// output's names, old (Camera_Matrix, image_Width, Extrinsic_Parameters) or new (camera_matrix, image_width,
// extrinsic_parameters): one camera, and each view's pose as a rotation vector and a translation, from the board to the
// camera. Each view is a camera of the capture, in the board's units and axes (the board in its z = 0 plane), with OpenCV's
// axes for the camera (x right, y down, z forward). Distortion is ignored.
function loadCalibration(buffer, name) {
  const yaml = readOpenCvYaml(new TextDecoder().decode(buffer), name);
  const K = yaml.get("camera_matrix"), width = yaml.get("image_width"), height = yaml.get("image_height"), poses = yaml.get("extrinsic_parameters");
  const known = "OpenCV's camera calibration output (camera_matrix, image_width, image_height and extrinsic_parameters)";
  if (!K || !K.data || K.rows !== 3 || K.cols !== 3 || K.channels !== 1) throw new Error(`${name} has no camera_matrix of 3 by 3: soupy reads ${known}`);
  if (!(width > 0 && height > 0)) throw new Error(`${name} has no image_width and image_height: soupy reads ${known}`);
  if (!poses || !poses.data) throw new Error(`${name} has the camera but no extrinsic_parameters, the views' poses: calibrate with them written (-oe in OpenCV's calibration sample)`);
  if (poses.cols * poses.channels !== 6) throw new Error(`${name}: extrinsic_parameters has ${poses.cols * poses.channels} numbers a view, not 6 (a rotation vector and a translation)`);
  if (!poses.rows) throw new Error(`${name} has no views`);
  const [fx, , cx, , fy, cy] = K.data;
  if (!(fx > 0 && fy > 0)) throw new Error(`${name}: camera_matrix's focal lengths aren't above 0`);
  const list = [];
  for (let v = 0; v < poses.rows; v++) {
    const e = poses.data.slice(v * 6, v * 6 + 6), R = rodrigues(e.slice(0, 3)), t = e.slice(3);
    // World to camera: x_camera = R x + t. The center is -Rᵀt, and the camera's axes in the world are R's rows.
    const center = [0, 1, 2].map(a => -(R[a] * t[0] + R[3 + a] * t[1] + R[6 + a] * t[2]));
    list.push({ name: `view ${v}`, center, right: R.slice(0, 3), down: R.slice(3, 6), forward: R.slice(6, 9),
      width, height, fx, fy, cx, cy, near: null, far: null });
  }
  return captureOf(list, name);
}
