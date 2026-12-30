# glTF 2.0 and KTX2

## Why

One viewer for a scene's qsoups, gsplats and meshes and for ordinary 3D models. The page and the C++ viewer open `.gltf` and `.glb` files and
draw the same picture. References: [gltfViewer](https://github.com/qoyooo/gltfViewer) for C++ and Vulkan, and the
[glTF Sample Viewer](https://github.com/KhronosGroup/glTF-Sample-Viewer) for JavaScript.

## Goals

- **Opening:** `.glb`, and `.gltf` with its buffers and images in it, beside it (by URL or path) or dropped with it, as files or a folder.
- **Geometry:** every primitive mode, sparse accessors, normalized integers, skins and morph targets.
- **Materials:** metallic-roughness with all five textures, normal maps, vertex colors, alpha masks and blending, one- and two-sided.
- **Light:** the file's own (KHR_lights_punctual), its environment map (EXT_lights_image_based), which is then the
  background too, and otherwise a built-in studio.
- **Animation:** every interpolation, with a clip menu, play or pause, a time slider and speed. A model with clips starts playing the first.
- **Extensions:** KHR_materials_unlit, EXT_lights_image_based, KHR_materials_emissive_strength, KHR_materials_pbrSpecularGlossiness, KHR_texture_transform,
  KHR_lights_punctual, KHR_mesh_quantization, EXT_meshopt_compression, KHR_meshopt_compression, EXT_texture_webp and KHR_texture_basisu (KTX2).
- **Slow graphics cards:** see-through parts are dithered instead of sorted and blended, as quads and Gaussians are, while the camera moves
  or a clip plays.
- **Line color:** a picker for the lines that Polys draws, for every kind of scene.
- Matcap, Normals, Depth, Polys, Orbit, Save PNG and the rest of the panel work. Up is +y for a glTF, and what it was before for the next file.

## Not goals

Draco: a file that requires it, or any other extension that isn't above, says so by name. The file's cameras, material variants, clearcoat,
transmission and the like, and environment maps from separate files.

## Approaches

1. **One data layout for all three renderers (chosen).** The loader makes the same arrays in JavaScript and C++: corners, 60 bytes of a
   material, and each frame's matrices. The three shaders are the same but for their languages, so pictures can be compared.
2. tinygltf in C++ and the Khronos renderer on the page. Less to write, but two sets of behavior, dozens of files on a page of plain
   scripts, and the Khronos renderer has no WebGPU.
3. Convert glTF to the meshes there are. No textures, light or animation, so it isn't glTF support.

The studio is a sky and a few soft lamps given by formulas, blurred by roughness in closed form. gltfViewer's environment maps are 6 to 25 MB
each, and would have to be filtered on the GPU by three renderers.

KTX2 uses Basis Universal's transcoder, and meshopt its own decoder. Both are vendored for the page, which loads them only for files that
need them. In C++ the transcoder is a copy, as its repository is 650 MB, and meshoptimizer is a submodule.

## Layout

- A scene of kind `model`. Triangles are corners, three each, as meshes are, so Polys works the same way.
- `corners`, 52 bytes each: position (3 floats), normal and tangent (4 snorm16 each), two texture coordinates (4 floats), color (4 unorm16).
- `deform`, 20 bytes each, only if the model has skins or morph targets: 4 joints (uint16), 4 weights (unorm16), the vertex (uint32).
- `draws`: a node's primitive each: first corner, count, topology, material, and where its matrices, targets and weights are.
- `pose`: texels of 4 floats, written every frame: 3 rows of a matrix for each node or joint, then the targets' weights.
- `morphs`: texels of 4 floats: position, normal and tangent changes of each vertex, by target.
- `materials`: 15 texels of 4 floats each.
