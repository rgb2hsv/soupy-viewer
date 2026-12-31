#pragma once
// What a frame is drawn with.
#include "scene.hpp"
#include "volume.hpp"

namespace soupy
{
struct Leaves; // bvh.hpp

struct View {
    Mat3 R{1, 0, 0, 0, 1, 0, 0, 0, 1}; // world to camera, COLMAP's way: x right, y down, z forward
    Vec3 T{}, eye{};
    std::array<double, 4> lens{1, 1, 0, 0}; // fx, fy, cx, cy, in the canvas's pixels
    uint32_t W = 1, H = 1;
    int mode = 0;
    bool normalize = false, opaque = false, outline = false, partial = false, cells = false, blend = false, overflow = true, hasColors = true;
    double pictureBlur = 0, opacity = 1, blur = 0.3;
    int fill = 0; // the radius, in the canvas's pixels
    double seams = 0, seamReach = 48, seamHold = 1; // the size of a step between quads that's a real edge, from 0 (nothing is blended) to 1, and how far a blend reaches away from edges and at one, in the canvas's pixels
    const Cut *cut = nullptr;
    double meshletWidth = 0, uvCells = 0;
    std::array<double, 3> background{}, lineColor{0.35, 0.85, 1};
    bool environment = false; // a model's map in place of the background
    double sigma = 1, exponent = 2, beyond = 0;
    bool centered = false; // Scene::centered
    std::array<double, 3> j{1, 1, 1};
    int bases = 1;
    uint32_t shTexels = 0;
    std::array<double, 2> depthRange{0, 1};
    double linePixels = 2, nearest = 0.01, lineWidth = 0, pointRadius = 0, overStep = 1.0 / 255;
    int pointShape = 0;
    const Leaves *visible = nullptr; // null: all
    VolumeView volume;
};
} // namespace soupy
