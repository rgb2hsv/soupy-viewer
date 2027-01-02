#pragma once
// Draws scenes with Vulkan: a GPU radix sort, then quads or Gaussians far to near, or everything else by the depth buffer.
#include "gpu.hpp"
#include "view.hpp"

#include <map>

namespace soupy
{
class Renderer
{
  public:
    explicit Renderer(Gpu &gpu);
    ~Renderer();

    // Copies of a scene's arrays, by where they are, for the card to take: what's slow about uploading it, which any thread may do.
    using Staged = std::map<const void *, BufferPtr>;
    Staged stage(const Scene &s) const;
    // The centers of its items from `from` to `to`, or with `items`, of those.
    BufferPtr stageCenters(const Scene &s, uint32_t from, uint32_t to, const std::vector<uint32_t> *items = nullptr) const;
    // The scene to draw, in place of the one before it; null for none.
    void upload(Scene *s, const Staged &staged = {});
    // The rest of a soup that's still coming, into the room it has: quads and their centers, an atlas page, harmonics
    // from a side's row on, its texels' opacities, and a page's colors past 0 to 1. `lattice` is null if the scene has none. All from Gpu::staged(), here and below.
    void addQuads(const GpuBuffer &poly, const GpuBuffer *lattice, const GpuBuffer &centers, uint32_t from, uint32_t to);
    void addPage(uint32_t layer, uint32_t width, uint32_t height, const GpuBuffer &pixels);
    void addHarmonics(uint32_t row, const GpuBuffer &data, size_t bytes);
    void addOpacities(const GpuBuffer &words, size_t bytes);
    void addOver(uint32_t layer, uint32_t width, uint32_t height, const GpuBuffer &texels);
    // The Gaussians' harmonics, in place of those they had.
    void setSplatHarmonics(const GpuBuffer &halves, size_t bytes);
    // Gaussians' textures, as Sink::splatTextures() has them: they're drawn as GStex draws them from then on, as BBSplat does if they're billboards, or as Texture-GS does if they aren't flat.
    void setSplatTextures(const GpuBuffer &texels, size_t bytes);
    // All n of the quads' or Gaussians' centers, by the leaves of the tree that `visible` in what's drawn is about.
    void setLeaves(const GpuBuffer &centers, uint32_t n);
    // Another of an OpenVDB file's grids, in place of the one it draws. Throws if the card can't take it.
    void setGrid(const Volume::Grid &grid);
    // Lines and balls, OverlayFloats numbers each.
    void setOverlay(const std::vector<float> &data);

    // Draws to `canvas`, and hands it to the GPU. `done` is called when it has been drawn, with how long the GPU took over it, in milliseconds.
    void draw(const View &v, std::function<void(double)> done = nullptr);
    // What it draws to: 8-bit RGBA, for shaders to read. Null before the first draw.
    ImagePtr canvas;
    // A grid's slices across x, y and z, as the panel shows them, for shaders to read too. Null for anything else.
    uint32_t sliceSize = 280; // pixels along their longer sides
    std::array<ImagePtr, 3> slices;

    size_t waiting() const { return drawing; } // how many draws aren't done
    bool busy() const { return drawing > 0; }
    // The last draw's order, far to near (for checking the sort).
    std::vector<uint32_t> order();

    std::optional<double> sortMs, drawMs;

  private:
    struct Pipelines;
    struct Uploaded;
    struct Sort;
    struct Targets;
    void sortKeys(Sort &s, bool whole);
    void uploadModel(Model &m, Uploaded &next, const Staged &staged);
    void drawModel(const View &v);
    void writeVolume(const View &v);
    void drawSlices(const VolumeView &v);
    ImagePtr solve(const View &v, const ImagePtr &picture, bool blends);
    void checkRoom(const Volume::Grid &grid) const;
    std::vector<double> slicesOf; // what the slices were drawn of: they're drawn again when that changes
    void prepare(uint32_t width, uint32_t height);

    Gpu &gpu;
    std::unique_ptr<Pipelines> pipes;
    std::unique_ptr<Uploaded> scene;
    std::unique_ptr<Targets> targets;
    BufferPtr viewBuffer, volumeBuffer, overlay;
    uint32_t overlayCount = 0;
    size_t drawing = 0;
    std::shared_ptr<bool> alive = std::make_shared<bool>(true);
};
} // namespace soupy
