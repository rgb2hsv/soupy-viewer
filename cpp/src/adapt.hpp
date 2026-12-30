#pragma once
// Adapting: while the camera moves or a model plays, a scene that takes too long to draw is drawn with less, and in full again once it stops.
#include "scene.hpp"

namespace soupy
{
constexpr double Budget = 1000.0 / 30; // what a frame may take, in milliseconds, while the camera moves
constexpr double Settled = 150;        // the camera has stopped if it hasn't moved for this long, in milliseconds, though it's still held

struct Quality {
    bool opaque = false, plain = false;
    double scale = 1;
    std::string says = "full";
    uint32_t id = 0; // another one after each change; 0 is full
};

// Decides from what frames take, given to took(), what `quality` the next one is drawn with.
class Adapter
{
  public:
    explicit Adapter(Kind kind = Kind::Soup, bool through = false) { reset(kind, through); }
    const Quality &quality() const { return now; }
    void reset(Kind kind, bool through = false); // for a kind of scene, and whether a model has see-through parts, or a volume is fog
    // A frame of `drawn` quality took `ms`.
    void took(uint32_t drawn, double ms, double at);

  private:
    struct Used {
        size_t at;
        double ratio;
    };
    void change(double at);
    std::vector<size_t> savings; // of those there are, the ones for this kind
    std::vector<Used> used;
    std::vector<double> times;
    std::optional<double> tried; // what frames took before the last one, until it's known whether it helped
    size_t next = 0;
    double changedAt = 0, retry = 5000;
    uint32_t changes = 0;
    Quality now;
};
} // namespace soupy
