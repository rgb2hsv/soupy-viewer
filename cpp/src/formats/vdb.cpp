// OpenVDB files (.vdb), read by tinyvdb. Every grid becomes floats, a vector its length, and then NanoVDB's layout, which the shaders read.
// springls' octrees (a level set and its blocks at each depth) and gsoup's TSDFs (distances and weights) are put back together.
#include "../volume.hpp"
#include "formats.hpp"

#include <tinyvdb_io.h>
extern "C" {
#include <tinyvdb_nanovdb.h>
}

#include <algorithm>
#include <bit>
#include <cmath>
#include <cstring>
#include <limits>
#include <map>
#include <unordered_map>

namespace soupy
{
namespace
{
// Where things are in NanoVDB's bytes, for a tree of floats.
constexpr size_t InverseAt = 296 + 160, MatrixAt = 296 + 88, ShiftAt = 296 + 232, VoxelsAt = 672 + 56, BoxAt = 672 + 64;

struct File {
    tvdb_file_t file{};
    ~File() { tvdb_file_close(&file); }
};
struct Freed {
    void operator()(uint8_t *p) const { std::free(p); }
};

using Coord = std::array<int32_t, 3>;
struct CoordHash {
    size_t operator()(const Coord &c) const { return size_t(uint32_t(c[0])) * 73856093u ^ size_t(uint32_t(c[1])) * 19349663u ^ size_t(uint32_t(c[2])) * 83492791u; }
};

float halfOf(uint16_t h)
{
    const int exponent = h >> 10 & 31, fraction = h & 1023;
    const double size = exponent == 31 ? fraction ? std::numeric_limits<double>::quiet_NaN() : std::numeric_limits<double>::infinity() : exponent ? std::ldexp(1024 + fraction, exponent - 25) : std::ldexp(fraction, -24);
    return float(h & 0x8000 ? -size : size);
}
template <class T> T at(const uint8_t *p, size_t k)
{
    T v;
    std::memcpy(&v, p + k * sizeof(T), sizeof(T));
    return v;
}
float floatAt(const uint8_t *p, tvdb_value_type_t type, size_t k)
{
    const auto across = [](double x, double y, double z) { return float(std::sqrt(x * x + y * y + z * z)); };
    switch (type) {
    case TVDB_VALUE_BOOL: return p[k] ? 1.f : 0.f;
    case TVDB_VALUE_INT32: return float(at<int32_t>(p, k));
    case TVDB_VALUE_INT64: return float(at<int64_t>(p, k));
    case TVDB_VALUE_FLOAT: return at<float>(p, k);
    case TVDB_VALUE_DOUBLE: return float(at<double>(p, k));
    case TVDB_VALUE_HALF: return halfOf(at<uint16_t>(p, k));
    case TVDB_VALUE_VEC3I: return across(at<int32_t>(p, k * 3), at<int32_t>(p, k * 3 + 1), at<int32_t>(p, k * 3 + 2));
    case TVDB_VALUE_VEC3F: return across(at<float>(p, k * 3), at<float>(p, k * 3 + 1), at<float>(p, k * 3 + 2));
    case TVDB_VALUE_VEC3D: return across(at<double>(p, k * 3), at<double>(p, k * 3 + 1), at<double>(p, k * 3 + 2));
    default: return 0;
    }
}
float floatOf(const tvdb_value_t &v)
{
    if (v.type == TVDB_VALUE_BOOL) return v.u.b ? 1.f : 0.f;
    uint8_t bytes[sizeof v.u];
    std::memcpy(bytes, &v.u, sizeof bytes);
    return floatAt(bytes, v.type, 0);
}
bool isOn(const tvdb_nodemask_t &m, size_t k) { return m.bits.data && m.bits.num_bytes > k >> 3 && m.bits.data[k >> 3] >> (k & 7) & 1; }

// One grid of the file, in floats. The arrays that had to grow are its own, and the file has its own back at the end, to free.
class Floats
{
  public:
    tvdb_grid_t &grid;
    float background = 0, low = std::numeric_limits<float>::max(), high = std::numeric_limits<float>::lowest(); // of what's active
    std::unordered_map<Coord, tvdb_leaf_node_t *, CoordHash> leaves; // by their first voxels, over 8

    explicit Floats(tvdb_grid_t &g) : grid(g)
    {
        tvdb_tree_t &tree = g.tree;
        if (!tree.nodes || !tree.num_nodes || tree.layout.num_levels != 4 || tree.is_point_data_grid || tree.is_point_index_grid) throw std::runtime_error("isn't a grid of voxels in OpenVDB's usual tree");
        for (const auto &[level, log] : {std::pair{1, 5}, {2, 4}, {3, 3}}) if (tree.layout.levels[level].log2dim != log) throw std::runtime_error("isn't a grid of voxels in OpenVDB's usual tree");
        const tvdb_value_type_t type = tree.layout.levels[3].value_type;
        if (type == TVDB_VALUE_NULL || type == TVDB_VALUE_STRING) throw std::runtime_error("has values that aren't numbers");
        tvdb_root_node_t &root = tree.nodes[0].u.root;
        const auto number = [&](tvdb_value_t &v) {
            const float f = floatOf(v);
            v = {};
            v.type = TVDB_VALUE_FLOAT;
            v.u.f = f;
        };
        if (root.background.type == TVDB_VALUE_NULL) root.background.type = type;
        number(root.background);
        if (!std::isfinite(root.background.u.f)) root.background.u.f = 0;
        background = root.background.u.f;
        for (uint32_t k = 0; k < root.num_tiles; k++) {
            if (root.tile_values[k].type == TVDB_VALUE_NULL) root.tile_values[k].type = type;
            number(root.tile_values[k]);
            float &v = root.tile_values[k].u.f;
            if (!std::isfinite(v)) v = background;
            if (root.tile_active[k]) low = std::min(low, v), high = std::max(high, v);
        }
        findOrigins();
        for (size_t n = 1; n < tree.num_nodes; n++) {
            tvdb_tree_node_t &node = tree.nodes[n];
            if (node.type == TVDB_NODE_LEAF) {
                tvdb_leaf_node_t &leaf = node.u.leaf;
                if (leaf.value_mask.log2dim != 3) throw std::runtime_error("isn't a grid of voxels in OpenVDB's usual tree");
                convert(leaf.data, leaf.data_size, 512, type, leaf.value_mask);
                leaves[origins[n]] = &leaf;
            } else if (node.type == TVDB_NODE_INTERNAL) convert(node.u.internal.values, node.u.internal.values_size, size_t(1) << 3 * node.u.internal.value_mask.log2dim, type, node.u.internal.value_mask);
        }
        for (int l = 0; l < 4; l++) tree.layout.levels[l].value_type = TVDB_VALUE_FLOAT;
        tree.is_mask_grid = 0;
    }
    Floats(const Floats &) = delete;
    ~Floats()
    {
        for (const Grown &g : grown) *g.where = g.before, *g.size = g.bytes;
    }

    // Its trees go one after another in `words`. Where this one starts, or None if it has nothing.
    uint32_t append(std::vector<uint32_t> &words)
    {
        uint8_t *data = nullptr;
        size_t size = 0;
        tvdb_error_t e{};
        const tvdb_status_t status = tvdb_grid_to_nanovdb(&grid, &data, &size, &e);
        const std::unique_ptr<uint8_t, Freed> made(data);
        if (status != TVDB_OK) throw std::runtime_error(std::string("can't be drawn: ") + (e.message[0] ? e.message : tvdb_status_string(status)));
        if (words.size() * 4 + size > 0xffffffffull) throw std::runtime_error("is larger than the 4 GB that a graphics card reads at once");
        const size_t from = words.size();
        words.resize(from + (size + 3) / 4);
        std::memcpy(words.data() + from, data, size);
        return uint32_t(from);
    }

    std::string text(const char *key) const
    {
        const tvdb_meta_entry_t *m = tvdb_grid_find_metadata(&grid, key);
        return m && m->value.type == TVDB_VALUE_STRING && m->value.u.s.str ? m->value.u.s.str : "";
    }
    std::optional<double> number(const char *key) const
    {
        const tvdb_meta_entry_t *m = tvdb_grid_find_metadata(&grid, key);
        if (!m) return {};
        switch (m->value.type) {
        case TVDB_VALUE_FLOAT: return m->value.u.f;
        case TVDB_VALUE_DOUBLE: return m->value.u.d;
        case TVDB_VALUE_INT32: return m->value.u.i32;
        case TVDB_VALUE_INT64: return double(m->value.u.i64);
        default: return {};
        }
    }

  private:
    struct Grown {
        uint8_t **where, *before;
        size_t *size, bytes;
    };
    std::vector<Grown> grown;
    std::vector<std::unique_ptr<uint8_t[]>> own;
    std::vector<Coord> origins; // of the leaves, over 8

    // The reader leaves the nodes' own at 0: they follow from their places in the tree.
    void findOrigins()
    {
        const tvdb_tree_t &tree = grid.tree;
        origins.resize(tree.num_nodes);
        std::vector<std::pair<size_t, Coord>> open;
        const tvdb_root_node_t &root = tree.nodes[0].u.root;
        for (uint32_t k = 0; k < root.num_children; k++) open.push_back({root.child_indices[k], {root.child_origins[k * 3], root.child_origins[k * 3 + 1], root.child_origins[k * 3 + 2]}});
        while (!open.empty()) {
            const auto [n, at] = open.back();
            open.pop_back();
            if (!n || n >= tree.num_nodes) throw std::runtime_error("has a tree that leads nowhere");
            const tvdb_tree_node_t &node = tree.nodes[n];
            if (node.type == TVDB_NODE_LEAF) origins[n] = {at[0] >> 3, at[1] >> 3, at[2] >> 3};
            if (node.type != TVDB_NODE_INTERNAL) continue;
            const tvdb_internal_node_t &in = node.u.internal;
            const int log = in.child_mask.log2dim, each = log == 5 ? 7 : 3, most = (1 << log) - 1;
            size_t child = 0;
            for (int k = 0; k < 1 << 3 * log; k++) if (isOn(in.child_mask, size_t(k)) && child < in.num_children)
                open.push_back({in.child_indices[child++], {at[0] | (k >> 2 * log) << each, at[1] | (k >> log & most) << each, at[2] | (k & most) << each}});
        }
    }

    void convert(uint8_t *&data, size_t &bytes, size_t n, tvdb_value_type_t type, const tvdb_nodemask_t &mask)
    {
        const size_t each = tvdb_value_type_size(type);
        if (!data || bytes < n * each) {
            if (n == 512) throw std::runtime_error("has a block without its voxels");
            return;
        }
        uint8_t *to = data;
        if (each < 4) {
            own.push_back(std::make_unique<uint8_t[]>(n * 4));
            to = own.back().get();
        }
        for (size_t k = 0; k < n; k++) { // in place, they only move toward the start
            float v = floatAt(data, type, k);
            if (!std::isfinite(v)) v = background;
            if (isOn(mask, k)) low = std::min(low, v), high = std::max(high, v);
            std::memcpy(to + k * 4, &v, 4);
        }
        if (to == data) return;
        grown.push_back({&data, data, &bytes, bytes});
        data = to;
        bytes = n * 4;
    }
};

float &voxel(tvdb_leaf_node_t &leaf, size_t k) { return reinterpret_cast<float *>(leaf.data)[k]; }

std::string typeOf(const tvdb_grid_t &g)
{
    std::string t = g.descriptor.grid_type ? g.descriptor.grid_type : "";
    if (t.starts_with("Tree_")) t = t.substr(5);
    return t.substr(0, t.find('_'));
}

template <class T> T readAt(const std::vector<uint32_t> &words, uint32_t start, size_t byte)
{
    T v;
    std::memcpy(&v, reinterpret_cast<const uint8_t *>(words.data() + start) + byte, sizeof v);
    return v;
}
Vec3 toWorld(const std::vector<uint32_t> &words, uint32_t start, const Vec3 &p)
{
    Vec3 out;
    for (size_t r = 0; r < 3; r++) {
        out[r] = readAt<double>(words, start, ShiftAt + r * 8);
        for (size_t c = 0; c < 3; c++) out[r] += readAt<double>(words, start, MatrixAt + (r * 3 + c) * 8) * p[c];
    }
    return out;
}

// Its transform, `scale` voxels to one of the tree at `start`, and the box around the voxels from `low` to `high`.
void place(Volume::Grid &g, uint32_t start, double scale, const Vec3 &low, const Vec3 &high)
{
    for (size_t r = 0; r < 3; r++) {
        double shift = 0;
        for (size_t c = 0; c < 3; c++) {
            const double m = readAt<double>(g.words, start, InverseAt + (r * 3 + c) * 8);
            g.toIndex[r * 4 + c] = m * scale;
            shift -= m * readAt<double>(g.words, start, ShiftAt + c * 8);
        }
        g.toIndex[r * 4 + 3] = shift * scale;
    }
    Bounds &b = g.bounds;
    b.low.fill(std::numeric_limits<double>::max());
    b.high.fill(std::numeric_limits<double>::lowest());
    for (int k = 0; k < 8; k++) {
        const Vec3 p = toWorld(g.words, start, {k & 1 ? high[0] : low[0], k & 2 ? high[1] : low[1], k & 4 ? high[2] : low[2]});
        for (size_t c = 0; c < 3; c++) b.low[c] = std::min(b.low[c], p[c]), b.high[c] = std::max(b.high[c], p[c]);
    }
    b.mid = (b.low + b.high) * 0.5;
    b.size = std::max(length(b.high - b.low), 1e-12);
}
double voxelSize(const std::vector<uint32_t> &words, uint32_t start)
{
    return length(toWorld(words, start, {1, 0, 0}) - toWorld(words, start, {}));
}
// Up to 8192 blocks' middles.
void sample(Volume::Grid &g, uint32_t start, const std::vector<Vec3> &blocks)
{
    for (size_t k = 0, every = std::max<size_t>(1, (blocks.size() + 8191) / 8192); k < blocks.size(); k += every)
        for (const double v : toWorld(g.words, start, blocks[k])) g.centers.push_back(float(v));
    if (g.centers.empty()) for (const double v : g.bounds.mid) g.centers.push_back(float(v));
}

// The leaf at a voxel, or 0 and the one value there: volume.glsl's find().
size_t leafIn(const std::vector<uint32_t> &w, size_t root, const Coord &c, float *value = nullptr)
{
    const auto bit = [&](size_t mask, uint32_t k) { return (w[mask + (k >> 5)] >> (k & 31) & 1) != 0; };
    const auto one = [&](uint32_t bits) { if (value) std::memcpy(value, &bits, 4); return size_t(0); };
    const uint32_t x = uint32_t(c[0]), y = uint32_t(c[1]), z = uint32_t(c[2]);
    const uint64_t key = uint64_t(z >> 12) | uint64_t(y >> 12) << 21 | uint64_t(x >> 12) << 42;
    size_t low = 0, high = w[root + 6];
    while (low < high) {
        const size_t middle = (low + high) / 2, tile = root + 16 + middle * 8;
        const uint64_t k = w[tile] | uint64_t(w[tile + 1]) << 32;
        if (k == key) {
            if (!w[tile + 2]) return one(w[tile + 5]);
            size_t node = root + (w[tile + 2] >> 2);
            uint32_t n = (x >> 7 & 31) << 10 | (y >> 7 & 31) << 5 | (z >> 7 & 31);
            if (!bit(node + 1032, n)) return one(w[node + 2064 + n * 2]);
            node += w[node + 2064 + n * 2] >> 2;
            n = (x >> 3 & 15) << 8 | (y >> 3 & 15) << 4 | (z >> 3 & 15);
            if (!bit(node + 136, n)) return one(w[node + 272 + n * 2]);
            return node + (w[node + 272 + n * 2] >> 2);
        }
        if (k < key) low = middle + 1;
        else high = middle;
    }
    return one(w[root + 7]);
}

// A leaf's lowest and highest values, in NanoVDB's places for them, are made those of its cells' corners, 9 across: rays pass by those that a
// surface can't be in.
void keepRanges(const Floats &f, std::vector<uint32_t> &words, uint32_t start)
{
    const size_t root = start + 184;
    for (const auto &[at, leaf] : f.leaves) {
        float low = std::numeric_limits<float>::max(), high = std::numeric_limits<float>::lowest();
        for (int n = 0; n < 8; n++) {
            const auto found = f.leaves.find({at[0] + (n & 1), at[1] + (n >> 1 & 1), at[2] + (n >> 2)});
            if (found == f.leaves.end()) { // one value beside it
                float v = f.background;
                leafIn(words, root, {(at[0] + (n & 1)) * 8, (at[1] + (n >> 1 & 1)) * 8, (at[2] + (n >> 2)) * 8}, &v);
                low = std::min(low, v), high = std::max(high, v);
                continue;
            }
            for (int x = 0; x < (n & 1 ? 1 : 8); x++) for (int y = 0; y < (n & 2 ? 1 : 8); y++) for (int z = 0; z < (n & 4 ? 1 : 8); z++) {
                const float v = voxel(*found->second, size_t(x << 6 | y << 3 | z));
                low = std::min(low, v), high = std::max(high, v);
            }
        }
        const size_t to = leafIn(words, root, {at[0] * 8, at[1] * 8, at[2] * 8});
        if (!to) continue;
        std::memcpy(&words[to + 20], &low, 4);
        std::memcpy(&words[to + 21], &high, 4);
    }
}

Volume::Grid plainGrid(Floats &f, const std::string &name, Floats *weight)
{
    Volume::Grid g;
    g.name = name;
    const auto truncation = f.number("gsoup_truncation_voxels");
    const std::string type = typeOf(f.grid), kind = f.text("class");
    if (truncation && weight) {
        // Where it was seen too little to be meshed there's no surface either: those voxels are only for the slices.
        g.minWeight = std::max(f.number("gsoup_min_weight").value_or(0), 1e-6);
        g.maxWeight = std::max(f.number("gsoup_max_weight").value_or(weight->high), g.minWeight);
        for (const auto &[at, leaf] : f.leaves) {
            const auto found = weight->leaves.find(at);
            for (size_t k = 0; k < 512; k++) if (isOn(leaf->value_mask, k) && !(found != weight->leaves.end() && isOn(found->second->value_mask, k) && double(voxel(*found->second, k)) >= g.minWeight)) leaf->value_mask.bits.data[k >> 3] &= uint8_t(~(1 << (k & 7)));
        }
    }
    const uint32_t start = f.append(g.words);
    g.levels = {{start, Volume::None, Volume::None}};
    keepRanges(f, g.words, start);
    g.active = readAt<uint64_t>(g.words, start, VoxelsAt);
    if (!g.active) return g;
    g.voxel = voxelSize(g.words, start);
    // Distances, if it says so, or if it's numbers about as far to either side of 0.
    const bool scalar = type == "float" || type == "double" || type == "half";
    g.distance = truncation || kind == "level set" || (kind != "fog volume" && scalar && f.low < 0 && f.high > 0 && -f.low < 5 * f.high && f.high < 5 * -f.low);
    g.onlyActive = truncation.has_value();
    g.band = truncation ? *truncation * f.number("gsoup_voxel_size").value_or(g.voxel) : f.background > 0 && kind == "level set" ? f.background : std::max(std::abs(f.low), std::abs(f.high));
    // A value is in the middle of its voxel. Densities fall to nothing by the middle of the next.
    const double beyond = g.distance ? 0.5 : 1;
    Vec3 low, high;
    for (size_t c = 0; c < 3; c++) {
        const int32_t from = readAt<int32_t>(g.words, start, BoxAt + c * 4), to = readAt<int32_t>(g.words, start, BoxAt + 12 + c * 4);
        low[c] = from - beyond;
        high[c] = to + beyond;
        g.cells[c] = int(int64_t(to) - from + 1);
    }
    place(g, start, 1, low, high);
    if (!(g.band > 0) || !std::isfinite(g.band)) g.band = g.voxel;
    g.low = std::min(f.low, f.background);
    g.high = std::max(f.low, f.high);
    if (!(g.high > g.low)) g.low = g.high - 1;
    if (truncation && weight) g.weights = weight->append(g.words);
    std::vector<Vec3> blocks;
    std::array<std::array<size_t, 64>, 3> across{};
    for (const auto &[at, leaf] : f.leaves) {
        size_t on = 0;
        for (size_t k = 0; k < 64 && k < leaf->value_mask.bits.num_bytes; k++) on += size_t(std::popcount(leaf->value_mask.bits.data[k]));
        if (!on) continue;
        const Vec3 mid{at[0] * 8 + 3.5, at[1] * 8 + 3.5, at[2] * 8 + 3.5};
        blocks.push_back(mid);
        for (size_t c = 0; c < 3; c++) across[c][size_t(std::clamp((mid[c] - low[c]) / (high[c] - low[c]), 0.0, 0.999) * 64)] += on;
    }
    std::sort(blocks.begin(), blocks.end()); // the map's order is any
    sample(g, start, blocks);
    // A TSDF's band is thin, and the middle of its box is often empty: its slices start where most of it is, as gsoup-viewer's.
    if (g.onlyActive) for (size_t c = 0; c < 3; c++) g.places[c] = (double(std::max_element(across[c].begin(), across[c].end()) - across[c].begin()) + 0.5) / 64;
    g.rows = {{"Values", type + (kind.empty() || kind == "unknown" ? "" : ", " + kind)}, {"Range", precise(f.low, 3) + " to " + precise(f.high, 3)}, {"Voxels across", format("%d × %d × %d", g.cells[0], g.cells[1], g.cells[2])},
        {"Active voxels", grouped(g.active)}, {"Voxel size", precise(g.voxel, 3)}};
    return g;
}

// springls' octree: at each depth, blocks of 8 cells across with a level set's values at the cells' corners, or one value.
struct Depth {
    Floats *values = nullptr, *blocks = nullptr, *tiles = nullptr;
};
Volume::Grid octreeGrid(const std::vector<Depth> &depths, const std::string &name)
{
    constexpr int Active = 1, HasTile = 8; // of springls' flags
    Volume::Grid g;
    g.name = name;
    g.octree = g.distance = true;
    uint64_t divided = 0, tiled = 0, cornered = 0;
    std::vector<Vec3> near;
    size_t nearest = 0;
    for (size_t d = 0; d < depths.size(); d++) {
        const Depth &depth = depths[d];
        std::unordered_map<Coord, bool, CoordHash> parents;
        const auto each = [](const Floats &f, const auto &fn) {
            for (const auto &[at, leaf] : f.leaves) for (int k = 0; k < 512; k++) if (isOn(leaf->value_mask, size_t(k))) fn(Coord{at[0] * 8 + (k >> 6), at[1] * 8 + (k >> 3 & 7), at[2] * 8 + (k & 7)}, voxel(*leaf, size_t(k)));
        };
        if (d + 1 < depths.size()) each(*depths[d + 1].blocks, [&](const Coord &c, float &flags) { if (int(flags) & Active) parents[{c[0] >> 1, c[1] >> 1, c[2] >> 1}] = true; });
        std::vector<Vec3> here;
        each(*depth.blocks, [&](const Coord &c, float &flags) {
            const int was = int(flags);
            Volume::Block is = Volume::Nothing;
            if (!(was & Active)) is = Volume::Nothing;
            else if (parents.contains(c)) is = Volume::Divided, divided++;
            else if (was & HasTile) is = Volume::Tile, tiled++;
            else if (depth.values) {
                // Its corners are 9 across: the last are the next blocks' first.
                float low = std::numeric_limits<float>::max(), high = std::numeric_limits<float>::lowest();
                for (int n = 0; n < 8; n++) {
                    const auto found = depth.values->leaves.find({c[0] + (n & 1), c[1] + (n >> 1 & 1), c[2] + (n >> 2)});
                    if (found == depth.values->leaves.end()) continue;
                    for (int x = 0; x < (n & 1 ? 1 : 8); x++) for (int y = 0; y < (n & 2 ? 1 : 8); y++) for (int z = 0; z < (n & 4 ? 1 : 8); z++) {
                        const float v = voxel(*found->second, size_t(x << 6 | y << 3 | z));
                        low = std::min(low, v), high = std::max(high, v);
                    }
                }
                is = low <= 0 && high >= 0 ? Volume::Near : Volume::Away;
                cornered++;
                if (is == Volume::Near) here.push_back({c[0] + 0.5, c[1] + 0.5, c[2] + 0.5});
            }
            flags = float(is);
        });
        Volume::Level level;
        level.blocks = depth.blocks->append(g.words);
        if (depth.values) level.values = depth.values->append(g.words), g.band = std::max<double>(depth.values->background, 1e-12), g.active += readAt<uint64_t>(g.words, level.values, VoxelsAt);
        if (depth.tiles) level.tiles = depth.tiles->append(g.words);
        g.levels.push_back(level);
        if (!here.empty() && here.size() >= near.size() / 4) near = std::move(here), nearest = d; // from about the finest that has much of the surface
    }
    const uint32_t start = g.levels[0].blocks;
    if (!readAt<uint64_t>(g.words, start, VoxelsAt)) {
        g.active = 0;
        return g;
    }
    Vec3 low, high;
    for (size_t c = 0; c < 3; c++) {
        low[c] = readAt<int32_t>(g.words, start, BoxAt + c * 4);
        high[c] = readAt<int32_t>(g.words, start, BoxAt + 12 + c * 4) + 1.0;
        g.cells[c] = int(high[c] - low[c]) * 8 << (depths.size() - 1);
    }
    place(g, start, 8, low, high);
    g.voxel = voxelSize(g.words, start) / double(8 << (depths.size() - 1));
    g.low = -g.band, g.high = g.band;
    std::sort(near.begin(), near.end());
    sample(g, g.levels[nearest].blocks, near);
    g.rows = {{"Values", "level set in springls' octree"}, {"Depths", std::to_string(depths.size())}, {"Cells across", format("%d × %d × %d at the finest", g.cells[0], g.cells[1], g.cells[2])},
        {"Leaf blocks", grouped(cornered + tiled)}, {"With one value", grouped(tiled)}, {"Finest cell", precise(g.voxel, 3)}};
    return g;
}
} // namespace

bool isVdb(ByteSpan bytes) { return bytes.size() >= 8 && std::memcmp(bytes.data(), " BDV\0\0\0\0", 8) == 0; }

void showGrid(Scene &s, size_t which)
{
    Volume &v = *s.volume;
    v.current = which;
    const Volume::Grid &g = v.grid();
    s.bounds = g.bounds;
    s.centers = g.centers;
    s.count = s.capacity = uint32_t(g.centers.size() / 3);
    s.feature = g.voxel;
    s.rows = v.rows;
    s.rows.insert(s.rows.end(), g.rows.begin(), g.rows.end());
}

std::shared_ptr<Scene> loadVdb(ByteSpan bytes, const std::string &name, Sink &sink)
{
    const double from = nowMs();
    File own;
    tvdb_file_t &file = own.file;
    tvdb_error_t e{};
    const auto said = [&](tvdb_status_t status) { return std::string(e.message[0] ? e.message : tvdb_status_string(status)); };
    if (const tvdb_status_t status = tvdb_file_open_memory(&file, bytes.data(), bytes.size(), nullptr, &e); status != TVDB_OK) {
        if (said(status).find("grid offsets") != std::string::npos) throw std::runtime_error(name + " was written as a stream, without where its grids start, and those don't open. Written again with OpenVDB's io::File, it does");
        throw std::runtime_error(name + " can't be read: " + said(status));
    }
    // All of its grids, or why they can't be shown.
    std::vector<std::string> names, problems;
    std::vector<std::unique_ptr<Floats>> grids(file.num_grids);
    std::map<std::string, size_t> byName;
    for (size_t k = 0; k < file.num_grids; k++) {
        sink.check();
        if (file.num_grids > 1) sink.stage(format("Decoding grid %zu of %zu", k + 1, file.num_grids), double(k) / double(file.num_grids));
        const char *given = file.grids[k].descriptor.grid_name;
        std::string own_ = given && *given ? given : "grid";
        for (int n = 2; byName.contains(own_); n++) own_ = std::string(given && *given ? given : "grid") + " (" + std::to_string(n) + ")";
        names.push_back(own_);
        byName[own_] = k;
        e = {};
        if (const tvdb_status_t status = tvdb_read_grid(&file, k, &e); status != TVDB_OK) problems.push_back(own_ + " can't be read: " + said(status));
        else try {
            grids[k] = std::make_unique<Floats>(file.grids[k]);
        } catch (const std::runtime_error &problem) {
            problems.push_back(own_ + " " + problem.what());
        }
    }
    const auto find = [&](const std::string &wanted) -> Floats * {
        const auto found = byName.find(wanted);
        return found == byName.end() ? nullptr : grids[found->second].get();
    };

    auto volume = std::make_shared<Volume>();
    size_t empty = 0;
    const auto add = [&](const std::string &what, const auto &make) {
        sink.check();
        try {
            Volume::Grid g = make();
            if (g.active) volume->grids.push_back(std::move(g));
            else empty++;
        } catch (const std::runtime_error &problem) {
            problems.push_back(what + " " + problem.what());
        }
    };
    std::vector<bool> used(grids.size());
    for (size_t k = 0; k < grids.size(); k++) {
        if (!grids[k] || !names[k].ends_with("blocks_d0") || !grids[k]->number("springls.version")) continue;
        const std::string prefix = names[k].substr(0, names[k].size() - 9);
        std::vector<Depth> depths;
        for (size_t d = 0; d < Volume::MostLevels; d++) {
            const std::string end = "_d" + std::to_string(d);
            const Depth depth{find(prefix + "phi" + end), find(prefix + "blocks" + end), find(prefix + "tiles" + end)};
            if (!depth.blocks) break;
            depths.push_back(depth);
            for (size_t i = 0; i < names.size(); i++) if (names[i] == prefix + "phi" + end || names[i] == prefix + "blocks" + end || names[i] == prefix + "tiles" + end || names[i].starts_with(prefix + "phi" + end + "_p")) used[i] = true;
        }
        std::string shown = prefix;
        while (!shown.empty() && (shown.back() == '.' || shown.back() == '_' || shown.back() == '/')) shown.pop_back();
        add(shown.empty() ? "octree" : shown, [&] { return octreeGrid(depths, shown.empty() ? "octree" : shown); });
    }
    for (size_t k = 0; k < grids.size(); k++) if (grids[k] && !used[k]) add(names[k], [&] {
        Floats *weight = grids[k]->number("gsoup_truncation_voxels") ? find("weight") : nullptr;
        return plainGrid(*grids[k], names[k], weight);
    });
    if (volume->grids.empty()) throw std::runtime_error(name + (!problems.empty() ? " has no grid that can be shown: " + problems[0] : empty ? " has only empty grids" : " has no grids"));

    volume->rows = {{"Format", format("OpenVDB %u", file.header.file_version)}, {"Size", megabytes(double(bytes.size()))}, {"Grids", std::to_string(file.num_grids)}};
    auto s = std::make_shared<Scene>();
    s->kind = Kind::Volume;
    s->name = name;
    s->volume = std::move(volume);
    s->hasColors = false;
    for (const std::string &p : problems) s->warning += (s->warning.empty() ? "" : ". ") + p;
    // First what it's most likely opened for: an octree, or a level set.
    const auto &all = s->volume->grids;
    showGrid(*s, size_t(std::find_if(all.begin(), all.end(), [](const auto &g) { return g.octree || g.distance; }) - all.begin()) % all.size());
    s->decodeMs = nowMs() - from;
    return s;
}

std::vector<std::string> depthNames(const Volume::Grid &g)
{
    if (!g.octree) return {"4096³, one value", "128³, one value", "8³, one value", "8³ voxels"};
    std::vector<std::string> out;
    for (size_t d = 0; d < g.levels.size(); d++) {
        std::array<int, 3> n = g.cells;
        for (int &c : n) c >>= g.levels.size() - 1 - d;
        out.push_back(std::to_string(d) + (n[0] == n[1] && n[1] == n[2] ? format(" (%d³)", n[0]) : format(" (%d×%d×%d)", n[0], n[1], n[2])));
    }
    return out;
}
} // namespace soupy
