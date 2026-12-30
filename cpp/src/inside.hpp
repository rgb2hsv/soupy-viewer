#pragma once
// What a SceneRenderer is made of.
#include "viewer.hpp"

#include <soupy/soupy.hpp>

namespace soupy
{
inline GivenValue givenOf(const Value &v)
{
    return std::visit([](const auto &own) { return GivenValue(own); }, static_cast<const std::variant<bool, double, std::string> &>(v));
}

struct SceneRenderer::Inside {
    // One at a time: volk keeps one device's functions for the whole program.
    struct Only {
        Only();
        ~Only();
    } only;
    Gpu gpu;
    Viewer viewer;
    Viewer::State base; // what each picture starts from
    explicit Inside(const Options &options);
};
} // namespace soupy
