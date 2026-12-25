# soupy-viewer

Soupy Viewer is a single page with no dependencies, [`docs/index.html`](docs/index.html), that draws gsoup's scenes in a
browser: `.zsoup` files, soup PLYs, Gaussian splats, meshes and point clouds. It uses WebGPU when the browser has it, and
WebGL2 otherwise (or with `?renderer=webgl`).

Open the page and drop a file on it, or serve the folder and pass `?file=<url>`. The comment at the top of the page
describes the formats and the other options.

antsy-library has this repo as a submodule, `external/soupy-viewer`.
