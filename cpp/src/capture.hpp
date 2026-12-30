#pragma once
// A capture's cameras, and a scene's metadata.
#include "util.hpp"

#include <optional>
#include <variant>

namespace soupy
{
struct Photo {
    std::string name;
    Vec3 center, right, down, forward; // in the world
    double width, height, fx, fy, cx, cy;
    std::optional<double> near, far;
};
// Where the scene's middle is, and its up.
struct ScenePose {
    Vec3 center, up;
};
struct Capture {
    std::vector<Photo> list;
    std::optional<ScenePose> pose;
    Vec3 center{}, normal{0, -1, 0}; // the point they look at, and the plane's they look along
    double distance = 0, pitch = 0;  // their medians: from that point, and above the plane
    double size = 1, spacing = 0;
    size_t ranges = 0;               // how many have near and far planes
};
// A setting's value as metadata has it, or its JSON if that's of no kind that one has.
struct OtherJson {
    std::string json;
};
using GivenValue = std::variant<bool, double, std::string, OtherJson>;

struct Metadata {
    std::string name;
    std::optional<std::string> scene; // the file to draw, by its path from the metadata's
    std::vector<std::pair<std::string, std::string>> encodings; // that scene's files by what each has it as
    std::optional<Capture> capture;
    std::optional<size_t> from; // the photo to open from
    std::vector<std::pair<std::string, GivenValue>> given; // settings
    std::string attribution; // who made the scene, or empty

    const std::string *encoding(const std::string &key) const
    {
        for (const auto &[k, file] : encodings) if (k == key) return &file;
        return nullptr;
    }
};

Capture captureOf(std::vector<Photo> list, std::optional<ScenePose> pose = {});
double medianSpacing(const std::vector<Photo> &list);
// A symmetric 3 x 3 matrix's eigenvalues, ascending, and their unit eigenvectors.
void symmetricEigen(const Mat3 &M, Vec3 &values, std::array<Vec3, 3> &vectors);
// Two directions across `up`, and each other.
std::array<Vec3, 2> basisOf(const Vec3 &up);

// What to draw of them: 10 floats a line or a ball, from (or center), radius (0 for a line), to, color. `depth` is how far each image is
// from its camera's center.
constexpr size_t OverlayFloats = 10;
std::vector<float> captureOverlay(const Capture &c, double depth, bool frustums, bool ranged, bool orbit);
} // namespace soupy
