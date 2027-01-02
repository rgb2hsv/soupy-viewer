// What the loaders decode, with one thread and with many; and what they make of damaged files.
#include "check.hpp"
#include "collect.hpp"
#include "image.hpp"
#include "vdb.hpp"
#include "volume.hpp"
#include "json.hpp"
#include "pool.hpp"
#include "formats/half.hpp"
#include "zip.hpp"

#include <cereal/external/rapidjson/stringbuffer.h>
#include <cereal/external/rapidjson/writer.h>

using namespace soupy;

// `with`: files beside it, by their names, in place of the fixtures'.
static Collect load(Bytes bytes, const std::string &name, const std::map<std::string, Bytes> &with = {})
{
    Collect c;
    const auto source = fromMemory(std::move(bytes), nameOf(name));
    source->other = [&](const std::string &uri) {
        const auto found = with.find(unescaped(uri));
        return found == with.end() ? fileBytes(fixture("gltf/" + unescaped(uri))) : found->second;
    };
    loadFile(*source, c);
    return c;
}
template <class T> static std::vector<T> values(const Collect &c, const std::string &name)
{
    const auto found = c.arrays.find(name);
    if (found == c.arrays.end()) return {};
    std::vector<T> out(found->second.size() / sizeof(T));
    if (!out.empty()) std::memcpy(out.data(), found->second.data(), out.size() * sizeof(T));
    return out;
}
// Every `every`th's `some` values, from `from`: the most that two arrays are apart.
static double apart(const std::vector<float> &a, const std::vector<float> &b, size_t from = 0, size_t some = 1, size_t every = 1)
{
    if (a.size() != b.size() || a.empty()) return 1e9;
    double most = 0;
    for (size_t i = 0; i + every <= a.size(); i += every) for (size_t k = from; k < from + some; k++) most = std::max(most, std::abs(double(a[i + k]) - b[i + k]));
    return most;
}

// A source that has its bytes in pieces of a size.
class Pieces : public ByteSource
{
  public:
    Pieces(Bytes b, size_t n) : bytes(std::move(b)), size(n) { name = "pieces.zsoup"; }

  protected:
    size_t read(uint8_t *out, size_t n) override
    {
        n = std::min({n, size, bytes.size() - next});
        if (n) std::memcpy(out, bytes.data() + next, n);
        next += n;
        return n;
    }

  private:
    Bytes bytes;
    size_t size, next = 0;
};

// OpenVDB files, as the tests' own writer makes them.
static void volumes()
{
    const auto opened = [](const std::vector<VdbGrid> &grids, const std::string &name = "grids.vdb") { return load(bytesOf(vdbOf(grids)), name).scene; };
    const auto says = [](const std::string &bytes) { return errorOf([&] { load(bytesOf(bytes), "grids.vdb"); }); };
    const auto near = [](const Vec3 &a, const Vec3 &b) { return length(a - b) < 1e-6; };

    // A level set, on both sides of 0, where its transform puts it.
    VdbGrid ball = levelSet("ball", ballAt({0.1, -0.2, 0.3}, 1), -32, 32, 1 / 16.);
    const auto one = opened({ball});
    if (check(one && one->kind == Kind::Volume && one->volume && one->volume->grids.size() == 1, "a level set opens")) {
        const Volume::Grid &g = one->volume->grid();
        check(g.name == "ball" && g.distance && !g.octree && !g.onlyActive && std::abs(g.band - 3 / 16.) < 1e-6 && std::abs(g.voxel - 1 / 16.) < 1e-9 && one->feature == g.voxel, "with its distances and voxels");
        check(g.active == ball.voxels.size(), "all of them", std::to_string(g.active) + " of " + std::to_string(ball.voxels.size()));
        Voxel low{99, 99, 99}, high{-99, -99, -99};
        for (const auto &[v, d] : ball.voxels) for (size_t c = 0; c < 3; c++) low[c] = std::min(low[c], v[c]), high[c] = std::max(high[c], v[c]);
        Vec3 from, to;
        for (size_t c = 0; c < 3; c++) from[c] = (low[c] - 0.5) / 16, to[c] = (high[c] + 0.5) / 16;
        check(near(g.bounds.low, from) && near(g.bounds.high, to) && g.cells[0] == high[0] - low[0] + 1, "in its box");
        bool close = one->count > 10 && one->centers.size() == one->count * 3;
        for (size_t k = 0; k < one->centers.size(); k += 3) close = close && std::abs(length(Vec3{one->centers[k], one->centers[k + 1], one->centers[k + 2]} - Vec3{0.1, -0.2, 0.3}) - 1) < 0.7;
        check(close, "with the middles of its blocks by its surface");
    }

    // The same whole numbers in every type.
    VdbGrid counts;
    counts.name = "counts";
    for (int k = 0; k < 4000; k++) counts.voxels[{k * 7 % 90 - 40, k * 13 % 70 - 60, k * 31 % 300 - 150}] = k % 5 + 1;
    counts.tiles = {{{-8 * 20, 0, 0}, 8, 3}, {{128 * 3, 128, 0}, 128, 2}, {{-4096, -4096, 0}, 4096, 4}, {{4096, 0, 0}, 4096, 9, false}};
    std::vector<uint32_t> expected;
    for (const char *type : {"float", "double", "int32", "int64", "vec3s"}) {
        counts.type = type;
        const auto s = opened({counts});
        if (!check(s && s->volume, std::string(type) + " opens")) continue;
        const Volume::Grid &g = s->volume->grid();
        const std::vector<uint32_t> tree(g.words.begin() + 168, g.words.end());
        if (expected.empty()) expected = tree;
        check(tree == expected && !g.distance && std::abs(g.low) < 1e-6 && std::abs(g.high - 5) < 1e-5, std::string(type) + " becomes the same floats", format("%g to ", g.low) + format("%g", g.high));
        check(g.active == counts.voxels.size() + 512 + 128 * 128 * 128 + 4096ull * 4096 * 4096, "tiles count as their voxels", std::to_string(g.active));
    }
    VdbGrid mask = counts;
    mask.type = "bool", mask.tiles.clear();
    const auto masked = opened({mask});
    check(masked && masked->volume->grid().active == mask.voxels.size() && masked->volume->grid().high == 1, "and so does a mask");
    VdbGrid odd = counts;
    odd.voxels.begin()->second = std::numeric_limits<double>::quiet_NaN(), odd.voxels.rbegin()->second = std::numeric_limits<double>::infinity();
    const auto evened = opened({odd});
    check(evened && evened->volume->grid().high == 5 && evened->volume->grid().low == 0, "what isn't a number is the background");

    // Several grids: a level set first, and those that can't be shown said.
    VdbGrid words = counts, nothing;
    words.type = "string", words.name = "words", words.tiles.clear();
    words.voxels = {{{0, 0, 0}, 1}};
    nothing.name = "nothing";
    counts.type = "float";
    const auto several = opened({counts, nothing, words, ball, ball});
    if (check(several && several->volume->grids.size() == 3, "a file's grids open together", several ? std::to_string(several->volume->grids.size()) : "")) {
        check(several->volume->current == 1 && several->volume->grids[2].name == "ball (2)", "the level set first, and names that differ", several->volume->grids[2].name);
        check(has(several->warning, "words"), "the ones that can't be shown are named", several->warning);
        const Bounds box = *several->bounds;
        showGrid(*several, 0);
        check(several->volume->current == 0 && several->bounds->size > box.size * 100 && several->rows.back().second != "", "another takes its place");
    }
    check(has(says(vdbOf({words})), "words"), "a file with only those says why", says(vdbOf({words})));
    check(has(says(vdbOf({nothing})), "only empty grids"), "and so does one with nothing in it", says(vdbOf({nothing})));
    check(has(says(vdbOf({})), "no grids"), "or no grids", says(vdbOf({})));
    check(has(says(vdbOf({counts}, false)), "stream"), "a streamed one says what it is", says(vdbOf({counts}, false)));
    check(!says(vdbOf({counts}, true, 230)).empty(), "one from the future is refused");

    // gsoup-viewer's: what was seen too little to be meshed has no surface, but is kept for the slices.
    const auto two = tsdf(ballAt({0, 0, 0}, 1), [](const Vec3 &p) { return p[2] < 0 ? 40. : p[2] < 0.5 ? 1. : 0.; }, -24, 24, 1 / 16.);
    const auto fused = opened(two);
    if (check(fused && fused->volume->grids.size() == 2, "a gsoup TSDF opens, with its weights to look at too")) {
        const Volume::Grid &g = fused->volume->grid();
        size_t meshed = 0;
        for (const auto &[v, w] : two[1].voxels) meshed += w >= 2;
        check(g.name == "tsdf" && g.distance && g.onlyActive && g.weights != Volume::None && g.minWeight == 2 && g.maxWeight == 64 && std::abs(g.band - 3 / 16.) < 1e-9, "as what it is");
        check(g.active == meshed && meshed < two[0].voxels.size(), "only what's meshed counts", std::to_string(g.active));
        check(g.bounds.high[2] < 0.01, "and has a box");
    }

    // springls': one octree, with its parts left out of the list.
    auto parts = octree(ballAt({14, 16, 17}, 9), 4, 3, "", [](const Vec3 &p) { return p[0] < 8; });
    const auto more = octree(ballAt({14, 16, 17}, 6), 4, 2, "second.");
    const size_t first = parts.size();
    parts.insert(parts.end(), more.begin(), more.end());
    parts.push_back(ball);
    const auto tree = opened(parts);
    if (check(tree && tree->volume->grids.size() == 3 && first >= 7, "springls' octrees open, and what's beside them", tree ? std::to_string(tree->volume->grids.size()) : "")) {
        const Volume::Grid &g = tree->volume->grids[0];
        check(tree->volume->current == 0 && g.octree && g.name == "octree" && tree->volume->grids[1].name == "second" && tree->volume->grids[2].name == "ball", "by name", g.name + ", " + tree->volume->grids[1].name);
        check(g.levels.size() == 3 && g.band == 3 && near(g.bounds.low, {0, 0, 0}) && near(g.bounds.high, {32, 32, 32}) && g.cells[0] == 128 && std::abs(g.voxel - 0.25) < 1e-9, "with its depths, over its whole domain");
        // Every block is divided, one value or has corners: the leaves fill the domain.
        std::map<Voxel, double> blocks[3];
        for (const VdbGrid &p : parts) for (int d = 0; d < 3; d++) if (p.name == "blocks_d" + std::to_string(d)) blocks[d] = p.voxels;
        double filled = 0;
        size_t leaves = 0;
        for (int d = 0; d < 3; d++) for (const auto &[b, flags] : blocks[d]) if (d == 2 || !blocks[d + 1].contains({b[0] * 2, b[1] * 2, b[2] * 2})) filled += std::ldexp(1, -3 * d), leaves++;
        const auto row = std::find_if(g.rows.begin(), g.rows.end(), [](const auto &r) { return r.first == "Leaf blocks"; });
        check(filled == 64 && row != g.rows.end() && row->second == grouped(leaves), "and all its leaves", std::to_string(leaves));
        const auto depths = depthNames(g);
        check(depths.size() == 3 && has(depths[0], "32") && has(depths[2], "128"), "its legend counts cells", depths.empty() ? "" : depths.back());
    }

    // Cut short, or with a byte changed where its grids are described or its trees branch.
    const Bytes whole = bytesOf(vdbOf({levelSet("ball", ballAt({0, 0, 0}, 0.4), -10, 10, 1 / 16.)}));
    Random random;
    for (int k = 0; k < 60; k++) check(!errorOf([&] { load(Bytes(whole.begin(), whole.begin() + std::ptrdiff_t(random.below(whole.size()))), "cut.vdb"); }).empty(), "a .vdb that's cut short is refused");
    for (int k = 0; k < 500; k++) {
        Bytes changed = whole;
        changed[random.below(k % 2 ? 1000 : changed.size())] = uint8_t(random.below(256));
        errorOf([&] { load(std::move(changed), "changed.vdb"); });
    }
}

int main()
{
    const std::vector<std::string> names = {"blended.zsoup", "zsoup/v3.zsoup", "zsoup/v4.zsoup", "zsoup/v4-mesh.zsoup", "zsoup/v5.zsoup", "avif/avif.zsoup", "avif/webp.zsoup", "texel-opacity/quads.zsoup", "texel-opacity/quads.ply", "cells/quads.zsoup", "cells/quads.ply", "cells/opacities.zsoup", "cells/opacities.ply", "spz/splats.ply", "spz/niantic_v2.spz", "spz/niantic_v3.spz", "2dgs/splats.ply", "2dgs/splats.2dgs", "gstex/splats.gstex", "texgs/splats.texgs", "bbsplat/splats.bbsplat",
        "gltf/still.gltf", "gltf/meshopt.glb", "gltf/moving.glb", "gltf/ktx2.glb", "gltf/environment.glb"};
    std::vector<std::pair<std::string, Bytes>> files;
    for (const std::string &n : names) files.push_back({n, fileBytes(fixture(n))});
    files.push_back({"many-quads.ply", bytesOf(plyOf(manyQuads(20000)))});
    files.push_back({"many-gaussians.ply", bytesOf(plyOf(manyGaussians(20000)))});
    files.push_back({"triangle.ply", bytesOf(TrianglePly)});

    // One thread or many: the same.
    std::map<std::string, Collect> whole;
    for (const auto &[name, bytes] : files) {
        for (const unsigned n : {1u, 2u, 8u}) {
            setThreads(n);
            Collect c;
            const std::string error = errorOf([&] { c = load(bytes, name); });
            if (!check(error.empty() && c.scene && c.count > 0, name + " opens", error)) continue;
            if (n == 1) whole[name] = std::move(c);
            else check(c.arrays == whole[name].arrays && c.rows == whole[name].rows && c.count == whole[name].count, name + " is the same with " + std::to_string(n) + " threads");
        }
    }
    setThreads(4);

    // The versions of .zsoup hold the same soup.
    const Collect &v3 = whole["zsoup/v3.zsoup"], &v4 = whole["zsoup/v4.zsoup"], &v5 = whole["zsoup/v5.zsoup"];
    check(v3.count == 24 && v4.count == 24 && v5.count == 24, "the versions have 24 quads");
    check(v4.arrays == v5.arrays, "versions 4 and 5 give the same");
    // A tile in its page's first row or column has no texel before it.
    const auto poly = values<float>(v5, "poly");
    bool atEdge = false, right = true;
    for (size_t i = 0; i < poly.size(); i += 24) for (const size_t s : {12, 16}) if (poly[i + s] > 0) for (const size_t k : {2, 3}) atEdge |= poly[i + s + k] == -1, right &= poly[i + s + k] >= -1 && poly[i + s + k] < 21;
    check(atEdge && right, "tiles without borders start a texel before their first");

    // Pages as AVIFs, and as WebPs of the texels those come to: all else is the same, and decoders may round texels apart.
    const Collect &avif = whole["avif/avif.zsoup"], &webp = whole["avif/webp.zsoup"];
    int apartMost = 0;
    size_t pagesSeen = 0;
    bool restSame = avif.arrays.size() == webp.arrays.size();
    for (const auto &[key, bytes] : webp.arrays) {
        const auto other = avif.arrays.find(key);
        if (other == avif.arrays.end() || other->second.size() != bytes.size()) restSame = false;
        else if (!key.starts_with("page")) restSame &= other->second == bytes;
        else {
            pagesSeen++;
            for (size_t i = 0; i < bytes.size(); i++) apartMost = std::max(apartMost, std::abs(int(bytes[i]) - int(other->second[i])));
        }
    }
    check(avif.count == 24 && restSame, "a soup with AVIF pages is the same one");
    check(pagesSeen == 7 && apartMost <= 2, "with the same colors", format("%d of 255 off", apartMost) + " on " + std::to_string(pagesSeen) + " pages");
    // One AVIF alone, from the zip that it's stored in as it is: whole, and cut short or damaged.
    const Bytes zipped = fileBytes(fixture("avif/avif.zsoup"));
    const std::string brand = "ftypavif";
    const auto found = std::search(zipped.begin(), zipped.end(), brand.begin(), brand.end());
    if (check(found != zipped.end(), "the pages are AVIFs")) {
        const Bytes page(found - 4, zipped.end()); // what's after it isn't its own
        const auto ispe = std::search(page.begin(), page.end(), std::begin("ispe"), std::end("ispe") - 1);
        const auto number = [&](size_t at) { return uint32_t(ispe[at] << 24 | ispe[at + 1] << 16 | ispe[at + 2] << 8 | ispe[at + 3]); };
        const uint32_t width = number(8), height = number(12);
        const Image good = decodeImage(page, width, height);
        check(good.width == width && good.height == height && good.pixels.size() == size_t(width) * height * 4, "an AVIF decodes", format("%u × %u", width, height));
        for (const size_t keep : {0, 12, 13, 100, 300}) check(!errorOf([&] { decodeImage(ByteSpan(page).subspan(0, keep), width, height); }).empty(), "an AVIF cut to " + std::to_string(keep) + " bytes is refused");
        const std::string larger = errorOf([&] { decodeImage(page, width + 1, height); });
        check(larger.find("texels, not") != std::string::npos, "an AVIF of another size is refused", larger);
        // One whose first word on its size is less than what's inside.
        Bytes lying = page;
        const size_t at = size_t(ispe - page.begin()) + 8;
        for (const size_t k : {0, 4}) lying[at + k] = lying[at + k + 1] = lying[at + k + 2] = 0, lying[at + k + 3] = 1;
        check(!errorOf([&] { decodeImage(lying, 1, 1); }).empty(), "and one that's larger than it says");
        bool whole8 = true;
        for (size_t i = 0; i < 300; i++) {
            Bytes damaged = page;
            damaged[i] ^= 0x55;
            Image image;
            if (errorOf([&] { image = decodeImage(damaged, width, height); }).empty()) whole8 &= image.pixels.size() == size_t(width) * height * 4;
        }
        check(whole8, "damaged AVIFs are refused, or are of the right size");
        Bytes bad = zipped;
        for (size_t k = 0; k < 40; k++) bad[size_t(found - zipped.begin()) + 60 + k] ^= 0xff;
        Collect c;
        Pieces source(bad, 1000);
        const std::string error = errorOf([&] { loadFile(source, c); });
        check(error.find(".avif") != std::string::npos, "a damaged page's error names it", error);
    }

    // However it's cut up.
    for (const std::string name : {"zsoup/v3.zsoup", "zsoup/v5.zsoup", "avif/avif.zsoup", "texel-opacity/quads.zsoup", "cells/quads.zsoup", "cells/opacities.zsoup", "2dgs/splats.2dgs", "gstex/splats.gstex", "texgs/splats.texgs", "bbsplat/splats.bbsplat"}) for (const size_t size : {1, 7, 1000}) {
        Collect c;
        Pieces source(fileBytes(fixture(name)), size);
        const std::string error = errorOf([&] { loadFile(source, c); });
        check(error.empty() && c.arrays == whole[name].arrays, name + " comes in pieces of " + std::to_string(size), error);
    }

    for (const std::string name : {"texel-opacity/quads.ply", "texel-opacity/quads.zsoup"}) {
        const auto poly = values<float>(whole[name], "poly");
        const size_t words = values<uint32_t>(whole[name], "opacities").size();
        size_t grids = 0;
        bool within = true;
        for (size_t i = 0; i + 24 <= poly.size(); i += 24) {
            const size_t side = size_t(poly[i + 22]);
            grids += side > 0;
            within &= side == 0 || size_t(poly[i + 23]) + (side * side + 15) / 16 <= words;
        }
        check(grids > 0 && within, name + "'s quads have grids of opacities");
    }

    // Cells of a constant size: as many columns and rows, as large, with the quad's center at the same place among them, in the .zsoup as in the PLY. The
    // quads can be in another order: x says which one it is.
    for (const std::string name : {"cells/quads", "cells/opacities"}) {
        const Collect &exactly = whole[name + ".ply"], &compressed = whole[name + ".zsoup"];
        std::map<int, std::vector<double>> sides[2];
        for (size_t f = 0; f < 2; f++) {
            const auto poly = values<float>(f ? compressed : exactly, "poly"), lattice = values<float>(f ? compressed : exactly, "lattice");
            check(poly.size() == 5 * 24 && lattice.size() == 5 * 8, name + " has 5 quads, with their cells' sizes");
            for (size_t p = 0; p < std::min(poly.size() / 24, lattice.size() / 8); p++) {
                std::vector<double> &own = sides[f][int(std::lround(poly[p * 24]))];
                for (const size_t k : {12, 7, 16, 11}) own.push_back(poly[p * 24 + k]);
                own.insert(own.end(), lattice.begin() + std::ptrdiff_t(p * 8), lattice.begin() + std::ptrdiff_t(p * 8 + 8));
            }
        }
        double off = sides[0].size() == 5 && sides[1].size() == 5 ? 0 : 1e9;
        for (const auto &[at, own] : sides[0]) for (size_t k = 0; k < own.size() && sides[1][at].size() == own.size(); k++) off = std::max(off, std::abs(own[k] - sides[1][at][k]));
        check(off <= 0.5 / 1024 + 1e-6, name + "'s cells are the same in both", format("%g off", off));
        const std::vector<double> second = {5, 3, 2, 8, 0.25, 0.5, 2.25, 1.375, 0.5, 0.125, 1, 4};
        check(sides[0][-1] == second, name + " has columns and rows, sizes and centers");
    }

    // SPZ rounds what the PLY has, by so much at most.
    const Collect &ply = whole["spz/splats.ply"];
    const auto exact = values<float>(ply, "splat");
    for (const std::string name : {"spz/niantic_v2.spz", "spz/niantic_v3.spz"}) {
        const Collect &c = whole[name];
        const auto got = values<float>(c, "splat");
        check(c.count == 6 && c.scene->shDegree == 3 && c.scene->shTexels == ply.scene->shTexels, name + " has the PLY's Gaussians and degree");
        check(got.size() >= 96 && exact.size() >= 96, name + " has 16 numbers a Gaussian");
        std::vector<float> g(got.begin(), got.begin() + 96), e(exact.begin(), exact.begin() + 96);
        check(apart(g, e, 0, 3, 16) <= 0.5 / 4096 + 1e-5, name + "'s positions");
        check(apart(g, e, 3, 1, 16) <= 0.5 / 255 + 1e-5, name + "'s opacities");
        check(apart(g, e, 12, 3, 16) <= C0 * 0.5 / (255 * 0.15) + 1e-5, name + "'s colors");
    }
    // A .2dgs has the PLY's splats, in another order: each one's nearest is no further off than their steps.
    {
        const Collect &exactly = whole["2dgs/splats.ply"], &packed = whole["2dgs/splats.2dgs"];
        const auto a = values<float>(exactly, "splat"), b = values<float>(packed, "splat");
        check(exactly.count == 69 && packed.count == 69 && exactly.scene->flat && packed.scene->flat && packed.scene->shDegree == 3, "a .2dgs has the PLY's flat splats and degree");
        double position = 0, opacity = 0, color = 0, axes = 0;
        for (size_t i = 0; i < std::min<size_t>(69, std::min(a.size(), b.size()) / 16); i++) {
            size_t to = 0;
            double nearest = 1e9;
            for (size_t j = 0; j < 69; j++) {
                double d = 0;
                for (size_t k = 0; k < 3; k++) d += std::abs(double(a[i * 16 + k]) - b[j * 16 + k]);
                if (d < nearest) nearest = d, to = j;
            }
            const auto off = [&](size_t from, size_t n) {
                double most = 0;
                for (size_t k = from; k < from + n; k++) most = std::max(most, std::abs(double(a[i * 16 + k]) - b[to * 16 + k]));
                return most;
            };
            double largest = 1e-3; // sizes that are next to nothing are rounded up, to e^-6 of a typical one
            for (size_t k = 4; k < 10; k++) largest = std::max(largest, std::abs(double(a[i * 16 + k])));
            position = std::max(position, off(0, 3)), opacity = std::max(opacity, off(3, 1)), color = std::max(color, off(12, 3)), axes = std::max(axes, off(4, 6) / largest);
        }
        check(position < 1e-3, "its positions", format("%g off", position));
        check(opacity <= 0.5 / 255 + 1e-6 && color < 1e-3, "its opacities and colors", format("%g and ", opacity) + format("%g off", color));
        check(axes < 0.05, "its axes", format("%g off", axes));
    }
    // One of two splats, by the README's layout, and what's said of those that can't be drawn.
    {
        const auto header = [](const std::string &version, const std::string &splats, const std::string &degree) {
            return "{\"format\":\"2dgs\",\"version\":" + version + ",\"splats\":" + splats + ",\"degree\":" + degree + ",\"positionStep\":0.25,\"colors\":{\"low\":-1,\"step\":0.01},\"sizes\":{\"low\":-3,\"step\":0.5},\"harmonicSteps\":[" + (degree == "1" ? "0.5" : "") + "]}";
        };
        const std::vector<int> numbers = {4, 1, 0, 0, 0, 0, 0, 0, 7, 8, 0, 0, 0, 0, 0, 0, 16, 0, 0, 0, 0, 0, 0, 0, 255, 51, 100, 0, 0, 1, 200, 100, 0, 0, 44, 100, 1, 0, 2, 0, 0, 4, 0xff, 0xfe, 0xfd, 0xff, 0xf7, 0xf7, 0x1f, 0x5f};
        const std::string planes(numbers.begin(), numbers.end());
        const auto file = [&](const std::string &json, const std::vector<std::pair<std::string, std::string>> &parts) {
            std::vector<std::pair<std::string, std::string>> all = {{"2dgs.json", json}};
            all.insert(all.end(), parts.begin(), parts.end());
            return bytesOf(zipOf(all));
        };
        const auto two = values<float>(load(file(header("1", "2", "0"), {{"splats.bin", planes}}), "two.zip"), "splat");
        const std::vector<double> right = {0.5, -1, 2, 1, std::exp(-2), 0, 0, 0, std::exp(-3), 0, 0, 0, 0.5, 0.5 + C0, 0.5 + 2 * C0, 1, 0.25, 0, 2, 0.2, 0, 0, std::exp(-3), 0, -std::exp(-1), 0, 1, 0, 0.5 + 1.56 * C0, 0.5, 0.5, 0};
        double off = two.size() == 32 ? 0 : 1e9;
        for (size_t k = 0; k < std::min<size_t>(32, two.size()); k++) off = std::max(off, std::abs(two[k] - right[k]));
        check(off < 3e-6, "each value of a .2dgs is where the README says", format("%g off", off));
        const auto says = [&](Bytes bytes, const char *what) {
            const std::string error = errorOf([&] { load(std::move(bytes), "bad.2dgs"); });
            check(has(error, what) && has(error, "bad.2dgs"), std::string("a .2dgs says: ") + what, error);
        };
        says(file(header("2", "2", "0"), {}), "version 2");
        says(file(header("1", "0", "0"), {}), "no splats");
        says(file(header("1", "2", "4"), {}), "degree 4");
        says(file(header("1", "2", "0"), {{"splats.bin", planes.substr(1)}}), "49 bytes, not the 50");
        says(file(header("1", "2", "0"), {}), "no splats.bin");
        says(file(header("1", "2", "1"), {{"splats.bin", planes}}), "no harmonics.bin");
        says(file(header("1", "2", "1"), {{"harmonics.bin", std::string(18, 'a')}}), "before its splats.bin");
        says(bytesOf(zipOf({{"splats.bin", planes}})), "before its 2dgs.json");
        says(bytesOf(zipOf({{"a.txt", "a"}})), "no 2dgs.json");
        Bytes cut = fileBytes(fixture("2dgs/splats.2dgs"));
        cut.resize(cut.size() / 2);
        says(cut, "cut short");

        // The same two with textures, a .gstex, of 1 x 2 and 2 x 1 texels: tests/gstex.mjs has them too, with what each byte says.
        const std::vector<int> texelNumbers = {1, 2, 0, 0, 0, 0, 0, 0, 2, 1, 0, 0, 0, 0, 0, 0, 2, 2, 1, 8, 0, 0, 0, 0, 4, 3, 3, 10, 0, 0, 0, 0, 6, 13, 5, 88, 0, 0, 0, 2};
        const std::string textures(texelNumbers.begin(), texelNumbers.end());
        const auto painted = [&](const std::string &count, const std::vector<std::pair<std::string, std::string>> &parts) {
            std::string json = header("1", "2", "0");
            json.replace(json.find("2dgs"), 4, "gstex");
            json.insert(json.size() - 1, ",\"texels\":" + count + ",\"texelStep\":0.25");
            std::vector<std::pair<std::string, std::string>> all = {{"gstex.json", json}};
            all.insert(all.end(), parts.begin(), parts.end());
            return bytesOf(zipOf(all));
        };
        const Collect both = load(painted("4", {{"splats.bin", planes}, {"textures.bin", textures}}), "two.zip");
        const auto texels = values<uint32_t>(both, "texels");
        check(both.scene->flat && values<float>(both, "splat") == two, "a .gstex has a .2dgs's splats");
        std::vector<uint32_t> expected = {3, 1, 5, 2, 7, 0};
        for (const auto &[r, g, b] : {std::array<double, 3>{0.25, 0.5, 0.75}, {0.5, 0, -1}, {0, 0, 0}, {1, 1.25, 75}}) expected.insert(expected.end(), {uint32_t(toHalf(r)) | uint32_t(toHalf(g)) << 16, toHalf(b)});
        check(texels == expected, "each texel of a .gstex is where the README says", std::to_string(texels.size()));
        const auto complains = [&](Bytes bytes, const char *what) {
            const std::string error = errorOf([&] { load(std::move(bytes), "bad.gstex"); });
            check(has(error, what) && has(error, "bad.gstex"), std::string("a .gstex says: ") + what, error);
        };
        std::string large = textures;
        large[0] = 9;
        complains(painted("1", {}), "says it has 1 texels");
        complains(painted("4", {{"splats.bin", planes}}), "no textures.bin");
        complains(painted("4", {{"textures.bin", textures}}), "before its splats.bin");
        complains(painted("4", {{"splats.bin", planes}, {"textures.bin", textures.substr(1)}}), "39 bytes, not the 40");
        complains(painted("4", {{"splats.bin", planes}, {"textures.bin", large}}), "don't add up");
        complains(file(header("1", "2", "0"), {{"splats.bin", planes}}), "before its gstex.json");

        // And as billboards, a .bbsplat, with textures of 2 x 2 texels: tests/bbsplat.mjs has it too, with what each byte says.
        const std::vector<int> billboardNumbers = {10, 2, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 1, 0, 0, 0, 5, 255, 1, 2, 0, 255, 0, 1, 128, 5, 0, 0, 1};
        const std::string pictures(billboardNumbers.begin(), billboardNumbers.end());
        const auto billboards = [&](const std::string &side, const std::vector<std::pair<std::string, std::string>> &parts) {
            std::string json = header("1", "2", "0");
            json.replace(json.find("2dgs"), 4, "bbsplat");
            json.insert(json.size() - 1, ",\"textureSize\":" + side);
            std::vector<std::pair<std::string, std::string>> all = {{"bbsplat.json", json}};
            all.insert(all.end(), parts.begin(), parts.end());
            return bytesOf(zipOf(all));
        };
        const Collect facing = load(billboards("2", {{"splats.bin", planes}, {"textures.bin", pictures}}), "two.zip");
        check(facing.scene->flat && facing.scene->billboards && values<float>(facing, "splat") == two, "a .bbsplat has a .2dgs's splats");
        check(!both.scene->billboards, "a .gstex's aren't billboards");
        const auto texel = [](uint32_t r, uint32_t g, uint32_t b, uint32_t a) { return r | g << 8 | b << 16 | a << 24; };
        const std::vector<uint32_t> wanted = {2, 0, texel(10, 0, 0, 255), texel(12, 0, 0, 255), texel(9, 0, 0, 0), texel(9, 0, 5, 128), texel(0, 1, 255, 5), texel(0, 2, 0, 5), texel(0, 3, 1, 5), texel(0, 4, 1, 6)};
        check(values<uint32_t>(facing, "texels") == wanted, "each texel of a .bbsplat is where the README says", std::to_string(values<uint32_t>(facing, "texels").size()));
        const auto refuses = [&](Bytes bytes, const char *what) {
            const std::string error = errorOf([&] { load(std::move(bytes), "bad.bbsplat"); });
            check(has(error, what) && has(error, "bad.bbsplat"), std::string("a .bbsplat says: ") + what, error);
        };
        refuses(billboards("0", {}), "textures are 0 texels wide");
        refuses(billboards("1", {}), "textures are 1 texels wide");
        refuses(billboards("2", {{"splats.bin", planes}}), "no textures.bin");
        refuses(billboards("2", {{"textures.bin", pictures}, {"splats.bin", planes}}), "before its splats.bin");
        refuses(billboards("2", {{"splats.bin", planes}, {"textures.bin", pictures.substr(1)}}), "31 bytes, not the 32");

        // And with one texture around them, a .texgs, of 2 x 2 texels a side: tests/texgs.mjs has it too.
        const std::vector<int> mappingNumbers = {0xff, 0, 0xff, 0, 0, 0, 0, 0x80, 0, 0, 0x3c, 0, 0, 0, 0, 0, 0, 0, 0, 0xbc, 0, 0, 0, 0, 0, 0, 0x40, 0, 0, 0, 0, 0};
        const std::string mapping(mappingNumbers.begin(), mappingNumbers.end()), thick = planes + std::string("\0\2", 2);
        std::string cube(24 * 6, '\0');
        cube[0] = 2, cube[1] = 4, cube[2] = 1, cube[4] = 8, cube[24 * 3] = 2;
        const auto wrapped = [&](const std::string &side, const std::vector<std::pair<std::string, std::string>> &parts) {
            std::string json = header("1", "2", "0");
            json.replace(json.find("2dgs"), 4, "texgs");
            json.insert(json.size() - 1, ",\"textureSize\":" + side + ",\"texelStep\":0.25,\"thickness\":{\"low\":-5,\"step\":1}");
            std::vector<std::pair<std::string, std::string>> all = {{"texgs.json", json}};
            all.insert(all.end(), parts.begin(), parts.end());
            return bytesOf(zipOf(all));
        };
        const Collect around = load(wrapped("2", {{"splats.bin", thick}, {"mapping.bin", mapping}, {"texture.bin", cube}}), "two.zip");
        const auto words = values<uint32_t>(around, "texels");
        const auto floats = values<float>(around, "texels"), shapes = values<float>(around, "splat");
        check(!around.scene->flat && words.size() == (15 + 24) * 2 && words[0] == 15 && words[1] == 2, "a .texgs says where its texels are");
        const std::vector<double> places = {0, 0, -1, std::exp(2), 0, 0, 0, 2 * std::exp(3), 0, 0, 0, 0, 3 * std::exp(-2), 0, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -std::exp(3), 3 * std::exp(-1), 0};
        bool same = true;
        for (size_t k = 0; k < places.size(); k++) same = same && std::abs(floats[2 + k] - places[k]) < 1e-4 * std::max(1.0, std::abs(places[k]));
        check(same, "where the splats of a .texgs are on the sphere");
        same = true;
        const std::vector<double> red = {0.25, 0.75, 0, 0, 1};
        for (size_t t = 0; t < 24; t++) same = same && words[(15 + t) * 2] == (uint32_t(toHalf(red[std::min<size_t>(t, 4)])) | uint32_t(toHalf(64)) << 16) && words[(15 + t) * 2 + 1] == 0;
        check(same, "the texels of a .texgs");
        check(std::abs(shapes[26] - 1) < 1e-6 && std::abs(shapes[20] - std::exp(-6)) < 1e-6 && std::abs(shapes[4] - std::exp(-4)) < 1e-6, "a .texgs's splats have their thickness, and the third axis for a normal");
        const auto objects = [&](Bytes bytes, const char *what) {
            const std::string error = errorOf([&] { load(std::move(bytes), "bad.texgs"); });
            check(has(error, what) && has(error, "bad.texgs"), std::string("a .texgs says: ") + what, error);
        };
        objects(wrapped("0", {}), "0 texels wide");
        objects(wrapped("2", {{"splats.bin", thick}}), "no mapping.bin");
        objects(wrapped("2", {{"splats.bin", thick}, {"mapping.bin", mapping}}), "no texture.bin");
        objects(wrapped("2", {{"mapping.bin", mapping}}), "before its splats.bin");
        objects(wrapped("2", {{"splats.bin", thick}, {"texture.bin", cube}}), "before its mapping.bin");
        objects(wrapped("2", {{"splats.bin", thick}, {"mapping.bin", mapping}, {"texture.bin", cube.substr(1)}}), "143 bytes, not the 144");
    }
    const auto fails = [&](Bytes bytes, const std::string &name) { return errorOf([&] { load(std::move(bytes), name); }); };
    check(has(fails(fileBytes(fixture("spz/niantic_v4.spz")), "v4.spz"), "zstd"), "version 4 of .spz says why it doesn't open", fails(fileBytes(fixture("spz/niantic_v4.spz")), "v4.spz"));

    // The same parts, compressed or not, and what a model has.
    const auto row = [](const Collect &c, const std::string &key) {
        for (const auto &[k, v] : c.rows) if (k == key) return v;
        return std::string();
    };
    const Collect &still = whole["gltf/still.gltf"], &packed = whole["gltf/meshopt.glb"], &moving = whole["gltf/moving.glb"], &around = whole["gltf/environment.glb"];
    check(row(still, "Triangles") == "32" && row(still, "Format") == "glTF 2.0" && row(packed, "Triangles") == "32" && row(packed, "Format") == "glTF 2.0, binary", "a glTF's rows say what it is", row(still, "Triangles"));
    check(!values<uint8_t>(still, "corners").empty() && values<uint8_t>(still, "corners").size() == still.scene->corners * CornerBytes && values<uint8_t>(still, "deform").empty(), "one that nothing deforms has only its corners");
    check(moving.scene->model->clips.size() == 2 && moving.scene->model->clips[0].name == "Move" && moving.scene->model->clips[1].name == "Animation 2" && !values<uint8_t>(moving, "deform").empty(), "clips have their names");
    check(around.scene->model->environment && around.scene->model->environment->levels.size() == 2 && row(around, "Environment") == "4 × 4 cube", "an environment map has its levels", row(around, "Environment"));
    check(has(row(whole["gltf/ktx2.glb"], "Images"), "BC7"), "KTX2 becomes BC7 where the card reads it", row(whole["gltf/ktx2.glb"], "Images"));
    {
        struct Old : Collect {
            Card card() const override { return {false, 4}; }
        } c;
        const std::string error = errorOf([&] { loadFile(*fromMemory(fileBytes(fixture("gltf/ktx2.glb")), "ktx2.glb"), c); });
        bool small = error.empty() && c.scene;
        if (small) for (const auto &t : c.scene->model->textures) small &= !t.image->blocks && t.image->width <= 4 && t.image->height <= 4 && t.image->levels[0].size() == size_t(t.image->width) * t.image->height * 4;
        check(small, "and pixels, no more than the card takes, where it doesn't", error);
    }

    // A glTF that can't be opened says why, as the page does.
    const Bytes glb = fileBytes(fixture("gltf/moving.glb"));
    const std::string text = [&] {
        const Bytes b = fileBytes(fixture("gltf/still.gltf"));
        return std::string(b.begin(), b.end());
    }();
    const auto changed = [&](const std::function<void(rapidjson::Document &)> &change) {
        rapidjson::Document d;
        d.Parse(text.c_str());
        change(d);
        rapidjson::StringBuffer out;
        rapidjson::Writer<rapidjson::StringBuffer> writer(out);
        d.Accept(writer);
        return bytesOf(out.GetString());
    };
    const auto whyNot = [&](Bytes bytes, const std::string &name, const std::map<std::string, Bytes> &with = {}) { return errorOf([&] { load(std::move(bytes), name, with); }); };
    const auto refused = [&](const std::string &what, const std::string &got, const char *says) { check(has(got, says), what + " is an error that says so", got); };
    refused("an extension it hasn't", whyNot(changed([](auto &d) { d["extensionsRequired"].PushBack("KHR_draco_mesh_compression", d.GetAllocator()); }), "still.gltf"), "needs KHR_draco_mesh_compression");
    refused("glTF 1", whyNot(changed([](auto &d) { d["asset"]["version"] = "1.0"; }), "still.gltf"), "is glTF 1.0");
    Bytes old = glb;
    old[4] = 1;
    refused("a .glb of version 1", whyNot(old, "moving.glb"), "version 1");
    refused("a .glb that's cut off", whyNot(Bytes(glb.begin(), glb.begin() + 2000), "moving.glb"), "cut off");
    refused("a buffer that's too short", whyNot(bytesOf(text), "still.gltf", {{"still.bin", Bytes(40)}}), "past the end of buffers[0]");
    refused("an accessor past its data", whyNot(changed([](auto &d) { d["accessors"][0]["count"] = 400; }), "still.gltf"), "past its data");
    refused("indices past the vertices", whyNot(changed([](auto &d) {
        d["accessors"][0]["count"] = 2;
        d["meshes"][0]["primitives"][0]["attributes"].RemoveMember("TEXCOORD_0");
    }), "still.gltf"), "indices past its vertices");
    refused("a node under itself", whyNot(changed([](auto &d) {
        rapidjson::Value list(rapidjson::kArrayType);
        list.PushBack(0, d.GetAllocator());
        d["nodes"][0].AddMember("children", list, d.GetAllocator());
    }), "still.gltf"), "more than one place");
    refused("a mesh that isn't there", whyNot(changed([](auto &d) { d["nodes"][0]["mesh"] = 99; }), "still.gltf"), "no meshes[99]");
    refused("an empty scene", whyNot(changed([](auto &d) { d["scenes"][0]["nodes"].Clear(); }), "still.gltf"), "nothing to draw");
    refused("an image that isn't one", whyNot(bytesOf(text), "still.gltf", {{"colors of four.png", {1, 2, 3}}}), "image that can't be read");
    refused("broken JSON", whyNot(bytesOf("{\"asset\": "), "still.gltf"), "still.gltf");
    refused("a buffer that isn't there", errorOf([&] {
        Collect c;
        loadFile(*fromMemory(bytesOf(text), "still.gltf"), c);
    }), "needs still.bin");
    refused("more numbers than there's room for", whyNot(changed([](auto &d) {
        d["accessors"][0].RemoveMember("bufferView");
        d["accessors"][0]["count"] = 4000000000u;
    }), "still.gltf"), "accessor");

    volumes();

    // What isn't a scene.
    check(has(fails({}, "empty.ply"), "empty.ply"), "an empty file is refused by name");
    check(has(fails(bytesOf("version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n"), "x.zsoup"), "git lfs pull"), "Git LFS's pointer says what to do");
    check(has(fails(bytesOf("ply\nformat ascii 1.0\nelement vertex 0\nproperty float x\nend_header\n"), "none.ply"), "no vertices"), "a PLY of nothing says so");
    check(has(fails(bytesOf(TrianglePly.substr(0, TrianglePly.size() - 8)), "short.ply"), "ends before"), "a short PLY says so");

    // The newest soups have to say whether their edges are centered.
    const auto soup = [&](const std::string &properties, const std::string &values) {
        std::string s = "ply\nformat ascii 1.0\nelement soup_info 1\n";
        for (const char *k : {"grid", "grid_sides", "sh_degree", "exponent", "grid_reach", "scene_units", "step"}) s += std::string("property float ") + k + "\n";
        s += properties + "element polygon 1\n";
        for (int k = 0; k < 4; k++) for (const char c : {'x', 'y', 'z'}) s += std::string("property float ") + c + std::to_string(k) + "\n";
        return bytesOf(s + "property float log_sigma\nproperty float opacity\nproperty float f_dc_0\nproperty float f_dc_1\nproperty float f_dc_2\nend_header\n1 1 0 2 0 1 0" + values + "\n0 0 0 1 0 0 1 1 0 0 1 0 -5 1 1 1 1\n");
    };
    const std::string version = "property int format_version\n", edges = "property int centered_edges\n";
    check(has(fails(soup(version, " 16"), "new.ply"), "centered_edges"), "version 16 of the PLY has to say whether its edges are centered", fails(soup(version, " 16"), "new.ply"));
    check(has(fails(soup(version + edges, " 16 2"), "new.ply"), "centered_edges"), "with 0 or 1");
    for (const char *value : {" 16 0", " 16 1"}) check(fails(soup(version + edges, value), "new.ply").empty(), "and then it opens", fails(soup(version + edges, value), "new.ply"));
    check(fails(soup(version, " 15"), "old.ply").empty(), "version 15 doesn't");

    // Cut short, or with a byte changed: an error that says so, or a scene, but nothing worse.
    Random random;
    for (const auto &[name, bytes] : files) {
        if (bytes.size() > 100000) continue;
        const bool zip = endsWith(name, ".zsoup") || endsWith(name, ".spz");
        for (int k = 0; k < 60; k++) {
            const size_t n = random.below(bytes.size());
            Collect c;
            const std::string error = errorOf([&] { c = load(Bytes(bytes.begin(), bytes.begin() + std::ptrdiff_t(n)), name); });
            if (zip) check(!error.empty() || c.arrays == whole[name].arrays, name + " cut at " + std::to_string(n) + " is refused, or has all of it"); // a zip's end is only its list of files
        }
        for (int k = 0; k < 150; k++) {
            Bytes changed = bytes;
            changed[random.below(changed.size())] = uint8_t(random.below(256));
            fails(std::move(changed), name);
        }
    }
    check(true, "damaged files do no harm");

    // Stopped on the way.
    struct Stop {};
    for (const std::string name : {"many-quads.ply", "many-gaussians.ply", "zsoup/v5.zsoup"}) for (int after = 1; after < 12; after += 3) {
        const Bytes *bytes = nullptr;
        for (const auto &[n, f] : files) if (n == name) bytes = &f;
        Collect c;
        std::atomic<int> left = after;
        c.stop = [&] { if (--left < 0) throw Stop{}; };
        bool stopped = false;
        try {
            loadFile(*fromMemory(*bytes, name), c);
        } catch (const Stop &) {
            stopped = true;
        }
        check(stopped || left >= 0, name + " stops when it's asked to");
    }
    return report("formats");
}
