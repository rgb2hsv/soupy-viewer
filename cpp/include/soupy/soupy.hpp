#pragma once
// Soupy's renderers as a library: opens what Soupy Viewer does (qsoups, gsplats, meshes, point clouds, meshlet hierarchies, glTF models, OpenVDB grids and a
// capture's cameras) and makes pictures of it with whatever settings, without a window. Needs a graphics driver with Vulkan 1.3, or a software one such as lavapipe.
//
//     soupy::SceneRenderer renderer;
//     renderer.open({"garden-soup.zsoup"});
//     soupy::savePng("color.png", renderer.render({.width = 1920, .height = 1080}));
//     soupy::savePng("depth.png", renderer.render({.settings = {{"mode", soupy::Shading::Depth}, {"background", "#ffffff"}}}));
#include <array>
#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <type_traits>
#include <utility>
#include <variant>
#include <vector>

namespace soupy
{
struct Image {
    uint32_t width = 0, height = 0;
    std::vector<uint8_t> pixels; // RGBA, from the top left
};
void savePng(const std::string &path, const Image &image); // paths are in UTF-8, here and below

// The values of the setting `mode`. What a scene has something to show for is in SceneInfo.
enum class Shading {
    Color = 0, Matcap = 1, Normals = 2, Depth = 3, Triangles = 4,
    DoubleSided = 5, ViewDependent = 6, GridSize = 7, TexelOpacity = 8, QuadArea = 9, // a qsoup's quads
    BaseColor = 10, Metallic = 11, Roughness = 12, Specular = 13, Occlusion = 14, Emissive = 15, Opacity = 16, NormalMap = 17, Uvs = 18 // a glTF's materials
};

// A setting's value: true or false, a number, or text: one of a menu's options, or a color as #rrggbb.
struct Value : std::variant<bool, double, std::string> {
    Value() = default;
    Value(bool v) : variant(v) {}
    Value(const char *v) : variant(std::string(v)) {}
    Value(std::string v) : variant(std::move(v)) {}
    template <class T>
        requires((std::is_arithmetic_v<T> && !std::is_same_v<T, bool>) || std::is_enum_v<T>)
    Value(T v) : variant(double(v))
    {
    }
};
// A setting that there is: one of the viewer's panel, by the name it has in a scene's metadata and in the program's --set. The README says what each does.
struct SettingInfo {
    enum class Kind { Check, Range, Menu, Color };
    std::string name;
    Kind kind = Kind::Check;
    double low = 0, high = 0, step = 0; // a range's; a number out of it is brought into it, and onto its steps. Step 0: any
    std::vector<std::string> options;   // a menu's
    Value value;                        // now
};

// Where a picture is taken from.
struct AsOpened {}; // as the viewer shows the scene when it opens: all of it, or its metadata's view
struct PoseCamera {  // COLMAP's way, x right, y down, z forward: a point p is at R p + translation
    std::array<double, 4> rotation{1, 0, 0, 0}; // world to camera: w, x, y, z
    std::array<double, 3> translation{};
    double fx = 1000, fy = 1000, cx = 640, cy = 400; // in the picture's pixels
};
struct OrbitCamera { // around a point, with the setting `up` upright and the field of view `fov`
    std::array<double, 3> target{};
    double distance = 1, yaw = 0, pitch = 0; // radians
};
struct PhotoCamera { // from where one of the open cameras took its photo
    size_t photo = 0;
};

struct Shot {
    uint32_t width = 1280, height = 800; // times the setting `scale`, but for a PoseCamera
    std::variant<AsOpened, PoseCamera, OrbitCamera, PhotoCamera> camera;
    std::map<std::string, Value> settings; // for this picture only
};

struct SceneInfo {
    std::string name, kind; // soup, splats, mesh, points, meshlets, model (a glTF) or volume (an OpenVDB file); empty if only cameras are open
    uint64_t count = 0;     // quads, Gaussians, points, vertices or active voxels
    std::array<double, 3> low{}, high{};                    // its box
    std::vector<Shading> shadings;                          // the one it opens with first
    std::vector<std::pair<std::string, std::string>> facts; // what the viewer's panel says about it
    size_t photos = 0;                                      // cameras that are open with it
    std::string warning; // what's missing, though it opened: a mesh's texture
};

// Opens one scene at a time, and draws it. All of it is for the thread that made it, and there can be one of them at a time in a program. What
// goes wrong is thrown as a std::exception that says what.
class SceneRenderer
{
  public:
    struct Options {
        std::string device;      // part of the graphics card's name, or empty for the best one
        bool validation = false; // check the use of Vulkan, if its validation layer is installed
        std::string examples;    // a folder or URL with an index.json, whose scenes open with their metadata
    };
    SceneRenderer();
    explicit SceneRenderer(const Options &options);
    ~SceneRenderer();
    SceneRenderer(SceneRenderer &&) noexcept;
    SceneRenderer &operator=(SceneRenderer &&) noexcept;

    // Opens a scene in place of the one before it, and waits for all of it. Paths or URLs: the scene (or a glTF's folder), a mesh's textures if they aren't beside it, and
    // cameras (a cameras.json, a metadata.json, which opens the scene it names, or an OpenCV calibration). If it throws, nothing is open.
    void open(const std::vector<std::string> &files);
    // With cameras from a file, but not the scene that it may name.
    void open(const std::vector<std::string> &files, const std::string &cameras);
    void close();

    // What a picture has when its Shot doesn't say otherwise. Whether there's such a setting, and the value fits it (what `mode` can be depends on the scene).
    bool set(const std::string &name, const Value &value);
    std::vector<SettingInfo> settings() const;
    // The view that a scene opened with, to turn or move for a Shot.
    OrbitCamera orbit() const;
    SceneInfo info() const;

    // Draws a picture. Pictures don't depend on those before them. Throws std::invalid_argument for a setting or a camera that there isn't.
    Image render(const Shot &shot = {});
    // How long the graphics card took over the last one, in milliseconds; NaN if it can't tell.
    struct Times {
        double sort, draw;
    };
    Times times() const;
    std::string device() const;

    struct Inside; // for Soupy Viewer's own program: src/inside.hpp
    Inside &inside() { return *in; }

  private:
    std::unique_ptr<Inside> in;
};
} // namespace soupy
