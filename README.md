# soupy-viewer

Soupy Viewer is a page that needs nothing else, [`docs/index.html`](docs/index.html), that draws gsoup's scenes in a
browser: `.zsoup` files, soup PLYs, gsplats (Gaussian splats), meshes, point clouds and meshlet hierarchies (`.mlod`), and models in glTF
2.0 (`.glb` and `.gltf`). It uses WebGPU
when the browser has it, and WebGL2 otherwise (or with `?renderer=webgl`).

![The viewer with the garden example's qsoup open and the panel beside it, here as the desktop program](screenshot.jpg)

Open the page and drop a file on it, or serve the folder and pass `?file=<url>`. The comment at the top of the page
describes the formats and the other options.

The page's styles are in `docs/css` and its scripts in `docs/js`, one for each part: opening files, the camera, drawing, the
panel. Each file format has a script in `docs/js/formats`, each renderer one in `docs/js/renderers`, and their shaders are in
`docs/js/shaders`. They're plain scripts rather than modules, so the page still opens from a disk. To put it all in one file, as
antsy-agent does:

```bash
node scripts/single-file.mjs soupy.html
```

A `.zsoup` is antsy-library's compressed qsoup, `gsoup.CompressSpringlSoup`'s output. Versions 3 to 7 of the format
open. Their colors are in lossless WebPs, or in smaller, lossy AVIFs. `node tests/zsoup.mjs` and `node tests/avif.mjs` check them in Chrome, with WebGL2 and WebGPU (Node 22 or later).

A `.zsoup` is drawn as it downloads, under a see-through progress box:

- Its quads appear 32,768 at a time, region by region, in matcap.
- Each takes its colors once its atlas page is in. The pages with the fewest cells a quad come first, as they're the smallest
  and cover the most.
- Their view-dependent color and their colors past 0 to 1 come last.

That's versions 5 to 9, whose parts are in this order. Versions 3 and 4 open the same way, but all their quads and harmonics come
before the first page, so they show later. If the download breaks off, the page says so and keeps what came. Opening another file
stops it. `node tests/stream.mjs` checks all this.

An `.spz` is drawn once it's downloaded, in its Gaussians' base colors, then with their view-dependent color. So are a `.2dgs`,
a `.gstex`, a `.texgs` and a `.bbsplat`, once their splats are here and while the rest still comes.

The camera is framed at the start and stays where you put it after that, so you can look around while a file loads. Orbit
is off when a scene opens, unless its metadata's settings have `"spin": true`.

Gsplats open from a 3DGS `.ply` or from an `.spz`, [Niantic's compressed splats](https://github.com/nianticlabs/spz), in
its gzip versions, 1 to 3. antsy-library's `gsoup.CompressSplats` writes them, about a tenth of the PLY's size. Version 4, which is
zstd, doesn't open. `node tests/spz.mjs` checks this in Chrome, with WebGL2 and WebGPU (Node 22 or later).

[2D Gaussian Splatting](https://github.com/hbb1/2d-gaussian-splatting)'s splats open from its own `.ply`, which has no `scale_2`, or from
a [`.2dgs`](#2dgs-files), about a sixth of its size. They're flat, and drawn as 2DGS's own renderer draws them: each one's color at a pixel is
from where the pixel's ray crosses its plane, and none is narrower than about 0.7 pixels. So there's no Blur for them. `node tests/2dgs.mjs`
compares them with a picture by 2DGS in Chrome, with WebGL2 and WebGPU.

[GStex](https://github.com/victor-rong/GStex)'s splats are 2DGS's with a texture each in place of the base color. They open from a [`.gstex`](#gstex-files), and are
drawn as GStex's own renderer draws them, which differs a little from 2DGS's: they show from 0.01 in front of the camera on, not 0.2, and as far out as their alpha
is over 1/255. GStex cuts them off at the edges of 16-pixel tiles, some of them sooner; that isn't copied. `node tests/gstex.mjs` compares them with a picture by GStex in Chrome,
with WebGL2 and WebGPU.

[Texture-GS](https://github.com/slothfulxtx/Texture-GS)'s splats are 3D ones with one texture around all of them, a cube map. They open from a [`.texgs`](#texgs-files), and are drawn as its own rasterizer draws them: as gsplats, but each
pixel has the texture's color where its ray crosses the splat's plane. They show from 0.2 in front of the camera on. `node tests/texgs.mjs` compares them with a picture by Texture-GS in Chrome, with WebGL2 and WebGPU.

[BBSplat](https://github.com/david-svitov/BBSplat)'s billboards are flat too, but a small texture of colors and of how see-through it is takes the Gaussian's place in each. They open from a [`.bbsplat`](#bbsplat-files), and are
drawn as its own rasterizer draws them, from 0.2 in front of the camera on. They have no least size, so the smallest show only where they cover the middle of a pixel. In the wireframe, a line is around each one's texture.
`node tests/bbsplat.mjs` compares them with a picture by BBSplat in Chrome, with WebGL2 and WebGPU.

A mesh's `.ply` can have colors on its vertices or faces, or textures: the pictures that its header's `comment TextureFile` lines name
(PNG, JPEG or WebP), with coordinates in the faces' `texcoord` lists, as MeshLab writes them (and `texnumber`, if there are several), or
on the vertices as `u` and `v`, `s` and `t`, or `texture_u` and `texture_v`. They're looked for beside the `.ply`, if it's at a URL; from a
disk, drop or pick the mesh and its pictures together, or put them all in a `.zply`. Without them the mesh still opens, and says what's
missing. `node tests/textures.mjs` checks them, and vertex colors and point clouds, in Chrome, with WebGL2 and WebGPU.

A point cloud's `.ply` can have a color, a normal (`nx`, `ny`, `nz`) and a radius (`radius`, or CloudCompare's `scalar_radius`) for each
point. With both normals and radii, it opens as surfels: round discs that lie in the surface, as large as the file says, in their colors or, without
any, shaded by their normals. They show from both sides, and where they overlap, the one whose center is nearer does. Point shape has the
other ways to draw them (discs that face the camera, cones and spheres), and Point size makes them all larger or smaller. Clouds with
normals but no radii can be drawn as surfels too, all of one size. `node tests/surfels.mjs` checks this in Chrome, with WebGL2 and WebGPU.

A `.zply` is a zip with one `.ply` in it, of any kind that opens by itself, and a mesh's textures if it has any. Meshes come to about 60% of their size. `zip` makes one:

```bash
zip -9 -X -j garden-mesh.zply garden-mesh.ply
zip -9 -X -j statue.zply statue.ply statue.png
```

`node tests/zply.mjs` checks them in Chrome, with WebGL2 and WebGPU.

A `.mlod`, as [meshlet-viewer](https://github.com/rgb2hsv/meshlet-viewer) and
[meshlet-optimizer](https://github.com/rgb2hsv/meshlet-optimizer) write them, draws the meshlets whose error on the screen
is within a number of pixels, or those of one level. The Level of detail section sets which, steps through the levels, and
freezes the choice to look at it from elsewhere.

antsy-library has this repo as a submodule, `external/soupy-viewer`.

## glTF

A `.glb` or `.gltf` opens with its materials, textures, lights, skins, morph targets and animations. A `.gltf`'s other files are found by
its URL; from a disk, drop them with it, or drop their folder. The first of its animations starts playing, and the Animation section picks
another, pauses it, sets its speed and goes to a time in it. Up is +y while one is open.

- Without lights of its own, and with them too, a model is lit by a studio: a sky, a ground and three soft lamps. If the file has an environment map
  (`EXT_lights_image_based`), that lights it instead, and is the background, unless Environment map is off. Its faces have to be PNG or JPEG.
- See-through parts are blended far to near by their centers, each part as a whole, so those that go through one another may be in the wrong order.
- These extensions are read: `KHR_lights_punctual`, `KHR_materials_emissive_strength`, `KHR_materials_pbrSpecularGlossiness`,
  `KHR_materials_unlit`, `KHR_mesh_quantization`, `KHR_texture_basisu` (KTX2), `KHR_texture_transform`, `EXT_lights_image_based`,
  `EXT_meshopt_compression`, `KHR_meshopt_compression` and `EXT_texture_webp`.
- A file that requires another one, such as Draco's `KHR_draco_mesh_compression`, doesn't open, and the page says which. One that only uses it opens
  without it: clearcoat and transmission, for example, don't show. Neither do a file's own cameras and material variants.

Two decoders in `docs/js/vendor` run only for files that need them: [meshoptimizer](https://github.com/zeux/meshoptimizer)'s (MIT) and
[Basis Universal](https://github.com/BinomialLLC/basis_universal)'s transcoder (Apache 2.0), for KTX2.

`node tests/gltf.mjs` checks this in Chrome, with WebGL2 and WebGPU. `tests/gltf/make.mjs` makes its files.

## On the desktop

[`cpp`](cpp/README.md) has the same viewer as a desktop program, in C++ and Vulkan. Only it uses the submodules, so the page needs none of them.
It also opens OpenVDB files (`.vdb`), which the page doesn't: level sets, TSDFs, densities and springls' octrees, raycast as a surface or fog, with
slices through them in the view and flat beside it.

![A springls octree's level set with slices through it, and each slice in the panel colored by the octree's depth](screenshot-vdb.jpg)

## Phones

On a screen up to 640 pixels wide, or a touch screen up to 500 high, the view fills the page and the panel is hidden. The toolbar has
only Shading, Polys, Orbit, Reset and, at the top left, a menu of the examples (or an Open button where there are none). One finger
orbits, two zoom and pan. The canvas has at most 2 pixels across one of the page's. A phone starts
with the garden, unless the URL has a `file` or `cameras`: its qsoup, a download of 39 MB. `node tests/phone.mjs` checks this in Chrome.

## Qsoup

- Ignore background, on at first, divides the quads' colors by how much of each pixel they cover, so the background shows
  only where there are none. Soups are trained over black, where what covers little is dark: turn it off to see them that way.
- Fill gaps, 4 px at first, closes the empty gaps between quads, up to about twice its radius wide, in every frame. A
  gap's colors go smoothly from one side to the other: they're the solution of Laplace's equation between the colors around it, by the same solver as Blend seams', once
  that's done. 0 turns it off. [Its design](docs/superpowers/specs/2027-01-01-laplace-fill-design.md) says how it works.
- Blend seams, 20 at first, takes away the steps of color between quads once the camera has been still for a moment, by a Poisson
  blend in screen space. Steps as large as this, out of 255, are taken for real edges and stay, unless only the view-dependent colors
  make them; so does what's inside a quad. 0 turns it off.
  It needs WebGPU. [Its design](docs/superpowers/specs/2026-12-30-blend-seams-design.md) says how it works.

Colors blend between the centers of a quad's cells if its file says it was trained that way (`grid_blend` in a PLY's
`soup_info`, `blendCells` in a .zsoup). Otherwise each cell is a rectangle of one color.

Cells either divide their quad evenly, as many along both its sides, or keep a size of their own, whatever the quad's (from version 7 of the
.zsoup and version 15 of the PLY on). Then a side has rows and columns of them, its edges can be anywhere in the outer ones, and the file says where its center
is among them (`texel_u_k`, `texel_v_k`, `center_u_k` and `center_v_k` for side k in a PLY). `node tests/cells.mjs` checks these in Chrome, with WebGL2 and WebGPU.

A quad can also have a grid of opacities for its texels, the same for both its sides (`texel_side` and `texel_opacity` in a PLY,
from version 6 of the .zsoup on). Each is 0, 1/3, 2/3 or 1; they blend between the texels' centers and multiply the quad's own opacity. A quad
without one has its own opacity all over.

Shading lists what the open scene has something to show for, and goes back to Color with each new scene (Matcap for meshes and points
without colors), unless its metadata says otherwise. Another encoding of the same example keeps what's picked, to compare them.

With a qsoup, Shading also shows what its quads store, with a legend under the picture:

- Double-sided, for soups that store both sides: whether a quad's sides each have colors of their own.
- View-dependent, for soups with harmonics: whether the side you see has harmonics.
- Grid size: the color cells along a side, from 1 to 32, the most of its rows and columns.
- Opacity, for soups with grids of them: each texel's share of its quad's opacity, on every quad that has a grid. Texels that are clear show too.
- Quad area: from the 2nd to the 98th percentile of the scene's quads, on a logarithmic scale.

With a glTF, it shows what its materials have, of these what they do have. Numbers are gray, from 0 in black to 1 in white, with a legend:

- Base color, with its texture and the vertices' colors, before any light.
- Metallic and Roughness, times their textures. A specular-glossiness material's roughness is what its glossiness leaves.
- Specular: the color that's reflected straight on, a dark gray for what isn't metal.
- Occlusion: how much of the light from around gets there, for models with a texture for it.
- Emissive: the light that it gives off. What's brighter than white keeps its hue.
- Opacity, for models with parts that are see-through or cut out. Texels that are clear show too.
- Normal map: the texture itself. Normals has the surface's normals with it.
- UVs: the first texture coordinates, u in red and v in green, starting over at every whole number.

`node tests/texel-opacity.mjs`, `node tests/shadings.mjs` and `node tests/gltf.mjs` check these.

A soup that was trained with its picture blurred is drawn that way, as gsoup-viewer draws it: by a Gaussian of as many of the
canvas's pixels as its file says (`picture_blur` in a PLY's `soup_info`, `pictureBlur` in a .zsoup), at most 4. Files that don't say
aren't blurred, nor are the other shadings, or quads with their outlines or cells drawn. It needs WebGPU, or WebGL2 with float
targets.

From version 16 of the PLY and version 8 of the .zsoup on, files have to say whether the soup was trained with centered edges (`centered_edges` in a PLY's
`soup_info`, `centeredEdges` in a .zsoup), and don't open if they don't. Earlier ones weren't. With them, quads
fade half on each side of their edges, so a solid one covers its own area. Without them, they start to fade at their edges, and reach
about a pixel past them.

How far they fade can be each quad's own (`log_sigma` in a PLY, a byte a quad from version 9 of the .zsoup on), so that thin quads can be
sharper than the rest.

`node tests/fill-gaps.mjs`, `node tests/blend-seams.mjs`, `node tests/blend-texels.mjs`, `node tests/picture-blur.mjs`, `node tests/centered-edges.mjs` and `node tests/blend-normals.mjs` check these in Chrome, with WebGL2 and WebGPU (Node 22 or later).

## .2dgs files

A `.2dgs` holds the flat splats of [2D Gaussian Splatting](https://github.com/hbb1/2d-gaussian-splatting) (2DGS), in the axes and with the
conventions of its `.ply`. antsy-library's `gsoup.Train2dgs` writes it. It's a zip, of these files in this order:

- **`2dgs.json`**: `format` (`"2dgs"`), `version` (1), `splats` (how many, N), `degree` (their harmonics', 0 to 3), and what turns the whole
  numbers in the other files into values: `positionStep`, `colors` and `sizes` (each a `low` and a `step`, for low + step · number) and
  `harmonicSteps` (one for each degree from 1).
- **`splats.bin`**: 25 · N bytes. Each byte of a splat is a plane: that byte for all the splats, then the next one, which compresses better.
  Values of several bytes have their low byte first.

  | Planes | What |
  |---|---|
  | 0 to 11 | x, y, z, 4 planes each: the difference from the splat before (the first one's from 0) in `positionStep`s, d, as 2d if it isn't negative, else -2d - 1 |
  | 12 | opacity, after the sigmoid, in 1/255 |
  | 13 to 18 | `f_dc_0`, `f_dc_1`, `f_dc_2`, 2 planes each, by `colors` |
  | 19, 20 | `scale_0`, `scale_1` (logarithms), by `sizes` |
  | 21 to 24 | the rotation: which of w, x, y, z is largest (0 to 3) in the top 2 bits, then the other three in order, 10 bits each, v for (v - 511) / 511 · √½. The largest is positive, and makes the length 1 |

- **`harmonics.bin`**, only if `degree` isn't 0: N bytes for each of a basis function's red, green and blue, for each basis function from 1, v
  for (v - 128) · its degree's step.

Splats that are neighbors in the file should be neighbors in space, as that makes the differences small. Other files in the zip are passed over.

## .gstex files

A `.gstex` holds [GStex](https://github.com/victor-rong/GStex)'s splats: a [`.2dgs`](#2dgs-files)'s, each with a texture that takes the place of its base color. antsy-library's
`gsoup.TrainGStex` writes it. It's a zip, of these files in this order:

- **`gstex.json`**: what a `2dgs.json` has, with `"gstex"` for its `format`, and `texels` (how many all the textures have together, T) and `texelStep`.
- **`splats.bin`**: as in a `.2dgs`. The base colors are the textures' means, for a first look before the textures are here.
- **`textures.bin`**: 8 · N + 6 · T bytes, in planes too. The texels are in the order of their splats, and in a texture row by row: a row goes along the splat's second axis (`scale_1`'s),
  and the rows along its first.

  | Bytes | What |
  |---|---|
  | 4 · N | how many rows each texture has, 4 planes |
  | 4 · N | how many texels a row has, 4 planes |
  | 2 · T each | red, green and blue, 2 planes each: the difference in `texelStep`s from the texel before in the row; for a row's first from the one above it; for a texture's first from the first one of the splat before (the very first one's from 0). A difference d is 2d if it isn't negative, else -2d - 1 |

- **`harmonics.bin`**: as in a `.2dgs`. There's no color that they start from: the texture has it.

A texel's number of steps times `texelStep` is its color, with 0 for black and 1 for white, and may be past them. The color at a pixel is the texture's where the pixel's ray crosses the splat's plane, plus what
the harmonics give, and the whole picture is cut off at 0 and 1, not each splat. The texture reaches 3 deviations out from the center along both axes, and its edges' colors go on past that.
With h rows, a place u deviations along the first axis is at row h · (½ + u/6), and what's between texels is blended from the four around it. So a texel's color is at its first corner, not in
its middle, as GStex has it.

## .texgs files

A `.texgs` holds [Texture-GS](https://github.com/slothfulxtx/Texture-GS)'s splats, and the one texture that's around them all. antsy-library's `gsoup.TrainTextureGS` writes it. It's a zip, of these files in this order:

- **`texgs.json`**: what a [`2dgs.json`](#2dgs-files) has, with `"texgs"` for its `format`, and `thickness` (`low` and `step`), `textureSize` (how many texels each side of the cube has, S) and `texelStep`.
- **`splats.bin`**: as in a `.2dgs`, and then N more bytes: the logarithm of each splat's size along its third axis, in `thickness`'s steps from its low. That axis is the splat's normal. The base colors are the texture's at the splats' centers, for a first look.
- **`mapping.bin`**: 16 · N bytes, in planes, the low byte's first: how the splats lie on a sphere of radius 1.

  | Bytes | What |
  |---|---|
  | 2 · N each | where the center is on the sphere, x and y of an octahedral map, 0 to 65535 for -1 to 1. With z = 1 - \|x\| - \|y\|, if z is negative, x is (1 - \|y\|) with x's sign and y is (1 - \|x\|) with y's; the direction is (x, y, z), made 1 long |
  | 2 · N each | what one deviation along the first axis adds to the x, y and z of that, half floats |
  | 2 · N each | and one along the second axis |

- **`texture.bin`**: 36 · S · S bytes: red, green and blue, 2 planes each, of the cube's faces in the order +x, -x, +y, -y, +z, -z, row by row, laid out as OpenGL's cube maps are. Each is the difference in `texelStep`s from the texel before in the row; a row's first from
  the row before's first, also from a face to the next (the very first one's from 0). A difference d is 2d if it isn't negative, else -2d - 1.
- **`harmonics.bin`**: as in a `.2dgs`. There's no color that they start from: the texture has it.

A splat is drawn as 3DGS draws it, with its alpha at most 0.99. Its color at a pixel comes from where the pixel's ray crosses the plane through its center that its normal is across, but no farther from the center than 3 times its largest deviation. From there, the
deviations along the first two axes give a direction from the middle of the cube. The color is the texture's in that direction, blended from the four texels around it, also over the cube's edges (at a corner there are three, and the fourth is their mean), plus what the harmonics
give, and not below 0.

## .bbsplat files

A `.bbsplat` holds [BBSplat](https://github.com/david-svitov/BBSplat)'s billboards. antsy-library's `gsoup.TrainBBSplat` writes it. It's a zip, of these files in this order:

- **`bbsplat.json`**: what a [`2dgs.json`](#2dgs-files) has, with `"bbsplat"` for its `format`, and `textureSize` (how many texels each side of a texture has, S: 2 at least, and BBSplat's are 16).
- **`splats.bin`**: as in a `.2dgs`. The base colors are what's added to the texture's, and the opacity is the greatest in the texture, for a first look before the textures are here.
- **`textures.bin`**: 4 · N · S · S bytes: all red, then all green, all blue and all alpha, in 1/255. In each, the texels are in the order of their billboards, and in a texture row by row: a row goes along the billboard's first axis (`scale_0`'s), and the rows along its second. Each is
  the difference from the texel before in the row, modulo 256; for a row's first from the one above it; a texture's first is as it is.
- **`harmonics.bin`**: as in a `.2dgs`.

The outermost texels are at the billboard's edges, one size (e to the `scale_0` or `scale_1`) from its center. So a place u and v sizes along the axes is at column (u + 1) / 2 · (S - 1) and row (v + 1) / 2 · (S - 1), and what's between texels is blended from the four around it. Outside of the
texture is a border of texels that are all 0, so it fades out within a texel past its edges. The alpha at a pixel is the texture's where the pixel's ray crosses the billboard's plane, at most 0.99, and under 1/255 it isn't drawn. The color is the texture's there plus the billboard's own: its base color
and what its harmonics give, together not below 0.

## Culling

Quads and gsplats that are out of view are neither sorted nor drawn. Once a scene is loaded, they're put in a tree of boxes (a BVH), split
in half by place or by size down to leaves of 256, as many as the sort takes in a block. Each draw walks the tree on the CPU, and gives the
renderer the leaves that have anything in view. The picture is the same without the rest. "Drawn", under Stats, says how many were left.
`docs/js/bvh.js` has it, and `node tests/culling.mjs` checks it in Chrome.

It helps most from inside a scene. With all of it in view, there's nothing to leave out.

## Slow graphics cards

If a scene takes longer than 1/30 of a second to draw while the camera moves or a glTF plays, less is drawn, a step at a time, for as long as it moves:

1. Quads, gsplats and the see-through parts of a glTF aren't sorted. The depth buffer decides what's in front, and what's see-through is dithered, and
   blurred by a pixel to even that out. There are no harmonics.
2. Fewer pixels: 75%, then 50% of the width and height.
3. For quads, no blending between their cells and no colors past 0 to 1.
4. 35% of the width and height.

Meshes, points, meshlets and glTFs without see-through parts are opaque to begin with, so for them it's only fewer pixels.

A step that doesn't make it faster is taken back, and so is one there's time for again. Once nothing plays and the camera stops (the drag ends or is held
still, the keys are let go, Orbit is turned off), everything is drawn. So are saved images. "Drawn with", under Stats, says what's in use, and "Adapt while
moving" turns it off. `node tests/adapt.mjs` checks it in Chrome.

WebGPU that runs on the CPU, for want of a graphics card it can use, is passed over for WebGL2, unless the URL has `?renderer=webgpu`.

## Normals

Matcap and Normals of quads and gsplats blend the normals in each pixel, not their shades, and then shade the one that comes out.
Normals have two sides: one that faces away from the camera is turned around first. Two normals blend by slerp, by their
opacities. More blend into their mean on the sphere, weighted as colors are. It takes two draws (three with the
wireframe or cells outlined), and WebGPU, or WebGL2 with float targets; without them the shades are blended.

## Capture cameras

Open a `cameras.json` with a scene, before or after it, drop both at once, or pass `&cameras=<url>`. It's 3DGS's layout, as
gsoup's COLMAP nodes write it: an array of cameras, each with `position`, `rotation` (camera to world, by rows), `width`,
`height`, `fx` and `fy`, and optionally `img_name`, `cx`, `cy`, `near` and `far`.

A scene's `metadata.json` has more: see below.

A camera calibration in OpenCV's `.yml` opens the same way, as its calibration sample writes it
(`samples/cpp/calibration.cpp`, or `tutorial_code/calib3d/camera_calibration`): `camera_matrix`, `image_width`,
`image_height`, and `extrinsic_parameters`, each view's rotation vector and translation from the board to the camera. Each
view is drawn as a camera, in the board's units and axes, with the board in its z = 0 plane. Distortion is ignored. The views'
poses are only written if the calibration is asked to (`-oe`). `node tests/opencv-yml.mjs` checks it in Chrome.

- Each camera is drawn as a frustum, as in gsoup's viewer, or from its near to its far plane.
- Click a camera's center, the blue ball, to see the scene as its photo does, from the same pose and with the same field of
  view. The camera's own frustum then marks the photo's edge. Drag to go on from there.
- Orbit turns the view around the point the cameras look at and the normal of the plane they look along (the scene's pose, if
  the file has one, else both computed as `gsoup.FrustumGrid` does), at the cameras' median distance and pitch.

The cameras stay when you open another file, so you can compare scenes of one capture. Remove cameras takes them away, and
so does opening an example without metadata.

## Scene metadata

A `metadata.json` says how to open a scene, as antsy-library's `gsoup.SceneMetadata` writes it. Open it by its URL
(`?file=scenes/garden/metadata.json`), or drop it with its scene (a page can't look for a file on your disk itself).

```json
{
  "scene": "garden-soup.zsoup",
  "encodings": {"qsoup": "garden-soup.zsoup", "gsplats": "garden-splats.spz"},
  "pose": {"rotation": [[1, 0, 0], [0, 1, 0], [0, 0, 1]], "translation": [0, 0, 0]},
  "view": "DSC07956.JPG",
  "settings": {"fill": 0},
  "attribution": "Photos by Ada Lovelace, CC BY 4.0",
  "cameras": []
}
```

- `cameras` is a `cameras.json`'s array, with at least one camera. The rest may be left out. So may `cameras`, in a file with only
  `scene` or `encodings`.
- `scene` is the `.zsoup`, `.ply`, `.zply`, `.spz`, `.2dgs`, `.gstex`, `.texgs`, `.bbsplat`, `.mlod`, `.glb` or `.gltf` to open, by its path from the metadata's folder.
- `encodings` names all the files of the same scene, by what each has it as. The names are yours to pick. Without `scene`, the first
  is what opens. The examples' buttons pick from these.
- `web` names other files for some of the `encodings`, which this page opens in their place: `{"qsoup": "garden-soup-small.zsoup"}` for one
  that's quicker to download. Other programs that read the metadata can use the full-size ones.
- `pose` stands it upright: COLMAP's world has no up of its own, so scenes come out tilted. `rotation * p + translation` puts the
  scene's center at the origin with up along -y, COLMAP's way. The view opens upright and around that center, unless the URL has
  a `camera`, and Orbit turns around them. The scene and its cameras aren't moved, so they still match.
- `view` is the `img_name` of the photo to open from: the view starts where it was taken, upright and looking at the center, and
  Reset view goes back there. For scenes with a side to see them from, such as a room with an open one. Without it, a scene with
  a pose opens from the first camera's side, at the distance and pitch that Orbit has.
- `settings` sets the panel's controls, by their names: `{"fill": 0}` turns Fill gaps off. They last as long as the cameras do,
  and then go back to what they were, unless you changed them. The names are `mode`, `outline`, `lineWidth`, `lineColor`, `cells`,
  `meshletOutline`, `pointShape`, `pointSize`, `harmonics`, `overflow`, `opacity`, `blur`, `normalize`, `fill`, `background` (it and
  `lineColor` as `"#rrggbb"`), `depthFrustums`, `frustumSize`, `orbitPath`, `fov`, `spin` and `spinSpeed`; the values are the controls' own
  (`docs/index.html`), so `lineWidth`, `pointSize` and `frustumSize` are powers of 10.
- `attribution` is text that credits who made the scene. It shows in small letters at the bottom right of the view, with line breaks where
  it has them. Save PNG leaves it out. In a file without `cameras`, it shows when the file is what opens the scene.

The cameras' frustums start hidden; the Cameras button shows them. `node tests/metadata.mjs` checks all this in Chrome.

## Examples

[`docs/examples`](docs/examples) holds files to try. Serve `docs`, and the box under the Open button lists them, with a toggle
between the encodings of the scene: qsoup, gsplats or mesh. It loads the example's metadata and opens the file it
gives for that encoding. The camera, and Orbit, stay as they are from one encoding to another, to compare them. Click the open one again to close the example. You can also open a file, or its metadata, by its URL.

The scenes are in Git LFS, which GitHub Pages doesn't read: it serves the pointers to them. So on `github.io` the page downloads them from
GitHub's host for LFS files, `media.githubusercontent.com`, at the `main` branch (`exampleSource` in `docs/js/open.js`). Those downloads count
toward the repository's LFS bandwidth.

To add an example, put its files and metadata in the folder, with a line for each scene in its `.gitattributes`, name the files under `encodings` in the metadata, and add a row to
`docs/examples/index.json`:

```json
{"name": "Garden", "metadata": "garden-metadata.json", "encodings": ["qsoup", "gsplats", "mesh"]}
```

A row with `"phone": "qsoup"` is the one phones start with, in that encoding.

A file that's opened by its own URL finds its metadata by name: `garden-metadata.json` for `garden-soup-small.zsoup` and any other
`garden-*`.

```bash
python3 -m http.server --directory docs
```

The qsoups, `*-soup-small.zsoup`, were compacted to 35 to 41 MB each by antsy-library's `gsoup.CompactSpringlSoup`.
Each example's metadata sets Fill gaps to 8 px.

- Garden, 185 photos of the Mip-NeRF 360 scene: 538,821 quads (39 MB), 786,277 gsplats (28 MB) and a mesh (6 MB).
- Truck, 251 photos of the Tanks and Temples scene: 245,711 quads (39 MB), 168,198 gsplats (6 MB) and a mesh (39 MB).
- Playroom, 225 photos of the Deep Blending scene: 414,519 quads (39 MB), 181,748 gsplats (6 MB) and a mesh (18 MB). Its metadata
  opens it at eye level, from a photo that shows the room's corner, with the floor level.
- Dr Johnson, 263 photos of the Deep Blending scene: 438,396 quads (39 MB), 271,574 gsplats (9 MB) and a mesh (1.8 MB). Its metadata opens it at
  eye level, with the floor level.
- `metasphere.mlod` isn't in the box; open it by its URL: <http://localhost:8000/?file=examples/metasphere.mlod>. meshlet-viewer's `metasphere.ply` (132,524
  triangles) in 11 levels of detail, built by `meshlet-optimizer metasphere.ply -o metasphere.mlod`.
