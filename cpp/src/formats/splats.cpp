// The Gaussians of a PLY, of an SPZ, and of a .2dgs, .gstex or .texgs.
#include "splats.hpp"
#include "../bvh.hpp"
#include "../json.hpp"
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
    const bool flat = !v.has("scale_2"); // 2D Gaussian Splatting's
    for (int k = 0; k < 3; k++) {
        dc[k] = need(format("f_dc_%d", k));
        if (k < 2 || !flat) scale[k] = need(format("scale_%d", k));
    }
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
        return Gaussian{{at[0](i), at[1](i), at[2](i)}, 1 / (1 + std::exp(-opacity(i))), {dc[0](i), dc[1](i), dc[2](i)}, {scale[0](i), scale[1](i), flat ? 0 : scale[2](i)}, {rot[0](i), rot[1](i), rot[2](i), rot[3](i)}};
    }, flat ? Rows{{"Format", "2D Gaussian Splatting"}, {"Harmonics", harmonics}} : Rows{{"Harmonics", harmonics}}, t0, flat);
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

// A .gstex's textures, as the renderer takes them.
static std::vector<uint32_t> unpackTextures(const std::string &name, const Bytes &bytes, size_t n, size_t count, double step)
{
    std::vector<uint32_t> out((n + 1 + count) * 2);
    std::vector<int32_t> steps(count * 3);
    const auto wrong = [&] { return std::runtime_error(name + format("'s textures don't add up to its %zu texels", count)); };
    const auto size = [&](size_t axis, size_t i) {
        const auto at = [&](size_t plane) { return uint32_t(bytes[(axis * 4 + plane) * n + i]); };
        return uint64_t(at(0) | at(1) << 8 | at(2) << 16 | at(3) << 24);
    };
    size_t first = 0, before = 0;
    for (size_t i = 0; i < n; i++) {
        const uint64_t along = size(0, i), across = size(1, i);
        if (along == 0 || across == 0 || along > count || across > count || along * across > count - first) throw wrong();
        out[i * 2] = uint32_t(n + 1 + first);
        out[i * 2 + 1] = uint32_t(along);
        for (size_t k = 0; k < along * across; k++) {
            // Each is told from its left neighbor, else the one above it, else the first of the splat before.
            const size_t t = first + k, from = k % across ? t - 1 : k ? t - across : before;
            for (size_t c = 0; c < 3; c++) {
                const size_t at = n * 8 + c * 2 * count + t;
                const uint32_t zigzag = uint32_t(bytes[at] | bytes[at + count] << 8);
                steps[t * 3 + c] = int32_t(uint32_t(t ? steps[from * 3 + c] : 0) + ((zigzag >> 1) ^ (0u - (zigzag & 1))));
            }
        }
        before = first;
        first += along * across;
    }
    if (first != count) throw wrong();
    out[n * 2] = uint32_t(n + 1 + count);
    parallelFor(count, [&](size_t from, size_t to) {
        for (size_t t = from; t < to; t++) {
            const auto half = [&](size_t c) { return uint32_t(toHalf(steps[t * 3 + c] * step)); };
            out[(n + 1 + t) * 2] = half(0) | half(1) << 16;
            out[(n + 1 + t) * 2 + 1] = half(2);
        }
    });
    return out;
}

// A .bbsplat's textures, as the renderer takes them: a word a texel, red, green, blue and alpha from the lowest byte up. Each is told from its left neighbor, a row's first from
// the one above it, and a texture's first as it is.
static std::vector<uint32_t> unpackBillboards(const Bytes &bytes, size_t n, size_t side)
{
    const size_t each = side * side, count = n * each;
    std::vector<uint32_t> out((1 + (count + 1) / 2) * 2);
    out[0] = uint32_t(side);
    parallelFor(n, [&](size_t from, size_t to) {
        for (size_t c = 0; c < 4; c++) for (size_t i = from; i < to; i++) {
            uint8_t first = 0, at = 0;
            for (size_t k = 0; k < each; k++) {
                const uint8_t move = bytes[c * count + i * each + k];
                at = k % side ? uint8_t(at + move) : first = uint8_t(first + move);
                out[2 + i * each + k] |= uint32_t(at) << c * 8;
            }
        }
    });
    return out;
}

// A .texgs's splats on its texture, as the renderer takes them (Sink::splatTextures()), with room for the texels after them.
static std::vector<uint32_t> startWrapped(const Bytes &bytes, const std::vector<Gaussian> &splats, size_t side)
{
    const size_t n = splats.size(), from = 1 + n * 7;
    std::vector<uint32_t> out((from + 6 * side * side) * 2);
    out[0] = uint32_t(from);
    out[1] = uint32_t(side);
    parallelFor(n, [&](size_t begin, size_t end) {
        for (size_t i = begin; i < end; i++) {
            const auto two = [&](size_t k) { return uint16_t(bytes[k * 2 * n + i] | bytes[(k * 2 + 1) * n + i] << 8); };
            float *o = reinterpret_cast<float *>(&out[2 + i * 14]);
            // A direction as an octahedron's surface, unfolded to a square.
            double x = two(0) / 65535.0 * 2 - 1, y = two(1) / 65535.0 * 2 - 1;
            const double z = 1 - std::abs(x) - std::abs(y);
            if (z < 0) {
                const double was = x;
                x = (1 - std::abs(y)) * (x < 0 ? -1 : 1);
                y = (1 - std::abs(was)) * (y < 0 ? -1 : 1);
            }
            const double l = std::sqrt(x * x + y * y + z * z);
            o[0] = float(x / l), o[1] = float(y / l), o[2] = float(z / l);
            // The file has the change for a deviation along each of the first two axes.
            const auto [qw, qx, qy, qz] = splats[i].rot;
            const Vec3 axes[2] = {{1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qw * qz), 2 * (qx * qz - qw * qy)}, {2 * (qx * qy - qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qw * qx)}};
            for (size_t row = 0; row < 3; row++)
                for (size_t c = 0; c < 3; c++) {
                    double sum = 0;
                    for (size_t k = 0; k < 2; k++) sum += double(fromHalf(two(2 + k * 3 + row))) / std::exp(splats[i].scale[k]) * axes[k][c];
                    o[3 + row * 3 + c] = float(sum);
                }
            o[12] = float(3 * std::exp(std::max({splats[i].scale[0], splats[i].scale[1], splats[i].scale[2]})));
        }
    });
    return out;
}
// And the texels: each is told from its left neighbor, and a row's first from the first of the row before, through all six faces.
static void fillWrapped(std::vector<uint32_t> &out, const Bytes &bytes, size_t side, double step)
{
    const size_t count = 6 * side * side, from = out[0];
    parallelFor(3, [&](size_t begin, size_t end) {
        for (size_t c = begin; c < end; c++) {
            int32_t first = 0, at = 0;
            // Red and green are halves of one word.
            uint16_t *halves = reinterpret_cast<uint16_t *>(&out[from * 2]) + c;
            for (size_t t = 0; t < count; t++) {
                const uint32_t zigzag = uint32_t(bytes[c * 2 * count + t] | bytes[(c * 2 + 1) * count + t] << 8);
                const int32_t move = int32_t(zigzag >> 1) ^ -int32_t(zigzag & 1);
                at = t % side ? at + move : first = first + move;
                halves[t * 4] = toHalf(at * step);
            }
        }
    }, 1);
}

// Gaussians that antsy-library writes: 2D Gaussian Splatting's flat ones in a .2dgs, GStex's in a .gstex, and Texture-GS's, which aren't quite flat, in a .texgs; and BBSplat's
// billboards in a .bbsplat. Each is a zip of <kind>.json, which says how many there are and what the steps of their values are, splats.bin, a .gstex's or .bbsplat's textures.bin
// or a .texgs's mapping.bin and texture.bin, and then
// harmonics.bin. The README says what's in them. They're drawn in their base colors as soon as those are in.
void loadFlat(ByteSource &source, const std::string &kind, Sink &sink)
{
    const bool wrapped = kind == "texgs", billboards = kind == "bbsplat", textured = kind == "gstex" || wrapped || billboards;
    const std::string header = kind + ".json";
    size_t texels = 0;
    double texelStep = 0;
    // How many texels the sides of a .bbsplat's textures have, or of a .texgs's cube; and the latter's thickness's steps, and its splats until its mapping.bin.
    size_t side = 0;
    double thinLow = 0, thinStep = 0;
    std::vector<Gaussian> own;
    std::vector<uint32_t> onSphere;
    const double t0 = nowMs();
    const std::string &name = source.name;
    ZipReader zip(source);
    size_t n = 0;
    int degree = 0;
    double positionStep = 0, colorLow = 0, colorStep = 0, sizeLow = 0, sizeStep = 0, harmonicSteps[3] = {};
    const auto part = [&](const std::string &file, size_t bytesEach) {
        Bytes bytes = zip.gather();
        sink.check();
        if (n == 0) throw std::runtime_error(name + " has " + file + " before its " + header);
        if (bytes.size() != n * bytesEach) throw std::runtime_error(name + "'s " + file + format(" has %zu bytes, not the %zu of its %zu splats", bytes.size(), n * bytesEach, n));
        return bytes;
    };
    Rows rows;
    Task<std::shared_ptr<Bvh>> tree;
    bool drawn = false, colored = false, painted = false;
    while (zip.next()) {
        const std::string file = zip.file;
        if (file == header) {
            const Bytes bytes = zip.gather();
            const rapidjson::Document d = parseJson(bytes, name + "'s " + header);
            if (text(d, "format") != kind) throw std::runtime_error(name + " isn't a ." + kind);
            if (const uint64_t version = whole(d, "version"); version != 1) throw std::runtime_error(name + " is ." + kind + format(" version %llu; this viewer reads version 1", static_cast<unsigned long long>(version)));
            const uint64_t count = whole(d, "splats"), given = whole(d, "degree");
            if (count == 0) throw std::runtime_error(name + " has no splats");
            if (count > UINT32_MAX / 256) throw std::runtime_error(name + format(" has %llu splats, more than this viewer can draw", static_cast<unsigned long long>(count)));
            if (given > 3) throw std::runtime_error(name + format(" has harmonics of degree %llu; this viewer goes to 3", static_cast<unsigned long long>(given)));
            const Json &colors = need(d, "colors"), &sizes = need(d, "sizes"), &steps = need(d, "harmonicSteps");
            positionStep = number(d, "positionStep");
            colorLow = number(colors, "low"), colorStep = number(colors, "step");
            sizeLow = number(sizes, "low"), sizeStep = number(sizes, "step");
            if (!numbers(steps, given)) throw std::runtime_error(name + "'s harmonicSteps needs a number for each degree");
            for (uint32_t k = 0; k < given; k++) harmonicSteps[k] = steps[k].GetDouble();
            if (wrapped) {
                const uint64_t has = whole(d, "textureSize");
                if (has == 0 || has > 8192) throw std::runtime_error(name + format(" says its texture is %llu texels wide", static_cast<unsigned long long>(has)));
                side = has, texels = 6 * side * side, texelStep = number(d, "texelStep");
                const Json &thickness = need(d, "thickness");
                thinLow = number(thickness, "low"), thinStep = number(thickness, "step");
            } else if (billboards) {
                const uint64_t has = whole(d, "textureSize");
                if (has < 2 || has > 1024) throw std::runtime_error(name + format(" says its textures are %llu texels wide", static_cast<unsigned long long>(has)));
                side = has, texels = count * side * side;
                if (texels > INT32_MAX / 2) throw std::runtime_error(name + format(" has %zu texels, more than this viewer can draw", texels));
            } else if (textured) {
                const uint64_t has = whole(d, "texels");
                if (has < count || has > INT32_MAX / 2) throw std::runtime_error(name + format(" says it has %llu texels", static_cast<unsigned long long>(has)));
                texels = has, texelStep = number(d, "texelStep");
            }
            n = count, degree = int(given);
        } else if (file == "splats.bin") {
            const Bytes b = part(file, wrapped ? 26 : 25);
            const auto at = [&](size_t plane, size_t i) { return uint32_t(b[plane * n + i]); };
            // Each position is a step from the one before it.
            std::vector<double> places(n * 3);
            for (size_t a = 0; a < 3; a++) {
                int64_t sum = 0;
                for (size_t i = 0; i < n; i++) {
                    const uint32_t zigzag = at(a * 4, i) | at(a * 4 + 1, i) << 8 | at(a * 4 + 2, i) << 16 | at(a * 4 + 3, i) << 24;
                    sum += int64_t(zigzag >> 1) ^ -int64_t(zigzag & 1);
                    places[i * 3 + a] = double(sum) * positionStep;
                }
            }
            Rows about = {{"Format", wrapped ? "Texture-GS (.texgs version 1)" : billboards ? "BBSplat (.bbsplat version 1)" : textured ? "GStex (.gstex version 1)" : "2D Gaussian Splatting (.2dgs version 1)"}, {"Harmonics", format("degree %d", degree)}};
            if (textured) about.insert(about.begin() + 1, {"Texels", wrapped ? format("6 × %zu × %zu", side, side) : billboards ? grouped(n) + format(" × %zu × %zu", side, side) : grouped(texels)});
            own.resize(wrapped ? n : 0);
            auto scene = packGaussians(name, size_t(source.total ? source.total : source.got), n, [&](size_t i) {
                Gaussian g{};
                for (size_t c = 0; c < 3; c++) {
                    g.center[c] = places[i * 3 + c];
                    g.dc[c] = colorLow + colorStep * (at(13 + c * 2, i) | at(14 + c * 2, i) << 8);
                }
                g.alpha = at(12, i) / 255.0;
                for (size_t k = 0; k < 2; k++) g.scale[k] = sizeLow + sizeStep * at(19 + k, i);
                if (wrapped) g.scale[2] = thinLow + thinStep * at(25, i);
                // Which of w x y z is largest in the top 2 bits, then the others in order.
                uint32_t packed = at(21, i) | at(22, i) << 8 | at(23, i) << 16 | at(24, i) << 24;
                const size_t largest = packed >> 30;
                double squares = 0;
                for (size_t k = 4; k-- > 0;) {
                    if (k == largest) continue;
                    g.rot[k] = (double(packed & 1023) - 511) / 511 * std::sqrt(0.5);
                    squares += g.rot[k] * g.rot[k];
                    packed >>= 10;
                }
                g.rot[largest] = std::sqrt(std::max(0.0, 1 - squares));
                if (wrapped) own[i] = g;
                return g;
            }, about, t0, !wrapped, true);
            scene->billboards = billboards;
            rows = scene->rows;
            sink.check();
            tree = Task<std::shared_ptr<Bvh>>([scene, &sink] { return buildBvh(*scene, scene->capacity, [&sink] { sink.check(); }); });
            sink.begin(scene);
            drawn = true;
            if (textured) sink.stage("Adding the textures", 0.5);
            else if (degree > 0) sink.stage("Adding the colors that change with the view", 0.5);
        } else if (file == "textures.bin" && kind == "gstex") {
            if (!drawn) throw std::runtime_error(name + " has textures.bin before its splats.bin");
            const Bytes b = zip.gather();
            sink.check();
            const size_t needs = n * 8 + texels * 6;
            if (b.size() != needs) throw std::runtime_error(name + format("'s textures.bin has %zu bytes, not the %zu of its %zu splats", b.size(), needs, n) + format(" and %zu texels", texels));
            sink.splatTextures(unpackTextures(name, b, n, texels, texelStep));
            painted = true;
        } else if (file == "textures.bin" && billboards) {
            if (!drawn) throw std::runtime_error(name + " has textures.bin before its splats.bin");
            sink.splatTextures(unpackBillboards(part(file, side * side * 4), n, side));
            painted = true;
        } else if (file == "mapping.bin" && wrapped) {
            if (!drawn) throw std::runtime_error(name + " has mapping.bin before its splats.bin");
            onSphere = startWrapped(part(file, 16), own, side);
            own = {};
        } else if (file == "texture.bin" && wrapped) {
            if (onSphere.empty()) throw std::runtime_error(name + " has texture.bin before its mapping.bin");
            const Bytes b = zip.gather();
            sink.check();
            if (b.size() != texels * 6) throw std::runtime_error(name + format("'s texture.bin has %zu bytes, not the %zu of its 6 x %zu x %zu texels", b.size(), texels * 6, side, side));
            fillWrapped(onSphere, b, side, texelStep);
            sink.splatTextures(std::move(onSphere));
            painted = true;
        } else if (file == "harmonics.bin" && degree > 0) {
            if (!drawn) throw std::runtime_error(name + " has harmonics.bin before its splats.bin");
            const Bytes b = part(file, size_t((degree + 1) * (degree + 1) - 1) * 3);
            sink.splatHarmonics(degree, shTexelsOf(degree), packHarmonics(n, degree, [&](size_t i, size_t basis, size_t c) {
                return harmonicSteps[basis < 4 ? 0 : basis < 9 ? 1 : 2] * (int(b[((basis - 1) * 3 + c) * n + i]) - 128);
            }));
            colored = true;
        }
    }
    if (!drawn) throw std::runtime_error(name + " has no " + (n ? "splats.bin" : header));
    if (textured && !painted) throw std::runtime_error(name + " has no " + (!wrapped ? "textures.bin" : own.empty() ? "texture.bin" : "mapping.bin"));
    if (degree > 0 && !colored) throw std::runtime_error(name + " has no harmonics.bin");
    const double decoded = nowMs() - t0;
    sink.tree(tree.get());
    sink.finished(rows, decoded, -1);
}
} // namespace soupy
