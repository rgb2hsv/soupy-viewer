#pragma once
// The viewer without its window: the open scene and cameras, the settings, the camera, and what each frame is drawn with.
#include "adapt.hpp"
#include "bvh.hpp"
#include "bytes.hpp"
#include "capture.hpp"
#include "formats/textures.hpp"
#include "image.hpp"
#include "model.hpp"
#include "renderer.hpp"

#include <deque>
#include <map>
#include <mutex>
#include <set>
#include <thread>

namespace soupy
{
// The shading modes that show what each quad of a qsoup stores.
namespace QuadViews
{
enum { DoubleSided = 5, ViewDependent = 6, GridSize = 7, TexelOpacity = 8, Area = 9 };
}
// Those that show what a glTF's materials have.
namespace ModelViews
{
enum { BaseColor = 10, Metallic, Roughness, Specular, Occlusion, Emissive, Opacity, NormalMap, Uvs };
}
const char *modeName(int mode, const Scene *s);
// The modes that a scene has something to show in, the one it starts with first: Color, unless it has none. 4 is the meshlets' triangles.
std::vector<int> modesOf(const Scene *s);
// The middle 96% of the quads' areas, as natural logarithms, which the area's colors span. Kept until more quads are in.
std::array<double, 2> areaRange(Scene &s);

struct Settings {
    int mode = 0;
    bool outline = false, cells = false, spin = false, normalize = true, frustums = true, depthFrustums = false, orbitPath = false, harmonics = true, overflow = true, adapt = true, cull = true;
    double lineWidth = -1, pointSize = 0, spinSpeed = 5, frustumSize = 0, opacity = 1, blur = 0.3, scale = 1;
    int pointShape = 0, fill = 4, seams = 20, degree = 3;
    std::array<double, 3> background{};
    std::optional<std::array<double, 3>> lineColor; // none picked: lineColorAtFirst()'s
    bool environment = true;                        // a model's map behind it, in place of the background
    std::string up = "-y";
    bool meshletOutline = true, uvGrid = false, lodAuto = true, lodSweep = false;
    double uvCells = 16, lodError = 1;
    uint32_t lodLevel = 0;
    // An OpenVDB file's: which grid, how it's drawn, and where its slices are, from 0 to 1 across its box.
    int grid = 0;
    bool fog = false, slices = true, byWeight = false;
    double density = 0, surfaceAt = 0.5;
    std::array<double, 3> sliceAt{0.5, 0.5, 0.5};
};

// Where a model's animation is. It starts playing.
struct Playback {
    int clip = 0;
    double time = 0, speed = 1;
    bool playing = true;
};

// A pose that isn't the orbit's: the command line's camera, or a photo's.
struct FixedCamera {
    Mat3 R{1, 0, 0, 0, 1, 0, 0, 0, 1};
    Vec3 T{}, eye{};
    std::array<double, 4> lens{};
    uint32_t width = 0, height = 0;
    std::optional<Photo> photo;
    bool active = true;
};
struct Camera {
    Vec3 target{};
    double distance = 1, yaw = 0, pitch = 0, fov = 60;
    Vec3 up{0, -1, 0};
    std::optional<FixedCamera> fixed, given; // given: the command line's, which Reset view goes back to, whatever photo was looked at since
};
struct Projection {
    Mat3 R{};
    Vec3 T{}, eye{};
    std::array<double, 4> lens{};
};

// A setting by its name, as metadata's settings have it.
struct Control {
    enum Kind { Check, Range, Menu, Color } kind;
    double low = 0, high = 0, step = 0;
    std::function<GivenValue()> get;
    std::function<void(const GivenValue &)> set;
    std::function<std::vector<std::string>()> options;
    bool inMetadata = true;
};

struct Example {
    std::string name, metadata;
    std::vector<std::string> encodings;
};

struct Opening {
    std::shared_ptr<const Metadata> own; // the scene's metadata, if it's what named the file
    bool alone = false;                  // don't open the scene that metadata names
    std::string encoding;                // or open the one it has as this
    std::vector<std::string> pictures;   // what was opened with it, that may be a mesh's textures
};

class Viewer
{
  public:
    Viewer(Gpu &gpu, const std::string &examplesPlace);
    ~Viewer();

    // ---------- Opening
    void open(const std::string &place, const Opening &how = {});
    // Several at once: a scene and its capture's cameras.
    void openAll(const std::vector<std::string> &places);
    void openExample(const std::string &metadata, const std::string &encoding);
    // Back to no scene and no cameras.
    void clear();
    // Uses what the files that are coming have, for up to so long. Whether there's more of it.
    bool pump(double ms);
    bool loading() const;
    std::vector<Example> examples;
    std::pair<std::string, std::string> pressed; // the metadata and encoding of the example that's open, or about to be
    std::string error;
    struct Progress {
        bool shown = false;
        std::string name, text;
        double fraction = -1; // below 0: it can't say
    } progress;

    // ---------- What's open
    std::shared_ptr<Scene> scene;
    std::shared_ptr<const Metadata> cameras; // the open capture's
    const Capture *capture() const { return cameras ? &*cameras->capture : nullptr; }
    void setCapture(std::shared_ptr<const Metadata> c);
    std::string attribution() const; // who made what's open, by the scene's metadata or else its cameras'
    void showCapture(); // after what its overlay shows has changed

    // ---------- Settings
    Settings settings;
    Playback playback;
    const Model::Clip *clip() const; // what's playing, or paused, or null
    void setClip(int which);
    void setTime(double time); // and pauses
    const Volume *volume() const { return scene ? scene->volume.get() : nullptr; }
    void setGrid(size_t which);
    void setFog(bool on);
    double surfaceValue() const; // where a grid's surface is
    Vec3 slicePlace() const;     // where its slices are, in the world
    bool plays() const;
    std::map<std::string, Control> controls;
    // Sets one by its name. Whether it's one that fits.
    bool give(const std::string &name, const GivenValue &value, bool metadata);
    void setMode(int mode); // by one that the scene has, or the one it starts with
    void setSpin(bool on);
    void spinByHand(bool on); // Orbit's switch: with a capture, onto its cameras' orbit
    void showFrustums(bool on, bool hidden = false);
    void setUp(const std::string &axis);
    void setScale(double scale);
    void setAdapt(bool on);
    // The wireframe's color until one is picked: black on meshlets, whose triangles have colors of their own.
    std::array<double, 3> lineColorAtFirst() const;
    std::array<double, 3> lineColor() const { return settings.lineColor.value_or(lineColorAtFirst()); }
    void setLineColor(const std::array<double, 3> &color); // back at the first one, it's as if none was picked
    bool hasEnvironment() const;

    // ---------- The camera
    Camera camera;
    Mat3 pose(Vec3 &eye) const;
    Projection projection() const;
    void leaveFixed() { if (camera.fixed) camera.fixed->active = false; }
    void frame();
    void reset();
    void orbitBy(double dx, double dy); // in the page's pixels
    void panBy(double dx, double dy);
    void zoomBy(double factor);
    void viewPhoto(size_t photo);
    // The capture's camera whose center is within 8 of the page's pixels of a place on the canvas.
    std::optional<size_t> photoAt(double x, double y) const;
    // qw,qx,qy,qz,tx,ty,tz,fx,fy,cx,cy,width,height: a COLMAP camera, for the scenes that are opened from here on.
    void setColmap(const std::vector<double> &values);
    // The same, for what's open now.
    void lookFrom(const std::vector<double> &values);

    // The settings and the camera, to go back to.
    struct State {
        Settings settings;
        Camera camera;
        Playback playback;
        std::optional<std::string> upBefore;
    };
    State state() const { return {settings, camera, playback, upBefore}; }
    void restore(const State &s);

    // ---------- Drawing
    // The room there is: in the page's pixels, and the screen's to one of those.
    void setBox(double width, double height, double ratio);
    std::array<double, 2> box{1, 1}, shown{1, 1}; // shown: how large the canvas is on the page
    uint32_t W = 1, H = 1;
    // What moves on its own, and a draw if there's something new. `held`: the movement keys that are down (wasdqe), and `dragging` a mouse button.
    void step(double now, const std::string &held, bool fast, bool dragging);
    // Something may need drawing before the user does anything.
    bool lively() const;
    // Draws now, in full, and waits for it.
    Image snapshot();
    // still: whether the camera is, for what's only drawn then.
    void draw(const Quality &quality, std::function<void(double)> done = nullptr, bool still = true);
    void redraw() { dirty = true; }
    Renderer renderer;
    std::optional<uint32_t> inView; // how many quads or Gaussians the last draw had left, of those that a tree was made for
    std::string drawnWith = "full";
    double redraws = 0; // a second
    bool spinsWhenGiven = true; // whether metadata's settings can turn Orbit on
    double wheeledAt = -1e9;

    double lineWidth() const { return scene ? scene->feature * std::pow(10, settings.lineWidth) : 0; }
    // A typical point's radius in world units: the file's, or half the points' spacing, times the slider's power of 10.
    double pointRadius() const { return scene && scene->kind == Kind::Points ? (scene->radius > 0 ? scene->radius : 0.5 * scene->feature) * std::pow(10, settings.pointSize) : 0; }
    double frustumDepth() const;
    bool frozen = false; // the camera the meshlets are chosen for
    void setLevel(uint32_t level);
    std::vector<float> overlay; // what's in it now

    // Whether the seams are still to be blended, once the camera has been still for a while, and nothing keeps it moving.
    bool settling() const { return seamsLeft && !settings.spin; }

  private:
    struct Job;
    class Feed;
    void work(const std::shared_ptr<Job> &job);
    std::optional<Picture> textureFor(const Job &job, const std::string &name, const std::function<void()> &check) const;
    void post(std::function<void()> fn);
    void place(const std::shared_ptr<Scene> &s, const Renderer::Staged &staged, const Job &job);
    void gotCameras(const std::shared_ptr<Metadata> &m, const Job &job);
    void failed(const std::string &what, const Job &job);
    void useSettings(const Metadata *from);
    void showExample();
    void setUpFor(const Scene *s);
    void showVolume(size_t which);
    bool hasUpY() const;
    void startPlaying();
    void resetAdapter();
    std::optional<int> shapeBefore; // the points' shape from before surfels, which the next scene without any has
    void startShape(const Scene &s);
    void hideProgress() { progress.shown = false; }
    void orbitCapture(std::optional<Vec3> eye = {});
    void startView();
    void useColmap(const std::vector<double> &values);
    void resize(double scale);
    double framed(double size) const { return 0.5 * size / std::tan(camera.fov * Pi / 360) * 1.15; }
    Vec3 eyeOf() const;
    Vec3 upOf(const std::string &axis) const;
    void addControls();
    std::string exampleSource(const std::string &file) const;
    std::shared_ptr<Metadata> exampleMetadata(const std::string &name) const;
    bool isExample(const std::string &place) const;
    bool moves(double now, bool driven);

    Gpu &gpu;
    std::string examplesPlace;
    std::atomic<uint64_t> opening = 0; // the open in progress: opening another file, or closing this one, makes it stop
    std::vector<std::shared_ptr<Job>> jobs;
    mutable std::mutex mutex;
    std::deque<std::function<void()>> posted;

    std::vector<double> colmap;
    bool dirty = true, grown = false; // the view has to be drawn again now, or only more of its file has come
    bool frustumsHidden = false;
    struct Replaced {
        std::string name;
        GivenValue before, now; // before: "" for a line color that wasn't picked
    };
    std::vector<Replaced> replaced;
    Adapter adapter;
    Leaves leaves;
    Vec3 lodEye{};
    double lodScale = 1, sweepPhase = 0;
    std::array<double, 10> was{};
    std::array<double, 4> sizeWas{};
    double changedAt = -1e9; // when the camera or the size last did without being moved by hand
    double movedAt = -1e9, lastStep = -1, drewAt = 0, busyAt = 0;
    uint32_t drawnId = 0;
    bool seamsLeft = false; // the last draw left the seams in, as the camera moved
    std::deque<double> frames;
    std::optional<std::string> upBefore; // what the up axis was before a glTF was opened, until it's changed by hand
    double screen = 1; // its pixels to one of the page's
};
bool isCameras(const std::string &name); // by its name: a .json, .yml or .yaml
} // namespace soupy
