#include "scene.hpp"

namespace soupy
{
// The middle of the centers and the box of their middle 98% (so strays don't push the view out), from at most 200,000.
Bounds boundsOf(const Scene &s)
{
    const size_t n = s.count, every = std::max<size_t>(1, n / 200000), m = (n + every - 1) / every;
    Bounds b;
    if (!m) return b;
    std::vector<float> v(m);
    for (size_t a = 0; a < 3; a++) {
        for (size_t k = 0; k < m; k++) v[k] = s.centers[k * every * 3 + a];
        std::sort(v.begin(), v.end());
        b.low[a] = v[size_t(double(m) * 0.01)];
        b.high[a] = v[std::min(m - 1, size_t(double(m) * 0.99))];
        b.mid[a] = v[m / 2];
    }
    const double size = length(b.high - b.low);
    b.size = size > 0 ? size : 1;
    return b;
}

// A typical quad's side, Gaussian size (the root of its covariance's trace) or mesh edge: the median of up to 20,000.
// For points, the spacing they'd have spread over a surface as wide as the scene (its box's diagonal over the root of
// their number): finding neighbors would take longer than the rest of the load.
double featureSize(const Scene &s)
{
    const auto some = [](double v) { return v > 0 ? v : 1e-3; };
    if (s.kind == Kind::Meshlets || s.kind == Kind::Model || s.kind == Kind::Volume) return some(s.feature);
    if (s.kind == Kind::Points) return some(s.bounds->size / std::sqrt(double(std::max(1u, s.count))));
    const size_t n = s.kind == Kind::Mesh ? s.corners / 3 : s.count, every = std::max<size_t>(1, n / 20000);
    std::vector<double> v;
    for (size_t i = 0; i < n; i += every) {
        if (s.kind == Kind::Soup) {
            const float *p = &s.poly[i * 24];
            v.push_back(std::hypot(double(p[8]) - p[4], double(p[9]) - p[5], double(p[10]) - p[6]));
        } else if (s.kind == Kind::Splats) {
            const float *p = &s.splat[i * 16];
            v.push_back(std::sqrt(std::max(0.0, double(p[4]) + p[7] + p[9])));
        } else {
            const float *p = &s.position[i * 9];
            v.push_back(std::hypot(double(p[3]) - p[0], double(p[4]) - p[1], double(p[5]) - p[2]));
        }
    }
    if (v.empty()) return 1e-3;
    std::nth_element(v.begin(), v.begin() + std::ptrdiff_t(v.size() / 2), v.end());
    return some(v[v.size() / 2]);
}

// The 2nd and 98th percentiles of the centers in front.
std::array<double, 2> depthRange(const Scene &s, const Mat3 &R, const Vec3 &T)
{
    const size_t every = std::max<size_t>(1, s.count / 8192);
    std::vector<double> z;
    for (size_t p = 0; p < s.count; p += every) {
        const double d = R[6] * s.centers[p * 3] + R[7] * s.centers[p * 3 + 1] + R[8] * s.centers[p * 3 + 2] + T[2];
        if (d > 0.01) z.push_back(d);
    }
    if (z.size() < 2) return {0, 1};
    std::sort(z.begin(), z.end());
    return {z[size_t(double(z.size()) * 0.02)], z[size_t(double(z.size()) * 0.98)]};
}
} // namespace soupy
