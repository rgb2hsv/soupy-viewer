// Soupy Viewer, on the desktop: opens what it's given, in a window, or draws it to a PNG.
#include "inside.hpp"
#include "ui.hpp"
#include "window.hpp"

#include <GLFW/glfw3.h>
#include <argparse/argparse.hpp>

#include <iostream>
#include <sstream>
#include <thread>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <shellapi.h>
#endif

using namespace soupy;

namespace
{
std::vector<double> numbersOf(const std::string &text, char by)
{
    std::vector<double> out;
    std::stringstream in(text);
    for (std::string part; std::getline(in, part, by);) {
        size_t used = 0;
        try {
            out.push_back(std::stod(part, &used));
        } catch (const std::exception &) {
        }
        if (part.empty() || used != part.size()) throw std::runtime_error("\"" + text + "\" isn't numbers with " + by + " between them");
    }
    return out;
}
Value valueOf(const std::string &text)
{
    if (text == "true" || text == "on") return true;
    if (text == "false" || text == "off") return false;
    try {
        size_t used = 0;
        const double v = std::stod(text, &used);
        if (used == text.size()) return v;
    } catch (const std::exception &) {
    }
    return text;
}
// The command line's words, in UTF-8.
std::vector<std::string> wordsOf([[maybe_unused]] int argc, [[maybe_unused]] char **argv)
{
#ifdef _WIN32
    int count = 0;
    wchar_t **wide = CommandLineToArgvW(GetCommandLineW(), &count);
    std::vector<std::string> words;
    for (int k = 0; k < count; k++) words.push_back(textOf(std::filesystem::path(wide[k])));
    LocalFree(wide);
    return words;
#else
    return {argv, argv + argc};
#endif
}
struct Glfw {
    explicit Glfw(bool headless)
    {
        glfwSetErrorCallback([](int, const char *what) { std::fprintf(stderr, "%s\n", what); });
        if (headless) glfwInitHint(GLFW_PLATFORM, GLFW_PLATFORM_NULL);
        if (!glfwInit()) throw std::runtime_error("There's no display to open a window on (--screenshot draws without one)");
    }
    ~Glfw() { glfwTerminate(); }
};
} // namespace

int main(int argc, char **argv)
{
    argparse::ArgumentParser args("soupy", "0.1.0");
    args.add_description("Soupy Viewer: qsoups, gsplats, meshes, meshlet hierarchies, point clouds, glTF models and OpenVDB grids.");
    args.add_argument("files").nargs(argparse::nargs_pattern::any).help("what to open: a .zsoup, .ply, .zply, .spz, .2dgs, .gstex, .texgs, .bbsplat, .mlod, .vdb, .glb or .gltf, a capture's cameras.json, a scene's metadata.json or an OpenCV calibration .yml, each a path or a URL");
    args.add_argument("--cameras").help("a capture's cameras for the scene, without opening the scene that they may name").metavar("FILE");
    args.add_argument("--camera").help("view it from a COLMAP camera (world to camera) at its own size: qw,qx,qy,qz,tx,ty,tz,fx,fy,cx,cy,width,height").metavar("NUMBERS");
    args.add_argument("--set").append().help("set one of the panel's settings, once it's open, such as mode=1, outline=true, opacity=0.5 or background=#ffffff").metavar("NAME=VALUE");
    args.add_argument("--examples").default_value(std::string(SOUPY_EXAMPLES)).help("the folder or URL whose index.json lists the examples").metavar("FOLDER");
    args.add_argument("--size").default_value(std::string("1280x800")).help("the window's size, or the picture's").metavar("WIDTHxHEIGHT");
    args.add_argument("--screenshot").help("draw it without a window, once it's open, to this PNG").metavar("PNG");
    args.add_argument("--window-screenshot").help("the same, with the panel and toolbar around it").metavar("PNG");
    args.add_argument("--bench").scan<'i', int>().help("draw this many frames around it without a window, and print how long the GPU took over them").metavar("FRAMES");
    args.add_argument("--threads").scan<'i', int>().help("how many threads load files at once: 1 does one thing after another (default: two fewer than there are cores)").metavar("COUNT");
    args.add_argument("--device").default_value(std::string()).help("part of the name of the graphics card to use").metavar("NAME");
    args.add_argument("--validate").flag().help("check the use of Vulkan, if its validation layer is installed");
    try {
        // A camera's numbers may start with a minus, which would look like an option.
        std::vector<std::string> words = wordsOf(argc, argv);
        for (size_t k = 1; k + 1 < words.size(); k++) if (words[k] == "--camera") words[k] += "=" + words[k + 1], words.erase(words.begin() + std::ptrdiff_t(k) + 1);
        args.parse_args(words);
    } catch (const std::exception &e) {
        std::cerr << e.what() << "\n" << args.usage() << "\n";
        return 2;
    }
    try {
        nowMs();
        if (const auto n = args.present<int>("--threads")) {
            if (*n < 1 || *n > 1024) throw std::runtime_error("--threads takes 1 or more");
            setThreads(unsigned(*n));
        }
        const std::vector<double> size = numbersOf(args.get("--size"), 'x');
        if (size.size() != 2 || size[0] < 1 || size[1] < 1 || size[0] > 16384 || size[1] > 16384) throw std::runtime_error("--size takes a width and height, such as 1280x800");
        const auto picture = args.present("--screenshot"), whole = args.present("--window-screenshot");
        const auto bench = args.present<int>("--bench");
        const bool headless = picture || whole || bench;

        const auto files = args.present<std::vector<std::string>>("files").value_or(std::vector<std::string>{});
        const std::string cameras = args.present("--cameras").value_or("");
        std::vector<std::pair<std::string, Value>> settings;
        const auto readSettings = [&](const Viewer &viewer) {
            for (const std::string &s : args.present<std::vector<std::string>>("--set").value_or(std::vector<std::string>{})) {
                const size_t at = s.find('=');
                if (at == std::string::npos || !viewer.controls.contains(s.substr(0, at))) throw std::runtime_error("--set " + s + " isn't a setting and its value; the settings are " + [&] {
                    std::string all;
                    for (const auto &[name, c] : viewer.controls) all += (all.empty() ? "" : ", ") + name;
                    return all;
                }());
                settings.push_back({s.substr(0, at), valueOf(s.substr(at + 1))});
            }
        };
        const auto apply = [&](const auto &give) {
            for (const auto &[name, value] : settings) if (!give(name, value)) std::fprintf(stderr, "--set %s: that isn't a value for it\n", name.c_str());
            settings.clear();
        };
        const auto windowOf = [&] {
            glfwWindowHint(GLFW_CLIENT_API, GLFW_NO_API);
            glfwWindowHint(GLFW_SCALE_TO_MONITOR, GLFW_TRUE);
            std::unique_ptr<GLFWwindow, void (*)(GLFWwindow *)> window(glfwCreateWindow(int(size[0]), int(size[1]), "Soupy Viewer", nullptr, nullptr), glfwDestroyWindow);
            if (!window) throw std::runtime_error("The window didn't open");
            return window;
        };

        // Pictures come from the library, by its API; only the panel around them needs a window system.
        if (headless) {
            SceneRenderer renderer({args.get("--device"), args.get<bool>("--validate"), args.get("--examples")});
            Viewer &viewer = renderer.inside().viewer;
            Gpu &gpu = renderer.inside().gpu;
            if (const auto camera = args.present("--camera")) viewer.setColmap(numbersOf(*camera, ','));
            readSettings(viewer);
            if (!files.empty() || !cameras.empty()) renderer.open(files, cameras);
            if (const std::string warning = renderer.info().warning; !warning.empty()) std::fprintf(stderr, "%s\n", warning.c_str());
            apply([&](const std::string &name, const Value &value) { return renderer.set(name, value); });
            if (picture) savePng(*picture, renderer.render({uint32_t(size[0]), uint32_t(size[1]), {}, {}}));
            viewer.setBox(size[0], size[1], 1);
            if (bench) {
                std::vector<double> sort, draw;
                for (int k = 0; k < *bench; k++) {
                    viewer.orbitBy(2 * Pi / 0.005 / *bench, 0);
                    viewer.draw({});
                    gpu.flush();
                    sort.push_back(viewer.renderer.sortMs.value_or(0));
                    draw.push_back(viewer.renderer.drawMs.value_or(0));
                }
                const auto middle = [](std::vector<double> v) {
                    std::sort(v.begin(), v.end());
                    return v.empty() ? 0 : v[v.size() / 2];
                };
                std::printf("%s, %u × %u, %d frames: sorting %.2f ms, drawing %.2f ms (medians)\n", gpu.properties.deviceName, viewer.W, viewer.H, *bench, middle(sort), middle(draw));
            }
            if (whole) {
                const Glfw glfw(true);
                const auto window = windowOf();
                Ui ui(window.get(), gpu, viewer);
                // Then until the camera has been still for long enough to blend the seams, unless Orbit keeps it moving.
                for (int k = 0; k < 6 || viewer.settling(); k++) ui.frame();
                gpu.flush();
                savePng(*whole, ui.picture());
            }
            return 0;
        }

        const Glfw glfw(false);
        const auto window = windowOf();
        Gpu gpu({presenterOf(window.get()), args.get<bool>("--validate"), args.get("--device")});
        Viewer viewer(gpu, args.get("--examples"));
        if (const auto camera = args.present("--camera")) viewer.setColmap(numbersOf(*camera, ','));
        readSettings(viewer);
        if (!files.empty()) viewer.openAll(files);
        if (!cameras.empty()) viewer.open(cameras, {nullptr, !files.empty(), "", {}});
        Ui ui(window.get(), gpu, viewer);
        glfwSetWindowUserPointer(window.get(), &ui);
        glfwSetDropCallback(window.get(), [](GLFWwindow *w, int count, const char **paths) { static_cast<Ui *>(glfwGetWindowUserPointer(w))->drop(count, paths); });
        glfwSetFramebufferSizeCallback(window.get(), [](GLFWwindow *w, int, int) { static_cast<Ui *>(glfwGetWindowUserPointer(w))->resized(); });
        std::string title;
        while (!glfwWindowShouldClose(window.get())) {
            const double from = nowMs();
            if (ui.lively()) glfwPollEvents();
            else {
                glfwWaitEventsTimeout(0.5);
                if (nowMs() - from < 490) ui.stir();
            }
            ui.frame();
            if (glfwGetWindowAttrib(window.get(), GLFW_ICONIFIED)) std::this_thread::sleep_for(std::chrono::milliseconds(50));
            if (!settings.empty() && !viewer.loading() && (viewer.scene || viewer.cameras)) apply([&](const std::string &name, const Value &value) { return viewer.give(name, givenOf(value), false); });
            const std::string now = viewer.scene ? viewer.scene->name + " - Soupy Viewer" : "Soupy Viewer";
            if (now != title) glfwSetWindowTitle(window.get(), (title = now).c_str());
        }
        return 0;
    } catch (const std::exception &e) {
        std::fprintf(stderr, "%s\n", e.what());
        return 1;
    }
}
