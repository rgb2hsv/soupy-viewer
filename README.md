# soupy-viewer

Soupy Viewer is a page with no dependencies, [`docs/index.html`](docs/index.html), that draws gsoup's scenes in a
browser: `.zsoup` files, soup PLYs, Gaussian splats, meshes, point clouds and meshlet hierarchies (`.mlod`). It uses WebGPU
when the browser has it, and WebGL2 otherwise (or with `?renderer=webgl`).

Open the page and drop a file on it, or serve the folder and pass `?file=<url>`. The comment at the top of the page
describes the formats and the other options.

The page's styles are in `docs/css` and its scripts in `docs/js`, one for each part: opening files, the camera, drawing, the
panel. Each file format has a script in `docs/js/formats`, each renderer one in `docs/js/renderers`, and their shaders are in
`docs/js/shaders`. They're plain scripts rather than modules, so the page still opens from a disk. To put it all in one file, as
antsy-agent does:

```bash
node scripts/single-file.mjs soupy.html
```

A `.zsoup` is antsy-library's compressed springl soup, `gsoup.CompressSpringlSoup`'s output. Versions 3 to 5 of the format
open. `node tests/zsoup.mjs` checks them in Chrome, with WebGL2 and WebGPU (Node 22 or later).

A `.zsoup` is drawn as it downloads, under a see-through progress box:

- Its springls appear 32,768 at a time, region by region, in matcap.
- Each takes its colors once its atlas page is in. The pages with the fewest cells a springl come first, as they're the smallest
  and cover the most.
- Their view-dependent color and their colors past 0 to 1 come last.

That's version 5, whose parts are in this order. Versions 3 and 4 open the same way, but all their springls and harmonics come
before the first page, so they show later. If the download breaks off, the page says so and keeps what came. Opening another file
stops it. `node tests/stream.mjs` checks all this.

An `.spz` is drawn once it's downloaded, in its Gaussians' base colors, then with their view-dependent color.

The camera is framed at the start and stays where you put it after that, so you can look around while a file loads.

Gaussian splats open from a 3DGS `.ply` or from an `.spz`, [Niantic's compressed splats](https://github.com/nianticlabs/spz), in
its gzip versions, 1 to 3. antsy-library's `gsoup.CompressSplats` writes them, about a tenth of the PLY's size. Version 4, which is
zstd, doesn't open. `node tests/spz.mjs` checks this in Chrome, with WebGL2 and WebGPU (Node 22 or later).

A `.mlod`, as [meshlet-viewer](https://github.com/rgb2hsv/meshlet-viewer) and
[meshlet-optimizer](https://github.com/rgb2hsv/meshlet-optimizer) write them, draws the meshlets whose error on the screen
is within a number of pixels, or those of one level. The Level of detail section sets which, steps through the levels, and
freezes the choice to look at it from elsewhere.

antsy-library has this repo as a submodule, `external/soupy-viewer`.

## Springls

- Ignore background, on at first, divides the springls' colors by how much of each pixel they cover, so the background shows
  only where there are none. Soups are trained over black, where what covers little is dark: turn it off to see them that way.
- Fill gaps, 4 px at first, closes the empty gaps between springls, up to about twice its radius wide, in every frame. The
  colors around a gap spread into it a pixel at a time, as gutters are filled in texture maps. 0 turns it off.

Colors blend between the centers of a springl's cells if its file says it was trained that way (`grid_blend` in a PLY's
`soup_info`, `blendCells` in a .zsoup). Otherwise each cell is a square of one color.

A soup that was trained with its picture blurred is drawn that way, as gsoup-viewer draws it: by a Gaussian of as many of the
canvas's pixels as its file says (`picture_blur` in a PLY's `soup_info`, `pictureBlur` in a .zsoup), at most 4. Files that don't say
aren't blurred, nor are the other shadings, or springls with their outlines or cells drawn. It needs WebGPU, or WebGL2 with float
targets.

`node tests/fill-gaps.mjs`, `node tests/blend-texels.mjs` and `node tests/picture-blur.mjs` check these in Chrome, with WebGL2 and WebGPU (Node 22 or later).

## Capture cameras

Open a `cameras.json` with a scene, before or after it, drop both at once, or pass `&cameras=<url>`. It's 3DGS's layout, as
gsoup's COLMAP nodes write it: an array of cameras, each with `position`, `rotation` (camera to world, by rows), `width`,
`height`, `fx` and `fy`, and optionally `img_name`, `cx`, `cy`, `near` and `far`.

A camera calibration in OpenCV's `.yml` opens the same way, as its calibration sample writes it
(`samples/cpp/calibration.cpp`, or `tutorial_code/calib3d/camera_calibration`): `camera_matrix`, `image_width`,
`image_height`, and `extrinsic_parameters`, each view's rotation vector and translation from the board to the camera. Each
view is drawn as a camera, in the board's units and axes, with the board in its z = 0 plane. Distortion is ignored. The views'
poses are only written if the calibration is asked to (`-oe`). `node tests/opencv-yml.mjs` checks it in Chrome.

- Each camera is drawn as a frustum, as in gsoup's viewer, or from its near to its far plane.
- Click a camera's center, the blue ball, to see the scene as its photo does, from the same pose and with the same field of
  view. The camera's own frustum then marks the photo's edge. Drag to go on from there.
- Orbit turns the view around the point the cameras look at and the normal of the plane they look along, both computed as
  `gsoup.FrustumGrid` does, at the cameras' median distance and pitch.

The cameras stay when you open another file, so you can compare scenes of one capture. Remove cameras takes them away, and
so does opening an example.

## Examples

[`docs/examples`](docs/examples) holds files to try. Serve `docs` and pick one from the menu under the Open button, or
open it by its URL. Pick None to close it again. The menu lists the names in `docs/examples/index.json`, so add a new
file's name there.

```bash
python3 -m http.server --directory docs
```

- `metasphere.mlod`: <http://localhost:8000/?file=examples/metasphere.mlod>. meshlet-viewer's `metasphere.ply` (132,524
  triangles) in 11 levels of detail, built by `meshlet-optimizer metasphere.ply -o metasphere.mlod`.
