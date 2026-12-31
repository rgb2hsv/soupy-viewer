#pragma once
// What the tests share: counting checks, and making small files.
#include "bytes.hpp"

#include <cstdlib>
#include <fstream>
#include <iostream>
#include <random>
#include <sstream>

namespace soupy
{
constexpr int SkipCode = 77; // what ctest takes for a test that couldn't run
inline int checksDone = 0, checksFailed = 0;
inline bool check(bool ok, const std::string &what, const std::string &detail = "")
{
    checksDone++;
    if (!ok) checksFailed++, std::cout << "FAILED: " << what << (detail.empty() ? "" : " (" + detail + ")") << std::endl;
    return ok;
}
inline int report(const char *name)
{
    std::cout << name << ": " << (checksFailed ? "FAILED" : "passed") << " (" << checksDone << " checks)" << std::endl;
    return checksFailed ? 1 : 0;
}
// What it throws says; empty if it doesn't.
template <class Fn> std::string errorOf(Fn &&fn)
{
    try {
        fn();
    } catch (const std::runtime_error &e) {
        return e.what();
    }
    return "";
}
inline bool has(const std::string &s, const char *part) { return s.find(part) != std::string::npos; }

inline std::string fixture(const std::string &name) { return std::string(SOUPY_FIXTURES) + "/" + name; }
inline Bytes fileBytes(const std::string &path) { return fromDisk(path, nameOf(path))->all(); }
inline Bytes bytesOf(const std::string &text) { return {text.begin(), text.end()}; }

// A folder of its own, gone at the end.
class Folder
{
  public:
    Folder() : at(std::filesystem::temp_directory_path() / ("soupy-test-" + std::to_string(std::random_device()())))
    {
        std::filesystem::create_directories(at);
    }
    ~Folder()
    {
        std::error_code ignored;
        std::filesystem::remove_all(at, ignored);
    }
    std::string path(const std::string &name) const { return textOf(at / pathOf(name)); }
    std::string write(const std::string &name, const std::string &text) const
    {
        const std::filesystem::path to = at / pathOf(name);
        std::filesystem::create_directories(to.parent_path());
        std::ofstream(to, std::ios::binary) << text;
        return textOf(to);
    }

  private:
    std::filesystem::path at;
};

// The same numbers on every system, unlike std::uniform_real_distribution's.
class Random
{
  public:
    double operator()() { return double(engine()) / 4294967296.0; } // from 0 to under 1
    double spread(double size) { return (operator()() - 0.5) * 2 * size; }
    size_t below(size_t n) { return size_t(operator()() * double(n)); }

  private:
    std::mt19937 engine{7};
};

// A zip whose files aren't compressed.
inline std::string zipOf(const std::vector<std::pair<std::string, std::string>> &files)
{
    std::string out, directory;
    const auto number = [](std::string &to, uint32_t v, int bytes) { for (int k = 0; k < bytes; k++) to += char(v >> (8 * k)); };
    for (const auto &[name, data] : files) {
        const uint32_t at = uint32_t(out.size());
        const auto header = [&](std::string &to, bool local) {
            number(to, local ? 0x04034b50 : 0x02014b50, 4);
            if (!local) number(to, 20, 2);
            number(to, 20, 2), number(to, 0, 4), number(to, 0, 4), number(to, 0, 4); // flags and method, time, checksum
            number(to, uint32_t(data.size()), 4), number(to, uint32_t(data.size()), 4), number(to, uint32_t(name.size()), 2), number(to, 0, 2);
            if (!local) number(to, 0, 6), number(to, 0, 4), number(to, at, 4);
            to += name;
        };
        header(out, true);
        out += data;
        header(directory, false);
    }
    const uint32_t start = uint32_t(out.size());
    out += directory;
    number(out, 0x06054b50, 4), number(out, 0, 4), number(out, uint32_t(files.size()), 2), number(out, uint32_t(files.size()), 2);
    number(out, uint32_t(directory.size()), 4), number(out, start, 4), number(out, 0, 2);
    return out;
}

constexpr double C0 = 0.28209479177387814;

struct Quad {
    Vec3 center, a, b; // to the middles of two of its sides
    Vec3 color{0.5, 0.5, 0.5};
    double opacity = 12; // before the sigmoid
};
inline std::string plyOf(const std::vector<Quad> &quads)
{
    std::ostringstream s;
    s << "ply\nformat ascii 1.0\nelement soup_info 1\n";
    const char *info[] = {"grid", "grid_sides", "sh_degree", "exponent", "grid_reach", "scene_units", "step"};
    for (const char *k : info) s << "property float " << k << "\n";
    s << "element polygon " << quads.size() << "\n";
    for (int k = 0; k < 4; k++) for (const char c : {'x', 'y', 'z'}) s << "property float " << c << k << "\n";
    s << "property float log_sigma\nproperty float opacity\nproperty float f_dc_0\nproperty float f_dc_1\nproperty float f_dc_2\nend_header\n1 1 0 2 0 1 0\n";
    s.precision(9);
    for (const Quad &q : quads) {
        for (const auto &[i, j] : {std::pair{-1, -1}, {1, -1}, {1, 1}, {-1, 1}}) for (size_t k = 0; k < 3; k++) s << q.center[k] + i * q.a[k] + j * q.b[k] << " ";
        s << std::log(0.02) << " " << q.opacity;
        for (const double c : q.color) s << " " << (c - 0.5) / C0;
        s << "\n";
    }
    return s.str();
}
struct Gaussian {
    Vec3 center;
    double size = 0.1;
    Vec3 color{0.5, 0.5, 0.5};
    double opacity = 12;
    Vec3 stretch{1, 1, 1};
    std::array<double, 4> rotation{1, 0, 0, 0};
};
// Flat, as 2D Gaussian Splatting has them: without a third size.
inline std::string plyOf(const std::vector<Gaussian> &splats, bool flat = false)
{
    std::ostringstream s;
    s << "ply\nformat ascii 1.0\nelement vertex " << splats.size() << "\n";
    for (const char *k : {"x", "y", "z", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3", "opacity", "f_dc_0", "f_dc_1", "f_dc_2"}) if (!flat || std::string(k) != "scale_2") s << "property float " << k << "\n";
    s << "end_header\n";
    s.precision(9);
    for (const Gaussian &g : splats) {
        s << g.center[0] << " " << g.center[1] << " " << g.center[2];
        for (size_t k = 0; k < (flat ? 2 : 3); k++) s << " " << std::log(g.size * g.stretch[k]);
        for (const double k : g.rotation) s << " " << k;
        s << " " << g.opacity;
        for (const double c : g.color) s << " " << (c - 0.5) / C0;
        s << "\n";
    }
    return s.str();
}
inline std::vector<Quad> manyQuads(size_t n, double across = 10)
{
    Random random;
    std::vector<Quad> out;
    const auto spread = [&](double size) { return Vec3{random.spread(size), random.spread(size), random.spread(size)}; };
    for (size_t k = 0; k < n; k++) {
        const double size = k % 50 == 0 ? 2 : k % 10 == 0 ? 0.5 : 0.2;
        const Vec3 center = spread(across), a = spread(size), b = spread(size), color{random(), random(), random()};
        out.push_back({center, a, b, color, random.spread(3)});
    }
    return out;
}
inline std::vector<Gaussian> manyGaussians(size_t n, double across = 10)
{
    Random random;
    std::vector<Gaussian> out;
    for (size_t k = 0; k < n; k++) {
        const Vec3 center{random.spread(across), random.spread(across), random.spread(across)}, color{random(), random(), random()}, stretch{1, 0.1 + random(), 0.05 + random()};
        out.push_back({center, k % 50 == 0 ? 1.5 : 0.15, color, random.spread(3), stretch, {random.spread(1), random.spread(1), random.spread(1), random.spread(1)}});
    }
    return out;
}
const std::string TrianglePly = "ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n1 2 3\n2 2 3\n1 3 3\n3 0 1 2\n";
} // namespace soupy
