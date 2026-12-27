# soupy-viewer

Soupy Viewer is a single page with no dependencies, [`docs/index.html`](docs/index.html), that draws gsoup's scenes in a
browser: `.zsoup` files, soup PLYs, Gaussian splats, meshes, point clouds and meshlet hierarchies (`.mlod`). It uses WebGPU
when the browser has it, and WebGL2 otherwise (or with `?renderer=webgl`).

Open the page and drop a file on it, or serve the folder and pass `?file=<url>`. The comment at the top of the page
describes the formats and the other options.

A `.zsoup` is antsy-library's compressed springl soup, `gsoup.CompressSpringlSoup`'s output. Versions 3 and 4 of the format
open; version 4 takes a little over half of what version 3 does, both without the mesh for other programs. `node tests/zsoup.mjs` checks both in Chrome, with WebGL2 and WebGPU (Node 22 or later).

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
- Fill gaps closes the empty gaps between springls, up to about twice its radius wide, once the camera is still. The colors
  around a gap spread into it a pixel at a time, as gutters are filled in texture maps. 0 turns it off.
- Fill while moving, off at first, fills them in every frame.

Colors blend between the centers of a springl's cells if its file says it was trained that way (`grid_blend` in a PLY's
`soup_info`, `blendCells` in a .zsoup). Otherwise each cell is a square of one color.

`node tests/fill-gaps.mjs` and `node tests/blend-texels.mjs` check these in Chrome, with WebGL2 and WebGPU (Node 22 or later).

## Capture cameras

Open a `cameras.json` with a scene, before or after it, drop both at once, or pass `&cameras=<url>`. It's 3DGS's layout, as
gsoup's COLMAP nodes write it: an array of cameras, each with `position`, `rotation` (camera to world, by rows), `width`,
`height`, `fx` and `fy`, and optionally `img_name`, `cx`, `cy`, `near` and `far`.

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
