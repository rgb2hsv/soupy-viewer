// The window's panel, toolbar and view, by a made-up mouse and keyboard, without a display.
#include "check.hpp"
#include "ui.hpp"
#include "vdb.hpp"

#include <GLFW/glfw3.h>
#include <imgui_impl_glfw.h>

using namespace soupy;

namespace
{
struct Hand {
    GLFWwindow *window;
    Gpu &gpu;
    Viewer &viewer;
    Ui &ui;
    std::array<double, 2> at{};

    void frames(int n = 3)
    {
        for (int k = 0; k < n; k++) ui.frame();
    }
    void load()
    {
        for (int k = 0; k < 5000 && viewer.loading(); k++) ui.frame(), std::this_thread::sleep_for(std::chrono::milliseconds(1));
        check(!viewer.loading(), "a file loads in time");
        frames(4);
    }
    void move(double x, double y)
    {
        at = {x, y};
        ImGui_ImplGlfw_CursorPosCallback(window, x, y);
        frames(2);
    }
    void press(bool down, int button = GLFW_MOUSE_BUTTON_LEFT)
    {
        ImGui_ImplGlfw_MouseButtonCallback(window, button, down ? GLFW_PRESS : GLFW_RELEASE, 0);
        frames(2);
    }
    bool place(const std::string &name, double across = 0.5)
    {
        const auto p = ui.places.find(name);
        if (!check(p != ui.places.end(), "there's " + name + " to press")) return false;
        const auto &[x0, y0, x1, y1] = p->second;
        move(x0 + (x1 - x0) * across, (y0 + y1) / 2);
        return true;
    }
    void click(const std::string &name, double across = 0.5)
    {
        if (!place(name, across)) return;
        press(true);
        press(false);
        frames(2);
    }
    void doubleClick(const std::string &name)
    {
        if (!place(name)) return;
        for (int k = 0; k < 2; k++)
            for (const int action : {GLFW_PRESS, GLFW_RELEASE}) ImGui_ImplGlfw_MouseButtonCallback(window, GLFW_MOUSE_BUTTON_LEFT, action, 0), frames(1);
        frames(3);
    }
    void drag(double dx, double dy, int button = GLFW_MOUSE_BUTTON_LEFT)
    {
        press(true, button);
        const auto from = at;
        for (int k = 1; k <= 5; k++) move(from[0] + dx * k / 5, from[1] + dy * k / 5);
        press(false, button);
    }
    // A key that's held for a moment. The backend knows it by its place on the keyboard too, which isn't given.
    void hold(ImGuiKey key)
    {
        ImGui::GetIO().AddKeyEvent(key, true);
        for (int k = 0; k < 5; k++) ui.frame(), std::this_thread::sleep_for(std::chrono::milliseconds(10));
        ImGui::GetIO().AddKeyEvent(key, false);
        frames(3);
    }
    // Forgets where widgets were: what's there afterwards is what's shown now.
    bool shows(const std::string &name)
    {
        ui.places.clear();
        frames(2);
        return ui.places.contains(name);
    }
};

void runs(GLFWwindow *window, Gpu &gpu, const Folder &folder)
{
    const std::string soup = folder.write("files/soup.ply", plyOf(manyQuads(3000))), splats = folder.write("files/splats.ply", plyOf(manyGaussians(3000)));
    folder.write("files/mesh.ply", TrianglePly);
    folder.write("files/readme.txt", "not one of ours");
    folder.write("examples/index.json", R"([{"name":"Garden","metadata":"garden-metadata.json","encodings":["qsoup","mesh"]}])");
    folder.write("examples/garden-metadata.json", R"({"encodings":{"qsoup":"garden-soup.ply","mesh":"garden-mesh.ply"},"attribution":"Ada Lovelace"})");
    folder.write("examples/garden-soup.ply", plyOf(manyQuads(300)));
    folder.write("examples/garden-mesh.ply", TrianglePly);
    folder.write("saved/x", "");

    Viewer viewer(gpu, folder.path("examples"));
    Ui ui(window, gpu, viewer);
    ui.saveFolder = folder.path("saved");
    Hand hand{window, gpu, viewer, ui};
    ImGui_ImplGlfw_WindowFocusCallback(window, GLFW_TRUE);
    ImGui_ImplGlfw_CursorEnterCallback(window, GLFW_TRUE);
    hand.frames(4);
    check(!ui.lively(), "an empty window rests");
    Settings &s = viewer.settings;

    // The examples' toggle.
    hand.click("garden-metadata.json/qsoup");
    hand.load();
    check(viewer.scene && viewer.scene->name == "garden-soup.ply" && !s.spin, "an example's button opens it, still", viewer.error);
    check(viewer.attribution() == "Ada Lovelace" && hand.shows("attribution"), "who made it is over the view");
    if (const auto &p = ui.places["attribution"], &c = ui.places["canvas"]; check(p[2] <= c[2] && p[3] <= c[3] && c[2] - p[2] < 10 && c[3] - p[3] < 10, "close to the bottom right corner")) {
        const Image shown = ui.picture(), saved = viewer.snapshot();
        const auto white = [](const Image &i, int x0, int y0, int x1, int y1) {
            int n = 0;
            for (int y = std::max(0, y0); y < std::min(int(i.height), y1); y++) for (int x = std::max(0, x0); x < std::min(int(i.width), x1); x++) {
                const uint8_t *px = i.pixels.data() + (size_t(y) * i.width + size_t(x)) * 4;
                n += px[0] > 180 && px[1] > 180 && px[2] > 180; // small letters are mostly edges
            }
            return n;
        };
        const int W = int(saved.width), H = int(saved.height);
        const int there = white(shown, int(p[2]) - 60, int(p[1]), int(p[2]), int(p[3])), left = white(saved, W - 80, H - 30, W, H);
        check(there > 20, "in white", std::to_string(there));
        check(left == 0, "and not in what's saved", std::to_string(left));
    }
    hand.click("spin");
    check(s.spin, "Orbit turns it");
    hand.click("spin");
    check(!s.spin, "and stops it");
    hand.click("garden-metadata.json/mesh");
    hand.load();
    check(viewer.scene && viewer.scene->name == "garden-mesh.ply" && !s.spin, "the other encoding takes its place", viewer.error);
    hand.click("garden-metadata.json/mesh");
    check(!viewer.scene, "the open one's button closes it");
    check(!hand.shows("attribution"), "and nobody's credited");

    // Dropped files.
    const char *paths[] = {soup.c_str()};
    ui.drop(1, paths);
    hand.load();
    check(viewer.scene && viewer.scene->name == "soup.ply", "a dropped file opens", viewer.error);
    hand.frames(6);
    gpu.flush();
    hand.frames(4);

    // The toolbar and the panel.
    check(hand.shows("Outline cells") && !hand.shows("Point size") && !hand.shows("Meshlets") && hand.shows("Fill gaps"), "the panel has what goes with a soup, and nothing else");
    hand.click("mode");
    hand.click("mode/Normals");
    check(s.mode == 2, "Shading's menu picks one", std::to_string(s.mode));
    hand.click("mode");
    hand.click("mode/Color");
    check(s.mode == 0, "and goes back");
    const auto gap = [&](const char *left, const char *right) { return ui.places[right][0] - ui.places[left][2]; };
    check(gap("mode", "outline") > 40 && gap("outline", "spin") < 10 && gap("reset", "save") < 10, "Shading is at the left, and the buttons at the right");
    hand.click("outline");
    check(s.outline, "Polys turns on");
    hand.click("outline");
    hand.click("Outline cells");
    check(s.cells, "a check box turns on");
    hand.click("Outline cells");
    check(!s.cells, "and off");
    hand.click("Opacity", 0.25);
    check(s.opacity > 0.3 && s.opacity < 0.7, "a slider goes where it's pressed", format("%g", s.opacity));
    hand.click("Fill gaps", 0.99);
    check(s.fill == 64, "to its end", std::to_string(s.fill));
    hand.click("Blend seams", 0.99);
    check(s.seams == 64, "Blend seams too", std::to_string(s.seams));
    hand.click("Blend seams", 0.01);
    check(s.seams == 0, "and to 0, which is off", std::to_string(s.seams));
    hand.click("Harmonics degree");
    hand.click("Harmonics degree/0 (none)");
    hand.click("Up axis");
    hand.click("Up axis/+z");
    check(s.up == "z" && viewer.camera.up[2] == 1, "a menu picks the up axis", s.up);
    hand.click("Up axis");
    hand.click("Up axis/−y (COLMAP)");
    const uint32_t width = viewer.W;
    hand.click("Resolution");
    hand.click("Resolution/Half");
    check(viewer.W < width, "Half draws fewer pixels", std::to_string(viewer.W));
    hand.click("Resolution");
    hand.click("Resolution/Screen");
    check(viewer.W == width, "and Screen all of them");

    // The view.
    const auto camera = viewer.camera;
    hand.place("canvas");
    hand.drag(60, 0);
    check(viewer.camera.yaw != camera.yaw && viewer.camera.target == camera.target, "dragging turns it");
    hand.place("canvas");
    hand.drag(60, 20, GLFW_MOUSE_BUTTON_RIGHT);
    check(viewer.camera.target != camera.target, "the right button moves it");
    ImGui_ImplGlfw_ScrollCallback(window, 0, 3);
    hand.frames();
    check(viewer.camera.distance < camera.distance, "the wheel moves it closer");
    const Vec3 target = viewer.camera.target;
    hand.hold(ImGuiKey_W);
    check(viewer.camera.target != target, "W moves it on");
    hand.click("reset");
    check(viewer.camera.target == camera.target && std::abs(viewer.camera.distance - camera.distance) < 1e-9, "Reset view goes back");

    // Out of the way.
    hand.click("toggle");
    check(!ui.panelShown && !hand.shows("Opacity") && viewer.W > width, "the panel hides, and leaves the view more room");
    hand.click("toggle");
    check(ui.panelShown && hand.shows("Opacity"), "and comes back");

    // Saved, never over another.
    hand.click("save");
    hand.click("save");
    check(std::filesystem::exists(pathOf(folder.path("saved/soup.png"))) && std::filesystem::exists(pathOf(folder.path("saved/soup (1).png"))), "Save PNG saves another each time");
    const Image saved = decodeImage(fileBytes(folder.path("saved/soup.png")));
    check(saved.width == viewer.W && saved.height == viewer.H, "of the view's size");

    // The box to pick files in.
    ui.folder = folder.path("files");
    hand.click("open");
    check(hand.shows("browser/soup.ply") && hand.shows("browser/splats.ply") && !hand.shows("browser/readme.txt"), "it lists the files that open");
    hand.click("browser/splats.ply");
    hand.click("browser/open");
    hand.load();
    check(viewer.scene && viewer.scene->name == "splats.ply" && !hand.shows("browser/open"), "Open opens the picked one", viewer.error);
    check(!hand.shows("Fill gaps") && hand.shows("Opacity"), "the panel goes with it");
    hand.click("open");
    hand.click("browser/up");
    check(hand.shows("browser/files") && hand.shows("browser/saved"), "Up shows the folder above");
    const auto before = viewer.scene;
    hand.doubleClick("browser/files");
    check(viewer.scene == before && hand.shows("browser/mesh.ply"), "a double click on a folder opens only the folder");
    std::this_thread::sleep_for(std::chrono::milliseconds(400)); // or it'd be a third click
    hand.doubleClick("browser/mesh.ply");
    hand.load();
    check(viewer.scene && viewer.scene->name == "mesh.ply", "a double click opens a file", viewer.error);
    hand.click("open");
    hand.click("browser/cancel");
    check(!hand.shows("browser/open"), "Cancel closes the box");

    // A model's animation, by its section.
    check(!hand.shows("Clip") && hand.shows("Line color") && !hand.shows("Environment map"), "a mesh has no Animation section");
    const std::string moving = fixture("gltf/moving.glb"), around = fixture("gltf/environment.glb");
    const char *model[] = {moving.c_str()}, *lit[] = {around.c_str()};
    ui.drop(1, model);
    hand.load();
    check(viewer.scene && viewer.scene->name == "moving.glb" && viewer.plays() && hand.shows("Clip") && hand.shows("Speed"), "a model has, and plays", viewer.error);
    hand.click("play");
    const double stopped = viewer.playback.time;
    hand.frames(3);
    check(!viewer.plays() && viewer.playback.time == stopped, "Pause holds it");
    hand.click("Time", 0.5);
    check(!viewer.plays() && std::abs(viewer.playback.time - viewer.clip()->duration / 2) < 0.1, "the time slider goes there", format("%g", viewer.playback.time));
    hand.click("Clip");
    hand.click("Clip/Animation 2");
    check(viewer.playback.clip == 1, "the menu picks another clip");
    hand.click("play");
    check(viewer.plays(), "and Play goes on");
    ui.drop(1, lit);
    hand.load();
    check(!hand.shows("Clip") && hand.shows("Environment map") && s.environment, "an environment map has a switch", viewer.error);
    hand.click("Environment map");
    check(!s.environment, "which turns it off");
    hand.click("Environment map");
    hand.click("Line color");
    check(hand.viewer.lineColor() == hand.viewer.lineColorAtFirst(), "Line color opens its picker, and changes nothing yet");
    ImGui::GetIO().AddKeyEvent(ImGuiKey_Escape, true);
    ImGui::GetIO().AddKeyEvent(ImGuiKey_Escape, false);
    hand.frames(4);

    // An OpenVDB file's grids, how they're drawn, and its slices with a slider beneath each.
    VdbGrid cloud = levelSet("cloud", ballAt({0, 0, 0}, 1), -12, 12, 1 / 8.);
    cloud.metadata.clear();
    cloud.say("class", "fog volume");
    const std::string grids = folder.write("files/grids.vdb", vdbOf({levelSet("ball", ballAt({0, 0, 0}, 1), -12, 12, 1 / 8.), cloud}));
    const char *volume[] = {grids.c_str()};
    ui.drop(1, volume);
    hand.load();
    if (check(viewer.volume() && hand.shows("Grid") && hand.shows("Render") && !hand.shows("outline") && !hand.shows("Line color"), "a .vdb has a Volume section, and no lines", viewer.error)) {
        for (const char *axis : {"X", "Y", "Z"}) {
            const auto slider = ui.places[std::string("Slice ") + axis], picture = ui.places[std::string("Slice picture ") + axis];
            check(slider[1] >= picture[3] && slider[1] - picture[3] < 20 && picture[2] - picture[0] > 0.95 * (slider[2] - slider[0]) && picture[2] - picture[0] > 250, std::string(axis) + "'s slider is beneath its picture, which is as wide");
        }
        const Image before = viewer.snapshot();
        const auto flat = viewer.renderer.slices[0];
        const auto was = gpu.read(*flat);
        hand.click("Slice X", 0.25);
        check(std::abs(s.sliceAt[0] - 0.25) < 0.03, "which moves it", format("%g", s.sliceAt[0]));
        const auto is = gpu.read(*viewer.renderer.slices[0]);
        check(is != was && viewer.snapshot().pixels != before.pixels, "there and in the view");
        hand.click("Slices in 3D");
        check(!s.slices, "the ones in the view can be left out");
        hand.click("Render");
        hand.click("Render/Fog");
        check(s.fog && hand.shows("Density"), "it can be fog");
        hand.click("Grid");
        hand.click("Grid/cloud");
        check(viewer.volume()->grid().name == "cloud" && s.fog && viewer.error.empty(), "the menu picks another grid", viewer.error);
        hand.click("Render");
        hand.click("Render/Surface");
        check(!s.fog && hand.shows("Surface at"), "with a value for its surface");
        s.slices = true;
    }

    // Another one while one is loading, by the mouse.
    hand.click("garden-metadata.json/qsoup");
    ui.drop(1, paths);
    hand.frames(1);
    hand.click("garden-metadata.json/mesh");
    hand.load();
    check(viewer.scene && viewer.scene->name == "garden-mesh.ply" && viewer.error.empty(), "the last one asked for is what opens", viewer.error);
    ui.drop(1, paths);
    hand.frames(2); // and the window closes
}
} // namespace

int main()
{
    glfwInitHint(GLFW_PLATFORM, GLFW_PLATFORM_NULL);
    if (!glfwInit()) return SkipCode;
    glfwWindowHint(GLFW_CLIENT_API, GLFW_NO_API);
    GLFWwindow *window = glfwCreateWindow(1100, 1300, "test", nullptr, nullptr);
    {
        std::unique_ptr<Gpu> gpu;
        try {
            gpu = std::make_unique<Gpu>(Gpu::Options{nullptr, true, ""});
        } catch (const std::exception &e) {
            std::cout << "ui: skipped, as there's no Vulkan to draw with (" << e.what() << ")" << std::endl;
            return SkipCode;
        }
        const Folder folder;
        runs(window, *gpu, folder);
    }
    glfwDestroyWindow(window);
    glfwTerminate();
    return report("ui");
}
