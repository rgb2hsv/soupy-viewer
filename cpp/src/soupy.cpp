#include "inside.hpp"

#include <limits>
#include <thread>

namespace soupy
{
static std::atomic<bool> taken = false;
SceneRenderer::Inside::Only::Only()
{
    if (taken.exchange(true)) throw std::logic_error("There can be one SceneRenderer at a time: open another scene with the one there is");
}
SceneRenderer::Inside::Only::~Only() { taken = false; }

SceneRenderer::Inside::Inside(const Options &options) : gpu({nullptr, options.validation, options.device}), viewer(gpu, options.examples)
{
    viewer.spinsWhenGiven = false;
    base = viewer.state();
}

SceneRenderer::SceneRenderer() : SceneRenderer(Options{}) {}
SceneRenderer::SceneRenderer(const Options &options) : in(std::make_unique<Inside>(options)) {}
SceneRenderer::~SceneRenderer() = default;
SceneRenderer::SceneRenderer(SceneRenderer &&) noexcept = default;
SceneRenderer &SceneRenderer::operator=(SceneRenderer &&) noexcept = default;

static Value valueOf(const GivenValue &g)
{
    if (const bool *v = std::get_if<bool>(&g)) return *v;
    if (const double *v = std::get_if<double>(&g)) return *v;
    return std::get<std::string>(g);
}

void SceneRenderer::open(const std::vector<std::string> &files) { open(files, ""); }
void SceneRenderer::open(const std::vector<std::string> &files, const std::string &cameras)
{
    Viewer &v = in->viewer;
    close();
    if (files.empty() && cameras.empty()) throw std::invalid_argument("There's no file to open");
    if (!files.empty()) v.openAll(files);
    if (!cameras.empty()) {
        Opening how;
        how.alone = !files.empty();
        v.open(cameras, how);
    }
    std::string failed = v.error;
    while (v.loading()) {
        v.pump(1000);
        in->gpu.submit();
        in->gpu.poll();
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    v.pump(1e9);
    if (failed.empty() && !(v.scene && v.error == v.scene->warning)) failed = v.error;
    if (!failed.empty()) {
        close();
        throw std::runtime_error(failed);
    }
    v.playback.playing = false; // pictures are of the first clip's start, or of the settings `clip` and `clipTime`
    in->base = v.state();
}
void SceneRenderer::close()
{
    in->viewer.restore(in->base);
    in->viewer.clear();
    in->base = in->viewer.state();
}

bool SceneRenderer::set(const std::string &name, const Value &value)
{
    in->viewer.restore(in->base);
    const bool fits = in->viewer.give(name, givenOf(value), false);
    in->base = in->viewer.state();
    return fits;
}
std::vector<SettingInfo> SceneRenderer::settings() const
{
    std::vector<SettingInfo> out;
    for (const auto &[name, c] : in->viewer.controls) {
        static constexpr SettingInfo::Kind Kinds[] = {SettingInfo::Kind::Check, SettingInfo::Kind::Range, SettingInfo::Kind::Menu, SettingInfo::Kind::Color};
        out.push_back({name, Kinds[c.kind], c.low, c.high, c.step, c.options ? c.options() : std::vector<std::string>{}, valueOf(c.get())});
    }
    return out;
}
OrbitCamera SceneRenderer::orbit() const
{
    const Camera &c = in->viewer.camera;
    return {c.target, c.distance, c.yaw, c.pitch};
}
SceneInfo SceneRenderer::info() const
{
    const Viewer &v = in->viewer;
    SceneInfo out;
    if (v.capture()) out.photos = v.capture()->list.size();
    if (!v.scene) return out;
    const Scene &s = *v.scene;
    static constexpr const char *Names[] = {"soup", "splats", "mesh", "points", "meshlets", "model", "volume"};
    out.name = s.name;
    out.kind = Names[size_t(s.kind)];
    out.count = s.volume ? s.volume->grid().active : s.count;
    out.low = s.bounds->low;
    out.high = s.bounds->high;
    for (const int mode : modesOf(&s)) out.shadings.push_back(Shading(mode));
    out.facts = s.rows;
    out.warning = s.warning;
    return out;
}

Image SceneRenderer::render(const Shot &shot)
{
    Viewer &v = in->viewer;
    if (!v.scene && !v.cameras) throw std::logic_error("There's nothing open to draw");
    if (!shot.width || !shot.height || shot.width > 16384 || shot.height > 16384) throw std::invalid_argument("A picture is 1 to 16384 pixels wide and high");
    // Back to what it was, whatever happens.
    struct Back {
        Inside &in;
        ~Back() { in.viewer.restore(in.base); }
    } back{*in};
    v.setBox(shot.width, shot.height, 1);
    // Which grid and how it's drawn come first, as the others depend on them.
    std::vector<std::pair<std::string, Value>> settings(shot.settings.begin(), shot.settings.end());
    std::stable_partition(settings.begin(), settings.end(), [](const auto &s) { return s.first == "render"; });
    std::stable_partition(settings.begin(), settings.end(), [](const auto &s) { return s.first == "grid"; });
    for (const auto &[name, value] : settings)
        if (!v.give(name, givenOf(value), false)) throw std::invalid_argument(name + (v.controls.contains(name) ? " was given something that isn't a value for it" : " isn't a setting"));
    if (const auto *pose = std::get_if<PoseCamera>(&shot.camera)) {
        const auto &[w, x, y, z] = pose->rotation;
        const double size = std::sqrt(w * w + x * x + y * y + z * z);
        v.lookFrom({w / size, x / size, y / size, z / size, pose->translation[0], pose->translation[1], pose->translation[2], pose->fx, pose->fy, pose->cx, pose->cy, double(shot.width), double(shot.height)});
    } else if (const auto *orbit = std::get_if<OrbitCamera>(&shot.camera)) {
        if (!(orbit->distance > 0)) throw std::invalid_argument("An orbit's distance is more than 0");
        v.leaveFixed();
        v.camera.target = orbit->target;
        v.camera.distance = orbit->distance;
        v.camera.yaw = orbit->yaw;
        v.camera.pitch = std::clamp(orbit->pitch, -1.55, 1.55);
    } else if (const auto *photo = std::get_if<PhotoCamera>(&shot.camera)) {
        const size_t count = v.capture() ? v.capture()->list.size() : 0;
        if (photo->photo >= count) throw std::invalid_argument("There's no photo " + std::to_string(photo->photo) + ": " + std::to_string(count) + " are open");
        v.viewPhoto(photo->photo);
    }
    return v.snapshot();
}
SceneRenderer::Times SceneRenderer::times() const
{
    constexpr double None = std::numeric_limits<double>::quiet_NaN();
    return {in->viewer.renderer.sortMs.value_or(None), in->viewer.renderer.drawMs.value_or(None)};
}
std::string SceneRenderer::device() const { return in->gpu.properties.deviceName; }
} // namespace soupy
