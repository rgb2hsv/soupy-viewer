#include "renderer.hpp"

#include "bvh.hpp"
#include "capture.hpp"
#include "model.hpp"
#include "shaders.hpp"

#include <bit>
#include <cstring>

namespace soupy
{
namespace
{
using enum Binding;
const std::vector<Binding> SoupBindings = {Uniform, Storage, Storage, Storage, Sampled, Sampled, Storage, None}, SplatBindings = {Uniform, Storage, Storage, Storage, None, None, None, None}, TexturedBindings = {Uniform, Storage, Storage, Storage, None, None, Storage, None};
std::vector<Binding> withMean(std::vector<Binding> b)
{
    b[7] = Sampled;
    return b;
}
const VertexInput Position{12, {{VK_FORMAT_R32G32B32_SFLOAT, 0}}}, Color{4, {{VK_FORMAT_R8G8B8A8_UNORM, 0}}}, Normal{4, {{VK_FORMAT_R8G8B8A8_SNORM, 0}}}, Uv{8, {{VK_FORMAT_R32G32_SFLOAT, 0}}}, Radius{4, {{VK_FORMAT_R32_SFLOAT, 0}}}, OneRadius{0, {{VK_FORMAT_R32_SFLOAT, 0}}}; // one for all the points
// What's drawn is blended in 16-bit floats, which every card can. The trainer composites in 32-bit ones, but Gaussians take about
// twice as long to draw with those, for pictures that differ by a step or two of 255.
const VertexInput Corner{CornerBytes, {{VK_FORMAT_R32G32B32_SFLOAT, 0}, {VK_FORMAT_R16G16B16A16_SNORM, 12}, {VK_FORMAT_R16G16B16A16_SNORM, 20}, {VK_FORMAT_R32G32B32A32_SFLOAT, 28}, {VK_FORMAT_R16G16B16A16_UNORM, 44}}},
    Deform{DeformBytes, {{VK_FORMAT_R16G16B16A16_UINT, 0}, {VK_FORMAT_R16G16B16A16_UNORM, 8}, {VK_FORMAT_R32_UINT, 16}}};
// What volume.glsl has of a grid.
struct VolumeData {
    float toVoxels[3][4], low[4], high[4], at[4], range[4], weights[4];
    uint32_t is[4], more[4], levels[Volume::MostLevels][4];
    float depthColors[DepthColors.size()][4];
};
constexpr VkFormat TargetFormat = VK_FORMAT_R16G16B16A16_SFLOAT;
constexpr VkBufferUsageFlags InStorage = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, InVertices = VK_BUFFER_USAGE_VERTEX_BUFFER_BIT;
} // namespace

struct Renderer::Pipelines {
    // Each blended, again as opaque things are, and the normals that Matcap and Normals blend.
    struct Quads {
        Pipeline blended, opaque;
        std::array<Pipeline, 3> layers;
    };
    Quads soup, splats, flat, texturedFlat, wrapped, billboards; // flat: splats that are, 2D Gaussian Splatting's; and with textures, GStex's; wrapped: Texture-GS's, with one texture around them all; billboards: BBSplat's
    Pipeline shade, mesh, textured, meshlets, points, sizedPoints, overlay, resolve, around;
    std::map<uint32_t, Pipeline> models; // made as they're needed: one that deforms or not, of triangles, lines or points, solid or see-through
    Pipeline volume, slice;
    Pipeline keys, count, scan, scatter, seed, grow, shrink, blur;
    Pipeline soupSeams, edges, setup, weights, first, relax, rest, back, dot, total, along, across, apply; // Blend seams
    Pipeline gaps, means, farthest, between, fill; // and Fill gaps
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
    bool flat = false; // Gaussians that are
    bool billboards = false;
    std::unique_ptr<Sort> sort;
    uint32_t latticeAt = 0;           // how many quads a soup has room for, if after them come the sizes of their cells
    BufferPtr poly, sh, opacity;       // a soup's, or Gaussians' in poly and sh, and their textures in opacity
    ImagePtr atlas, over;
    std::vector<ImagePtr> textures;    // a mesh's or model's, null for those that weren't found
    std::vector<Part> parts;
    std::vector<BufferPtr> vertices;   // position, color, normal, texture coordinates or radius
    bool sized = false;                // each point has a radius of its own
    BufferPtr indices;
    uint32_t version = 0, corners = 0, count = 0;
    // A model's: its corners are in vertices.
    const Model *model = nullptr;
    BufferPtr pose, materials, morphs;
    std::vector<VkSampler> samplers;
    ImagePtr blank, environment;
    BufferPtr volume; // a grid's words
};

struct Renderer::Targets {
    uint32_t width, height;
    ImagePtr color, depth;
    std::vector<ImagePtr> layers;
    std::array<ImagePtr, 2> blurred, solved; // to go back and forth between
    // Blend seams' and Fill gaps': the picture's size, half of it, and so on. The correction, from one to the other and back, the right side and the weights.
    struct Level {
        uint32_t width, height;
        std::array<ImagePtr, 2> d;
        ImagePtr side, weights;
    };
    BufferPtr parts, steps;         // sums over the picture
    std::vector<Level> levels;
    bool noRoom = false; // for those
    static ImagePtr image(Gpu &gpu, uint32_t w, uint32_t h) { return gpu.image(w, h, TargetFormat, VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_STORAGE_BIT | VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT); }
    void add(Gpu &gpu, std::array<ImagePtr, 2> &images)
    {
        for (ImagePtr &i : images) if (!i) i = image(gpu, width, height);
    }
    // The largest one's d are what the blur has after it, and solved is all of the correction so far, and where it goes next; then that and which gaps to fill.
    void addLevels(Gpu &gpu)
    {
        constexpr size_t Most = 8;
        add(gpu, blurred);
        add(gpu, solved);
        for (uint32_t w = width, h = height; levels.size() < Most; w = (w + 1) / 2, h = (h + 1) / 2) {
            const auto one = [&] { return image(gpu, w, h); };
            levels.push_back({w, h, levels.empty() ? blurred : std::array{one(), one()}, one(), one()});
            if (std::min(w, h) < 4) break;
        }
        parts = gpu.buffer(size_t((width + 15) / 16) * ((height + 15) / 16) * 16, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT);
        steps = gpu.buffer(48, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT);
    }
};

Renderer::Renderer(Gpu &g) : gpu(g), pipes(std::make_unique<Pipelines>())
{
    Pipelines &p = *pipes;
    const auto quads = [&](const Shader &vertex, const Shader &fragment, const std::vector<Binding> &bindings, bool blended) {
        return gpu.graphics({vertex, fragment, bindings, TargetFormat, true, blended, true, {}, false});
    };
    // Each kind blended, then again in any order, dithered, as opaque things are, for while the camera moves; and the normals that Matcap and Normals blend.
#define QUADS(name, bindings) {quads(name##Vert, name##Frag, bindings, true), quads(name##VertOpaque, name##FragOpaque, bindings, false), \
    {quads(name##VertMean, name##FragMean, bindings, true), quads(name##VertAway, name##FragAway, withMean(bindings), true), quads(name##VertParts, name##FragParts, bindings, true)}}
    p.soup = QUADS(kSoup, SoupBindings);
    p.splats = QUADS(kSplats, SplatBindings);
    p.flat = QUADS(kFlat, SplatBindings);
    p.texturedFlat = QUADS(kTexturedFlat, TexturedBindings);
    p.wrapped = QUADS(kWrapped, TexturedBindings);
    p.billboards = QUADS(kBillboard, TexturedBindings);
#undef QUADS
    p.shade = gpu.graphics({kScreenVert, kShadeFrag, {Uniform, Sampled, Sampled, Sampled}, TargetFormat, false, true, false, {}, false});
    p.mesh = gpu.graphics({kMeshVert, kMeshFrag, {Uniform}, TargetFormat, false, false, true, {Position, Color, Normal}, false});
    p.textured = gpu.graphics({kTexturedVert, kTexturedFrag, {Uniform, Textured}, TargetFormat, false, false, true, {Position, Color, Normal, Uv}, false});
    // Meshlets: a mesh's corners with texture coordinates, drawn through the chosen meshlets' indices.
    p.meshlets = gpu.graphics({kMeshletVert, kMeshletFrag, {Uniform}, TargetFormat, false, false, true, {Position, Color, Normal, Uv}, false});
    // Points: one square each (an instance), opaque and depth-tested as meshes are.
    p.points = gpu.graphics({kPointsVert, kPointsFrag, {Uniform}, TargetFormat, true, false, true, {Position, Color, Normal, OneRadius}, true});
    p.sizedPoints = gpu.graphics({kPointsVert, kPointsFrag, {Uniform}, TargetFormat, true, false, true, {Position, Color, Normal, Radius}, true});
    // The capture's cameras: a line or a ball each instance, opaque, drawn first, so what's in front of them covers them.
    p.overlay = gpu.graphics({kOverlayVert, kOverlayFrag, {Uniform}, TargetFormat, true, false, true,
        {{OverlayFloats * 4, {{VK_FORMAT_R32G32B32A32_SFLOAT, 0}, {VK_FORMAT_R32G32B32_SFLOAT, 16}, {VK_FORMAT_R32G32B32_SFLOAT, 28}}}}, true});
    p.resolve = gpu.graphics({kScreenVert, kResolveFrag, {Uniform, Sampled}, VK_FORMAT_R8G8B8A8_UNORM, false, false, false, {}, false});
    p.around = gpu.graphics({kScreenVert, kResolveFragEnvironment, {Uniform, Storage, Sampled, None, None, None, None, None, None, Textured}, VK_FORMAT_R8G8B8A8_UNORM, false, false, false, {}, false});
    // An OpenVDB file's grid: blended, as fog and the slices' glass are, over the capture's cameras behind it.
    p.volume = gpu.graphics({kScreenVert, kVolumeFrag, {Uniform, Uniform, Storage}, TargetFormat, false, true, true, {}, false});
    p.slice = gpu.graphics({kScreenVert, kSliceFrag, {None, Uniform, Storage}, VK_FORMAT_R8G8B8A8_UNORM, false, false, false, {}, false, 32});
    p.keys = gpu.compute(kKeysComp, {Uniform, Storage, Storage, Storage, Storage});
    p.count = gpu.compute(kRadixCount, {Storage, Storage}, 16);
    p.scan = gpu.compute(kRadixScan, {Storage}, 16);
    p.scatter = gpu.compute(kRadixScatter, {Storage, Storage, Storage, Storage, Storage}, 16);
    p.seed = gpu.compute(kFillSeed, {Sampled, StorageImage}, 20);
    p.grow = gpu.compute(kFillGrow, {Sampled, StorageImage}, 20);
    p.shrink = gpu.compute(kFillShrink, {Sampled, StorageImage}, 20);
    p.blur = gpu.compute(kBlurComp, {Sampled, StorageImage}, 12);
    Drawing seams{kSoupVert, kSoupFragSeams, SoupBindings, TargetFormat, true, true, true, {}, false};
    seams.targets = 4;
    p.soupSeams = gpu.graphics(seams);
    p.edges = gpu.compute(kSeamsEdges, {Sampled, Sampled, Sampled, StorageImage, StorageImage, Sampled}, 20);
    p.setup = gpu.compute(kSeamsSetup, {Sampled, Sampled, None, StorageImage, StorageImage}, 20);
    p.weights = gpu.compute(kSeamsWeights, {Sampled, None, None, StorageImage}, 20);
    p.first = gpu.compute(kSeamsFirst, {Sampled, Sampled, None, StorageImage}, 20);
    p.relax = gpu.compute(kSeamsRelax, {Sampled, Sampled, Sampled, StorageImage}, 20);
    p.rest = gpu.compute(kSeamsRest, {Sampled, Sampled, Sampled, StorageImage}, 20);
    p.back = gpu.compute(kSeamsBack, {Sampled, Sampled, Sampled, StorageImage, None, Sampled}, 20);
    p.dot = gpu.compute(kSeamsDot, {Sampled, Sampled, None, None, None, None, Storage}, 20);
    p.total = gpu.compute(kSeamsTotal, {None, None, None, None, None, None, Storage, Storage}, 20);
    p.along = gpu.compute(kSeamsAlong, {Sampled, Sampled, None, StorageImage, StorageImage, None, None, Storage}, 20);
    p.across = gpu.compute(kSeamsAcross, {Sampled, Sampled, None, StorageImage, None, None, Storage}, 20);
    p.apply = gpu.compute(kSeamsApply, {Sampled, Sampled, None, StorageImage}, 20);
    p.gaps = gpu.compute(kSeamsGaps, {Sampled, Sampled, None, StorageImage, StorageImage}, 20);
    p.means = gpu.compute(kSeamsMeans, {Sampled, Sampled, None, StorageImage}, 20);
    p.farthest = gpu.compute(kSeamsFarthest, {Sampled, None, None, StorageImage}, 20);
    p.between = gpu.compute(kSeamsBetween, {Sampled, Sampled, None, StorageImage}, 20);
    p.fill = gpu.compute(kSeamsFill, {Sampled, Sampled, Sampled, StorageImage, None, Sampled}, 20);
    viewBuffer = gpu.buffer(256, VK_BUFFER_USAGE_UNIFORM_BUFFER_BIT);
    volumeBuffer = gpu.buffer(sizeof(VolumeData), VK_BUFFER_USAGE_UNIFORM_BUFFER_BIT);
}

Renderer::~Renderer()
{
    *alive = false;
    scene.reset();
    targets.reset();
    canvas.reset();
    slices = {};
    viewBuffer.reset();
    volumeBuffer.reset();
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
        if (!s.lattice.empty()) out[s.lattice.data()] = gpu.staged(s.lattice.data(), VkDeviceSize(s.count) * 32);
        add(s.sh, s.opacities, s.atlasHalf, s.over);
    } else if (s.kind == Kind::Splats) add(s.splat, s.shHalf);
    else if (s.kind == Kind::Points) add(s.centers, s.color, s.normal, s.radii);
    else if (s.kind == Kind::Volume) {
        checkRoom(s.volume->grid());
        add(s.volume->grid().words);
    }
    else if (s.kind == Kind::Model) {
        const Model &m = *s.model;
        add(m.corners, m.deform, m.morphs);
        for (const Model::Texture &t : m.textures) if (t.image && !out.count(t.image->levels[0].data())) {
            // All its levels in one, as a card may allow only some thousands of them.
            Bytes all;
            if (t.image->levels.size() > 1) for (const Bytes &level : t.image->levels) all.insert(all.end(), level.begin(), level.end());
            out[t.image->levels[0].data()] = gpu.staged(all.empty() ? t.image->levels[0] : all);
        }
        if (m.environment) for (const auto &level : m.environment->levels) add(level);
    }
    else {
        add(s.position, s.color, s.normal, s.uv);
        for (const Texture &t : s.textures) add(t.pixels);
    }
    return out;
}

void Renderer::upload(Scene *s, const Staged &given)
{
    scene.reset();
    slices = {};
    slicesOf.clear();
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
    next->flat = s->flat;
    next->billboards = s->billboards;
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
    } else if (s->kind == Kind::Model) uploadModel(*s->model, *next, staged);
    else if (s->kind == Kind::Points) next->vertices = {made(s->centers, InVertices), made(s->color, InVertices), made(s->normal, InVertices), made(s->radii, InVertices)}, next->sized = s->radius > 0;
    else if (s->kind == Kind::Volume) next->volume = made(s->volume->grid().words, InStorage);
    else {
        // A soup that's still coming has room for all of itself.
        next->sort = std::make_unique<Sort>(gpu, s->capacity);
        if (s->count) gpu.copy(*staged.at(s->centers.data()), *next->sort->centers, 0, VkDeviceSize(s->count) * 16);
        next->sort->has = s->count;
        if (s->kind == Kind::Soup) {
            // After all the quads, the sizes of their cells, if they have any.
            next->latticeAt = s->lattice.empty() ? 0 : s->capacity;
            next->poly = gpu.buffer(VkDeviceSize(s->capacity) * (next->latticeAt ? 128 : 96), InStorage);
            if (s->count) gpu.copy(*staged.at(s->poly.data()), *next->poly, 0, VkDeviceSize(s->count) * 96);
            if (s->count && next->latticeAt) gpu.copy(*staged.at(s->lattice.data()), *next->poly, VkDeviceSize(s->capacity) * 96, VkDeviceSize(s->count) * 32);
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

// A model's arrays and images, which it's then without.
void Renderer::uploadModel(Model &m, Uploaded &next, const Staged &staged)
{
    constexpr VkImageUsageFlags Usage = VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT;
    const auto made = [&](const auto &data, VkBufferUsageFlags usage) {
        const VkDeviceSize bytes = data.size() * sizeof data[0];
        const BufferPtr b = gpu.buffer(std::max<VkDeviceSize>(16, bytes), usage);
        if (bytes) gpu.copy(*staged.at(data.data()), *b, 0, bytes);
        return b;
    };
    next.model = &m;
    next.vertices = {made(m.corners, InVertices)};
    if (!m.deform.empty()) next.vertices.push_back(made(m.deform, InVertices));
    next.morphs = made(m.morphs, InStorage);
    next.pose = gpu.buffer(m.pose.size() * 4, InStorage);
    std::vector<float> materials;
    for (const Model::Material &one : m.materials) materials.insert(materials.end(), one.data.begin(), one.data.end());
    next.materials = gpu.buffer(materials.size() * 4, InStorage);
    gpu.write(*next.materials, 0, materials.data(), materials.size() * 4);
    next.blank = gpu.image(1, 1, VK_FORMAT_R8G8B8A8_UNORM, Usage);
    const std::array<uint8_t, 4> white = {255, 255, 255, 255};
    gpu.copy(*gpu.staged(white.data(), 4), 0, *next.blank, 0, 1, 1);
    gpu.become(*next.blank, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL);
    std::map<std::pair<const TextureImage *, bool>, ImagePtr> images; // an image may be in several textures
    for (Model::Texture &t : m.textures) {
        const auto wraps = [](int w) { return w == 33071 ? VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE : w == 33648 ? VK_SAMPLER_ADDRESS_MODE_MIRRORED_REPEAT : VK_SAMPLER_ADDRESS_MODE_REPEAT; };
        const int smaller = t.minFilter;
        next.samplers.push_back(gpu.sampler({t.magFilter != 9728, smaller == 9729 || smaller == 9985 || smaller == 9987, smaller == 9986 || smaller == 9987, smaller >= 9984, wraps(t.wrapS), wraps(t.wrapT), true}));
        if (!t.image) {
            next.textures.push_back(nullptr);
            continue;
        }
        const TextureImage &p = *t.image;
        ImagePtr &i = images[{&p, t.srgb}];
        if (!i) {
            const uint32_t levels = p.blocks ? uint32_t(p.levels.size()) : uint32_t(std::bit_width(std::max(p.width, p.height)));
            i = gpu.image(p.width, p.height, p.blocks ? t.srgb ? VK_FORMAT_BC7_SRGB_BLOCK : VK_FORMAT_BC7_UNORM_BLOCK : t.srgb ? VK_FORMAT_R8G8B8A8_SRGB : VK_FORMAT_R8G8B8A8_UNORM,
                p.blocks ? Usage : Usage | VK_IMAGE_USAGE_TRANSFER_SRC_BIT, 0, levels);
            VkDeviceSize from = 0;
            for (uint32_t k = 0; k < (p.blocks ? levels : 1); from += p.levels[k++].size()) gpu.copy(*staged.at(p.levels[0].data()), from, *i, 0, std::max(1u, p.width >> k), std::max(1u, p.height >> k), k);
            if (!p.blocks) gpu.mipmaps(*i);
            gpu.become(*i, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL);
        }
        next.textures.push_back(i);
    }
    // Without a map, a black one, as the shader has to have one.
    const uint32_t size = m.environment ? m.environment->size : 1, levels = m.environment ? uint32_t(m.environment->levels.size()) : 1;
    next.environment = gpu.image(size, size, VK_FORMAT_R16G16B16A16_SFLOAT, Usage, 6, levels, true);
    if (!m.environment) gpu.zero(*next.environment);
    else for (uint32_t k = 0; k < levels; k++) for (uint32_t face = 0; face < 6; face++) gpu.copy(*staged.at(m.environment->levels[k].data()), VkDeviceSize(size >> k) * (size >> k) * 8 * face, *next.environment, face, size >> k, size >> k, k);
    gpu.become(*next.environment, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL);
    m.corners = {};
    m.deform = {};
    m.morphs = {};
    for (Model::Texture &t : m.textures) t.image.reset();
    if (m.environment) m.environment->levels = {};
}

void Renderer::checkRoom(const Volume::Grid &grid) const
{
    const uint64_t needs = uint64_t(grid.words.size()) * 4, most = gpu.properties.limits.maxStorageBufferRange;
    if (needs > most) throw std::runtime_error(grid.name + " takes " + megabytes(double(needs)) + ", and the graphics card reads " + megabytes(double(most)) + " at once");
}
void Renderer::setGrid(const Volume::Grid &grid)
{
    checkRoom(grid);
    const BufferPtr b = gpu.buffer(grid.words.size() * 4, InStorage);
    gpu.copy(*gpu.staged(grid.words), *b, 0, b->size);
    scene->volume = b;
    slicesOf.clear();
}
void Renderer::writeVolume(const View &v)
{
    const VolumeView &how = v.volume;
    const Volume::Grid &g = *how.grid;
    VolumeData d{};
    const auto put = [](float (&to)[4], double x, double y, double z, double w) { to[0] = float(x), to[1] = float(y), to[2] = float(z), to[3] = float(w); };
    for (size_t r = 0; r < 3; r++) put(d.toVoxels[r], g.toIndex[r * 4], g.toIndex[r * 4 + 1], g.toIndex[r * 4 + 2], g.toIndex[r * 4 + 3]);
    put(d.low, g.bounds.low[0], g.bounds.low[1], g.bounds.low[2], g.voxel);
    put(d.high, g.bounds.high[0], g.bounds.high[1], g.bounds.high[2], g.band);
    put(d.at, how.at[0], how.at[1], how.at[2], how.slices);
    put(d.range, how.surfaceAt, g.low, g.high, how.density / g.bounds.size);
    put(d.weights, g.minWeight, g.maxWeight, how.byWeight && g.weights != Volume::None, 0);
    const uint32_t is[4] = {g.octree ? uint32_t(g.levels.size()) : 0, g.distance, g.onlyActive, how.fog};
    std::memcpy(d.is, is, sizeof is);
    d.more[0] = g.weights;
    for (size_t k = 0; k < g.levels.size(); k++) d.levels[k][0] = g.levels[k].values, d.levels[k][1] = g.levels[k].blocks, d.levels[k][2] = g.levels[k].tiles;
    for (size_t k = 0; k < DepthColors.size(); k++) put(d.depthColors[k], (DepthColors[k] >> 16) / 255.0, (DepthColors[k] >> 8 & 255) / 255.0, (DepthColors[k] & 255) / 255.0, 1);
    gpu.write(*volumeBuffer, 0, &d, sizeof d);
}
void Renderer::drawSlices(const VolumeView &v)
{
    std::vector<double> now{v.surfaceAt, v.at[0], v.at[1], v.at[2], double(sliceSize)};
    if (slices[0] && now == slicesOf) return;
    slicesOf = std::move(now);
    const Vec3 across = v.grid->bounds.high - v.grid->bounds.low;
    for (size_t axis = 0; axis < 3; axis++) {
        const auto [right, up] = sliceAxes(axis);
        const double longer = std::max({across[right], across[up], 1e-30});
        const auto size = [&](size_t a) { return uint32_t(std::clamp(std::ceil(across[a] / longer * sliceSize), 8.0, double(sliceSize))); };
        const uint32_t width = size(right), height = size(up);
        ImagePtr &i = slices[axis];
        if (!i || i->width != width || i->height != height) i = gpu.image(width, height, VK_FORMAT_R8G8B8A8_UNORM, VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT);
        gpu.become(*i, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, true);
        gpu.beginRendering({i->view, width, height, true, nullptr, false, {}});
        gpu.bind(pipes->slice, {{}, volumeBuffer, scene->volume});
        const struct {
            int32_t axes[4];
            float size[4];
        } params{{int32_t(axis), int32_t(right), int32_t(up), 0}, {float(width), float(height), float(std::max(1u, (sliceSize + 128) / 256)), 0}};
        gpu.push(pipes->slice, &params, sizeof params);
        vkCmdDraw(gpu.cmd(), 3, 1, 0, 0);
        gpu.endRendering();
        gpu.become(*i, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL);
    }
}

// Solid parts by the depth buffer, and then the see-through ones, far to near.
void Renderer::drawModel(const View &v)
{
    const Model &m = *scene->model;
    const DrawOrder order = orderDraws(m, v);
    const bool deforms = scene->vertices.size() > 1;
    for (uint32_t k = 0; k < scene->vertices.size(); k++) {
        const VkDeviceSize start = 0;
        vkCmdBindVertexBuffers(gpu.cmd(), k, 1, &scene->vertices[k]->buffer, &start);
    }
    const Pipeline *bound = nullptr;
    uint32_t material = 0;
    for (const bool through : {false, true}) for (const Model::Draw *d : through ? order.through : order.solid) {
        const auto [place, made] = pipes->models.try_emplace(uint32_t(deforms) | uint32_t(through) << 1 | d->topology << 2);
        Pipeline &p = place->second;
        if (made) {
            Drawing how{deforms ? Shader(kModelVertDeform) : Shader(kModelVert), kModelFrag, {Uniform, Storage, Storage, Storage, Textured, Textured, Textured, Textured, Textured, Textured}, TargetFormat, false, through, true, {Corner}, false};
            if (deforms) how.inputs.push_back(Deform);
            how.pushBytes = 40;
            how.topology = d->topology == 0 ? VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST : d->topology == 1 ? VK_PRIMITIVE_TOPOLOGY_LINE_LIST : VK_PRIMITIVE_TOPOLOGY_POINT_LIST;
            how.culls = true;
            p = gpu.graphics(how);
        }
        const Model::Material &own = m.materials[d->material];
        if (bound != &p || material != d->material) {
            const VkSampler plain = gpu.sampler({});
            const auto texture = [&](size_t k) {
                const int t = own.textures[k];
                return t >= 0 && scene->textures[size_t(t)] ? Resource(scene->textures[size_t(t)], scene->samplers[size_t(t)]) : Resource(scene->blank, plain);
            };
            gpu.bind(p, {viewBuffer, scene->pose, scene->materials, scene->morphs, texture(0), texture(1), texture(2), texture(3), texture(4), Resource(scene->environment, plain)});
            bound = &p;
            material = d->material;
        }
        const uint32_t params[10] = {d->matrixAt, d->morphAt, d->targets, d->weightsAt, d->vertices, d->topology, d->skinned, d->material, m.lightsAt, uint32_t(m.lights.size())};
        gpu.push(p, params, sizeof params);
        gpu.face(mirrored(m, *d), own.doubleSided);
        vkCmdDraw(gpu.cmd(), d->count, 1, d->first, 0);
    }
}

void Renderer::addQuads(const GpuBuffer &poly, const GpuBuffer *lattice, const GpuBuffer &centers, uint32_t from, uint32_t to)
{
    if (lattice) gpu.copy(*lattice, *scene->poly, VkDeviceSize(scene->latticeAt) * 96 + VkDeviceSize(from) * 32, VkDeviceSize(to - from) * 32);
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
void Renderer::setSplatTextures(const GpuBuffer &texels, size_t bytes)
{
    const BufferPtr b = gpu.buffer(bytes, InStorage);
    gpu.copy(texels, *b, 0, bytes);
    scene->opacity = b;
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

// The picture without its seams if it `blends`, and with its gaps filled, if they are (seams.comp). The seams are from it, the quads' gradients and their colors without the
// harmonics. What it returns is where the blur ends too.
ImagePtr Renderer::solve(const View &v, const ImagePtr &picture, bool blends)
{
    using Level = Targets::Level;
    Targets &t = *targets;
    const Level &full = t.levels.front();
    const ImagePtr &correction = t.solved[0], &direction = t.solved[1], &led = full.d[0], &left = full.d[1];
    const size_t last = t.levels.size() - 1;
    for (const Level &l : t.levels) for (const ImagePtr &i : {l.d[0], l.d[1], l.side, l.weights}) gpu.become(*i, VK_IMAGE_LAYOUT_GENERAL, !blends || &l != &full || i == l.d[0] || i == l.d[1]);
    gpu.become(*direction, VK_IMAGE_LAYOUT_GENERAL, !blends);
    if (picture != correction) gpu.become(*correction, VK_IMAGE_LAYOUT_GENERAL, true);
    struct {
        float screen, hold, edge;
        int32_t step, count;
    } params{float(1 / (v.seamReach * v.seamReach)), float(1 / (v.seamHold * v.seamHold)), float(v.seams), 0, 0};
    const auto run = [&](const Pipeline &p, uint32_t across, uint32_t down, std::initializer_list<Resource> resources) {
        gpu.bind(p, resources);
        gpu.push(p, &params, sizeof params);
        vkCmdDispatch(gpu.cmd(), across, down, 1);
        gpu.computeBarrier();
    };
    const auto over = [&](const Pipeline &p, const Level &to, std::initializer_list<Resource> resources) { run(p, (to.width + 7) / 8, (to.height + 7) / 8, resources); };
    // From d[from] to the other.
    const auto relax = [&](const Level &l, size_t from) { over(pipes->relax, l, {l.d[from], l.side, l.weights, l.d[1 - from]}); };
    // From the largest level to the smallest and back, each ending in d[0], and the largest beginning with it if it `goesOn`.
    const auto cycle = [&](bool goesOn) {
        for (size_t k = 0; k <= last; k++) {
            const Level &l = t.levels[k];
            if (goesOn && k == 0) for (size_t n = 0; n < 2; n++) relax(l, n);
            else over(pipes->first, l, {l.side, l.weights, {}, l.d[0]});
            if (k < last) over(pipes->rest, t.levels[k + 1], {l.d[0], l.side, l.weights, t.levels[k + 1].side});
        }
        for (size_t n = 0; n < 6; n++) relax(t.levels[last], n % 2);
        for (size_t k = last; k-- > 0;) {
            const Level &l = t.levels[k];
            over(pipes->back, l, {l.d[0], l.side, l.weights, l.d[1], {}, t.levels[k + 1].d[0]});
            relax(l, 1);
        }
    };
    const uint32_t across = (v.W + 15) / 16, down = (v.H + 15) / 16;
    // What the parts of a product add up to, and what that says of the next step.
    const auto total = [&](int32_t what) {
        params.step = what;
        params.count = int32_t(across * down);
        run(pipes->total, 1, 1, {{}, {}, {}, {}, {}, {}, t.parts, t.steps});
    };

    const auto halveWeights = [&] {
        for (size_t k = 0; k < last; k++) over(pipes->weights, t.levels[k + 1], {t.levels[k].weights, {}, {}, t.levels[k + 1].weights});
    };
    if (blends) {
        over(pipes->edges, full, {picture, full.side, full.weights, full.d[0], full.d[1], direction});
        over(pipes->setup, full, {full.d[0], full.d[1], {}, full.side, full.weights});
        halveWeights();
        constexpr int Steps = 2; // within 1 of 255 of where many more would end
        for (int n = 0; n < Steps; n++) {
            cycle(false);
            run(pipes->dot, across, down, {full.side, led, {}, {}, {}, {}, t.parts});
            total(std::min(n, 1));
            params.step = n;
            params.count = 0;
            over(pipes->along, full, {led, left, {}, direction, correction, {}, {}, t.steps});
            run(pipes->across, across, down, {direction, full.weights, {}, left, {}, {}, t.parts});
            total(2);
            params.step = n;
            params.count = 1;
            over(pipes->along, full, {direction, left, {}, correction, full.side, {}, {}, t.steps});
        }
        if (v.fill == 0) {
            over(pipes->apply, full, {picture, correction, {}, left});
            return left;
        }
    }
    params.count = blends;
    over(pipes->gaps, full, {picture, correction, {}, full.side, full.weights});
    halveWeights();
    for (size_t k = 0; k < last; k++) { // the sides have the means until the first cycle
        params.step = int32_t(k);
        over(pipes->means, t.levels[k + 1], {k ? t.levels[k].side : picture, correction, {}, t.levels[k + 1].side});
    }
    if (last > 0) over(pipes->farthest, t.levels[last], {t.levels[last].side, {}, {}, t.levels[last].d[0]});
    for (size_t k = last; k-- > 0;) {
        params.step = int32_t(k);
        over(pipes->between, t.levels[k], {t.levels[k].side, t.levels[k + 1].d[0], {}, t.levels[k].d[0]});
    }
    constexpr int Cycles = 2; // likewise
    for (int n = 0; n < Cycles; n++) cycle(n > 0 || last > 0);
    // Growing and shrinking take as many steps each, so which gaps to fill ends up where it began.
    const std::array<ImagePtr, 2> which{direction, full.side};
    over(pipes->seed, full, {picture, which[0]});
    for (int k = 0; k < 2 * v.fill; k++) over(k < v.fill ? pipes->grow : pipes->shrink, full, {which[size_t(k % 2)], which[size_t(1 - k % 2)]});
    over(pipes->fill, full, {picture, correction, led, left, {}, which[0]});
    return left;
}

void Renderer::draw(const View &v, std::function<void(double)> done)
{
    prepare(v.W, v.H);
    Targets &t = *targets;
    // Before anything is drawn, as without room for it the picture is drawn with its seams and gaps.
    if ((v.seams > 0 || v.fill > 0) && t.levels.empty() && !t.noRoom) try {
            t.addLevels(gpu);
        } catch (const std::runtime_error &) {
            t.levels.clear();
            t.blurred = t.solved = {};
            t.noRoom = true;
        }
    Sort *sorts = scene ? scene->sort.get() : nullptr;
    if (sorts) sorts->choose(gpu, v.visible);
    std::array<float, 64> f{};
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
    put(48, {v.lineWidth, v.pointRadius, double(v.pointShape), v.linePixels, v.meshletWidth, v.uvCells, double(v.opaque), scene && scene->model ? double(scene->model->environmentAt) : scene ? double(scene->latticeAt) : 0});
    put(56, {v.background[0], v.background[1], v.background[2], double(v.normalize), v.lineColor[0], v.lineColor[1], v.lineColor[2], double(v.centered)});
    gpu.write(*viewBuffer, 0, f.data(), sizeof f);
    if (v.cut && scene && scene->version != v.cut->version) {
        gpu.write(*scene->indices, 0, v.cut->indices.data(), v.cut->corners * 4);
        scene->version = v.cut->version;
    }

    if (scene && scene->model && scene->version != scene->model->version) {
        gpu.write(*scene->pose, 0, scene->model->pose.data(), scene->model->pose.size() * 4);
        scene->version = scene->model->version;
    }

    Sort *listed = sorts && sorts->n ? sorts : nullptr, *sort = v.opaque ? nullptr : listed;
    gpu.timestamp(0);
    if (listed) sortKeys(*listed, sort != nullptr);
    gpu.barrier();
    gpu.timestamp(1);
    if (scene && scene->volume && v.volume.grid) {
        writeVolume(v);
        drawSlices(v.volume);
    }

    const bool shaded = sort && (v.mode == 1 || v.mode == 2); // from the normals, blended by slerp (common.glsl)
    const bool soup = scene && scene->kind == Kind::Soup, blends = v.seams > 0 && soup && sort && v.mode == 0 && !t.levels.empty();
    const auto own = [&]() -> const Pipelines::Quads & { return soup ? pipes->soup : scene->flat ? scene->opacity ? scene->billboards ? pipes->billboards : pipes->texturedFlat : pipes->flat : scene->opacity ? pipes->wrapped : pipes->splats; };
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
                if (texture) gpu.bind(pipes->textured, {viewBuffer, Resource(texture, gpu.sampler({true, true, true, true, VK_SAMPLER_ADDRESS_MODE_REPEAT, VK_SAMPLER_ADDRESS_MODE_REPEAT, true}))});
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
            gpu.bind(scene->sized ? pipes->sizedPoints : pipes->points, {viewBuffer});
            vertices();
            vkCmdDraw(gpu.cmd(), 4, scene->count, 0, 0);
            break;
        case Kind::Model: drawModel(v); break;
        case Kind::Volume:
            if (!v.volume.grid) break;
            gpu.bind(pipes->volume, {viewBuffer, volumeBuffer, scene->volume});
            vkCmdDraw(gpu.cmd(), 3, 1, 0, 0);
            break;
        default:
            if (listed && !shaded && !blends) quads(v.opaque ? own().opaque : own().blended);
        }
    gpu.endRendering();
    if (blends) { // apart from the overlay, which has no gradients
        const Targets::Level &l = t.levels.front();
        for (const ImagePtr &i : {l.side, l.weights, t.solved[1]}) gpu.become(*i, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, true);
        gpu.become(*t.color, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL);
        gpu.become(*t.depth, VK_IMAGE_LAYOUT_DEPTH_ATTACHMENT_OPTIMAL);
        gpu.beginRendering({t.color->view, v.W, v.H, false, t.depth.get(), false, {}, {l.side->view, l.weights->view, t.solved[1]->view}});
        quads(pipes->soupSeams);
        gpu.endRendering();
    }
    if (shaded) {
        const size_t count = v.outline || v.cells ? 3 : 2;
        while (t.layers.size() < count) t.layers.push_back(gpu.image(v.W, v.H, TargetFormat, VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_SAMPLED_BIT));
        for (size_t k = 0; k < count; k++) {
            gpu.become(*t.layers[k], VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, true);
            gpu.become(*t.depth, VK_IMAGE_LAYOUT_DEPTH_ATTACHMENT_OPTIMAL); // the overlay's
            gpu.beginRendering({t.layers[k]->view, v.W, v.H, true, t.depth.get(), false, {}});
            quads(own().layers[k], k == 1 ? t.layers[0] : nullptr);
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

    const bool fills = v.fill > 0 && !t.levels.empty();
    ImagePtr picture = t.color;
    // Across and then down, which ends up in `to`.
    const auto blur = [&](const ImagePtr &to) {
        t.add(gpu, t.blurred);
        struct {
            int32_t x, y;
            float sigma;
        } params{1, 0, float(v.pictureBlur)};
        for (const ImagePtr &i : {t.blurred[0], to}) {
            if (i != picture) gpu.become(*i, VK_IMAGE_LAYOUT_GENERAL, true);
            gpu.bind(pipes->blur, {picture, i});
            gpu.push(pipes->blur, &params, sizeof params);
            vkCmdDispatch(gpu.cmd(), (v.W + 7) / 8, (v.H + 7) / 8, 1);
            gpu.computeBarrier();
            picture = i;
            std::swap(params.x, params.y);
        }
    };
    // What's dithered covers all of a pixel or none of it, until it's blurred. So only then are there gaps to tell from it.
    const bool early = v.pictureBlur > 0 && v.opaque && fills;
    if (early) blur(t.solved[0]);
    if (blends || fills) picture = solve(v, picture, blends);
    if (v.pictureBlur > 0 && !early) blur(t.blurred[1]);
    gpu.barrier();
    gpu.become(*canvas, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, true);
    gpu.beginRendering({canvas->view, v.W, v.H, true, nullptr, false, {0, 0, 0, 1}});
    if (v.environment && scene && scene->model) gpu.bind(pipes->around, {viewBuffer, scene->pose, picture, {}, {}, {}, {}, {}, {}, Resource(scene->environment, gpu.sampler({}))});
    else gpu.bind(pipes->resolve, {viewBuffer, picture});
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
