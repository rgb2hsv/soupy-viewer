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
