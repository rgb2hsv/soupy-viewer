#pragma once
// What a file's loader gives, all of it, in named arrays of bytes: to compare.
#include "bvh.hpp"
#include "formats/formats.hpp"
#include "model.hpp"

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
    void splatTextures(std::vector<uint32_t> texels) override { put("texels", 0, texels); }
    void tree(std::shared_ptr<Bvh> b) override { bvh = std::move(b); }
    void finished(Rows r, double, double) override
    {
        rows = std::move(r);
        const Scene &s = *scene;
        if (s.kind != Kind::Meshlets) put("centers", 0, s.centers);
        put("poly", 0, s.poly);
        put("lattice", 0, s.lattice);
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
        if (s.model) {
            const Model &m = *s.model;
            put("corners", 0, m.corners);
            put("deform", 0, m.deform);
            put("morphs", 0, m.morphs);
            put("pose", 0, m.pose);
            for (size_t k = 0; k < m.textures.size(); k++) if (m.textures[k].image) for (size_t l = 0; l < m.textures[k].image->levels.size(); l++) put("texture" + std::to_string(k) + "." + std::to_string(l), 0, m.textures[k].image->levels[l]);
            if (m.environment) for (size_t l = 0; l < m.environment->levels.size(); l++) put("environment" + std::to_string(l), 0, m.environment->levels[l]);
        }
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
