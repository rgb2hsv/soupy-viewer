#include "adapt.hpp"

namespace soupy
{
namespace
{
// What can be left out, in this order, each on top of those before it: sorting (the depth buffer decides what's in front, and
// what's see-through is dithered) and the harmonics, or most of a ray's steps through fog (dithered too), then pixels, then the blend between texels and the colors past 0 to 1. `of`
// says which kinds of scene have it; the others are opaque already, so for them it's only pixels.
struct Saving {
    bool opaque, plain;
    double scale;
    const char *says;
    bool soup, splats, others, through, fog;
};
constexpr Saving Savings[] = {{true, false, 1, "depth buffer, no harmonics", true, true, false, false, false}, {true, false, 1, "depth buffer", false, false, false, true, false}, {true, false, 1, "fewer steps", false, false, false, false, true},
    {false, false, 0.75, nullptr, true, true, true, true, true},
    {false, false, 0.5, nullptr, true, true, true, true, true}, {false, true, 1, "plain colors", true, false, false, false, false}, {false, false, 0.35, nullptr, true, true, true, true, true}};
} // namespace

void Adapter::change(double at)
{
    now = {};
    if (!used.empty()) {
        std::string says;
        const auto add = [&](const std::string &s) { says += (says.empty() ? "" : ", ") + s; };
        for (const Used &u : used) {
            const Saving &s = Savings[savings[u.at]];
            now.opaque |= s.opaque;
            now.plain |= s.plain;
            now.scale = std::min(now.scale, s.scale);
            if (s.says) add(s.says);
        }
        if (now.scale < 1) add(format("%.0f%% size", now.scale * 100));
        now.says = says;
        now.id = ++changes;
    }
    times.clear();
    changedAt = at;
}

void Adapter::reset(Kind kind, bool through)
{
    savings.clear();
    for (size_t k = 0; k < std::size(Savings); k++) if (kind == Kind::Soup ? Savings[k].soup : kind == Kind::Splats ? Savings[k].splats : through ? (kind == Kind::Volume ? Savings[k].fog : Savings[k].through) : Savings[k].others) savings.push_back(k);
    used.clear();
    next = 0;
    tried.reset();
    retry = 5000;
    change(0);
}

void Adapter::took(uint32_t drawn, double ms, double at)
{
    if (drawn != now.id) return; // from before a change
    times.push_back(ms);
    // The first after a change makes its textures too. One that takes several times too long is enough to tell.
    const size_t counted = times.size() - 1;
    if (counted < (ms > 4 * Budget ? 1u : 4u)) return;
    std::vector<double> last(times.end() - std::ptrdiff_t(std::min<size_t>(15, counted)), times.end());
    std::sort(last.begin(), last.end());
    const double typical = last[last.size() / 2];
    if (tried) {
        // The last saving is kept only if it helped: it doesn't if something else has the GPU, or the time goes elsewhere.
        const double before = *tried;
        tried.reset();
        if (typical > 0.93 * before) {
            used.pop_back();
            change(at);
            return;
        }
        used.back().ratio = before / typical;
    }
    if (typical > Budget) {
        if (next < savings.size()) {
            used.push_back({next++, 1});
            tried = typical;
            change(at);
        } else if (at - changedAt > retry) { // those that didn't help may by now
            retry *= 2;
            next = used.empty() ? 0 : used.back().at + 1;
            changedAt = at;
        }
    } else if (!used.empty() && counted >= 10 && at - changedAt > 1000 && typical * used.back().ratio < 0.7 * Budget) {
        next = used.back().at; // there's time for it again
        used.pop_back();
        change(at);
    }
}
} // namespace soupy
