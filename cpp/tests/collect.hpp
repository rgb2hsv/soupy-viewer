#pragma once
// What a file's loader gives, all of it, in named arrays of bytes: to compare.
#include "bvh.hpp"
#include "formats/formats.hpp"

#include <cstring>
#include <map>
#include <set>
#include <mutex>

namespace soupy
{
class Collect : public Sink
{
  public:
    std::shared_ptr<Scene> scene;
    std::map<std::string, Bytes> arrays;
    Rows rows;
    uint32_t count = 0;
    std::shared_ptr<Bvh> bvh;
    std::function<void()> stop; // called by every check()

    void check() override { if (stop) stop(); }
    void begin(std::shared_ptr<Scene> s) override { count = s->count, scene = std::move(s); }
    void stage(const std::string &, double) override {}
    void quads(uint32_t from, uint32_t to) override
    {
        if (from != count) throw std::logic_error("quads came out of order");
        count = to;
    }
    void page(uint32_t layer, std::vector<uint8_t> pixels) override { arrays["page" + std::to_string(layer)] = std::move(pixels); }
    void harmonics(uint32_t row, std::vector<float> data) override
    {
        put("sh", size_t(row) * 60, data);
    }
    void opacities(std::vector<uint32_t> words) override { put("opacities", 0, words); }
    void over(uint32_t layer, std::vector<int16_t> texels) override { put("over" + std::to_string(layer), 0, texels); }
    void splatHarmonics(int degree, uint32_t shTexels, std::vector<uint32_t> halves) override
    {
        scene->shDegree = degree;
        scene->shTexels = shTexels;
        put("shHalf", 0, halves);
    }
    void tree(std::shared_ptr<Bvh> b) override { bvh = std::move(b); }
    void finished(Rows r, double, double) override
    {
        rows = std::move(r);
        const Scene &s = *scene;
        if (s.kind != Kind::Meshlets) put("centers", 0, s.centers);
        put("poly", 0, s.poly);
        if (!s.sh.empty()) put("sh", 0, s.sh);
        if (!s.opacities.empty()) put("opacities", 0, s.opacities);
        put("atlasHalf", 0, s.atlasHalf);
        if (!s.over.empty()) put("over", 0, s.over);
        put("splat", 0, s.splat);
        if (!s.shHalf.empty() && !arrays.contains("shHalf")) put("shHalf", 0, s.shHalf);
        put("position", 0, s.position);
        put("color", 0, s.color);
        put("normal", 0, s.normal);
        put("uv", 0, s.uv);
        put("first", 0, s.first);
        put("levelOf", 0, s.levelOf);
        if (bvh) put("items", 0, bvh->items), put("boxes", 0, bvh->boxes);
    }

  private:
    template <class T> void put(const std::string &name, size_t at, const std::vector<T> &values)
    {
        if (values.empty()) return;
        Bytes &to = arrays[name];
        to.resize(std::max(to.size(), (at + values.size()) * sizeof(T)));
        std::memcpy(&to[at * sizeof(T)], values.data(), values.size() * sizeof(T));
    }
};
} // namespace soupy
