#pragma once
// Makes OpenVDB files, uncompressed, without the library that reads them: any trees, a ball's level set, and what springls and gsoup-viewer save.
#include "check.hpp"
#include "util.hpp"

#include <cstring>
#include <functional>
#include <map>
#include <set>

namespace soupy
{
using Voxel = std::array<int, 3>;
struct VdbGrid {
    struct Tile {
        Voxel corner;
        int size; // 8, 128 or 4096
        double value;
        bool active = true;
    };
    std::string name, type = "float"; // or double, int32, int64, bool, vec3s or string
    std::map<Voxel, double> voxels;   // the active ones. A vector's are that times (2, 3, 6) / 7
    std::vector<Tile> tiles;
    double background = 0;
    std::vector<double> matrix{1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1}; // a row vector's, as OpenVDB's are
    std::vector<std::array<std::string, 3>> metadata; // name, type and bytes
    std::map<Voxel, double> inactive; // that have a value anyway

    void scale(double voxel) { matrix[0] = matrix[5] = matrix[10] = voxel; }
    void say(const std::string &key, const std::string &text) { metadata.push_back({key, "string", text}); }
    template <class T> void put(const std::string &key, const std::string &kind, const T &v) { metadata.push_back({key, kind, std::string(reinterpret_cast<const char *>(&v), sizeof v)}); }
};

inline std::string vdbOf(const std::vector<VdbGrid> &grids, bool offsets = true, uint32_t version = 224)
{
    std::string out;
    const auto put = [&](const auto &v) { out.append(reinterpret_cast<const char *>(&v), sizeof v); };
    const auto text = [&](const std::string &s) { put(uint32_t(s.size())), out += s; };
    const auto metadata = [&](const std::vector<std::array<std::string, 3>> &all) {
        put(uint32_t(all.size()));
        for (const auto &[name, type, bytes] : all) text(name), text(type), text(bytes);
    };
    put(int64_t(0x56444220)), put(version), put(uint32_t(10)), put(uint32_t(0)), put(char(offsets));
    out += "01234567-89ab-cdef-0123-456789abcdef";
    metadata({});
    put(uint32_t(grids.size()));
    for (const VdbGrid &g : grids) {
        const auto value = [&](double v) {
            if (g.type == "float") put(float(v));
            else if (g.type == "double") put(v);
            else if (g.type == "int32") put(int32_t(v));
            else if (g.type == "int64") put(int64_t(v));
            else if (g.type == "bool") put(char(v != 0));
            else if (g.type == "string") text("text");
            else for (const double k : {2., 3., 6.}) put(float(v * k / 7));
        };
        const auto bits = [&](const std::vector<bool> &b) {
            for (size_t k = 0; k < b.size(); k += 8) {
                int byte = 0;
                for (size_t i = 0; i < 8; i++) byte |= int(b[k + i]) << i;
                put(char(byte));
            }
        };
        text(g.name), text("Tree_" + g.type + "_5_4_3"), text("");
        const size_t places = out.size();
        out.append(24, '\0');
        const auto place = [&](size_t which) { const int64_t at = int64_t(out.size()); if (offsets) std::memcpy(out.data() + places + which * 8, &at, 8); };
        place(0);
        put(uint32_t(0)); // not compressed
        metadata(g.metadata);
        text("AffineMap");
        for (const double m : g.matrix) put(m);

        // Which nodes there are, by their corners.
        const auto corner = [](const Voxel &v, int size) { return Voxel{v[0] & -size, v[1] & -size, v[2] & -size}; };
        std::set<Voxel> nodes[3]; // the leaves, 128s and 4096s
        const auto need = [&](const Voxel &v, int from) { for (int k = from; k < 3; k++) nodes[k].insert(corner(v, k == 0 ? 8 : k == 1 ? 128 : 4096)); };
        for (const auto *some : {&g.voxels, &g.inactive}) for (const auto &[v, ignored] : *some) need(v, 0);
        for (const VdbGrid::Tile &t : g.tiles) if (t.size < 4096) need(t.corner, t.size == 8 ? 1 : 2);
        put(uint32_t(1));
        value(g.background);
        std::vector<VdbGrid::Tile> top;
        for (const VdbGrid::Tile &t : g.tiles) if (t.size == 4096) top.push_back(t);
        put(uint32_t(top.size())), put(uint32_t(nodes[2].size()));
        for (const VdbGrid::Tile &t : top) put(t.corner), value(t.value), put(char(t.active));
        const auto slot = [](const Voxel &v, int size, int across) { return size_t(((v[0] / size & (across - 1)) * across + (v[1] / size & (across - 1))) * across + (v[2] / size & (across - 1))); };
        std::vector<Voxel> leaves;
        const auto leafBits = [&](const Voxel &at) {
            std::vector<bool> on(512);
            for (int k = 0; k < 512; k++) on[size_t(k)] = g.voxels.contains({at[0] + (k >> 6), at[1] + (k >> 3 & 7), at[2] + (k & 7)});
            return on;
        };
        const std::function<void(const Voxel &, int)> node = [&](const Voxel &at, int level) {
            if (!level) {
                leaves.push_back(at);
                bits(leafBits(at));
                return;
            }
            const int size = level == 1 ? 128 : 4096, across = level == 1 ? 16 : 32, each = size / across;
            std::vector<bool> child(size_t(across * across * across)), on(child.size());
            std::vector<double> values(child.size(), g.background);
            std::vector<Voxel> below;
            for (auto n = nodes[level - 1].lower_bound(at); n != nodes[level - 1].end(); ++n) {
                if ((*n)[0] >= at[0] + size) break;
                if (corner(*n, size) != at) continue;
                below.push_back(*n);
                child[slot(*n, each, across)] = true;
            }
            for (const VdbGrid::Tile &t : g.tiles) if (t.size == each && corner(t.corner, size) == at) values[slot(t.corner, each, across)] = t.value, on[slot(t.corner, each, across)] = t.active;
            bits(child), bits(on);
            put(char(6)); // every value
            for (const double v : values) value(v);
            for (const Voxel &b : below) node(b, level - 1);
        };
        for (const Voxel &at : nodes[2]) put(at), node(at, 2);
        place(1);
        for (const Voxel &at : leaves) {
            bits(leafBits(at));
            std::vector<double> values(512, g.background);
            for (int k = 0; k < 512; k++) {
                const Voxel v{at[0] + (k >> 6), at[1] + (k >> 3 & 7), at[2] + (k & 7)};
                for (const auto *some : {&g.inactive, &g.voxels}) if (const auto found = some->find(v); found != some->end()) values[size_t(k)] = found->second;
            }
            if (g.type == "bool") {
                put(at);
                std::vector<bool> packed(512);
                for (size_t k = 0; k < 512; k++) packed[k] = values[k] != 0;
                bits(packed);
                continue;
            }
            put(char(6));
            for (const double v : values) value(v);
        }
        place(2);
    }
    return out;
}

using Field = std::function<double(const Vec3 &)>;
inline Field ballAt(const Vec3 &center, double radius) { return [=](const Vec3 &p) { return length(p - center) - radius; }; }

// Distances in the world within `band` voxels of a surface, and tiles inside.
inline VdbGrid levelSet(const std::string &name, const Field &f, int from, int to, double voxel, int band = 3)
{
    VdbGrid g;
    g.name = name;
    g.background = band * voxel;
    g.scale(voxel);
    g.say("class", "level set");
    for (int x = from; x < to; x++) for (int y = from; y < to; y++) for (int z = from; z < to; z++) {
        const double d = f({x * voxel, y * voxel, z * voxel});
        if (std::abs(d) < g.background) g.voxels[{x, y, z}] = d;
        else if (d < 0) g.inactive[{x, y, z}] = -g.background;
    }
    return g;
}
// What gsoup-viewer saves: distances and weights where something was seen. Those for which `seen` is 0 aren't there.
inline std::vector<VdbGrid> tsdf(const Field &f, const Field &seen, int from, int to, double voxel, double truncation = 3, float least = 2, float most = 64)
{
    VdbGrid d, w;
    d.name = "tsdf";
    w.name = "weight";
    d.scale(voxel), w.scale(voxel);
    for (int x = from; x < to; x++) for (int y = from; y < to; y++) for (int z = from; z < to; z++) {
        const Vec3 p{x * voxel, y * voxel, z * voxel};
        const double v = f(p), weight = seen(p);
        if (weight > 0 && std::abs(v) <= truncation * voxel) d.voxels[{x, y, z}] = v, w.voxels[{x, y, z}] = weight;
    }
    d.put("gsoup_voxel_size", "double", voxel), d.put("gsoup_truncation_voxels", "double", truncation);
    d.put("gsoup_min_weight", "float", least), d.put("gsoup_max_weight", "float", most);
    return {d, w};
}
// What springls saves: blocks of 8 cells, `across` of them at the coarsest depth, divided where the surface is and not where `coarse` says.
inline std::vector<VdbGrid> octree(const Field &f, int across, int depths, const std::string &prefix = "", const std::function<bool(const Vec3 &)> &coarse = {}, double band = 3)
{
    std::vector<VdbGrid> out;
    std::vector<Voxel> now, next;
    for (int x = 0; x < across; x++) for (int y = 0; y < across; y++) for (int z = 0; z < across; z++) now.push_back({x, y, z});
    for (int d = 0; d < depths; d++, now = std::move(next), next = {}) {
        const double h = std::ldexp(1, -d);
        VdbGrid phi, blocks, tiles;
        phi.name = prefix + "phi_d" + std::to_string(d), blocks.name = prefix + "blocks_d" + std::to_string(d), tiles.name = prefix + "tiles_d" + std::to_string(d);
        phi.scale(h), blocks.scale(8 * h), tiles.scale(8 * h);
        phi.background = band;
        phi.say("class", "level set");
        blocks.type = "int32";
        for (const Voxel &b : now) {
            const Vec3 mid{(b[0] + 0.5) * 8 * h, (b[1] + 0.5) * 8 * h, (b[2] + 0.5) * 8 * h};
            const double v = f(mid), reach = 4 * h * std::sqrt(3.);
            if (std::abs(v) > reach + 1.5 * band) {
                blocks.voxels[b] = 1 | 2 | 8;
                tiles.voxels[b] = v < 0 ? -band : band;
                continue;
            }
            const bool divide = d + 1 < depths && std::abs(v) < reach + h && !(coarse && coarse(mid));
            blocks.voxels[b] = divide ? 1 | 2 : 1 | 2 | 4;
            if (divide) for (int k = 0; k < 8; k++) next.push_back({b[0] * 2 + (k & 1), b[1] * 2 + (k >> 1 & 1), b[2] * 2 + (k >> 2)});
            for (int x = 0; x < 9; x++) for (int y = 0; y < 9; y++) for (int z = 0; z < 9; z++) {
                const Voxel c{b[0] * 8 + x, b[1] * 8 + y, b[2] * 8 + z};
                phi.voxels[c] = std::clamp(f({c[0] * h, c[1] * h, c[2] * h}), -band, band);
            }
        }
        if (!d) {
            const float size = float(across * 8), wide = float(band);
            blocks.put("springls.version", "int32", int32_t(1)), blocks.put("springls.maxDepth", "int32", int32_t(depths - 1));
            blocks.put("springls.blocksPerAxis", "vec3i", Voxel{across, across, across}), blocks.put("springls.domainMax", "vec3s", std::array{size, size, size});
            blocks.put("springls.bandWidth", "float", wide);
        }
        for (VdbGrid *g : {&phi, &blocks, &tiles}) if (!g->voxels.empty()) out.push_back(std::move(*g));
    }
    return out;
}
} // namespace soupy
