# Blend Seams Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quads' seams are blended by a screened Poisson solve in the C++ viewer, on at first, while the camera is still.

**Architecture:** A variant of the quads' fragment shader writes each quad's own color gradients to two more targets. `seams.comp` turns those and the picture into
a correction, by conjugate gradients led by multigrid V-cycles, and adds it before Fill gaps. The viewer decides when: `View::seams` is 0 unless it's to run.

**Tech Stack:** C++20, Vulkan 1.3, GLSL.

**Spec:** `docs/superpowers/specs/2026-12-30-blend-seams-design.md`

## Global Constraints

- `seams`: 0 to 64, step 1, 20 at first; in steps of 255. Reach: 48 of the screen's pixels, and 1 at edges (4 everywhere in the first build).
- Only qsoups, Color, no Wireframe or Outline cells, the camera still (`Settled`, 150 ms).
- At 0: the same bytes as before, and nothing more drawn or allocated.
- At 1920 × 1080, drjohnson, RTX 5070 Laptop: 4.0 ms without it, give or take 0.2.
- Comments and names as the code has them: plain words, in the present.

## Review Focus

- The camera stops with Adapt while moving off, or on a card that never adapted: the blended picture still comes. (Task 2)
- A drag that's held still: it blends, and stops blending when the drag goes on. (Task 2)
- A capture's cameras in front of quads: their lines keep their colors. (Task 1)
- A soup whose pages are still coming: quads in matcap have no gradients. (Task 1, by the shader; Task 3, by streaming an example)
- A window made smaller than the solver's coarsest level, down to 1 × 1. (Task 1)

### Task 1: The renderer blends

**Files:** Create `cpp/shaders/seams.comp`. Modify `cpp/shaders/soup.frag`, `cpp/CMakeLists.txt`, `cpp/src/gpu.hpp`, `cpp/src/gpu.cpp`, `cpp/src/renderer.hpp`, `cpp/src/renderer.cpp`, `cpp/src/view.hpp`. Test `cpp/tests/render.cpp`.

**Interfaces:** Produces `View::seams` (double, 0 to 1, 0 for off) and `View::seamReach` and `View::seamHold` (doubles, in the canvas's pixels); `Drawing::targets` (how many color targets, 1); `Gpu::Target::more` (views of those after the first, cleared); `ImagePtr Renderer::blendSeams(const View &)`.

- [x] Test `seams()`: two quads side by side, facing the camera, gray 0.5 and 0.5 + step / 255. Step 5: the largest change between neighboring pixels across the middle at least halves. Step 60: every pixel within 1. One quad with texels: within 1. `seams` 0, mode 2, Wireframe: the same bytes whatever `seams` is. A camera's lines: the same pixels. 1 × 1, 3 × 200 and 240 × 180, one after the other: no errors.
- [x] It fails to build, for want of `Settings::seams`.
- [x] Write it. Two full-size images of its own, and the four that the blur and Fill gaps have at other times: each step writes over what the steps after it don't need.
- [x] `test_render` passes. All four examples are scored against their splats.

### Task 2: The setting, and when it runs

**Files:** Modify `cpp/src/viewer.hpp`, `cpp/src/viewer.cpp`, `cpp/src/ui.cpp`, `README.md`, `cpp/README.md`. Test `cpp/tests/render.cpp`, `cpp/tests/ui.cpp`.

**Interfaces:** Consumes `View::seams`, `View::seamReach`. Produces `Settings::seams` (int, 20), the control `seams`, and `Viewer::draw(quality, done, bool still = true)`.

- [x] Test in `adapting()`: while a drag goes on the canvas is what `seams` 0 draws, with `adapt` on and off; held still for 150 ms, and once let go, it's `snapshot()`'s, and then `lively()` is false. In `metadata()`: `"seams":0` sets it and closing gives 20 back. In `ui`: Blend seams at 0.99 is 64.
- [x] They fail.
- [x] Write it: the last draw remembers that it left the blend out, which makes `lively()` true and the first still step draw again.
- [x] All of `ctest` passes.

### Task 3: The examples

- [x] Before and after at 1920 × 1080 for drjohnson, garden, playroom and truck: look at them, and time them with `--bench`.
- [x] An independent review of the branch; fix what's found.
