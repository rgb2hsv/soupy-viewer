// Which format a file is, by its first bytes.
#include "../bvh.hpp"
#include "../zip.hpp"
#include "formats.hpp"

namespace soupy
{
// Built while the scene is drawn, all of it until then.
static Task<std::shared_ptr<Bvh>> treeOf(const std::shared_ptr<const Scene> &scene, Sink &sink)
{
    return Task<std::shared_ptr<Bvh>>([scene, n = scene->capacity, &sink] { return buildBvh(*scene, n, [&sink] { sink.check(); }); });
}

std::shared_ptr<Metadata> loadFile(ByteSource &source, Sink &sink, const FindTexture &find)
{
    const double t0 = nowMs();
    const std::string &name = source.name;
    const auto startOf = [](ByteSpan b, size_t n) { return std::string(b.begin(), b.begin() + std::ptrdiff_t(std::min(n, b.size()))); };
    const bool zip = startOf(source.peek(2), 2) == "PK", zply = zip && isZply(source);
    if (zip && !zply) {
        if (const std::string flat = flatFormatOf(source); !flat.empty()) loadFlat(source, flat, sink);
        else loadZsoup(source, sink);
        return nullptr;
    }
    FindTexture within;
    Bytes bytes = zply ? unzipPly(source, within) : source.all();
    sink.check();
    const size_t size = bytes.size();
    sink.stage("Decoding " + megabytes(double(size)), -1);
    std::shared_ptr<Scene> scene;
    const std::string start = startOf(bytes, 5);
    const std::string text = start.starts_with("\xef\xbb\xbf") ? start.substr(3) : start;
    const size_t first = text.find_first_not_of(" \t\r\n");
    if (zply || start.starts_with("ply")) scene = loadPly(bytes, name, zply ? within : find);
    else if (start.starts_with("\x1f\x8b") || start.starts_with("NGSP")) { // gzip, or unzipped already (or version 4)
        // The tree is built while the harmonics are unpacked: from what the scene has at the start, which stays.
        struct Through : Sink {
            Sink &to;
            Rows rows;
            Task<std::shared_ptr<Bvh>> bvh;
            explicit Through(Sink &s) : to(s) {}
            void check() override { to.check(); }
            void begin(std::shared_ptr<Scene> s) override
            {
                rows = s->rows;
                bvh = treeOf(s, to);
                to.begin(std::move(s));
            }
            void stage(const std::string &text, double fraction) override { to.stage(text, fraction); }
            void quads(uint32_t, uint32_t) override {}
            void page(uint32_t, std::vector<uint8_t>) override {}
            void harmonics(uint32_t, std::vector<float>) override {}
            void opacities(std::vector<uint32_t>) override {}
            void over(uint32_t, std::vector<int16_t>) override {}
            void splatHarmonics(int degree, uint32_t texels, std::vector<uint32_t> halves) override { to.splatHarmonics(degree, texels, std::move(halves)); }
            void splatTextures(std::vector<uint32_t>) override {}
            void tree(std::shared_ptr<Bvh>) override {}
            void finished(Rows, double, double) override {}
        } through(sink);
        loadSpz(std::move(bytes), name, through);
        const double decoded = nowMs() - t0;
        sink.tree(through.bvh.get());
        sink.finished(through.rows, decoded, -1);
        return nullptr;
    } else if (start.size() == 5 && (start.substr(1) == "MLOD" || start.substr(1) == "DOLM")) scene = loadMlod(bytes, name); // after a byte for the byte order
    else if (isVdb(bytes)) scene = loadVdb(bytes, name, sink);
    else if (isGltf(bytes, name)) scene = loadGltf(bytes, source, sink);
    else if (first != std::string::npos && (text[first] == '[' || text[first] == '{')) return loadCameras(bytes, name);
    else if (text.starts_with("%YAM") || endsWith(lower(name), ".yml") || endsWith(lower(name), ".yaml")) return loadCalibration(bytes, name);
    else if (startOf(bytes, 40).starts_with("version https://git-lfs.github.com/spec/")) throw std::runtime_error(name + " is Git LFS's pointer to the file, not the file: git lfs pull gets it");
    else throw std::runtime_error(name + " isn't a .zsoup, .2dgs, .gstex, .texgs, .bbsplat or .zply (a zip), a .ply, an .spz, a .mlod, a .vdb, a .glb or .gltf, a cameras.json or an OpenCV calibration .yml");
    if (zply) for (auto &[key, value] : scene->rows) if (key == "Size") value = megabytes(double(source.got)) + ", " + megabytes(double(size)) + " unzipped";
    sink.check();
    sink.stage("Uploading to the GPU", -1);
    const Rows rows = scene->rows;
    const double decoded = scene->decodeMs;
    const bool culls = scene->kind == Kind::Soup || scene->kind == Kind::Splats;
    Task<std::shared_ptr<Bvh>> tree = culls ? treeOf(scene, sink) : Task<std::shared_ptr<Bvh>>();
    sink.begin(std::move(scene));
    if (culls) sink.tree(tree.get());
    sink.finished(rows, decoded, -1);
    return nullptr;
}
} // namespace soupy
