#include "mlod.hpp"
#include "ply.hpp" // rounded, packNormal

#include <bit>
#include <cstring>
#include <mutex>

namespace soupy
{
// What meshlet-viewer and meshlet-optimizer write: a version, the builder's settings, then the mesh, its meshlets and
// each one's place in the hierarchy, as cereal's portable binary archive (a byte for the byte order, then each value as it
// is, bools in a byte, arrays after their length in 64 bits). Version 2 has texture coordinates.
std::shared_ptr<Scene> loadMlod(ByteSpan bytes, const std::string &name)
{
    const double t0 = nowMs();
    size_t at = 1;
    const auto take = [&](uint64_t n) {
        if (n > bytes.size() - at) throw std::runtime_error(name + " is truncated or corrupt");
        const uint8_t *p = bytes.data() + at;
        at += size_t(n);
        return p;
    };
    const auto value = [&]<class T>(T v) {
        std::memcpy(&v, take(sizeof v), sizeof v);
        return v;
    };
    // n records of `size` bytes, copied so they're aligned.
    const auto array = [&]<class T>(std::vector<T> out, size_t size) {
        const uint64_t n = value(uint64_t{});
        if (n > bytes.size() / size) throw std::runtime_error(name + " is truncated or corrupt");
        const uint8_t *p = take(n * size);
        out.resize(size_t(n) * size / sizeof(T));
        if (!out.empty()) std::memcpy(out.data(), p, out.size() * sizeof(T));
        return out;
    };
    using Floats = std::vector<float>;
    using Words = std::vector<uint32_t>;
    using Octets = std::vector<uint8_t>;
    if (bytes[0] != 1) throw std::runtime_error(name + " was written on a big-endian machine, which this viewer doesn't read");
    value(uint32_t{}); // "MLOD", which loadFile() checked
    const uint32_t version = value(uint32_t{});
    if (version != 1 && version != 2) throw std::runtime_error(name + format(" is version %u of .mlod; this viewer reads versions 1 and 2", version));
    take(4 * 7 + 1 + 2 + 4 + 4); // the builder's settings
    const Floats vertices = array(Floats{}, 24), texcoords = version >= 2 ? array(Floats{}, 8) : Floats{};
    const Words indices = array(Words{}, 4);
    Vec3 low, high;
    for (double &v : low) v = value(float{});
    for (double &v : high) v = value(float{});
    take(4 * 4); // the centroid and the radius around it
    const float edge = value(float{});
    const Words meshlets = array(Words{}, 16), meshletVertices = array(Words{}, 4);
    const Octets meshletTriangles = array(Octets{}, 1);
    array(Octets{}, 32); // the bounds and normal cones culling uses
    Words levelOf = array(Words{}, 48);
    array(Octets{}, 1); // which edges are each meshlet's border: found below instead
    take(8); // the build's seconds
    const bool hasLods = *take(1) != 0;
    take(16); // triangle counts
    array(Octets{}, 8); // each level's meshlets,
    array(Octets{}, 8); // and triangles: counted below. The rest (the coarsest cut's triangles, the tree that selects on the GPU) isn't needed.

    const size_t n = vertices.size() / 6, count = meshlets.size() / 4;
    if (!count) throw std::runtime_error(name + " has no meshlets");
    if (hasLods && levelOf.size() != count * 12) throw std::runtime_error(name + " is corrupt: its meshlets and levels of detail differ in number");
    auto s = std::make_shared<Scene>();
    s->kind = Kind::Meshlets;
    s->name = name;
    s->count = s->capacity = uint32_t(n);
    // Meshlet m's triangles are first[m] to first[m + 1] of those drawn.
    s->first.assign(count + 1, 0);
    uint64_t total = 0;
    for (size_t m = 0; m < count; m++) {
        const uint32_t *d = &meshlets[m * 4];
        if (uint64_t(d[0]) + d[2] > meshletVertices.size() || d[1] + 3 * uint64_t(d[3]) > meshletTriangles.size()) throw std::runtime_error(name + format(" is corrupt: meshlet %zu is out of range", m));
        total += d[3];
        if (total > 0x7fffffff / 3) throw std::runtime_error(name + " has too many triangles for this viewer");
        s->first[m + 1] = uint32_t(total);
        if (!hasLods) continue;
        const uint32_t level = levelOf[m * 12 + 10];
        if (level >= 1024) throw std::runtime_error(name + format(" is corrupt: meshlet %zu is in level %u", m, level));
        s->levels = std::max(s->levels, level + 1);
    }
    const size_t triangles = size_t(total), corners = triangles * 3;
    const uint32_t levels = s->levels;
    s->corners = corners;
    s->hasUvs = n > 0 && texcoords.size() == n * 2;
    // Three corners a triangle, as a mesh's, each with its level's color; bits 3 to 5 of the edges are the meshlet's own.
    s->position.resize(corners * 3);
    s->color.resize(corners * 4);
    s->normal.assign(corners * 4, 0);
    s->uv.assign(corners * 2, 0);
    std::vector<std::array<uint8_t, 3>> palette;
    for (uint32_t l = 0; l < levels; l++) {
        const auto c = levelColor(int(l), int(levels));
        palette.push_back({toByte(c[0] * 255), toByte(c[1] * 255), toByte(c[2] * 255)});
    }
    std::vector<uint64_t> levelTriangles(levels);
    for (size_t m = 0; m < count; m++) levelTriangles[hasLods ? levelOf[m * 12 + 10] : 0] += s->first[m + 1] - s->first[m];
    // A meshlet's border is the edges only one of its triangles has. Vertices at one place count as one: the file's own
    // marks go by vertex number, and meshlet-optimizer gives almost every triangle its own (for its texture coordinates),
    // which marks nearly every edge. `same` is each of the meshlet's vertices' first with its position, found by hashing.
    const auto word = [&](size_t i) {
        const uint32_t b = std::bit_cast<uint32_t>(vertices[i]);
        return b == 0x80000000 ? 0 : b; // -0 is 0
    };
    parallelFor(count, [&](size_t from, size_t to) {
        uint8_t same[256] = {};
        std::array<int16_t, 1024> slots;
        std::vector<uint8_t> uses(1 << 16);
        const auto edgeOf = [&](size_t triangle, size_t k) {
            const uint32_t a = same[meshletTriangles[triangle + (k + 1) % 3]], b = same[meshletTriangles[triangle + (k + 2) % 3]];
            return a < b ? a << 8 | b : b << 8 | a;
        };
        for (size_t m = from; m < to; m++) {
            const size_t vertexAt = meshlets[m * 4], triangleAt = meshlets[m * 4 + 1], vertexCount = meshlets[m * 4 + 2], here = s->first[m + 1] - s->first[m];
            const auto &rgb = palette[hasLods ? levelOf[m * 12 + 10] : 0];
            const auto missing = [&] { return std::runtime_error(name + format(" is corrupt: meshlet %zu names a vertex that isn't there", m)); };
            for (size_t i = 0; i < here * 3; i++) if (meshletTriangles[triangleAt + i] >= vertexCount) throw missing();
            slots.fill(-1);
            for (size_t i = 0; i < std::min<size_t>(vertexCount, 256); i++) {
                const size_t v = size_t(meshletVertices[vertexAt + i]) * 6;
                if (v >= n * 6) throw missing();
                const uint32_t x = word(v), y = word(v + 1), z = word(v + 2), h = (x ^ (y ^ z * 0x9e3779b1) * 0x85ebca6b) * 0xc2b2ae35;
                for (size_t slot = (h ^ h >> 15) & 1023;; slot = (slot + 1) & 1023) {
                    if (slots[slot] < 0) {
                        slots[slot] = int16_t(i);
                        same[i] = uint8_t(i);
                        break;
                    }
                    const size_t w = size_t(meshletVertices[vertexAt + size_t(slots[slot])]) * 6;
                    if (word(w) == x && word(w + 1) == y && word(w + 2) == z) {
                        same[i] = uint8_t(slots[slot]);
                        break;
                    }
                }
            }
            for (size_t t = 0; t < here; t++) for (size_t k = 0; k < 3; k++) {
                uint8_t &u = uses[edgeOf(triangleAt + t * 3, k)];
                if (u < 2) u++;
            }
            for (size_t t = 0; t < here; t++) {
                const size_t local = triangleAt + t * 3;
                uint8_t edges = 7;
                for (size_t k = 0; k < 3; k++) if (uses[edgeOf(local, k)] == 1) edges |= uint8_t(8 << k);
                for (size_t k = 0; k < 3; k++) {
                    const size_t c = (s->first[m] + t) * 3 + k, v = meshletVertices[vertexAt + meshletTriangles[local + k]];
                    const float *p = &vertices[v * 6];
                    std::copy_n(p, 3, &s->position[c * 3]);
                    std::copy_n(rgb.data(), 3, &s->color[c * 4]);
                    s->color[c * 4 + 3] = edges;
                    packNormal({p[3], p[4], p[5]}, &s->normal[c * 4]);
                    if (s->hasUvs) std::copy_n(&texcoords[v * 2], 2, &s->uv[c * 2]);
                }
            }
            for (size_t t = 0; t < here; t++) for (size_t k = 0; k < 3; k++) uses[edgeOf(triangleAt + t * 3, k)] = 0;
        }
    }, 256);
    s->centers.resize(n * 3);
    for (size_t v = 0; v < n; v++) std::copy_n(&vertices[v * 6], 3, &s->centers[v * 3]);
    const double size = length(high - low);
    s->bounds = Bounds{low, high, (low + high) * 0.5, size > 0 ? size : 1};
    s->feature = edge;
    s->meshlets = count;
    if (hasLods) {
        s->lods.resize(levelOf.size());
        std::memcpy(s->lods.data(), levelOf.data(), levelOf.size() * 4);
        s->levelOf = std::move(levelOf);
    }
    s->chosen.assign(count, 0);
    s->cut.indices.resize(corners);
    s->rows = {{"File", name}, {"Size", megabytes(double(bytes.size()))}, {"Vertices", grouped(n)}, {"Input triangles", grouped(indices.size() / 3)}, {"Meshlets", grouped(count)},
        {"Levels", hasLods ? grouped(levels) : "none (one set of meshlets)"}, {"Finest level", grouped(levelTriangles[0]) + " triangles"}};
    if (levels > 1) s->rows.emplace_back("Coarsest level", grouped(levelTriangles[levels - 1]) + " triangles");
    s->rows.emplace_back("Texture coordinates", s->hasUvs ? "yes" : "none");
    s->decodeMs = nowMs() - t0;
    return s;
}

// meshlet-viewer's color of a level (its lod_palette.cpp): CIELAB lightness falls evenly from 92 at the finest to 62 at
// the coarsest, the hue turns from yellow through green, blue and magenta to red, and the chroma is the most sRGB shows,
// up to 55.
std::array<double, 3> levelColor(int level, int levels)
{
    const double t = levels > 1 ? double(level) / (levels - 1) : 0, L = 92 - 30 * t, hue = (100 + 300 * t) * Pi / 180;
    const auto inverse = [](double v) { return v > 6.0 / 29 ? v * v * v : 3 * (6.0 / 29) * (6.0 / 29) * (v - 4.0 / 29); };
    const auto linear = [&](double chroma) {
        const double y = (L + 16) / 116, X = 0.95047 * inverse(y + chroma * std::cos(hue) / 500), Y = inverse(y), Z = 1.08883 * inverse(y - chroma * std::sin(hue) / 200);
        return std::array<double, 3>{3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z, -0.969266 * X + 1.8760108 * Y + 0.041556 * Z, 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z};
    };
    const auto shows = [&](double chroma) {
        const auto c = linear(chroma);
        return std::all_of(c.begin(), c.end(), [](double v) { return v >= -1e-4 && v <= 1 + 1e-4; });
    };
    double low = 0, high = 55;
    if (shows(high)) low = high;
    else for (int i = 0; i < 24; i++) {
        const double middle = 0.5 * (low + high);
        (shows(middle) ? low : high) = middle;
    }
    auto c = linear(low);
    for (double &v : c) {
        v = std::clamp(v, 0.0, 1.0);
        v = v <= 0.0031308 ? 12.92 * v : 1.055 * std::pow(v, 1 / 2.4) - 0.055;
    }
    return c;
}

// Every meshlet of a group is tested with the same numbers as those that replace it, so one or the other is drawn, and there are no
// cracks. Their corners go to s.cut, whose version changes when they do.
const Cut &chooseMeshlets(Scene &s, const Choice &by)
{
    Cut &cut = s.cut;
    const float *d = s.lods.empty() ? nullptr : s.lods.data();
    const auto pixels = [&](const float *o, double error) {
        const double x = o[0] - by.eye[0], y = o[1] - by.eye[1], z = o[2] - by.eye[2];
        return error / std::max(std::sqrt(x * x + y * y + z * z) - o[3], by.nearest) * by.scale;
    };
    std::atomic<bool> changed = cut.version == 0;
    parallelFor(s.meshlets, [&](size_t from, size_t to) {
        bool any = false;
        for (size_t m = from; m < to; m++) {
            uint8_t draw = 1;
            if (d) {
                const float *o = d + m * 12;
                const float error = o[8], coarser = o[9];
                const bool last = coarser >= NothingCoarser;
                const uint32_t level = s.levelOf[m * 12 + 10];
                if (by.level) draw = level == *by.level || (level < *by.level && last);
                else draw = (last || pixels(o + 4, coarser) > by.threshold) && (error == 0 || pixels(o, error) <= by.threshold);
            }
            any |= s.chosen[m] != draw;
            s.chosen[m] = draw;
        }
        if (any) changed = true;
    }, 65536);
    if (!changed) return cut;
    cut.corners = cut.meshlets = 0;
    for (size_t m = 0; m < s.meshlets; m++) {
        if (!s.chosen[m]) continue;
        cut.meshlets++;
        for (uint32_t c = s.first[m] * 3, end = s.first[m + 1] * 3; c < end; c++) cut.indices[cut.corners++] = c;
    }
    cut.version++;
    return cut;
}
} // namespace soupy
