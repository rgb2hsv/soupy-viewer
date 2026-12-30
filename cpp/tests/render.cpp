// Pictures and what opens them, on the graphics card (or a software one), without a window: small made-up scenes only.
#include "check.hpp"
#include "pool.hpp"
#include "viewer.hpp"


using namespace soupy;

namespace
{
constexpr double Close = 1e-6;
bool near(const Vec3 &a, const Vec3 &b, double e = Close) { return length(a - b) <= e; }
std::string show(const Vec3 &v) { return format("%.6g, ", v[0]) + format("%.6g, ", v[1]) + format("%.6g", v[2]); }
std::string json(const Vec3 &v) { return "[" + format("%.17g,", v[0]) + format("%.17g,", v[1]) + format("%.17g]", v[2]); }
Vec3 eyeOf(const Viewer &v)
{
    Vec3 eye;
    v.pose(eye);
    return eye;
}

void finish(Viewer &v, Gpu &gpu)
{
    while (v.loading()) {
        if (!v.pump(5)) std::this_thread::sleep_for(std::chrono::milliseconds(1));
        gpu.submit();
        gpu.poll();
    }
    v.pump(1e9);
}
// What it said, if it didn't open.
std::string opened(Viewer &v, Gpu &gpu, const std::string &place)
{
    v.open(place);
    finish(v, gpu);
    return v.error;
}
double drawn(const Image &i)
{
    size_t n = 0;
    for (size_t k = 0; k < i.pixels.size(); k += 4) n += i.pixels[k] || i.pixels[k + 1] || i.pixels[k + 2];
    return 4 * double(n) / double(std::max<size_t>(1, i.pixels.size()));
}
double apart(const Image &a, const Image &b)
{
    if (a.pixels.size() != b.pixels.size() || a.pixels.empty()) return 1e9;
    double sum = 0;
    for (size_t k = 0; k < a.pixels.size(); k++) sum += std::abs(int(a.pixels[k]) - int(b.pixels[k]));
    return sum / double(a.pixels.size());
}
Image pictureOf(Viewer &v, Gpu &gpu, const Quality &quality)
{
    v.draw(quality);
    gpu.flush();
    Image out{v.W, v.H, gpu.read(*v.renderer.canvas)};
    return out;
}

void pictures(Gpu &gpu, const Folder &folder)
{
    const std::string quads = folder.write("many-soup.ply", plyOf(manyQuads(20000))), splats = folder.write("many-splats.ply", plyOf(manyGaussians(20000)));
    for (const std::string &file : {quads, splats}) {
        const std::string what = nameOf(file);
        std::vector<Image> before;
        for (const unsigned threads : {1u, 2u, 8u}) {
            setThreads(threads);
            Viewer v(gpu, "");
            v.setBox(240, 180, 1);
            if (!check(opened(v, gpu, file).empty(), what + " opens", v.error)) continue;
            size_t k = 0;
            for (const double distance : {1.0, 0.5, 0.15}) {
                v.camera.distance *= distance;
                v.orbitBy(100, 20);
                const std::string at = what + " at " + format("%g", distance);
                v.settings.cull = true;
                const Image one = v.snapshot();
                const auto order = v.renderer.order();
                const uint32_t left = v.inView.value_or(0);
                v.settings.cull = false;
                const Image all = v.snapshot();
                check(drawn(one) > 0.05, at + " shows something", format("%.3f drawn", drawn(one)));
                check(one.pixels == all.pixels, at + " looks the same with what's out of view left out", format("%.4f apart", apart(one, all)));
                check(left > 0 && left <= v.scene->count, at + " has some in view");
                if (distance < 0.2) check(left < v.scene->count, at + " leaves some out", std::to_string(left));

                // Far to near.
                Vec3 eye;
                const Mat3 R = v.pose(eye);
                const auto depth = [&](uint32_t p) {
                    const float *c = &v.scene->centers[size_t(p) * 3];
                    return dot(row(R, 2), Vec3{c[0], c[1], c[2]} - eye);
                };
                double worst = 0;
                for (size_t i = 1; i < order.size(); i++) worst = std::max(worst, depth(order[i]) - depth(order[i - 1]));
                check(order.size() > 1 && worst < 0.01, at + " is drawn from far to near", format("%g out of order", worst));

                if (threads == 1) before.push_back(one);
                else check(before.size() > k && before[k].pixels == one.pixels, at + " looks the same loaded by " + std::to_string(threads) + " threads");
                k++;

                // Dithered, it's the same picture with noise.
                if (threads == 1) {
                    Quality dither;
                    dither.opaque = true;
                    const Image rough = pictureOf(v, gpu, dither);
                    check(rough.pixels != one.pixels && std::abs(drawn(rough) - drawn(one)) < 0.25, at + " dithers", format("%.3f", drawn(rough)) + format(" against %.3f drawn", drawn(one)));
                }
            }
        }
    }
    setThreads(0);
}

// Another file, or none, while one is loading, whenever that comes.
void interrupted(Gpu &gpu, const Folder &folder)
{
    const std::string big = folder.write("big-soup.ply", plyOf(manyQuads(30000))), small = folder.write("small.ply", TrianglePly), broken = folder.write("broken.ply", "ply\nformat ascii 1.0\nend_header\n");
    const std::string streamed = fixture("zsoup/v4.zsoup");
    for (int k = 0; k < 24; k++) {
        const std::string when = "after " + format("%g ms", k * 6);
        const std::string &first = k % 3 == 2 ? streamed : big;
        Viewer v(gpu, "");
        v.setBox(64, 48, 1);
        const auto wait = [&] {
            for (const double from = nowMs(); nowMs() - from < k * 6;) {
                v.pump(1);
                v.step(nowMs(), "", false, false);
                gpu.poll();
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
        };
        v.open(first);
        wait();
        v.open(small);
        finish(v, gpu);
        check(v.scene && v.scene->name == "small.ply" && v.error.empty() && !v.progress.shown, "a second file takes a loading one's place " + when, v.error);
        v.open(first);
        wait();
        v.clear();
        finish(v, gpu);
        check(!v.scene && v.error.empty() && !v.progress.shown, "closing stops a loading file " + when, v.error);
        v.open(first);
        wait();
        v.open(broken);
        finish(v, gpu);
        check(has(v.error, "broken.ply") && !v.progress.shown, "a file that doesn't open says so " + when, v.error);
        v.open(first);
        wait(); // and the viewer goes while it's loading
    }
}

// While a file comes, each picture has at least what the one before it had: no tree, or a tree of fewer quads, hides one.
void growing(Gpu &gpu, const Folder &folder)
{
    const std::string file = folder.write("many-soup.ply", plyOf(manyQuads(20000)));
    Viewer v(gpu, "");
    v.setBox(240, 180, 1);
    v.open(file);
    size_t withTree = 0, without = 0;
    std::vector<Image> images;
    while (v.loading()) {
        const bool more = v.pump(0);
        if (v.scene && v.scene->count == 20000) {
            (v.scene->bvh ? withTree : without)++;
            images.push_back(v.snapshot());
        }
        if (!more) std::this_thread::sleep_for(std::chrono::microseconds(100));
    }
    v.pump(1e9);
    const Image last = v.snapshot();
    bool same = true;
    for (const Image &i : images) same &= i.pixels == last.pixels;
    check(same && !images.empty(), "the picture doesn't change when the tree comes", std::to_string(without) + " before it, " + std::to_string(withTree) + " after");
}

void adapting(Gpu &gpu, const Folder &folder)
{
    Viewer v(gpu, "");
    v.setBox(240, 180, 1);
    if (!check(opened(v, gpu, folder.write("some.ply", plyOf(manyQuads(500)))).empty(), "a soup opens", v.error)) return;
    double now = 1000;
    const auto steps = [&](int n, bool dragging) {
        for (int k = 0; k < n; k++) {
            if (dragging) v.orbitBy(3, 0);
            v.step(now += 16, "", false, dragging);
            gpu.flush();
        }
    };
    steps(60, true);
    check(v.drawnWith == "full", "a fast card draws everything while the camera moves", v.drawnWith);
    steps(60, false);
    check(v.drawnWith == "full" && !v.lively(), "and rests once it stops", v.drawnWith);
    const Image full = v.snapshot();
    Quality less;
    less.opaque = true;
    check(pictureOf(v, gpu, less).pixels != full.pixels, "a rough picture isn't the full one");
}

// As tests/metadata.mjs checks the page.
void metadata(Gpu &gpu, const Folder &folder)
{
    const Vec3 at{1, 2, 3}, center{5, 6, 7};
    std::vector<Vec3> eyes;
    std::string cameras = "[";
    for (int k = 0; k < 4; k++) {
        const double a = k * Pi / 2;
        const Vec3 eye = at + Vec3{4 * std::cos(a), 4 * std::sin(a), 1}, z = unit(at - eye), x = unit(cross(z, {0, 0, 1})), y = cross(z, x);
        eyes.push_back(eye);
        cameras += std::string(k ? "," : "") + "{\"img_name\":\"" + std::to_string(k) + ".png\",\"position\":" + json(eye) + ",\"rotation\":[";
        for (size_t i = 0; i < 3; i++) cameras += std::string(i ? "," : "") + json({x[i], y[i], z[i]});
        cameras += "],\"width\":640,\"height\":480,\"fx\":500,\"fy\":500}";
    }
    cameras += "]";
    const std::string own = "\"cameras\":" + cameras, pose = "\"pose\":{\"rotation\":[[0,1,0],[-1,0,0],[0,0,1]],\"translation\":[-6,5,-7]}," + own;
    const std::string mesh = folder.write("mesh.ply", TrianglePly);
    const auto write = [&](const std::string &name, const std::string &inside) { return folder.write(name, "{" + inside + "}"); };
    const std::string plain = folder.write("plain.json", cameras), posed = write("posed.json", pose), seen = write("seen.json", "\"view\":\"2.png\"," + pose);

    Viewer v(gpu, "");
    v.setBox(640, 480, 1);
    const auto around = [&](const Vec3 &c, const Vec3 &up) { return near(v.camera.target, c) && near(v.camera.up, up); };
    check(opened(v, gpu, plain).empty() && v.capture(), "a plain array of cameras opens", v.error);
    check(v.capture() && near(v.capture()->center, at) && near(v.capture()->normal, {0, 0, 1}), "its center and up are the cameras'");
    check(opened(v, gpu, posed).empty() && around(center, {1, 0, 0}) && v.settings.up == "capture", "a pose sets the view", v.error + " " + show(v.camera.target));

    v.setCapture(nullptr);
    check(opened(v, gpu, mesh).empty() && v.scene, "a mesh opens", v.error);
    const Vec3 target = v.camera.target;
    opened(v, gpu, plain);
    check(near(v.camera.target, target) && v.settings.up == "-y", "a plain array leaves the view", show(v.camera.target));
    opened(v, gpu, posed);
    check(around(center, {1, 0, 0}), "a pose turns it");
    opened(v, gpu, mesh);
    check(around(center, {1, 0, 0}), "and the next scene of the capture");

    v.setCapture(nullptr);
    const auto fromPhoto = [&] { return near(eyeOf(v), eyes[2]) && around(center, {1, 0, 0}); };
    check(opened(v, gpu, seen).empty() && fromPhoto(), "a view opens from its photo", v.error + " " + show(eyeOf(v)));
    v.camera.yaw += 1;
    v.camera.distance *= 2;
    v.reset();
    check(fromPhoto(), "Reset view goes back to it", show(eyeOf(v)));
    v.camera.yaw += 1;
    opened(v, gpu, mesh);
    check(fromPhoto(), "and the next scene opens from it", show(eyeOf(v)));
    v.spinByHand(true);
    check(v.capture() && std::abs(v.camera.distance - v.capture()->distance) < Close && v.settings.spin, "Orbit goes on at the cameras' distance");
    v.spinByHand(false);

    v.setCapture(nullptr);
    {
        Viewer given(gpu, "");
        given.setBox(640, 480, 1);
        given.setColmap({1, 0, 0, 0, 0, 0, 5, 500, 500, 320, 240, 640, 480});
        opened(given, gpu, mesh);
        opened(given, gpu, seen);
        check(given.camera.fixed && given.camera.fixed->active && near(given.camera.up, {0, -1, 0}), "the command line's camera stays");
    }

    // Settings come and go with the cameras.
    const auto settle = [&](const std::string &given) { return opened(v, gpu, write("set.json", "\"settings\":{" + given + "}," + own)); };
    check(v.settings.fill == 4, "Fill gaps starts at 4", std::to_string(v.settings.fill));
    check(settle(R"("fill":0,"normalize":false,"background":"#102030","mode":2)").empty() && v.settings.fill == 0 && !v.settings.normalize && v.settings.mode == 2 && std::abs(v.settings.background[2] - 48 / 255.0) < Close, "the settings are the file's", v.error);
    settle(R"("fill":2)");
    check(v.settings.fill == 2 && v.settings.normalize && v.settings.mode == 1, "other cameras' come in their place", std::to_string(v.settings.mode));
    v.setCapture(nullptr);
    check(v.settings.fill == 4 && v.settings.normalize && v.settings.background[0] == 0, "without cameras they're as before", std::to_string(v.settings.fill));
    settle(R"("fill":0,"blur":1)");
    v.give("fill", 3.0, false);
    v.setCapture(nullptr);
    check(v.settings.fill == 3 && v.settings.blur == 0.3, "what was changed by hand stays", std::to_string(v.settings.fill));
    v.give("fill", 4.0, false);
    check(settle(R"("fill":"none","file":"x","normalize":0,"fill2":1)").empty() && v.capture() && v.settings.fill == 4 && v.settings.normalize, "settings it can't take don't stop the cameras", v.error);
    v.setCapture(nullptr);

    for (const auto &[inside, says] : {std::pair<std::string, const char *>{"\"pose\":{\"rotation\":[[0,1,0],[-1,0,0],[0,0,1]]}," + own, "pose"}, {"\"view\":\"9.png\"," + own, "9.png"}, {"\"scene\":\"/etc/soup.ply\"," + own, "scene needs"}, {"\"scene\":\"https://example.com/soup.ply\"," + own, "scene needs"}, {"\"encodings\":{}," + own, "encodings needs names"}}) {
        const std::string error = opened(v, gpu, write("bad.json", inside));
        check(has(error, "bad.json") && has(error, says) && !v.cameras, std::string("what's wrong is said: ") + says, error);
    }

    // Metadata opens its scene, beside it.
    v.clear();
    folder.write("scan/parts/soup.ply", TrianglePly);
    const std::string scan = folder.write("scan/metadata.json", "{\"scene\":\"parts/soup.ply\",\"settings\":{\"fill\":0}," + pose + "}");
    check(opened(v, gpu, scan).empty() && v.scene && v.scene->name == "soup.ply" && v.cameras && v.cameras->name == "metadata.json" && around(center, {1, 0, 0}) && v.settings.fill == 0 && !v.settings.frustums, "metadata opens its scene with its cameras, pose and settings", v.error);
    const Scene *was = v.scene.get();
    opened(v, gpu, scan);
    check(v.scene.get() == was && v.cameras, "and not again if it's open");
    v.clear();
    check(v.settings.fill == 4 && !v.cameras, "closing it gives the settings back");
    v.openAll({scan, mesh});
    finish(v, gpu);
    check(v.scene && v.scene->name == "mesh.ply" && v.cameras && v.cameras->name == "metadata.json" && v.error.empty(), "beside a scene it's only the cameras", v.error);
    v.clear();
    const std::string lost = folder.write("lost/metadata.json", "{\"scene\":\"gone.ply\"," + pose + "}");
    check(has(opened(v, gpu, lost), "gone.ply") && !v.scene && v.cameras, "a scene that isn't there is said, with the cameras shown", v.error);
}

void examples(Gpu &gpu, const Folder &folder)
{
    folder.write("examples/index.json", R"([{"name":"Garden","metadata":"garden-metadata.json","encodings":["qsoup","mesh","gsplats"]},{"name":"Ball","metadata":"ball-metadata.json","encodings":["mesh"]}])");
    folder.write("examples/garden-metadata.json", R"({"encodings":{"qsoup":"garden-soup.ply","mesh":"g2.ply"}})");
    folder.write("examples/ball-metadata.json", R"({"encodings":{"mesh":"ball.ply"}})");
    for (const char *name : {"garden-soup", "g2", "ball"}) folder.write(std::string("examples/") + name + ".ply", TrianglePly);
    Viewer v(gpu, folder.path("examples"));
    v.setBox(320, 240, 1);
    const auto press = [&](const char *metadata, const char *encoding) {
        v.openExample(metadata, encoding);
        finish(v, gpu);
    };
    using Pressed = std::pair<std::string, std::string>;
    check(v.examples.size() == 2 && v.examples[0].encodings.size() == 3, "the examples are listed");
    v.openExample("garden-metadata.json", "mesh");
    check(v.pressed == Pressed{"garden-metadata.json", "mesh"}, "a button is pressed at once");
    finish(v, gpu);
    check(v.scene && v.scene->name == "g2.ply" && v.pressed == Pressed{"garden-metadata.json", "mesh"}, "and opens the file its metadata gives", v.error);
    v.camera.yaw += 1;
    v.camera.distance *= 2;
    const Vec3 eye = eyeOf(v);
    press("garden-metadata.json", "qsoup");
    check(v.scene && v.scene->name == "garden-soup.ply" && near(eyeOf(v), eye), "another encoding takes its place in the same view", v.error);
    press("ball-metadata.json", "mesh");
    check(v.scene && v.scene->name == "ball.ply" && !near(eyeOf(v), eye), "another example gets a view of its own", v.error);
    v.openExample("garden-metadata.json", "qsoup");
    press("garden-metadata.json", "mesh");
    check(v.scene && v.scene->name == "g2.ply", "the last one pressed is what opens");
    press("garden-metadata.json", "gsplats");
    check(has(v.error, "no gsplats among") && v.scene && v.scene->name == "g2.ply" && v.pressed.second == "mesh", "an encoding that the metadata doesn't have is said", v.error);
    opened(v, gpu, folder.path("examples/ball.ply"));
    check(v.pressed == Pressed{"ball-metadata.json", "mesh"}, "a file opened by its place presses its button", v.pressed.first);
    opened(v, gpu, folder.write("other.ply", TrianglePly));
    check(v.pressed.first.empty(), "any other file presses none");

    v.clear();
    check(!v.settings.spin, "nothing turns on the empty view");
    press("garden-metadata.json", "qsoup");
    double now = 1000;
    const auto steps = [&] {
        v.step(now += 50, "", false, false);
        const double yaw = v.camera.yaw;
        v.step(now += 50, "", false, false);
        return v.camera.yaw != yaw;
    };
    check(!v.settings.spin && !steps(), "a loaded scene stays still");
    v.spinByHand(true);
    check(steps(), "Orbit turns it");
    press("garden-metadata.json", "mesh");
    check(v.settings.spin, "and another encoding, as it was on");
    press("ball-metadata.json", "mesh");
    check(!v.settings.spin && !steps(), "but not another example");

    // Metadata can turn it, and its web files are only for the page.
    folder.write("examples/turning-metadata.json", R"({"scene":"garden-soup.ply","encodings":{"qsoup":"garden-soup.ply"},"web":{"qsoup":"garden-soup-small.ply"},"settings":{"spin":true},
        "cameras":[{"img_name":"0.png","position":[0,0,-4],"rotation":[[1,0,0],[0,1,0],[0,0,1]],"width":640,"height":480,"fx":500,"fy":500}]})");
    opened(v, gpu, folder.path("examples/turning-metadata.json"));
    check(v.scene && v.scene->name == "garden-soup.ply", "metadata opens the full-size file, not the web's", v.error);
    check(v.settings.spin && steps(), "its settings can have it turn");
    v.clear();
    check(!v.settings.spin, "until it's closed");
    v.spinsWhenGiven = false;
    opened(v, gpu, folder.path("examples/turning-metadata.json"));
    check(v.scene && !v.settings.spin, "but not a picture");
}
} // namespace

int main()
{
    std::unique_ptr<Gpu> gpu;
    try {
        gpu = std::make_unique<Gpu>(Gpu::Options{nullptr, true, ""});
    } catch (const std::exception &e) {
        std::cout << "render: skipped, as there's no Vulkan to draw with (" << e.what() << ")" << std::endl;
        return SkipCode;
    }
    std::cout << gpu->properties.deviceName << std::endl;
    const Folder folder;
    pictures(*gpu, folder);
    growing(*gpu, folder);
    adapting(*gpu, folder);
    metadata(*gpu, folder);
    examples(*gpu, folder);
    interrupted(*gpu, folder);
    return report("render");
}
