# soupy-viewer

Soupy Viewer is a single page with no dependencies, [`docs/index.html`](docs/index.html), that draws gsoup's scenes in a
browser: `.zsoup` files, soup PLYs, Gaussian splats, meshes, point clouds and meshlet hierarchies (`.mlod`). It uses WebGPU
when the browser has it, and WebGL2 otherwise (or with `?renderer=webgl`).

Open the page and drop a file on it, or serve the folder and pass `?file=<url>`. The comment at the top of the page
describes the formats and the other options.

A `.mlod`, as [meshlet-viewer](https://github.com/rgb2hsv/meshlet-viewer) and
[meshlet-optimizer](https://github.com/rgb2hsv/meshlet-optimizer) write them, draws the meshlets whose error on the screen
is within a number of pixels, or those of one level. The Level of detail section sets which, steps through the levels, and
freezes the choice to look at it from elsewhere.

antsy-library has this repo as a submodule, `external/soupy-viewer`.

## Examples

[`docs/examples`](docs/examples) holds files to try. Serve `docs` and pick one from the menu under the Open button, or
open it by its URL. The menu lists the names in `docs/examples/index.json`, so add a new file's name there.

```bash
python3 -m http.server --directory docs
```

- `metasphere.mlod`: <http://localhost:8000/?file=examples/metasphere.mlod>. meshlet-viewer's `metasphere.ply` (132,524
  triangles) in 11 levels of detail, built by `meshlet-optimizer metasphere.ply -o metasphere.mlod`.
