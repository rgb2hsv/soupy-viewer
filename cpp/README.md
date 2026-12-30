# Soupy Viewer in C++

The [page](../README.md)'s viewer as a desktop program, in C++20 and Vulkan 1.3. It opens the same files, with the same panel, and draws the
same pictures: `.zsoup` files, soup PLYs, gsplats (`.ply` or `.spz`), meshes, point clouds, `.zply`, meshlet hierarchies (`.mlod`), models in
glTF 2.0 (`.glb` and `.gltf`), and a capture's cameras or a scene's `metadata.json`. The root README says what each setting does.

## Building

It needs CMake 3.22, a C++20 compiler, and a graphics driver with Vulkan 1.3 to run. Everything else is in `external`, including the shaders'
compiler, so there's no Vulkan SDK to install. On Linux, GLFW needs its usual headers (on Ubuntu: `libwayland-dev libxkbcommon-dev xorg-dev`).

```bash
git submodule update --init cpp/external
cmake -S cpp -B cpp/build
cmake --build cpp/build --config Release --parallel
```

It's built and tested on Linux with GCC 15 and Clang 21, and on Windows with MSVC 2022, whose programs are in `cpp/build/Release`; there, `ctest` needs `-C Release`.

## Using it

```bash
cpp/build/soupy garden-soup.zsoup
```

Files, folders' `metadata.json` and URLs open from the command line, by dropping them on the window, or from its Open button. URLs are
downloaded by the system's `curl`. The examples are those in `docs/examples`; `--examples` names another folder.

- Drag to orbit, right-drag or Shift-drag to pan, and scroll to zoom. W, A, S, D, Q and E move the camera, faster with Shift.
- `--camera` views it from a COLMAP camera, as the page's `camera` does.
- `--set NAME=VALUE` sets one of the panel's settings, by the names that metadata has them under. For a glTF there are also `environment`, `clip`,
  `clipTime` (in seconds), `clipSpeed` and `play`; pictures are of its first clip's start without them.
- `--screenshot PNG` draws the view without a window; `--window-screenshot PNG` has the panel around it. `--size` sets how large.
- `--bench FRAMES` prints how long the graphics card takes, around the scene.
- `--threads COUNT` sets how many threads load files. `--device NAME` picks a graphics card.
- `--validate` checks the use of Vulkan, if its validation layer is installed.

## How it works

`src/viewer.cpp` is the viewer without its window, `src/ui.cpp` the window, `src/renderer.cpp` the drawing, `src/gpu.cpp` Vulkan, and
`src/formats` has a file for each format. `shaders` has the page's shaders in GLSL.

A file is read, decoded and copied for the graphics card on threads of its own, and shown as it comes. Its parts are decoded side by side by a
pool of threads (`src/pool.hpp`), the tree for culling (`src/bvh.cpp`) among them; that takes its place between two frames once it's built. The
window's thread only records the copies. The scene that comes out is the same however many threads there are. Opening another file, or closing the
window, stops the one that's loading.

There's no OpenMP, as compilers differ in how much of it they have.

## Tests

```bash
ctest --test-dir cpp/build --output-on-failure
```

- `formats`: every format, damaged files, and the same data from any number of threads.
- `logic`: the tree, what's in view, adapting, names, cameras and metadata.
- `render`: small scenes drawn with and without culling, the page's glTF files with the same colors expected, metadata and examples, and
  files that are replaced or closed while they load.
- `ui`: the panel, toolbar, view and file box, by a made-up mouse and keyboard.

The last two need a Vulkan driver, but no display; Mesa's lavapipe does. Without one, they're skipped. For the sanitizers, build with
`-DSOUPY_SANITIZE=thread` or `-DSOUPY_SANITIZE=address,undefined`.

## Dependencies

All but Basis Universal are submodules in `external`, from their own public repositories. That one's repository is 650 MB, so `vendored/basisu` has a
copy of its transcoder, version 1.16.4.

| | For | License |
| --- | --- | --- |
| [Vulkan-Headers](https://github.com/KhronosGroup/Vulkan-Headers), [volk](https://github.com/zeux/volk) | Vulkan, loaded as it runs | Apache 2.0 or MIT, MIT |
| [glslang](https://github.com/KhronosGroup/glslang) | the shaders, while building | BSD and others |
| [GLFW](https://github.com/glfw/glfw) | the window | zlib |
| [Dear ImGui](https://github.com/ocornut/imgui) | the panel, and its Roboto font | MIT, Apache 2.0 |
| [argparse](https://github.com/p-ranav/argparse) | the command line | MIT |
| [cereal](https://github.com/USCiLab/cereal) | only the RapidJSON in it | BSD, MIT |
| [zlib](https://github.com/madler/zlib) | only decompressing | zlib |
| [libwebp](https://github.com/webmproject/libwebp) | only decoding | BSD |
| [meshoptimizer](https://github.com/zeux/meshoptimizer) | only decoding, for glTF | MIT |
| [Basis Universal](https://github.com/BinomialLLC/basis_universal), and the [Zstandard](https://github.com/facebook/zstd) in it | only KTX2's textures, for glTF | Apache 2.0, BSD |
| [stb](https://github.com/nothings/stb) | reading and writing PNGs | public domain or MIT |

Setting up Vulkan and the build of the dependencies follow [meshlet-viewer](https://github.com/rgb2hsv/meshlet-viewer).
