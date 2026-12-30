// The Gaussians of a PLY, and of an SPZ.
#include "splats.hpp"
#include "../zip.hpp"

#include <cstring>

namespace soupy
{
std::shared_ptr<Scene> loadSplats(ByteSpan bytes, const PlyHeader &header, double t0)
{
    const PlyTables tables = plyBody(bytes, header, nullptr);
    const PlyTable &v = vertexTable(tables, header);
    const auto need = [&](const std::string &n) {
        const PlyColumn c = v.col(n);
        if (!c) throw std::runtime_error(header.name + "'s Gaussians have no " + n);
        return c;
    };
    const auto at = three(v, Axes);
    const PlyColumn opacity = need("opacity");
    PlyColumn dc[3], scale[3], rot[4];
    for (int k = 0; k < 3; k++) dc[k] = need(format("f_dc_%d", k)), scale[k] = need(format("scale_%d", k));
    for (int k = 0; k < 4; k++) rot[k] = need(format("rot_%d", k));
    int restCount = 0;
    while (v.has(format("f_rest_%d", restCount))) restCount++;
    // 3DGS stores the rest channel by channel: f_rest[c * per + b - 1].
    const size_t per = size_t(restCount / 3);
    int degree = 3;
    while (degree > 0 && size_t((degree + 1) * (degree + 1) - 1) > per) degree--;
    std::vector<PlyColumn> rest;
    for (size_t k = 0; k < per * 3; k++) rest.push_back(v.col(format("f_rest_%d", int(k))));
    std::string harmonics = format("degree %d", degree);
    if (restCount && restCount != ((degree + 1) * (degree + 1) - 1) * 3) harmonics += format(" (of %d rest values)", restCount);
    auto s = packGaussians(header.name, bytes.size(), v.count, [&](size_t i) {
        return Gaussian{{at[0](i), at[1](i), at[2](i)}, 1 / (1 + std::exp(-opacity(i))), {dc[0](i), dc[1](i), dc[2](i)}, {scale[0](i), scale[1](i), scale[2](i)}, {rot[0](i), rot[1](i), rot[2](i), rot[3](i)}};
    }, {{"Harmonics", harmonics}}, t0);
    if (degree > 0) {
        s->shHalf = packHarmonics(v.count, degree, [&](size_t i, size_t b, size_t c) { return rest[c * per + b - 1](i); });
        s->shTexels = shTexelsOf(degree);
        s->shDegree = degree;
        s->decodeMs = nowMs() - t0;
    }
    return s;
}

// Niantic's SPZ (github.com/nianticlabs/spz), versions 1 to 3: a gzip of a 16-byte header, then each kind of value for all the
// splats in turn. Version 4 is zstd. Its axes are x right, y up, z back: a PLY's turned half around x, so y and z change sign, and with
// them the harmonics odd in y and z together. The splats are drawn in their base colors while their harmonics are decoded.
void loadSpz(Bytes file, const std::string &name, Sink &sink)
{
    const double t0 = nowMs();
    const size_t size = file.size();
    const std::runtime_error damaged(name + " is damaged or cut short");
    Bytes bytes = std::move(file);
    if (bytes.size() > 1 && bytes[0] == 0x1f && bytes[1] == 0x8b) {
        try {
            bytes = gunzip(bytes);
        } catch (const std::runtime_error &) {
            throw damaged;
        }
    } // else a server unzipped it on the way
    const auto u32 = [&](size_t at) { return uint32_t(bytes[at]) | uint32_t(bytes[at + 1]) << 8 | uint32_t(bytes[at + 2]) << 16 | uint32_t(bytes[at + 3]) << 24; };
    if (bytes.size() < 16 || std::memcmp(bytes.data(), "NGSP", 4)) throw std::runtime_error(name + " isn't an .spz: it's a gzip of something else");
    const uint32_t version = u32(4);
    const size_t n = u32(8);
    const int fileDegree = bytes[12], bits = bytes[13];
    if (version < 1 || version > 3) throw std::runtime_error(name + format(" is SPZ version %u%s; this viewer reads the gzip versions, 1 to 3", version, version == 4 ? " (zstd)" : ""));
    if (n == 0) throw std::runtime_error(name + " has no gsplats");
    if (fileDegree > 4) throw std::runtime_error(name + format(" has harmonics of degree %d; SPZ goes to 4", fileDegree));
    const size_t per = size_t((fileDegree + 1) * (fileDegree + 1) - 1);
    const int degree = std::min(fileDegree, 3);
    const size_t centers = 16, alphas = centers + n * (version == 1 ? 6 : 9), colors = alphas + n, scales = colors + n * 3, rotations = scales + n * 3;
    const size_t harmonics = rotations + n * (version == 3 ? 4 : 3);
    if (harmonics + n * per * 3 > bytes.size()) throw damaged; // what's after them, if anything, is extensions
    const auto of = [&](size_t i) {
        Gaussian g;
        for (size_t a = 0; a < 3; a++) {
            const double flip = a ? -1 : 1;
            if (version == 1) {
                const size_t o = centers + i * 6 + a * 2;
                g.center[a] = flip * fromHalf(uint32_t(bytes[o] | bytes[o + 1] << 8));
            } else {
                const size_t o = centers + i * 9 + a * 3;
                const int32_t whole = int32_t(uint32_t(bytes[o]) << 8 | uint32_t(bytes[o + 1]) << 16 | uint32_t(bytes[o + 2]) << 24) >> 8;
                g.center[a] = flip * std::ldexp(double(whole), -bits);
            }
            g.dc[a] = (bytes[colors + i * 3 + a] / 255.0 - 0.5) / 0.15;
            g.scale[a] = bytes[scales + i * 3 + a] / 16.0 - 10;
        }
        g.alpha = bytes[alphas + i] / 255.0;
        // Version 3: which of x y z w is largest in the top 2 bits, then the others in order, each a sign and 9 bits of
        // size / sqrt(1/2). Before: x y z, with w positive.
        double q[4] = {}, squares = 0;
        uint32_t largest = 3;
        if (version == 3) {
            uint32_t packed = u32(rotations + i * 4);
            largest = packed >> 30;
            for (int k = 3; k >= 0; k--) {
                if (uint32_t(k) == largest) continue;
                q[k] = float((packed & 512 ? -1 : 1) * std::sqrt(0.5) * (packed & 511) / 511);
                squares += q[k] * q[k];
                packed >>= 10;
            }
        } else
            for (size_t k = 0; k < 3; k++) {
                q[k] = bytes[rotations + i * 3 + k] / 127.5 - 1;
                squares += q[k] * q[k];
            }
        q[largest] = std::sqrt(std::max(0.0, 1 - squares));
        g.rot = {q[3], q[0], -q[1], -q[2]};
        return g;
    };
    std::string has = format("degree %d", degree);
    if (fileDegree > degree) has += format(" (of the file's %d)", fileDegree);
    sink.check();
    sink.begin(packGaussians(name, size, n, of, {{"Format", format("SPZ version %u", version)}, {"Harmonics", has}}, t0));
    if (degree == 0) return;
    sink.stage("Adding the colors that change with the view", 0.5);
    static constexpr double Flip[16] = {1, -1, -1, 1, -1, 1, 1, -1, 1, -1, 1, -1, -1, 1, -1, 1};
    sink.splatHarmonics(degree, shTexelsOf(degree), packHarmonics(n, degree, [&](size_t i, size_t b, size_t c) { return Flip[b] * (bytes[harmonics + (i * per + b - 1) * 3 + c] - 128) / 128; }));
}
} // namespace soupy
