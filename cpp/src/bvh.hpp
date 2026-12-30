#pragma once
// A tree of boxes around a scene's quads or Gaussians, made once they're loaded, so that those out of view are neither sorted nor drawn.
#include "view.hpp"

namespace soupy
{
// How many are in a leaf: as many as the sort takes in a block, so that a list of leaves is all it needs. The last leaf can have fewer.
constexpr uint32_t LeafSize = 256;

struct Bvh {
    std::vector<uint32_t> items; // by leaf
    uint32_t blocks = 0;         // leaves
    // A node is followed by its first half's nodes, then its second half's: 9 numbers each, their centers' least and most, and the most
    // that one goes past its center, along each axis.
    std::vector<float> boxes;
};
struct Leaves {
    std::vector<uint32_t> leaves;
    uint32_t count = 0; // of the items in them
};

// Of the first n quads or Gaussians.
std::shared_ptr<Bvh> buildBvh(const Scene &s, uint32_t n, const std::function<void()> &check = nullptr);
// The leaves with anything in view. The one with fewer than the rest comes last. Nearer ones come first if `nearFirst`, but smaller ones
// before those several times as large, most of which they may hide.
void visibleLeaves(const Scene &s, const View &v, bool nearFirst, Leaves &out);
} // namespace soupy
