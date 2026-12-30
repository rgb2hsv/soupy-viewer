// What the loaders decode, with one thread and with many; and what they make of damaged files.
#include "check.hpp"
#include "collect.hpp"
#include "pool.hpp"
#include "zip.hpp"

using namespace soupy;

static Collect load(Bytes bytes, const std::string &name)
{
    Collect c;
    loadFile(*fromMemory(std::move(bytes), name), c);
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

int main()
{
    const std::vector<std::string> names = {"blended.zsoup", "zsoup/v3.zsoup", "zsoup/v4.zsoup", "zsoup/v4-mesh.zsoup", "zsoup/v5.zsoup", "texel-opacity/quads.zsoup", "texel-opacity/quads.ply", "spz/splats.ply", "spz/niantic_v2.spz", "spz/niantic_v3.spz"};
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

    // However it's cut up.
    for (const std::string name : {"zsoup/v3.zsoup", "zsoup/v5.zsoup", "texel-opacity/quads.zsoup"}) for (const size_t size : {1, 7, 1000}) {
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
    const auto fails = [&](Bytes bytes, const std::string &name) { return errorOf([&] { load(std::move(bytes), name); }); };
    check(has(fails(fileBytes(fixture("spz/niantic_v4.spz")), "v4.spz"), "zstd"), "version 4 of .spz says why it doesn't open", fails(fileBytes(fixture("spz/niantic_v4.spz")), "v4.spz"));

    // What isn't a scene.
    check(has(fails({}, "empty.ply"), "empty.ply"), "an empty file is refused by name");
    check(has(fails(bytesOf("version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n"), "x.zsoup"), "git lfs pull"), "Git LFS's pointer says what to do");
    check(has(fails(bytesOf("ply\nformat ascii 1.0\nelement vertex 0\nproperty float x\nend_header\n"), "none.ply"), "no vertices"), "a PLY of nothing says so");
    check(has(fails(bytesOf(TrianglePly.substr(0, TrianglePly.size() - 8)), "short.ply"), "ends before"), "a short PLY says so");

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
