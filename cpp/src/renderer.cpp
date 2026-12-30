#include "renderer.hpp"

#include "bvh.hpp"
#include "capture.hpp"
#include "shaders.hpp"

#include <bit>
#include <cstring>

namespace soupy
{
namespace
{
using enum Binding;
const std::vector<Binding> SoupBindings = {Uniform, Storage, Storage, Storage, Sampled, Sampled, Storage, None}, SplatBindings = {Uniform, Storage, Storage, Storage, None, None, None, None};
std::vector<Binding> withMean(std::vector<Binding> b)
{
    b[7] = Sampled;
    return b;
}
const VertexInput Position{12, {{VK_FORMAT_R32G32B32_SFLOAT, 0}}}, Color{4, {{VK_FORMAT_R8G8B8A8_UNORM, 0}}}, Normal{4, {{VK_FORMAT_R8G8B8A8_SNORM, 0}}}, Uv{8, {{VK_FORMAT_R32G32_SFLOAT, 0}}};
// What's drawn is blended in 16-bit floats, which every card can. The trainer composites in 32-bit ones, but Gaussians take about
// twice as long to draw with those, for pictures that differ by a step or two of 255.
constexpr VkFormat TargetFormat = VK_FORMAT_R16G16B16A16_SFLOAT;
constexpr VkBufferUsageFlags InStorage = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, InVertices = VK_BUFFER_USAGE_VERTEX_BUFFER_BIT;
} // namespace

struct Renderer::Pipelines {
    Pipeline soup, splats, soupOpaque, splatsOpaque;
    std::array<Pipeline, 3> soupLayers, splatLayers; // the normals that Matcap and Normals blend
    Pipeline shade, mesh, textured, meshlets, points, overlay, resolve, filled;
    Pipeline keys, count, scan, scatter, seed, grow, shrink, blur;
};

// A radix sort of the depths of up to `room` centers, and where the order ends up (values[0], after 8 passes).
struct Renderer::Sort {
    BufferPtr centers, keys[2], values[2], counts, leaves;
    uint32_t room = 0, has = 0; // how many centers there are
    uint32_t n = 0, across = 1, down = 0, blocks = 0;
    std::vector<uint32_t> chosen; // the leaves it was last given
    bool given = false;

    Sort(Gpu &gpu, uint32_t most) : room(most)
    {
        const VkDeviceSize all = (VkDeviceSize(room) + 255) / 256;
        centers = gpu.buffer(VkDeviceSize(room) * 16, InStorage);
        for (int k = 0; k < 2; k++) {
            keys[k] = gpu.buffer(VkDeviceSize(room) * 4, InStorage);
            values[k] = gpu.buffer(VkDeviceSize(room) * 4, InStorage | VK_BUFFER_USAGE_TRANSFER_SRC_BIT);
        }
        counts = gpu.buffer(all * 16 * 4, InStorage);
        leaves = gpu.buffer(all * 4, InStorage);
    }
    // Picks the leaves to sort, or all of them.
    void choose(Gpu &gpu, const Leaves *visible)
    {
        std::vector<uint32_t> every;
        if (!visible) {
            every.resize((size_t(has) + 255) / 256);
            for (size_t k = 0; k < every.size(); k++) every[k] = uint32_t(k);
        }
        const std::vector<uint32_t> &now = visible ? visible->leaves : every;
        n = visible ? visible->count : has;
        blocks = uint32_t(now.size());
        across = std::max(1u, std::min(blocks, 65535u));
        down = (blocks + across - 1) / across;
        if (given && chosen == now) return;
        given = true;
        chosen = now;
        gpu.write(*leaves, 0, chosen.data(), chosen.size() * 4);
    }
};

struct Renderer::Uploaded {
    Kind kind;
    std::unique_ptr<Sort> sort;
    BufferPtr poly, sh, opacity;       // a soup's, or Gaussians' in poly and sh
    ImagePtr atlas, over;
    std::vector<ImagePtr> textures;    // a mesh's, null for those that weren't found
    std::vector<Part> parts;
    std::vector<BufferPtr> vertices;   // position, color, normal, texture coordinates
    BufferPtr indices;
    uint32_t version = 0, corners = 0, count = 0;
};

struct Renderer::Targets {
    uint32_t width, height;
    ImagePtr color, depth;
    std::vector<ImagePtr> layers;
    std::array<ImagePtr, 2> blurred, filled; // to go back and forth between
};

Renderer::Renderer(Gpu &g) : gpu(g), pipes(std::make_unique<Pipelines>())
{
    Pipelines &p = *pipes;
    const auto quads = [&](const Shader &vertex, const Shader &fragment, const std::vector<Binding> &bindings, bool blended) {
        return gpu.graphics({vertex, fragment, bindings, TargetFormat, true, blended, true, {}, false});
    };
    p.soup = quads(kSoupVert, kSoupFrag, SoupBindings, true);
    p.splats = quads(kSplatsVert, kSplatsFrag, SplatBindings, true);
    // Both again, in any order, dithered, as opaque things are: for while the camera moves.
    p.soupOpaque = quads(kSoupVertOpaque, kSoupFragOpaque, SoupBindings, false);
    p.splatsOpaque = quads(kSplatsVertOpaque, kSplatsFragOpaque, SplatBindings, false);
    // The same, for the normals that Matcap and Normals blend, and their shading.
    p.soupLayers[0] = quads(kSoupVertMean, kSoupFragMean, SoupBindings, true);
    p.soupLayers[1] = quads(kSoupVertAway, kSoupFragAway, withMean(SoupBindings), true);
    p.soupLayers[2] = quads(kSoupVertParts, kSoupFragParts, SoupBindings, true);
    p.splatLayers[0] = quads(kSplatsVertMean, kSplatsFragMean, SplatBindings, true);
    p.splatLayers[1] = quads(kSplatsVertAway, kSplatsFragAway, withMean(SplatBindings), true);
    p.splatLayers[2] = quads(kSplatsVertParts, kSplatsFragParts, SplatBindings, true);
    p.shade = gpu.graphics({kScreenVert, kShadeFrag, {Uniform, Sampled, Sampled, Sampled}, TargetFormat, false, true, false, {}, false});
    p.mesh = gpu.graphics({kMeshVert, kMeshFrag, {Uniform}, TargetFormat, false, false, true, {Position, Color, Normal}, false});
    p.textured = gpu.graphics({kTexturedVert, kTexturedFrag, {Uniform, Textured}, TargetFormat, false, false, true, {Position, Color, Normal, Uv}, false});
    // Meshlets: a mesh's corners with texture coordinates, drawn through the chosen meshlets' indices.
    p.meshlets = gpu.graphics({kMeshletVert, kMeshletFrag, {Uniform}, TargetFormat, false, false, true, {Position, Color, Normal, Uv}, false});
    // Points: one square each (an instance), opaque and depth-tested as meshes are.
    p.points = gpu.graphics({kPointsVert, kPointsFrag, {Uniform}, TargetFormat, true, false, true, {Position, Color, Normal}, true});
    // The capture's cameras: a line or a ball each instance, opaque, drawn first, so what's in front of them covers them.
    p.overlay = gpu.graphics({kOverlayVert, kOverlayFrag, {Uniform}, TargetFormat, true, false, true,
        {{OverlayFloats * 4, {{VK_FORMAT_R32G32B32A32_SFLOAT, 0}, {VK_FORMAT_R32G32B32_SFLOAT, 16}, {VK_FORMAT_R32G32B32_SFLOAT, 28}}}}, true});
    p.resolve = gpu.graphics({kScreenVert, kResolveFrag, {Uniform, Sampled}, VK_FORMAT_R8G8B8A8_UNORM, false, false, false, {}, false});
    p.filled = gpu.graphics({kScreenVert, kResolveFragFill, {Uniform, Sampled, Sampled}, VK_FORMAT_R8G8B8A8_UNORM, false, false, false, {}, false});
    p.keys = gpu.compute(kKeysComp, {Uniform, Storage, Storage, Storage, Storage});
    p.count = gpu.compute(kRadixCount, {Storage, Storage}, 16);
    p.scan = gpu.compute(kRadixScan, {Storage}, 16);
    p.scatter = gpu.compute(kRadixScatter, {Storage, Storage, Storage, Storage, Storage}, 16);
    p.seed = gpu.compute(kFillSeed, {Sampled, StorageImage});
    p.grow = gpu.compute(kFillGrow, {Sampled, StorageImage});
    p.shrink = gpu.compute(kFillShrink, {Sampled, StorageImage});
    p.blur = gpu.compute(kBlurComp, {Sampled, StorageImage}, 12);
    viewBuffer = gpu.buffer(240, VK_BUFFER_USAGE_UNIFORM_BUFFER_BIT);
}

Renderer::~Renderer()
{
    *alive = false;
    scene.reset();
    targets.reset();
    canvas.reset();
    viewBuffer.reset();
    overlay.reset();
    try {
        gpu.flush();
    } catch (const std::exception &e) {
        std::fprintf(stderr, "%s\n", e.what());
    }
}

BufferPtr Renderer::stageCenters(const Scene &s, uint32_t from, uint32_t to, const std::vector<uint32_t> *items) const
{
    const BufferPtr b = gpu.buffer(VkDeviceSize(to - from) * 16, VK_BUFFER_USAGE_TRANSFER_SRC_BIT, Memory::Upload);
    parallelFor(to - from, [&, out = static_cast<float *>(b->mapped)](size_t first, size_t last) {
        for (size_t i = first; i < last; i++) {
            const uint32_t p = items ? (*items)[from + i] : from + uint32_t(i);
            const float four[4] = {s.centers[size_t(p) * 3], s.centers[size_t(p) * 3 + 1], s.centers[size_t(p) * 3 + 2], std::bit_cast<float>(p)};
            std::memcpy(out + i * 4, four, sizeof four);
        }
    }, 65536);
    return b;
}

Renderer::Staged Renderer::stage(const Scene &s) const
{
    Staged out;
    const auto add = [&](const auto &...arrays) { ((arrays.empty() ? void() : void(out[arrays.data()] = gpu.staged(arrays))), ...); };
    if (s.kind == Kind::Soup || s.kind == Kind::Splats) out[s.centers.data()] = stageCenters(s, 0, s.count);
    if (s.kind == Kind::Soup) {
        out[s.poly.data()] = gpu.staged(s.poly.data(), VkDeviceSize(s.count) * 96);
        add(s.sh, s.opacities, s.atlasHalf, s.over);
    } else if (s.kind == Kind::Splats) add(s.splat, s.shHalf);
    else if (s.kind == Kind::Points) add(s.centers, s.color, s.normal);
    else {
        add(s.position, s.color, s.normal, s.uv);
        for (const Texture &t : s.textures) add(t.pixels);
    }
    return out;
}

void Renderer::upload(Scene *s, const Staged &given)
{
    scene.reset();
    sortMs.reset();
    drawMs.reset();
    if (!s) return;
    const Staged own = given.empty() ? stage(*s) : Staged(), &staged = given.empty() ? own : given;
    const auto made = [&](const auto &data, VkBufferUsageFlags usage) {
        const BufferPtr b = gpu.buffer(data.size() * sizeof data[0], usage);
        if (!data.empty()) gpu.copy(*staged.at(data.data()), *b, 0, data.size() * sizeof data[0]);
        return b;
    };
    auto next = std::make_unique<Uploaded>();
    next->kind = s->kind;
    next->count = s->count;
    next->corners = uint32_t(s->corners);
    if (s->kind == Kind::Mesh || s->kind == Kind::Meshlets) {
        next->vertices = {made(s->position, InVertices), made(s->color, InVertices), made(s->normal, InVertices)};
        if (s->kind == Kind::Meshlets || !s->uv.empty()) next->vertices.push_back(made(s->uv, InVertices));
        if (s->kind == Kind::Meshlets) next->indices = gpu.buffer(s->corners * 4, VK_BUFFER_USAGE_INDEX_BUFFER_BIT);
        next->parts = s->parts;
        for (Texture &t : s->textures) {
            next->textures.emplace_back();
            if (!t.found) continue;
            // From the first level that the card takes.
            uint32_t from = 0;
            const auto size = [&](uint32_t level) { return std::array{std::max(1u, t.width >> level), std::max(1u, t.height >> level)}; };
            while (std::max(size(from)[0], size(from)[1]) > gpu.properties.limits.maxImageDimension2D) from++;
            const ImagePtr image = gpu.image(size(from)[0], size(from)[1], VK_FORMAT_R8G8B8A8_UNORM, VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT, 0, t.levels() - from);
            for (uint32_t k = from; k < t.levels(); k++) gpu.copy(*staged.at(t.pixels.data()), t.levelAt(k), *image, 0, size(k)[0], size(k)[1], k - from);
            next->textures.back() = image;
        }
        for (Texture &t : s->textures) t.pixels = {};
    } else if (s->kind == Kind::Points) next->vertices = {made(s->centers, InVertices), made(s->color, InVertices), made(s->normal, InVertices)};
    else {
        // A soup that's still coming has room for all of itself.
        next->sort = std::make_unique<Sort>(gpu, s->capacity);
        if (s->count) gpu.copy(*staged.at(s->centers.data()), *next->sort->centers, 0, VkDeviceSize(s->count) * 16);
        next->sort->has = s->count;
        if (s->kind == Kind::Soup) {
            next->poly = gpu.buffer(VkDeviceSize(s->capacity) * 96, InStorage);
            if (s->count) gpu.copy(*staged.at(s->poly.data()), *next->poly, 0, VkDeviceSize(s->count) * 96);
            // What isn't in yet is 0: no harmonics, no colors, and quads that are solid.
            next->sh = gpu.buffer(VkDeviceSize(std::max(1u, s->withHarmonics)) * 240, InStorage);
            gpu.zero(*next->sh);
            if (!s->sh.empty()) gpu.copy(*staged.at(s->sh.data()), *next->sh, 0, s->sh.size() * 4);
            next->opacity = gpu.buffer(std::max(s->opacityRoom, s->opacities.size()) * 4, InStorage);
            gpu.zero(*next->opacity);
            if (!s->opacities.empty()) gpu.copy(*staged.at(s->opacities.data()), *next->opacity, 0, s->opacities.size() * 4);
            // A .zsoup's pages, which come one by one, or a soup PLY's colors in half floats.
            const uint32_t w = s->atlasWidth, h = s->atlasHeight, layers = uint32_t(std::max<size_t>(1, s->layers.size()));
            constexpr VkImageUsageFlags Usage = VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT;
            next->atlas = gpu.image(w, h, s->atlasHalf.empty() ? VK_FORMAT_R8G8B8A8_UNORM : VK_FORMAT_R16G16B16A16_SFLOAT, Usage, layers);
            next->over = gpu.image(w, h, VK_FORMAT_R16G16B16A16_SINT, Usage, layers);
            gpu.zero(*next->atlas);
            gpu.zero(*next->over);
            const VkDeviceSize page = VkDeviceSize(w) * h * 8;
            for (uint32_t l = 0; l < layers; l++) {
                if (!s->atlasHalf.empty()) gpu.copy(*staged.at(s->atlasHalf.data()), l * page, *next->atlas, l, w, h);
                if (!s->over.empty()) gpu.copy(*staged.at(s->over.data()), l * page, *next->over, l, w, h);
            }
            s->atlasHalf = {};
            s->over = {};
            s->opacities = {};
        } else {
            next->poly = made(s->splat, InStorage);
            next->sh = made(s->shHalf, InStorage);
        }
    }
    scene = std::move(next);
}

void Renderer::addQuads(const GpuBuffer &poly, const GpuBuffer &centers, uint32_t from, uint32_t to)
{
    gpu.copy(poly, *scene->poly, VkDeviceSize(from) * 96, VkDeviceSize(to - from) * 96);
    gpu.copy(centers, *scene->sort->centers, VkDeviceSize(from) * 16, VkDeviceSize(to - from) * 16);
    scene->sort->has = to;
}
void Renderer::addPage(uint32_t layer, uint32_t width, uint32_t height, const GpuBuffer &pixels) { gpu.copy(pixels, 0, *scene->atlas, layer, width, height); }
void Renderer::addHarmonics(uint32_t row, const GpuBuffer &data, size_t bytes) { gpu.copy(data, *scene->sh, VkDeviceSize(row) * 240, bytes); }
void Renderer::addOpacities(const GpuBuffer &words, size_t bytes) { gpu.copy(words, *scene->opacity, 0, bytes); }
void Renderer::addOver(uint32_t layer, uint32_t width, uint32_t height, const GpuBuffer &texels) { gpu.copy(texels, 0, *scene->over, layer, width, height); }
void Renderer::setSplatHarmonics(const GpuBuffer &halves, size_t bytes)
{
    const BufferPtr b = gpu.buffer(bytes, InStorage);
    gpu.copy(halves, *b, 0, bytes);
    scene->sh = b;
}
void Renderer::setLeaves(const GpuBuffer &centers, uint32_t n) { gpu.copy(centers, *scene->sort->centers, 0, VkDeviceSize(n) * 16); }
void Renderer::setOverlay(const std::vector<float> &data)
{
    overlay.reset();
    overlayCount = uint32_t(data.size() / OverlayFloats);
    if (!overlayCount) return;
    overlay = gpu.buffer(data.size() * 4, InVertices);
    gpu.write(*overlay, 0, data.data(), data.size() * 4);
}

std::vector<uint32_t> Renderer::order()
{
    if (!scene || !scene->sort || !scene->sort->n) return {};
    const std::vector<uint8_t> bytes = gpu.read(*scene->sort->values[0], VkDeviceSize(scene->sort->n) * 4);
    std::vector<uint32_t> out(scene->sort->n);
    std::memcpy(out.data(), bytes.data(), bytes.size());
    return out;
}

// The keys of what's chosen, and if `whole`, their order. Unsorted, the keys' own will do.
void Renderer::sortKeys(Sort &s, bool whole)
{
    const VkCommandBuffer c = gpu.cmd();
    gpu.bind(pipes->keys, {viewBuffer, s.centers, s.keys[0], s.values[0], s.leaves});
    vkCmdDispatch(c, s.across, s.down, 1);
    gpu.computeBarrier();
    if (!whole) return;
    for (uint32_t pass = 0; pass < 8; pass++) {
        const uint32_t params[4] = {s.n, pass * 4, s.blocks, s.across}, from = pass % 2, to = 1 - from;
        const auto step = [&](const Pipeline &p, std::initializer_list<Resource> resources, uint32_t across, uint32_t down) {
            gpu.bind(p, resources);
            gpu.push(p, params, sizeof params);
            vkCmdDispatch(c, across, down, 1);
            gpu.computeBarrier();
        };
        step(pipes->count, {s.counts, s.keys[from]}, s.across, s.down);
        step(pipes->scan, {s.counts}, 1, 1);
        step(pipes->scatter, {s.counts, s.keys[from], s.values[from], s.keys[to], s.values[to]}, s.across, s.down);
    }
}

void Renderer::prepare(uint32_t width, uint32_t height)
{
    constexpr VkImageUsageFlags Drawn = VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_SAMPLED_BIT;
    if (targets && targets->width == width && targets->height == height) return;
    targets.reset();
    auto t = std::make_unique<Targets>();
    t->width = width;
    t->height = height;
    t->color = gpu.image(width, height, TargetFormat, Drawn);
    t->depth = gpu.image(width, height, VK_FORMAT_D32_SFLOAT, VK_IMAGE_USAGE_DEPTH_STENCIL_ATTACHMENT_BIT);
    canvas = gpu.image(width, height, VK_FORMAT_R8G8B8A8_UNORM, Drawn | VK_IMAGE_USAGE_TRANSFER_SRC_BIT);
    targets = std::move(t);
}

void Renderer::draw(const View &v, std::function<void(double)> done)
{
    prepare(v.W, v.H);
    Targets &t = *targets;
    Sort *sorts = scene ? scene->sort.get() : nullptr;
    if (sorts) sorts->choose(gpu, v.visible);
    std::array<float, 60> f{};
    const auto put = [&](size_t at, std::initializer_list<double> values) {
        for (const double x : values) f[at++] = float(x);
    };
    for (size_t r = 0; r < 3; r++) put(r * 4, {v.R[r * 3], v.R[r * 3 + 1], v.R[r * 3 + 2]});
    put(12, {v.T[0], v.T[1], v.T[2]});
    put(16, {v.eye[0], v.eye[1], v.eye[2]});
    put(20, {v.lens[0], v.lens[1], v.lens[2], v.lens[3], double(v.W), double(v.H), v.sigma, v.exponent, v.blur, v.opacity, v.beyond, double(v.bases), v.j[0], v.j[1], v.j[2], double(v.mode),
        double(v.overflow), double(v.cells), double(v.outline), double(v.hasColors || v.partial), v.depthRange[0], v.depthRange[1], v.nearest, v.overStep});
    const uint32_t counts[4] = {sorts ? sorts->n : 0, sorts ? sorts->across : 0, v.shTexels, v.blend};
    std::memcpy(&f[44], counts, sizeof counts);
    put(48, {v.lineWidth, v.pointRadius, double(v.pointShape), v.linePixels, v.meshletWidth, v.uvCells});
    put(56, {v.background[0], v.background[1], v.background[2], double(v.normalize)});
    gpu.write(*viewBuffer, 0, f.data(), sizeof f);
    if (v.cut && scene && scene->version != v.cut->version) {
        gpu.write(*scene->indices, 0, v.cut->indices.data(), v.cut->corners * 4);
        scene->version = v.cut->version;
    }

    Sort *listed = sorts && sorts->n ? sorts : nullptr, *sort = v.opaque ? nullptr : listed;
    gpu.timestamp(0);
    if (listed) sortKeys(*listed, sort != nullptr);
    gpu.barrier();
    gpu.timestamp(1);

    const bool shaded = sort && (v.mode == 1 || v.mode == 2); // from the normals, blended by slerp (common.glsl)
    const bool soup = scene && scene->kind == Kind::Soup;
    const auto quads = [&](const Pipeline &p, const ImagePtr &mean = nullptr) {
        gpu.bind(p, {viewBuffer, scene->poly, scene->sh, scene->sort->values[0], scene->atlas, scene->over, scene->opacity, mean});
        vkCmdDraw(gpu.cmd(), 4, listed->n, 0, 0);
    };
    const auto vertices = [&] {
        for (uint32_t k = 0; k < scene->vertices.size(); k++) {
            const VkDeviceSize start = 0;
            vkCmdBindVertexBuffers(gpu.cmd(), k, 1, &scene->vertices[k]->buffer, &start);
        }
    };
    gpu.become(*t.color, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, true);
    gpu.become(*t.depth, VK_IMAGE_LAYOUT_DEPTH_ATTACHMENT_OPTIMAL, true);
    gpu.beginRendering({t.color->view, v.W, v.H, true, t.depth.get(), true, {}}); // the background comes at the end
    if (overlay) {
        gpu.bind(pipes->overlay, {viewBuffer});
        const VkDeviceSize start = 0;
        vkCmdBindVertexBuffers(gpu.cmd(), 0, 1, &overlay->buffer, &start);
        vkCmdDraw(gpu.cmd(), 4, overlayCount, 0, 0);
    }
    if (scene) switch (scene->kind) {
        case Kind::Mesh:
            vertices();
            for (const Part &p : scene->parts) {
                const ImagePtr texture = p.texture < 0 ? nullptr : scene->textures[size_t(p.texture)];
                if (texture) gpu.bind(pipes->textured, {viewBuffer, texture});
                else gpu.bind(pipes->mesh, {viewBuffer});
                vkCmdDraw(gpu.cmd(), p.count, 1, p.first, 0);
            }
            break;
        case Kind::Meshlets:
            gpu.bind(pipes->meshlets, {viewBuffer});
            vertices();
            vkCmdBindIndexBuffer(gpu.cmd(), scene->indices->buffer, 0, VK_INDEX_TYPE_UINT32);
            vkCmdDrawIndexed(gpu.cmd(), v.cut ? uint32_t(v.cut->corners) : 0, 1, 0, 0, 0);
            break;
        case Kind::Points:
            gpu.bind(pipes->points, {viewBuffer});
            vertices();
            vkCmdDraw(gpu.cmd(), 4, scene->count, 0, 0);
            break;
        default:
            if (listed && !shaded) quads(v.opaque ? (soup ? pipes->soupOpaque : pipes->splatsOpaque) : (soup ? pipes->soup : pipes->splats));
        }
    gpu.endRendering();
    if (shaded) {
        const size_t count = v.outline || v.cells ? 3 : 2;
        while (t.layers.size() < count) t.layers.push_back(gpu.image(v.W, v.H, TargetFormat, VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_SAMPLED_BIT));
        for (size_t k = 0; k < count; k++) {
            gpu.become(*t.layers[k], VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, true);
            gpu.become(*t.depth, VK_IMAGE_LAYOUT_DEPTH_ATTACHMENT_OPTIMAL); // the overlay's
            gpu.beginRendering({t.layers[k]->view, v.W, v.H, true, t.depth.get(), false, {}});
            quads((soup ? pipes->soupLayers : pipes->splatLayers)[k], k == 1 ? t.layers[0] : nullptr);
            gpu.endRendering();
            gpu.become(*t.layers[k], VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL);
        }
        gpu.become(*t.color, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL);
        gpu.beginRendering({t.color->view, v.W, v.H, false, nullptr, false, {}});
        gpu.bind(pipes->shade, {viewBuffer, t.layers[0], t.layers[1], t.layers[count - 1]});
        vkCmdDraw(gpu.cmd(), 3, 1, 0, 0);
        gpu.endRendering();
    }
    gpu.become(*t.color, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL);

    const auto pair = [&](std::array<ImagePtr, 2> &images) {
        for (ImagePtr &i : images) {
            if (!i) i = gpu.image(v.W, v.H, VK_FORMAT_R16G16B16A16_SFLOAT, VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_STORAGE_BIT);
            gpu.become(*i, VK_IMAGE_LAYOUT_GENERAL, true);
        }
    };
    const auto step = [&](const Pipeline &p, const ImagePtr &from, const ImagePtr &to, const void *params = nullptr, uint32_t bytes = 0) {
        gpu.bind(p, {from, to});
        if (params) gpu.push(p, params, bytes);
        vkCmdDispatch(gpu.cmd(), (v.W + 7) / 8, (v.H + 7) / 8, 1);
        gpu.computeBarrier();
    };
    ImagePtr picture = t.color;
    if (v.pictureBlur > 0) { // across and then down
        pair(t.blurred);
        struct {
            int32_t x, y;
            float sigma;
        } params{1, 0, float(v.pictureBlur)};
        step(pipes->blur, t.color, t.blurred[0], &params, sizeof params);
        params.x = 0;
        params.y = 1;
        step(pipes->blur, t.blurred[0], t.blurred[1], &params, sizeof params);
        picture = t.blurred[1];
    }
    if (v.fill > 0) {
        // Growing and shrinking take as many steps each, so the fill ends in the texture it began in.
        pair(t.filled);
        step(pipes->seed, picture, t.filled[0]);
        for (int k = 0; k < 2 * v.fill; k++) step(k < v.fill ? pipes->grow : pipes->shrink, t.filled[size_t(k % 2)], t.filled[size_t(1 - k % 2)]);
    }
    gpu.barrier();
    gpu.become(*canvas, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, true);
    gpu.beginRendering({canvas->view, v.W, v.H, true, nullptr, false, {0, 0, 0, 1}});
    gpu.bind(v.fill > 0 ? pipes->filled : pipes->resolve, {viewBuffer, picture, t.filled[0]});
    vkCmdDraw(gpu.cmd(), 3, 1, 0, 0);
    gpu.endRendering();
    gpu.become(*canvas, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL);
    gpu.timestamp(2);
    drawing++;
    gpu.whenDone([this, alive = alive, done = std::move(done), sorted = sort != nullptr, any = scene != nullptr](const Gpu::Times &at) {
        if (!*alive) return;
        drawing--;
        const auto known = [](double ms) { return std::isfinite(ms) ? std::optional(ms) : std::nullopt; };
        sortMs = sorted ? known(at[1] - at[0]) : std::nullopt;
        drawMs = any ? known(at[2] - at[1]) : std::nullopt;
        if (done) done(at[2] - at[0]);
    });
    gpu.submit();
}
} // namespace soupy
