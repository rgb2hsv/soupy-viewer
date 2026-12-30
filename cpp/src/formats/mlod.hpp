#pragma once
// Meshlet hierarchies.
#include "formats.hpp"

namespace soupy
{
constexpr float NothingCoarser = 3e38f; // the coarser error of a meshlet that nothing replaces

// A level's color, 0 to 1.
std::array<double, 3> levelColor(int level, int levels);

// One level's meshlets, or those whose own error is at most `threshold` pixels on the screen while that of the coarser ones in their
// place is more (scale: the pixels a unit of error covers at distance 1).
struct Choice {
    std::optional<uint32_t> level;
    Vec3 eye{};
    double scale = 1, nearest = 0, threshold = 1;
};
const Cut &chooseMeshlets(Scene &s, const Choice &by);
} // namespace soupy
