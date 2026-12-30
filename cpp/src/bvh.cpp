#include "bvh.hpp"

#include <limits>

namespace soupy
{
// How far a Gaussian shows, in sigmas: its alpha is under 1/255 from there on, even with Opacity at 2.
constexpr double SplatReach = 3.6;
constexpr float Inf = std::numeric_limits<float>::infinity();

namespace
{
struct Builder {
    const float *c;
    Bvh &tree;
    size_t n;
    std::vector<float> past, size, keys;
    const std::function<void()> &check;

    // Puts the items from a to b that come before the one at m, by `by`, before it, and the rest after (quickselect).
    void part(size_t a, size_t b, size_t m, const float *by, size_t stride)
    {
        uint32_t *items = tree.items.data();
        for (size_t i = a; i < b; i++) keys[i] = by[items[i] * stride]; // kept beside the items: looking them up each time is slower
        auto l = std::ptrdiff_t(a), r = std::ptrdiff_t(b) - 1;
        while (l < r) {
            const float pivot = keys[size_t((l + r) >> 1)];
            std::ptrdiff_t i = l, j = r;
            while (i <= j) {
                while (keys[size_t(i)] < pivot) i++;
                while (keys[size_t(j)] > pivot) j--;
                if (i <= j) {
                    std::swap(items[i], items[j]);
                    std::swap(keys[size_t(i++)], keys[size_t(j--)]);
                }
            }
            if (std::ptrdiff_t(m) <= j) r = j;
            else if (std::ptrdiff_t(m) >= i) l = i;
            else break;
        }
    }

    // Of the leaves from first to last.
    void build(size_t node, size_t first, size_t last)
    {
        const size_t a = first * LeafSize, b = std::min(n, last * LeafSize);
        float *box = &tree.boxes[node * 9];
        if (last - first == 1) {
            for (size_t k = 0; k < 3; k++) box[k] = Inf, box[3 + k] = -Inf, box[6 + k] = 0;
            for (size_t i = a; i < b; i++) {
                const size_t p = size_t(tree.items[i]) * 3;
                for (size_t k = 0; k < 3; k++) {
                    box[k] = std::min(box[k], c[p + k]);
                    box[3 + k] = std::max(box[3 + k], c[p + k]);
                    box[6 + k] = std::max(box[6 + k], past[p + k]);
                }
            }
            return;
        }
        if (check && last - first > 64) check();
        // Halved across its longest axis, or by size if they differ by more than that: a large one would have its whole leaf drawn.
        double low[4], high[4];
        std::fill_n(low, 4, Inf);
        std::fill_n(high, 4, -Inf);
        for (size_t i = a; i < b; i++) {
            const size_t p = tree.items[i];
            for (size_t k = 0; k < 4; k++) {
                const double x = k < 3 ? c[p * 3 + k] : size[p];
                if (x < low[k]) low[k] = x;
                if (x > high[k]) high[k] = x;
            }
        }
        size_t axis = 0;
        for (size_t k = 1; k < 4; k++) if (high[k] - low[k] > high[axis] - low[axis]) axis = k;
        const size_t middle = first + ((last - first + 1) >> 1);
        if (axis < 3) part(a, b, middle * LeafSize, c + axis, 3);
        else part(a, b, middle * LeafSize, size.data(), 1);
        const size_t left = node + 1, right = node + 2 * (middle - first);
        // The halves have nothing in common, so another thread may build one, and the tree is the same.
        if (last - first > 32 && threads() > 1) {
            Task<bool> other([=, this] {
                build(left, first, middle);
                return true;
            });
            build(right, middle, last);
            other.get();
        } else {
            build(left, first, middle);
            build(right, middle, last);
        }
        const float *l = &tree.boxes[left * 9], *r = &tree.boxes[right * 9];
        for (size_t k = 0; k < 9; k++) box[k] = k < 3 ? std::min(l[k], r[k]) : std::max(l[k], r[k]);
    }
};
} // namespace

std::shared_ptr<Bvh> buildBvh(const Scene &s, uint32_t count, const std::function<void()> &check)
{
    auto tree = std::make_shared<Bvh>();
    const size_t n = count;
    Builder b{s.centers.data(), *tree, n, std::vector<float>(n * 3), std::vector<float>(n), std::vector<float>(n), check};
    tree->items.resize(n);
    tree->blocks = uint32_t((n + LeafSize - 1) / LeafSize);
    tree->boxes.resize(tree->blocks ? (2 * size_t(tree->blocks) - 1) * 9 : 0);
    parallelFor(n, [&](size_t from, size_t to) {
        for (size_t p = from; p < to; p++) {
            tree->items[p] = uint32_t(p);
            for (size_t k = 0; k < 3; k++) {
                // Two corners from the center, whose opposites are the other two; or a deviation, the root of the covariance's diagonal.
                static constexpr size_t Diagonal[] = {4, 7, 9};
                const double e = s.kind == Kind::Soup ? std::max(std::abs(s.poly[p * 24 + 4 + k]), std::abs(s.poly[p * 24 + 8 + k]))
                                                      : std::sqrt(std::max(0.0, double(s.splat[p * 16 + Diagonal[k]]))) * SplatReach;
                b.past[p * 3 + k] = float(e);
                b.size[p] = float(std::max(double(b.size[p]), 2 * e));
            }
        }
    });
    if (tree->blocks) b.build(0, 0, tree->blocks);
    return tree;
}

void visibleLeaves(const Scene &s, const View &v, bool nearFirst, Leaves &out)
{
    const Bvh &tree = *s.bvh;
    const std::vector<float> &boxes = tree.boxes;
    const uint32_t all = tree.blocks;
    const bool soup = s.kind == Kind::Soup;
    const auto [fx, fy, cx, cy] = v.lens;
    const double outline = v.outline ? 1 : 0, W = v.W, H = v.H;
    // Past the picture's edges, in pixels, for the blur and the pixels' own size; and past the quads' edges or the ellipses', in world units.
    const double margin = 4 * std::sqrt(v.blur) + 4 + outline * v.linePixels;
    const double reach = (soup ? 1.5 * v.sigma * (v.exponent == 0 ? 2.6 : std::pow(9, 1 / v.exponent)) : 0) + outline * 2 * v.lineWidth;
    // Each side's plane through the eye: how far inside a center is, and by how much its reach makes up for being outside.
    std::array<std::array<double, 7>, 5> planes;
    const auto side = [&](size_t axis, double sign, double f, double edge, double across) {
        const double slope = (edge + margin) / f;
        const Vec3 along = row(v.R, int(axis)) * sign, forward = row(v.R, 2), n = along + forward * slope;
        // A Gaussian's shape on the screen is taken at its center, up to 1.3 times as far out as the edge is (the shaders' limX and limY).
        const double most = 1.3 * std::max(edge, across - edge) / f;
        std::array<double, 7> p{n[0], n[1], n[2], sign * v.T[axis] + slope * v.T[2] + reach * length(n)};
        for (size_t k = 0; k < 3; k++) p[4 + k] = soup ? std::abs(n[k]) : std::max(std::abs(n[k]), std::abs(along[k] + most * forward[k]));
        return p;
    };
    planes[0] = side(0, 1, fx, cx, W);
    planes[1] = side(0, -1, fx, W - cx, W);
    planes[2] = side(1, 1, fy, cy, H);
    planes[3] = side(1, -1, fy, H - cy, H);
    planes[4] = {v.R[6], v.R[7], v.R[8], v.T[2], 0, 0, 0}; // behind the eye
    out.leaves.clear();
    bool isShort = false;
    const auto sizeOf = [&](size_t o) { return double(boxes[o + 6]) + boxes[o + 7] + boxes[o + 8]; };
    const auto visit = [&](const auto &self, size_t node, uint32_t first, uint32_t last, bool inside) -> void {
        const size_t o = node * 9;
        if (!inside) {
            inside = true;
            for (const auto &p : planes) {
                double most = p[3], least = p[3];
                for (size_t k = 0; k < 3; k++) {
                    const double a = p[k] * boxes[o + k], b = p[k] * boxes[o + 3 + k];
                    most += std::max(a, b) + p[4 + k] * boxes[o + 6 + k];
                    least += std::min(a, b);
                }
                if (most < 0) return;
                if (least < 0) inside = false;
            }
        }
        if (last - first == 1) {
            if (first == all - 1) isShort = true;
            else out.leaves.push_back(first);
            return;
        }
        const uint32_t middle = first + ((last - first + 1) >> 1);
        const size_t left = node + 1, right = node + 2 * size_t(middle - first), l = left * 9, r = right * 9;
        double depth = 0; // how much farther the second half's middle is
        if (nearFirst && sizeOf(r) < 3 * sizeOf(l)) for (size_t k = 0; k < 3; k++) depth += v.R[6 + k] * (double(boxes[r + k]) + boxes[r + 3 + k] - boxes[l + k] - boxes[l + 3 + k]);
        if (depth < 0) self(self, right, middle, last, inside);
        self(self, left, first, middle, inside);
        if (!(depth < 0)) self(self, right, middle, last, inside);
    };
    if (all) visit(visit, 0, 0, all, false);
    out.count = uint32_t(out.leaves.size()) * LeafSize;
    if (isShort) {
        out.leaves.push_back(all - 1);
        out.count += uint32_t(tree.items.size()) - (all - 1) * LeafSize;
    }
}
} // namespace soupy
