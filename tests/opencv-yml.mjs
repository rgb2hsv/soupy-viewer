// Checks that OpenCV's camera calibration .yml opens as a capture's cameras, in Chrome, with WebGL2 and WebGPU:
// node tests/opencv-yml.mjs (Node 22 or later; CHROME names the browser).
import { runChecks } from "./chrome.mjs";

// Two views as OpenCV's calibration sample writes them, in its older names: one straight on, 5 from the board, and one turned a
// quarter around z (rotation vector 0 0 pi/2) at 1 2 3. With the comments, a 2-channel matrix and data over several lines.
const old = `%YAML:1.0
calibration_Time: "08/19/11 20:44:38"
nrOfFrames: 2
image_Width: 640
image_Height: 480
board_Width: 9
square_Size: 50.
# flags:  +fix_aspectRatio +fix_principal_point +zero_tangent_dist
flagValue: 14
Camera_Matrix: !!opencv-matrix
   rows: 3
   cols: 3
   dt: d
   data: [ 6.5746697810243404e+002, 0., 3.1950000000000000e+002, 0.,
       6.6e+002, 2.3950000000000000e+002, 0., 0., 1. ]
Distortion_Coefficients: !!opencv-matrix
   rows: 5
   cols: 1
   dt: d
   data: [ -4.18e-001, 5.07e-001, 0., 0., -5.78e-001 ]
# a set of 6-tuples (rotation vector + translation vector) for each view
Extrinsic_Parameters: !!opencv-matrix
   rows: 2
   cols: 6
   dt: d
   data: [ 0., 0., 0., 0., 0., 5.,
       0., 0., 1.5707963267948966e+000, 1., 2.,
       3. ]
Image_points: !!opencv-matrix
   rows: 2
   cols: 2
   dt: "2f"
   data: [ 1., 2., 3., 4., 5., 6., 7., 8. ]
`;
// The newer names, with Windows line ends and a byte order mark.
const recent = "\uFEFF" + old.replace("Camera_Matrix", "camera_matrix").replace("image_Width", "image_width").replace("image_Height", "image_height")
  .replace("Extrinsic_Parameters", "extrinsic_parameters").replace(/\n/g, "\r\n");
const noPoses = old.slice(0, old.indexOf("# a set of 6-tuples"));
const cut = old.replace("1., 2.,\n       3. ]", "1., 2. ]");

// Runs in the page.
async function checks(webgl, files) {
  const failures = [], done = [];
  const check = (name, ok, detail = "") => { done.push(name); if (!ok) failures.push(`${name} ${JSON.stringify(detail)}`); };
  const near = (a, b, e = 1e-9) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= e);
  const bytes = text => new TextEncoder().encode(text).buffer;
  const show = async (name, text) => { await open(bytes(text), name); return $("error").textContent; };

  check("renderer", soupy.renderer === (webgl ? "WebGL2" : "WebGPU"), soupy.renderer);
  for (const [name, text] of [["calibration.yml", files.old], ["recent.yaml", files.recent]]) {
    check(`${name} opens`, await show(name, text) === "", $("error").textContent);
    const c = soupy.cameras, list = c && c.list;
    check(`${name} is two cameras`, c && c.kind === "cameras" && c.name === name && list.length === 2, c && [c.kind, c.name, list.length]);
    if (!list || list.length !== 2) continue;
    const [a, b] = list;
    check(`${name}'s intrinsics`, list.every(v => v.width === 640 && v.height === 480 && v.fx === 657.46697810243404 && v.fy === 660 && v.cx === 319.5 && v.cy === 239.5),
      [a.width, a.height, a.fx, a.fy, a.cx, a.cy]);
    check(`${name}'s views are named`, a.name === "view 0" && b.name === "view 1", [a.name, b.name]);
    check(`${name}: straight on, 5 from the board`, near(a.center, [0, 0, -5]) && near(a.right, [1, 0, 0]) && near(a.down, [0, 1, 0]) && near(a.forward, [0, 0, 1]), a);
    // R = [[0, -1, 0], [1, 0, 0], [0, 0, 1]]: the center is -Rᵀt = -(2, -1, 3), and the axes are R's rows.
    check(`${name}: turned a quarter`, near(b.center, [-2, 1, -3]) && near(b.right, [0, -1, 0]) && near(b.down, [1, 0, 0]) && near(b.forward, [0, 0, 1]), b);
  }
  // The same as a cameras.json, whose rotation is camera to world, Rᵀ, by rows.
  const json = JSON.stringify([
    { img_name: "view 0", position: [0, 0, -5], rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], width: 640, height: 480, fx: 657.46697810243404, fy: 660, cx: 319.5, cy: 239.5 },
    { img_name: "view 1", position: [-2, 1, -3], rotation: [[0, 1, 0], [-1, 0, 0], [0, 0, 1]], width: 640, height: 480, fx: 657.46697810243404, fy: 660, cx: 319.5, cy: 239.5 }]);
  const fromYml = soupy.cameras;
  check("the same cameras as a cameras.json", await show("cameras.json", json) === "", $("error").textContent);
  const fromJson = soupy.cameras;
  check("the capture is the same", near([fromYml.size, fromYml.spacing, ...fromYml.center], [fromJson.size, fromJson.spacing, ...fromJson.center], 1e-6)
    && fromYml.list.every((v, i) => ["center", "right", "down", "forward"].every(k => near(v[k], fromJson.list[i][k], 1e-9))),
    [fromYml.size, fromJson.size, fromYml.spacing, fromJson.spacing]);

  // What's wrong, said, with the cameras left as they were.
  const log = console.error;
  console.error = () => {}; // open() logs what it can't read
  for (const [name, text, says] of [["no-poses.yml", files.noPoses, /extrinsic_parameters/], ["cut.yml", files.cut, /Extrinsic_Parameters isn't a whole matrix/],
    ["other.yml", "%YAML:1.0\nsomething: 1\n", /camera_matrix/]]) {
    const error = await show(name, text);
    check(`${name} says what's wrong`, says.test(error) && error.includes(name), error);
    check(`${name} leaves the cameras`, soupy.cameras && soupy.cameras.name === "cameras.json", soupy.cameras && soupy.cameras.name);
  }
  console.error = log;

  // Dropped, as a .yml beside nothing else: the capture's cameras.
  await openFiles([new File([files.old], "dropped.yml")]);
  check("a dropped .yml is cameras", $("error").textContent === "" && soupy.cameras && soupy.cameras.name === "dropped.yml", [$("error").textContent, soupy.cameras && soupy.cameras.name]);
  return { done: done.length, failures };
}

await runChecks(checks, { old, recent, noPoses, cut });
