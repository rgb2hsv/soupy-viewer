// A capture's cameras: where they are together, and their frustums.
#include "capture.hpp"

#include <limits>
#include <numeric>

namespace soupy
{
static double middleOf(std::vector<double> v)
{
    std::sort(v.begin(), v.end());
    return v[v.size() / 2];
}

double medianSpacing(const std::vector<Photo> &list)
{
    const size_t every = (list.size() + 1999) / 2000;
    std::vector<Vec3> some;
    for (size_t i = 0; i < list.size(); i += std::max<size_t>(1, every)) some.push_back(list[i].center);
    if (some.size() < 2) return 0;
    std::vector<double> nearest;
    for (size_t a = 0; a < some.size(); a++) {
        double least = std::numeric_limits<double>::infinity();
        for (size_t b = 0; b < some.size(); b++) if (a != b) least = std::min(least, length(some[a] - some[b]));
        nearest.push_back(least);
    }
    return middleOf(std::move(nearest));
}

// By Jacobi rotations.
void symmetricEigen(const Mat3 &M, Vec3 &values, std::array<Vec3, 3> &vectors)
{
    Mat3 A = M, E = {1, 0, 0, 0, 1, 0, 0, 0, 1};
    for (int step = 0; step < 60; step++) {
        size_t p = 0, q = 1;
        for (const auto &[a, b] : {std::pair<size_t, size_t>{0, 2}, {1, 2}}) if (std::abs(A[a * 3 + b]) > std::abs(A[p * 3 + q])) p = a, q = b;
        if (std::abs(A[p * 3 + q]) <= 1e-15 * (std::abs(A[0]) + std::abs(A[4]) + std::abs(A[8]))) break;
        const double theta = (A[q * 4] - A[p * 4]) / (2 * A[p * 3 + q]), t = (theta < 0 ? -1 : 1) / (std::abs(theta) + std::sqrt(theta * theta + 1));
        const double c = 1 / std::sqrt(t * t + 1), s = t * c;
        const auto turn = [&](double &x, double &y) {
            const double a = x, b = y;
            x = c * a - s * b;
            y = s * a + c * b;
        };
        for (size_t k = 0; k < 3; k++) turn(A[k * 3 + p], A[k * 3 + q]);
        for (size_t k = 0; k < 3; k++) turn(A[p * 3 + k], A[q * 3 + k]);
        for (size_t k = 0; k < 3; k++) turn(E[k * 3 + p], E[k * 3 + q]);
    }
    std::array<size_t, 3> at{0, 1, 2};
    std::stable_sort(at.begin(), at.end(), [&](size_t a, size_t b) { return A[a * 4] < A[b * 4]; });
    for (size_t i = 0; i < 3; i++) values[i] = A[at[i] * 4], vectors[i] = {E[at[i]], E[3 + at[i]], E[6 + at[i]]};
}

std::array<Vec3, 2> basisOf(const Vec3 &up)
{
    const Vec3 any = std::abs(up[0]) < 0.9 ? Vec3{1, 0, 0} : Vec3{0, 1, 0}, e0 = unit(cross(up, any));
    return {e0, cross(up, e0)};
}

// The point nearest to every camera's viewing axis, in least squares, and the normal of the plane they look along, the direction most
// nearly across all of the views, on the side of the cameras' up. Then the cameras' median distance from that point and pitch
// above the plane, which the orbit keeps. A pose from the file gives the point and the normal instead.
static void frameCameras(Capture &c)
{
    Mat3 A{}, views{};
    Vec3 b{}, middle{}, up{};
    for (const Photo &p : c.list) {
        const Vec3 v = unit(p.forward);
        for (size_t i = 0; i < 3; i++) for (size_t j = 0; j < 3; j++) {
            views[i * 3 + j] += v[i] * v[j];
            A[i * 3 + j] += (i == j ? 1 : 0) - v[i] * v[j];
        }
        b = b + (p.center - v * dot(v, p.center));
        middle = middle + p.center * (1.0 / double(c.list.size()));
        up = up - p.down;
    }
    // Parallel axes meet nowhere: a small ridge toward the centers' mean picks the middle along them.
    const double ridge = 1e-9 * (A[0] + A[4] + A[8]);
    for (size_t i = 0; i < 3; i++) A[i * 4] += ridge;
    b = b + middle * ridge;
    const std::array<Vec3, 3> across{cross(row(A, 1), row(A, 2)), cross(row(A, 2), row(A, 0)), cross(row(A, 0), row(A, 1))};
    const double det = dot(row(A, 0), across[0]);
    for (size_t i = 0; i < 3; i++) c.center[i] = (across[0][i] * b[0] + across[1][i] * b[1] + across[2][i] * b[2]) / det;
    // Views that all point about one way leave the normal open (the two least spreads tie, within 10% of the total): then
    // it's the cameras' up, taken across the views.
    Vec3 values;
    std::array<Vec3, 3> vectors;
    symmetricEigen(views, values, vectors);
    c.normal = vectors[0];
    if (values[1] - values[0] < 0.1 * (values[0] + values[1] + values[2])) {
        const Vec3 flat = vectors[0] * dot(vectors[0], up) + vectors[1] * dot(vectors[1], up);
        if (length(flat) > 1e-6 * length(up)) c.normal = unit(flat);
    }
    if (dot(c.normal, up) < 0) c.normal = c.normal * -1;
    if (c.pose) c.center = c.pose->center, c.normal = c.pose->up;
    std::vector<double> distances, pitches;
    for (const Photo &p : c.list) distances.push_back(length(p.center - c.center));
    const double typical = middleOf(distances), most = *std::max_element(distances.begin(), distances.end());
    // One camera, or several that look out from one point, have the center at their own, but for rounding: no distance.
    const bool apart = typical > 1e-6 * std::max(length(middle), most);
    c.distance = apart ? typical : 0;
    for (size_t i = 0; i < c.list.size(); i++)
        pitches.push_back(apart && distances[i] > 0 ? std::asin(std::clamp(dot(c.list[i].center - c.center, c.normal) / distances[i], -1.0, 1.0)) : 0);
    c.pitch = middleOf(std::move(pitches));
}

Capture captureOf(std::vector<Photo> list, std::optional<ScenePose> pose)
{
    Capture c;
    c.list = std::move(list);
    c.pose = pose;
    frameCameras(c);
    Vec3 low = c.center, high = c.center;
    for (const Photo &p : c.list) {
        for (size_t a = 0; a < 3; a++) low[a] = std::min(low[a], p.center[a]), high[a] = std::max(high[a], p.center[a]);
        c.ranges += p.near && p.far;
    }
    c.size = c.distance ? length(high - low) : 1;
    c.spacing = medianSpacing(c.list);
    return c;
}

std::vector<float> captureOverlay(const Capture &c, double depth, bool frustums, bool ranged, bool orbit)
{
    std::vector<float> out;
    const Vec3 Frustum{1, 0.8, 0.2}, Center{0.15, 0.45, 1}, Orbit{0.3, 0.9, 0.5};
    const auto add = [&](const Vec3 &a, double radius, const Vec3 &b, const Vec3 &color) {
        for (const double v : {a[0], a[1], a[2], radius, b[0], b[1], b[2], color[0], color[1], color[2]}) out.push_back(float(v));
    };
    const auto line = [&](const Vec3 &a, const Vec3 &b, const Vec3 &color) { add(a, 0, b, color); };
    if (frustums) {
        const double radius = 0.08 * std::min(depth, c.spacing ? 1.5 * c.spacing : depth);
        for (const Photo &p : c.list) {
            const auto at = [&](double u, double v, double d) { return p.center + (p.right * ((u - p.cx) / p.fx * d) + p.down * ((v - p.cy) / p.fy * d) + p.forward * d); };
            const double w = p.width, h = p.height;
            const auto image = [&](double d) { return std::array<Vec3, 4>{at(0, 0, d), at(w, 0, d), at(w, h, d), at(0, h, d)}; };
            const bool both = ranged && p.near && p.far;
            const double top = both ? *p.near : depth;
            const auto near = image(top), far = both ? image(*p.far) : near;
            add(p.center, radius, p.center, Center);
            for (size_t k = 0; k < 4; k++) {
                line(near[k], near[(k + 1) % 4], Frustum);
                if (both) line(far[k], far[(k + 1) % 4], Frustum);
                line(near[k], both ? far[k] : p.center, Frustum);
            }
            // Up: a triangle over the image's top edge.
            const Vec3 left = at(0.3 * w, -0.06 * h, top), right = at(0.7 * w, -0.06 * h, top), tip = at(0.5 * w, -0.3 * h, top);
            line(left, right, Frustum);
            line(right, tip, Frustum);
            line(tip, left, Frustum);
        }
    }
    if (orbit && c.distance) {
        // Where Orbit goes; while it does, the eye is on this circle.
        const auto [e0, e1] = basisOf(c.normal);
        const auto around = [&](int k) {
            return c.center + ((e0 * std::cos(k * Pi / 64) + e1 * std::sin(k * Pi / 64)) * std::cos(c.pitch) + c.normal * std::sin(c.pitch)) * c.distance;
        };
        for (int k = 0; k < 128; k++) line(around(k), around(k + 1), Orbit);
    }
    return out;
}
} // namespace soupy
