#pragma once
// Gaussians as the renderer takes them.
#include "half.hpp"
#include "ply.hpp"

namespace soupy
{
// What a file gives of one Gaussian.
struct Gaussian {
    Vec3 center;
    double alpha;
    Vec3 dc, scale;            // scales are logs
    std::array<double, 4> rot; // w x y z, of any length
};
// 2DGS's Gaussians have no third size. One of its others can be next to nothing, whose square has to be a float yet.
constexpr double LeastSide = 1e-12;

// The harmonics' room a Gaussian of a degree takes: 8 halves a texel.
inline uint32_t shTexelsOf(int degree) { return uint32_t(std::max(1, (((degree + 1) * (degree + 1) - 1) * 3 + 7) / 8)); }

// n Gaussians without their harmonics (degree 0): each in its own base color from every side. of(i) gives one.
template <class Of>
std::shared_ptr<Scene> packGaussians(const std::string &name, size_t size, size_t n, Of &&of, const Rows &about, double t0, bool flat = false, bool thirdIsNormal = false)
{
    auto scene = std::make_shared<Scene>();
    scene->kind = Kind::Splats;
    scene->name = name;
    scene->count = scene->capacity = uint32_t(n);
    scene->flat = flat;
    scene->splat.resize(n * 16);
    scene->centers.resize(n * 3);
    std::atomic<double> opacitySum = 0;
    parallelFor(n, [&](size_t from, size_t to) {
        double sum = 0;
        for (size_t i = from; i < to; i++) {
            const Gaussian g = of(i);
            sum += g.alpha;
            const double l = std::sqrt(g.rot[0] * g.rot[0] + g.rot[1] * g.rot[1] + g.rot[2] * g.rot[2] + g.rot[3] * g.rot[3]), ql = l > 0 ? l : 1;
            const double qw = g.rot[0] / ql, qx = g.rot[1] / ql, qy = g.rot[2] / ql, qz = g.rot[3] / ql;
            const Mat3 R = {1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy), 2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx),
                2 * (qx * qz - qw * qy), 2 * (qy * qz + qw * qx), 1 - 2 * (qx * qx + qy * qy)};
            Vec3 s = {std::exp(g.scale[0]), std::exp(g.scale[1]), std::exp(g.scale[2])};
            if (flat) s = {std::max(s[0], LeastSide), std::max(s[1], LeastSide), 0};
            const auto cov = [&](size_t a, size_t b) {
                return R[a * 3] * R[b * 3] * s[0] * s[0] + R[a * 3 + 1] * R[b * 3 + 1] * s[1] * s[1] + R[a * 3 + 2] * R[b * 3 + 2] * s[2] * s[2];
            };
            const size_t thin = flat || thirdIsNormal ? 2 : s[0] <= s[1] && s[0] <= s[2] ? 0 : s[1] <= s[2] ? 1 : 2; // its normal: the shortest axis, if it isn't known which
            constexpr double C0 = 0.28209479177387814;
            const std::array<double, 6> shape = flat ? std::array<double, 6>{R[0] * s[0], R[3] * s[0], R[6] * s[0], R[1] * s[1], R[4] * s[1], R[7] * s[1]}
                                                     : std::array<double, 6>{cov(0, 0), cov(0, 1), cov(0, 2), cov(1, 1), cov(1, 2), cov(2, 2)};
            const double texels[16] = {g.center[0], g.center[1], g.center[2], g.alpha, shape[0], shape[1], shape[2], shape[3], shape[4], shape[5], R[thin], R[3 + thin],
                0.5 + C0 * g.dc[0], 0.5 + C0 * g.dc[1], 0.5 + C0 * g.dc[2], R[6 + thin]};
            for (size_t k = 0; k < 16; k++) scene->splat[i * 16 + k] = float(texels[k]);
            for (size_t a = 0; a < 3; a++) scene->centers[i * 3 + a] = float(g.center[a]);
        }
        opacitySum += sum;
    });
    scene->shHalf.assign(n * 4, 0);
    scene->rows = {{"File", name}, {"Size", megabytes(double(size))}, {"Gaussians", grouped(n)}};
    scene->rows.insert(scene->rows.end(), about.begin(), about.end());
    scene->rows.emplace_back("Mean opacity", format("%.3f", opacitySum / double(n)));
    scene->decodeMs = nowMs() - t0;
    return scene;
}

// Their harmonics to a degree, from rest(i, basis from 1, channel).
template <class Rest>
std::vector<uint32_t> packHarmonics(size_t n, int degree, Rest &&rest)
{
    const size_t texels = shTexelsOf(degree), bases = size_t((degree + 1) * (degree + 1));
    std::vector<uint32_t> out(n * texels * 4);
    parallelFor(n, [&](size_t from, size_t to) {
        for (size_t i = from; i < to; i++)
            for (size_t b = 1; b < bases; b++)
                for (size_t c = 0; c < 3; c++) {
                    const size_t k = (b - 1) * 3 + c;
                    out[i * texels * 4 + k / 2] |= uint32_t(toHalf(rest(i, b, c))) << (k % 2 * 16);
                }
    });
    return out;
}
} // namespace soupy
