#pragma once
// An OpenVDB file's grids, as the shaders read them (shaders/volume.glsl): each a tree of floats in NanoVDB's layout, or for an octree of springls',
// a few for each of its depths.
#include "util.hpp"

#include <optional>

namespace soupy
{
struct Volume {
    static constexpr uint32_t None = 0xffffffff;
    static constexpr size_t MostLevels = 11; // springls' deepest octree, and the shaders' room
    // What a block of springls' octree has: smaller blocks in its place, one value, or its own corners, away from the surface or maybe at it.
    enum Block { Nothing = 0, Divided = 1, Tile = 2, Away = 3, Near = 4 };
    struct Level {
        uint32_t values = None, blocks = None, tiles = None; // where each tree starts in words. A plain grid has only values
    };
    struct Grid {
        std::string name;
        Rows rows; // what the panel says about it
        std::vector<uint32_t> words;
        std::vector<Level> levels; // one, or an octree's depths, the coarsest first
        bool octree = false;
        uint32_t weights = None;   // a gsoup TSDF's, in words too
        std::array<double, 12> toIndex{1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0}; // world to voxels (an octree's coarsest), by rows
        Bounds bounds;             // of what has values
        std::array<int, 3> cells{}; // voxels across that
        double voxel = 1;          // a voxel's size in the world, and an octree's finest
        bool distance = false;     // signed distances, or densities
        bool onlyActive = false;   // a TSDF: where nothing was seen has no value
        double band = 1;           // how far distances go
        double low = 0, high = 1;  // the values between which densities are nothing and all
        double minWeight = 0, maxWeight = 1;
        uint64_t active = 0;       // voxels
        std::array<double, 3> places{0.5, 0.5, 0.5}; // where its slices start, from 0 to 1 across the bounds
        std::vector<float> centers; // of some of its blocks, 3 each
    };
    std::vector<Grid> grids;
    size_t current = 0; // the one that's shown
    Rows rows;          // the file's
    const Grid &grid() const { return grids[current]; }
};

// The 2D slices' colors, by depth, the coarsest first: springls'.
constexpr std::array<uint32_t, 7> DepthColors = {0x464652, 0x3c698c, 0x379691, 0xc8a53c, 0xe66e3c, 0xc84678, 0x9650c8};
// And what they stand for in a grid.
std::vector<std::string> depthNames(const Volume::Grid &g);

// The world's axes that go right and up in a slice across one.
constexpr std::array<size_t, 2> sliceAxes(size_t axis) { return {axis == 0 ? size_t(1) : size_t(0), axis == 2 ? size_t(1) : size_t(2)}; }

// How a grid is drawn.
struct VolumeView {
    const Volume::Grid *grid = nullptr;
    bool fog = false, slices = true, byWeight = false;
    double density = 1;   // of fog: how many times it dims what's behind it by e, across the grid's box
    double surfaceAt = 0; // the value there
    Vec3 at{};            // where the slices are, in the world
};
} // namespace soupy
