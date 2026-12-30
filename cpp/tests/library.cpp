// The library by its own header alone, as another program would use it: opening scenes and drawing them with different settings.
#include <soupy/soupy.hpp>

#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <random>
#include <stdexcept>

using namespace soupy;

static int done = 0, failed = 0;
static void check(bool ok, const std::string &what, const std::string &detail = "")
{
    done++;
    if (!ok) failed++, std::cout << "FAILED: " << what << (detail.empty() ? "" : " (" + detail + ")") << std::endl;
}
static std::string errorOf(const std::function<void()> &fn)
{
    try {
        fn();
    } catch (const std::exception &e) {
        return e.what();
    }
    return "";
}
static std::array<int, 3> at(const Image &i, uint32_t x, uint32_t y)
{
    const uint8_t *p = &i.pixels[(size_t(y) * i.width + x) * 4];
    return {p[0], p[1], p[2]};
}
static bool like(const std::array<int, 3> &a, const std::array<int, 3> &b, int most = 3) { return std::abs(a[0] - b[0]) <= most && std::abs(a[1] - b[1]) <= most && std::abs(a[2] - b[2]) <= most; }
static std::string say(const std::array<int, 3> &c) { return std::to_string(c[0]) + "," + std::to_string(c[1]) + "," + std::to_string(c[2]); }

int main()
{
    std::unique_ptr<SceneRenderer> made;
    try {
        made = std::make_unique<SceneRenderer>(SceneRenderer::Options{"", true, ""});
    } catch (const std::exception &e) {
        std::cout << "library: skipped, as there's no Vulkan to draw with (" << e.what() << ")" << std::endl;
        return 77;
    }
    SceneRenderer &r = *made;
    const std::filesystem::path folder = std::filesystem::temp_directory_path() / ("soupy-library-" + std::to_string(std::random_device()()));
    std::filesystem::create_directories(folder);
    const auto write = [&](const char *name, const std::string &text) {
        std::ofstream(folder / name, std::ios::binary) << text;
        return (folder / name).string();
    };
    // A square from (-1, -1) to (1, 1), 5 away: red at the left, green at the right. And as many points.
    const std::string vertex = "property float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\n", header = "ply\nformat ascii 1.0\nelement vertex ";
    const std::string mesh = write("square.ply", header + "6\n" + vertex + "element face 2\nproperty list uchar int vertex_indices\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n"
        "-1 -1 5 0 0 0\n0 -1 5 0 0 0\n0 1 5 0 0 0\n-1 1 5 0 0 0\n1 -1 5 0 0 0\n1 1 5 0 0 0\n4 0 1 2 3 200 0 0\n4 1 4 5 2 0 200 0\n");
    const std::string points = write("points.ply", header + "2\n" + vertex + "end_header\n-1 0 5 200 0 0\n1 0 5 0 200 0\n");
    const std::string cameras = write("cameras.json", R"([{"img_name":"a.png","width":400,"height":300,"position":[0,0,0],"rotation":[[1,0,0],[0,1,0],[0,0,1]],"fx":500,"fy":500},
        {"img_name":"b.png","width":400,"height":300,"position":[1,0,0],"rotation":[[1,0,0],[0,1,0],[0,0,1]],"fx":500,"fy":500}])");

    check(!r.device().empty(), "it says which graphics card it is");
    check(errorOf([&] { r.render(); }).find("nothing open") != std::string::npos, "without a scene there's nothing to draw");
    check(errorOf([&] { r.open({}); }).find("no file") != std::string::npos, "without a file there's nothing to open");
    check(!errorOf([] { SceneRenderer second; }).empty(), "there's one at a time");

    r.open({mesh});
    const SceneInfo info = r.info();
    check(info.name == "square.ply" && info.kind == "mesh" && info.count == 6 && info.low[0] == -1 && info.high[1] == 1 && info.shadings.size() == 4 && info.shadings[0] == Shading::Color && !info.facts.empty() && info.warning.empty(), "it says what's open", info.kind);

    PoseCamera pose;
    pose.fx = pose.fy = 500, pose.cx = 200, pose.cy = 150;
    const Shot plain{400, 300, pose, {}};
    const Image color = r.render(plain);
    check(color.width == 400 && color.height == 300 && color.pixels.size() == 400 * 300 * 4, "a picture has the size it's asked for");
    check(like(at(color, 150, 150), {200, 0, 0}) && like(at(color, 250, 150), {0, 200, 0}) && like(at(color, 20, 20), {0, 0, 0}), "a pose's picture is where it should be", say(at(color, 150, 150)) + " " + say(at(color, 250, 150)));
    check(std::isnan(r.times().draw) || r.times().draw >= 0, "it says how long that took");

    // With different settings, and then without them.
    Shot other = plain;
    other.settings = {{"mode", Shading::Normals}, {"background", "#ffffff"}};
    const Image normals = r.render(other);
    check(like(at(normals, 150, 150), at(normals, 250, 150)) && like(at(normals, 20, 20), {255, 255, 255}), "settings are the picture's", say(at(normals, 150, 150)) + " " + say(at(normals, 20, 20)));
    other.settings = {{"outline", true}, {"lineWidth", 0}};
    check(r.render(other).pixels != color.pixels, "Polys draws lines");
    check(r.render(plain).pixels == color.pixels, "and don't stay for the next");
    other.settings = {{"scale", 2}};
    other.camera = AsOpened{};
    check(r.render(other).width == 800, "scale makes it larger");

    // Every camera.
    const Image opened = r.render({400, 300, {}, {}});
    OrbitCamera orbit = r.orbit();
    check(r.render({400, 300, orbit, {}}).pixels == opened.pixels, "the orbit it opened with is what it opens with");
    orbit.yaw += 0.5;
    const Image turned = r.render({400, 300, orbit, {}});
    check(turned.pixels != opened.pixels, "which can be turned");
    check(r.render({400, 300, orbit, {{"fov", 30}}}).pixels != turned.pixels && r.render({400, 300, orbit, {}}).pixels == turned.pixels, "the field of view is a setting");
    check(errorOf([&] { r.render({400, 300, PhotoCamera{0}, {}}); }).find("no photo") != std::string::npos, "without cameras there are no photos");
    r.open({mesh}, cameras);
    check(r.info().photos == 2, "cameras open with a scene");
    const std::map<std::string, Value> hidden = {{"frustums", false}};
    check(r.render({400, 300, PhotoCamera{0}, hidden}).pixels == color.pixels, "a photo's picture is from where it was taken");
    const Image beside = r.render({400, 300, PhotoCamera{1}, hidden});
    check(like(at(beside, 50, 150), {200, 0, 0}) && like(at(beside, 150, 150), {0, 200, 0}), "and another's from there", say(at(beside, 50, 150)));

    // What isn't a setting, and settings that stay.
    check(errorOf([&] { r.render({400, 300, {}, {{"moed", 1}}}); }) == "moed isn't a setting", "a setting that there isn't says so");
    check(errorOf([&] { r.render({400, 300, {}, {{"outline", "yes"}}}); }).find("isn't a value") != std::string::npos, "and a value that doesn't fit");
    check(!r.set("mode", 40) && !r.set("moed", 1), "set says so too");
    check(errorOf([&] { r.render({0, 300, {}, {}}); }).find("16384") != std::string::npos, "a picture has some size");
    r.open({mesh});
    check(r.set("background", "#0000ff") && like(at(r.render(plain), 20, 20), {0, 0, 255}) && like(at(r.render(plain), 20, 20), {0, 0, 255}), "what's set stays");
    r.open({points});
    check(r.info().kind == "points" && like(at(r.render(plain), 20, 20), {0, 0, 255}), "for the next scene too");
    bool listed = false;
    for (const SettingInfo &s : r.settings()) if (s.name == "background") listed = s.kind == SettingInfo::Kind::Color && std::get<std::string>(s.value) == "#0000ff";
    check(listed && r.settings().size() > 20, "the settings are listed, with their values");

    // A glTF: at its clip's start, or at a time in it, and with its own up only while it's open.
    const std::string model = write("moves.gltf", R"({"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],"meshes":[{"primitives":[{"material":0,"attributes":{"POSITION":0}}]}],
        "materials":[{"pbrMetallicRoughness":{"baseColorFactor":[1,0,0,1]},"extensions":{"KHR_materials_unlit":{}}}],"animations":[{"channels":[{"sampler":0,"target":{"node":0,"path":"translation"}}],"samplers":[{"input":1,"output":2}]}],
        "accessors":[{"bufferView":0,"componentType":5126,"count":6,"type":"VEC3"},{"bufferView":0,"byteOffset":72,"componentType":5126,"count":2,"type":"SCALAR"},{"bufferView":0,"byteOffset":80,"componentType":5126,"count":2,"type":"VEC3"}],
        "bufferViews":[{"buffer":0,"byteLength":104}],"buffers":[{"byteLength":104,"uri":"data:application/octet-stream;base64,AACAvwAAgL8AAAAAAACAPwAAgL8AAAAAAACAPwAAgD8AAAAAAACAvwAAgL8AAAAAAACAPwAAgD8AAAAAAACAvwAAgD8AAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAABAAAAAAAAAAAA="}]})");
    const auto upNow = [&] {
        for (const SettingInfo &s : r.settings()) if (s.name == "up") return std::get<std::string>(s.value);
        return std::string();
    };
    const std::string before = upNow();
    r.open({model});
    check(r.info().kind == "model" && r.info().count > 0 && upNow() == "y", "a glTF opens, upright", r.info().kind + " " + upNow());
    const Image start = r.render({400, 300, {}, {}}), later = r.render({400, 300, {}, {{"clipTime", 1}}});
    check(like(at(start, 200, 150), {255, 0, 0}) && start.pixels != later.pixels && r.render({400, 300, {}, {}}).pixels == start.pixels, "a time in its clip is a setting, for one picture", say(at(start, 200, 150)));
    check(r.render({400, 300, {}, {{"up", "z"}}}).pixels != start.pixels, "and so is which way is up");
    r.open({mesh});
    check(upNow() == before && r.render(plain).pixels.size() == color.pixels.size(), "the next scene has the up from before it", upNow());

    // An OpenVDB file, with its settings by name.
    r.open({std::string(SOUPY_VDB)});
    const Image fog = r.render({400, 300, {}, {}}), hard = r.render({400, 300, {}, {{"mode", Shading::Matcap}, {"render", "surface"}}});
    check(r.info().kind == "volume" && r.info().count > 0 && r.info().shadings.size() == 4 && fog.pixels != hard.pixels && r.render({400, 300, {}, {}}).pixels == fog.pixels, "an OpenVDB file opens, as fog or a surface", r.info().kind);
    check(r.render({400, 300, {}, {{"sliceX", 0.2}}}).pixels != fog.pixels && r.render({400, 300, {}, {{"slices", false}}}).pixels != fog.pixels, "with its slices as settings");
    check(errorOf([&] { r.render({400, 300, {}, {{"grid", "none"}}}); }).find("isn't a value") != std::string::npos, "and a grid that it doesn't have says so");
    r.open({mesh});

    // Files that don't open.
    check(!errorOf([&] { r.open({(folder / "gone.ply").string()}); }).empty() && r.info().name.empty(), "a file that isn't there says so, and nothing is open");
    check(!errorOf([&] { r.open({write("bad.ply", "ply\nnothing")}); }).empty(), "a damaged one too");
    r.open({mesh});
    check(r.render(plain).pixels.size() == color.pixels.size(), "and the next opens");
    savePng((folder / "out.png").string(), color);
    check(std::filesystem::file_size(folder / "out.png") > 100, "a picture is saved");

    made.reset();
    check(errorOf([&] { SceneRenderer again; again.open({mesh}); again.render(); }).empty(), "another can be made after it");
    std::error_code ignored;
    std::filesystem::remove_all(folder, ignored);
    std::cout << "library: " << (failed ? "FAILED" : "passed") << " (" << done << " checks)" << std::endl;
    return failed ? 1 : 0;
}
