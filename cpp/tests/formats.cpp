// What the loaders decode, with one thread and with many; and what they make of damaged files.
#include "check.hpp"
#include "collect.hpp"
#include "json.hpp"
#include "pool.hpp"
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

int main()
{
    const std::vector<std::string> names = {"blended.zsoup", "zsoup/v3.zsoup", "zsoup/v4.zsoup", "zsoup/v4-mesh.zsoup", "zsoup/v5.zsoup", "texel-opacity/quads.zsoup", "texel-opacity/quads.ply", "spz/splats.ply", "spz/niantic_v2.spz", "spz/niantic_v3.spz",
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
