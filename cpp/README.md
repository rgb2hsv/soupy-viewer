# Soupy Viewer in C++

The [page](../README.md)'s viewer as a desktop program, in C++20 and Vulkan 1.3. It opens the same files, with the same panel, and draws the
same pictures: `.zsoup` files, soup PLYs, gsplats (`.ply` or `.spz`), 2D Gaussian Splatting's flat ones (`.ply` or `.2dgs`), GStex's textured ones (`.gstex`), Texture-GS's with one texture around them (`.texgs`), BBSplat's billboards (`.bbsplat`), meshes (with their textures, from beside the `.ply` or in its `.zply`),
point clouds (as surfels, if they have normals and radii), `.zply`, meshlet hierarchies (`.mlod`), models in glTF 2.0 (`.glb` and `.gltf`), and a capture's cameras or a scene's
`metadata.json`. The root README says what each setting does. Only this one opens OpenVDB files (`.vdb`), as [below](#openvdb-files).

## Building

It needs CMake 3.22, a C++20 compiler, Perl (for libaom's build), and a graphics driver with Vulkan 1.3 to run. Everything else is in `external`, including the shaders'
compiler, so there's no Vulkan SDK to install. On Linux, GLFW needs its usual headers (on Ubuntu: `libwayland-dev libxkbcommon-dev xorg-dev`). With nasm or yasm, AVIF pictures
are decoded faster; without, by plain C.

```bash
git submodule update --init cpp/external
cmake -S cpp -B cpp/build
cmake --build cpp/build --config Release --parallel
```

It's built and tested on Linux with GCC 15 and Clang 21, and on Windows with MSVC 2022 and 2026, whose programs are in `cpp/build/Release`; there, `ctest` needs `-C Release`.

## Using it

```bash
cpp/build/soupy garden-soup.zsoup
```

Files, folders' `metadata.json` and URLs open from the command line, by dropping them on the window, or from its Open button. URLs are
downloaded by the system's `curl`. The examples are those in `docs/examples`; `--examples` names another folder.

- Drag to orbit, right-drag or Shift-drag to pan, and scroll to zoom. W, A, S, D, Q and E move the camera, faster with Shift.
- `--camera` views it from a COLMAP camera, as the page's `camera` does.
- `--set NAME=VALUE` sets one of the panel's settings, by the names that metadata has them under. For a glTF there are also `environment`, `clip`,
  `clipTime` (in seconds), `clipSpeed` and `play`; pictures are of its first clip's start without them. OpenVDB files' are [below](#openvdb-files).
- `--screenshot PNG` draws the view without a window; `--window-screenshot PNG` has the panel around it. `--size` sets how large.
- `--bench FRAMES` prints how long the graphics card takes, around the scene.
- `--threads COUNT` sets how many threads load files. `--device NAME` picks a graphics card.
- `--validate` checks the use of Vulkan, if its validation layer is installed.

## OpenVDB files

A `.vdb`'s grids are drawn by casting a ray for each pixel, with slices through them. Grid picks one of the file's: floats, doubles, half floats,
whole numbers, masks, or vectors by their length. Those that can't be shown, such as points, are named under the button. Files written as a
stream, without where their grids start, aren't read.

- Render is Surface or Fog. Level sets and TSDFs open as a surface, where the distance is 0, and densities as fog. Density sets how thick the fog
  is, and Surface at which density a surface is at. Shading has matcap, normals and depth, and for fog its density too.
- Slices in 3D shows the slices in the view: blue in front of the surface, red behind it, yellow at it, and like glass where there are no
  distances. Densities have the fog's colors. A TSDF of gsoup-viewer's can be colored by its weights instead.
- X, Y and Z are the same slices, flat, with a slider beneath each that moves it in both. Their colors are the depth in the tree, with the blocks
  outlined, lighter inside the surface, and the surface in white.
- springls' octrees (`phi_d0`, `blocks_d0` and so on) open as one, with every depth's blocks in their places.

If the graphics card can't draw 30 frames a second while the camera moves, fog is dithered: a ray takes a quarter of the steps, from a different
place in each pixel, and reads one voxel for each instead of 8. A surface has nothing to blend, so it only gets fewer pixels, which fog does next.
Once the camera stops, everything is drawn.

| `--set` | |
| --- | --- |
| `grid` | a grid's name |
| `render` | `surface` or `fog` |
| `density` | the fog's, from -2 to 2, a power of 10 |
| `surfaceAt` | from 0 to 1 between a density grid's least and most |
| `slices` | whether they're in the view |
| `sliceX`, `sliceY`, `sliceZ` | from 0 to 1 across the grid's box |
| `sliceColors` | `values` or `weight` |

## Blending seams

Each quad of a qsoup adds one view-dependent color to all of its texels. Away from where the photos were taken, neighbors' don't always agree, and then
the quads' edges show. Blend seams takes those steps away once the camera is still, by a Poisson blend in screen space, as the page does with WebGPU. The setting is
`seams`: how large a step of color can be, out of 255, before it's taken for a real edge, which stays. What the view-dependent colors alone make isn't one. It's 20 at first, and 0 turns it off. What's
inside a quad stays too. `--screenshot`, `--bench` and the library's pictures always have it.

[Its design](../docs/superpowers/specs/2026-12-30-blend-seams-design.md) says how it works, and how 20 was picked.

## As a library

Everything but the window is a library of its own, `soupy_render`: the formats, the renderers and the viewer's settings, without GLFW or Dear
ImGui. Other programs open scenes and make pictures of them with [`soupy/soupy.hpp`](include/soupy/soupy.hpp), as `--screenshot` does:

```cmake
add_subdirectory(soupy-viewer/cpp)
target_link_libraries(yours PRIVATE soupy::render)
```

```cpp
#include <soupy/soupy.hpp>

soupy::SceneRenderer renderer;
renderer.open({"garden-soup.zsoup"});
soupy::savePng("color.png", renderer.render({.width = 1920, .height = 1080}));
soupy::savePng("depth.png", renderer.render({.settings = {{"mode", soupy::Shading::Depth}, {"background", "#ffffff"}}}));

soupy::Shot shot;
soupy::OrbitCamera around = renderer.orbit(); // or a PoseCamera, as COLMAP has them, or a PhotoCamera, one of the capture's
for (int k = 0; k < 36; k++) {
    around.yaw += 3.14159265 / 18;
    shot.camera = around;
    soupy::savePng("turn" + std::to_string(k) + ".png", renderer.render(shot));
}
```

A `Shot` is a picture's size, camera and settings, by the names that metadata and `--set` have them under; `settings()` lists them. A shot's
settings are for that picture only, and those given to `set()` stay. What goes wrong is thrown as an exception. There can be one
`SceneRenderer` at a time in a program, used from the thread that made it.

Another project's build leaves the program and the tests out; `-DSOUPY_APP=OFF` does here, and then GLFW, Dear ImGui and argparse aren't needed.

## How it works

In the library, `src/soupy.cpp` is the API, `src/viewer.cpp` the viewer without its window, `src/renderer.cpp` the drawing, `src/gpu.cpp`
Vulkan, and `src/formats` has a file for each format. `shaders` has the page's shaders in GLSL. The program is `src/ui.cpp` and
`src/window.cpp`, a library called `soupy_ui`, and `src/main.cpp`.

A file is read, decoded and copied for the graphics card on threads of its own, and shown as it comes. Its parts are decoded side by side by a
pool of threads (`src/pool.hpp`), the tree for culling (`src/bvh.cpp`) among them; that takes its place between two frames once it's built. The
window's thread only records the copies. The scene that comes out is the same however many threads there are. Opening another file, or closing the
window, stops the one that's loading.

There's no OpenMP, as compilers differ in how much of it they have.

## Tests

```bash
ctest --test-dir cpp/build --output-on-failure
```

- `formats`: every format (OpenVDB files by a writer of the tests' own, `tests/vdb.hpp`), damaged files, and the same data from any number of threads.
- `logic`: the tree, what's in view, adapting, names, cameras and metadata.
- `render`: small scenes drawn with and without culling, seams that blend and edges that don't, gaps against Laplace's equation solved by the test, the page's glTF files with the same colors expected, volumes against the balls and boxes they're
  made of, metadata and examples, and files that are replaced or closed while they load.
- `library`: the library by its own header alone: cameras, settings, and what it says when something's wrong.
- `ui`: the panel, toolbar, view and file box, by a made-up mouse and keyboard.

The last three need a Vulkan driver, but no display; Mesa's lavapipe does. Without one, they're skipped. For the sanitizers, build with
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
| [libavif](https://github.com/AOMediaCodec/libavif), [libaom](https://aomedia.googlesource.com/aom) | only decoding, for a .zsoup's lossy colors | BSD, BSD with a patent license |
| [meshoptimizer](https://github.com/zeux/meshoptimizer) | only decoding, for glTF | MIT |
| [Basis Universal](https://github.com/BinomialLLC/basis_universal), and the [Zstandard](https://github.com/facebook/zstd) in it | only KTX2's textures, for glTF | Apache 2.0, BSD |
| [tinyvdb](https://github.com/syoyo/tinyvdb), with the LZ4 and miniz in it | reading OpenVDB files, and making them NanoVDB's layout | Apache 2.0, BSD, MIT |
| [stb](https://github.com/nothings/stb) | reading and writing PNGs | public domain or MIT |

Setting up Vulkan and the build of the dependencies follow [meshlet-viewer](https://github.com/rgb2hsv/meshlet-viewer).
