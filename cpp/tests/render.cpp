// Pictures and what opens them, on the graphics card (or a software one), without a window: small made-up scenes only.
#include "check.hpp"
#include "json.hpp"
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

// The same models as tests/gltf.mjs draws in the page, and the same colors at their places.
void models(Gpu &gpu, const Folder &folder)
{
    const rapidjson::Document expected = parseJson(fileBytes(fixture("gltf/expected.json")), "expected.json");
    Viewer v(gpu, "");
    v.setBox(800, 600, 1);
    const auto at = [&](const Image &i, const Vec3 &p) { // the picture's color at a point of the world
        const Projection to = v.projection();
        const double x = dot(row(to.R, 0), p) + to.T[0], y = dot(row(to.R, 1), p) + to.T[1], z = dot(row(to.R, 2), p) + to.T[2];
        const size_t k = 4 * (size_t(to.lens[1] * y / z + to.lens[3]) * i.width + size_t(to.lens[0] * x / z + to.lens[2]));
        return std::array<int, 3>{i.pixels[k], i.pixels[k + 1], i.pixels[k + 2]};
    };
    const auto matches = [&](const std::string &name, size_t most = 1000) {
        for (const Json &e : expected[name.c_str()].GetArray()) {
            v.setClip(int(number(e, "clip", 0)));
            v.setTime(number(e, "time", 0));
            if (e.HasMember("mode")) v.setMode(e["mode"].GetInt());
            const Image i = v.snapshot();
            std::string wrong;
            size_t seen = 0;
            for (const Json &p : e["points"].GetArray()) {
                if (seen++ >= most) break;
                const Vec3 where{p[0].GetDouble(), p[1].GetDouble(), p[2].GetDouble()};
                const auto got = at(i, where);
                for (rapidjson::SizeType c = 0; c < 3; c++) if (std::abs(got[c] - p[3][c].GetInt()) > number(e, "off", 3)) {
                    wrong += show(where) + " is " + std::to_string(got[0]) + "," + std::to_string(got[1]) + "," + std::to_string(got[2]) + "; ";
                    break;
                }
            }
            check(wrong.empty(), name + (e.HasMember("mode") ? std::string(", ") + modeName(v.settings.mode, nullptr) : format(", clip %.0f at %g s", number(e, "clip", 0), number(e, "time", 0))) + ", has its colors where they belong", wrong);
        }
    };
    const auto shadings = [&] { return v.scene ? modesOf(v.scene.get()) : std::vector<int>{}; };
    if (check(opened(v, gpu, fixture("gltf/materials.glb")).empty(), "materials.glb opens", v.error)) {
        check(shadings() == std::vector<int>{0, 1, 2, 3, 10, 11, 12, 13, 14, 15, 16, 17, 18}, "Shading has all that materials have");
        matches("materials.glb");
    }
    check(opened(v, gpu, fixture("gltf/environment.glb")).empty() && shadings() == std::vector<int>{0, 1, 2, 3, 10, 11, 12, 13} && v.settings.mode == 0, "a model without textures has no more than it has, and starts with Color");
    for (const std::string name : {"meshopt.glb", "ktx2.glb", "moving.glb", "still.gltf"}) if (check(opened(v, gpu, fixture("gltf/" + name)).empty(), name + " opens", v.error)) matches(name);
    if (!v.scene) return;
    check(v.settings.up == "y" && v.camera.up[1] == 1 && !v.clip() && shadings() == std::vector<int>{0, 1, 2, 3, 10, 16, 18}, "a glTF's up is +y, and an unlit one has only its color, opacity and UVs to show");
    const std::string cameras = folder.write("around.json", R"([{"img_name":"a","width":100,"height":100,"position":[0,0,9],"rotation":[[1,0,0],[0,-1,0],[0,0,-1]],"fx":100,"fy":100},{"img_name":"b","width":100,"height":100,"position":[3,0,9],"rotation":[[1,0,0],[0,-1,0],[0,0,-1]],"fx":100,"fy":100}])");
    check(opened(v, gpu, cameras).empty() && v.cameras, "cameras open over it", v.error);
    v.setUp("capture");
    v.setCapture(nullptr);
    check(v.settings.up == "y" && v.camera.up[1] == 1, "and without them it's upright again", v.settings.up);
    const Image color = v.snapshot();
    std::vector<Image> shaded = {color};
    for (const int mode : {1, 2, 3}) {
        v.setMode(mode);
        const Image i = v.snapshot();
        check(std::all_of(shaded.begin(), shaded.end(), [&](const Image &o) { return apart(o, i) > 0.1; }), std::string(modeName(mode, v.scene.get())) + " is another picture");
        shaded.push_back(i);
    }
    v.setMode(2);
    const auto facing = at(v.snapshot(), {1.5, 0, 0});
    check(std::abs(facing[0] - 128) <= 2 && std::abs(facing[1] - 128) <= 2 && facing[2] >= 253, "Normals of what faces +z are blue");
    v.setMode(0);

    // The lines' color.
    v.settings.outline = true;
    const Vec3 between{4.6, 1.6, 0};
    const auto close = [](const std::array<int, 3> &a, const std::array<int, 3> &b) { return std::abs(a[0] - b[0]) < 60 && std::abs(a[1] - b[1]) < 60 && std::abs(a[2] - b[2]) < 60; };
    check(close(at(v.snapshot(), between), {89, 217, 255}), "Polys draws the triangles' edges");
    check(v.give("lineColor", std::string("#ff0000"), true) && close(at(v.snapshot(), between), {255, 0, 0}), "Line color colors them");
    check(v.give("lineColor", std::string("#59d9ff"), true) && !v.settings.lineColor, "the first one is none picked");
    v.settings.outline = false;

    // Dithered, for a slow card: on average as it is blended, whichever part comes first, and only what's see-through.
    Quality less;
    less.opaque = true;
    const Image rough = pictureOf(v, gpu, less);
    const auto mean = [&](const Image &i, double x) {
        const Projection to = v.projection();
        const Vec3 p{x, 0, 0.1};
        const double X = dot(row(to.R, 0), p) + to.T[0], Y = dot(row(to.R, 1), p) + to.T[1], Z = dot(row(to.R, 2), p) + to.T[2];
        const int half = int(0.35 * to.lens[0] / Z), u = int(to.lens[0] * X / Z + to.lens[2]), w = int(to.lens[1] * Y / Z + to.lens[3]);
        std::array<double, 4> sum{};
        for (int b = w - half; b < w + half; b++) for (int a = u - half; a < u + half; a++) for (size_t c = 0; c < 3; c++) {
            const size_t k = (size_t(b) * i.width + size_t(a)) * 4 + c;
            sum[c] += i.pixels[k] / (4.0 * half * half);
            sum[3] = std::max(sum[3], std::abs(double(i.pixels[k]) - color.pixels[k])); // the furthest from the full picture
        }
        return sum;
    };
    for (const auto &[x, by] : {std::pair{0.0, 1.0}, {3.0, 6.0}, {6.0, 8.0}}) {
        const auto a = mean(color, x), b = mean(rough, x);
        check(std::abs(a[0] - b[0]) < by && std::abs(a[1] - b[1]) < by && std::abs(a[2] - b[2]) < by && (x == 0 || b[3] > 20), format("at x = %g, the dithered picture is as the full one on average", x), show({b[0], b[1], b[2]}) + " for " + show({a[0], a[1], a[2]}));
    }

    // Playing: around to its start at its end, and paused by its slider.
    if (check(opened(v, gpu, fixture("gltf/moving.glb")).empty(), "another opens", v.error) && check(v.plays() && v.lively(), "it plays")) {
        double now = 5000;
        const auto steps = [&](int n) { for (int k = 0; k < n; k++) v.step(now += 50, "", false, false), gpu.flush(); };
        const double duration = v.clip()->duration;
        v.step(now, "", false, false);
        steps(10);
        check(std::abs(v.playback.time - 0.5) < 1e-6, "for as long as it's been", format("%g", v.playback.time));
        steps(int(duration / 0.05));
        check(std::abs(v.playback.time - 0.5) < 1e-6, "and starts over at its end", format("%g", v.playback.time));
        check(v.give("clipTime", 1.0, false) && !v.plays() && v.playback.time == 1, "a given time pauses it");
        check(v.give("clip", 1.0, false) && v.playback.clip == 1 && v.playback.time == 0, "another clip starts at 0");
        v.setClip(0);
        v.setTime(1);
        steps(8);
        check(!v.lively(), "paused, it rests");
    }

    // The environment map behind the model.
    if (check(opened(v, gpu, fixture("gltf/environment.glb")).empty(), "environment.glb opens", v.error)) {
        matches("environment.glb");
        const auto corner = [&] {
            const Image i = v.snapshot();
            return std::array<int, 3>{i.pixels[0], i.pixels[1], i.pixels[2]};
        };
        check(v.hasEnvironment() && v.give("background", std::string("#102030"), true) && corner() != std::array<int, 3>{16, 32, 48}, "its map is the background");
        check(v.give("environment", false, false) && corner() == std::array<int, 3>{16, 32, 48}, "off, the background's color shows");
        matches("environment.glb", 3);
    }

    // Made here: what a clip grows from nothing, skins under nodes that are elsewhere, and flat parts with a normal map.
    const auto quads = [&](const std::string &name, const std::string &nodes, const std::string &more, const std::string &primitives) {
        Bytes b;
        const auto add = [&](const auto &list) { const auto *p = reinterpret_cast<const uint8_t *>(list.data()); b.insert(b.end(), p, p + list.size() * sizeof list[0]); };
        add(std::vector<float>{-5, -5, 0, 5, -5, 0, 5, 5, 0, -5, -5, 0, 5, 5, 0, -5, 5, 0}); // 0: places
        add(std::vector<float>{0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0});                         // 72: texture coordinates
        add(std::vector<float>(24));                                                         // 120: joints, all the first
        add(std::vector<float>{1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0}); // 216: weights
        add(std::vector<float>{0, 1, 0, 0, 0, 10, 10, 10});                                  // 312: times, scales
        return folder.write(name, R"({"asset":{"version":"2.0"},"scene":0,"buffers":[{"byteLength":)" + std::to_string(b.size()) + R"(,"uri":"b.bin"}],"bufferViews":[{"buffer":0,"byteLength":)" + std::to_string(b.size()) + R"(}],
            "accessors":[{"bufferView":0,"componentType":5126,"count":6,"type":"VEC3","min":[-5,-5,0],"max":[5,5,0]},{"bufferView":0,"byteOffset":72,"componentType":5126,"count":6,"type":"VEC2"},
            {"bufferView":0,"byteOffset":120,"componentType":5121,"count":6,"type":"VEC4"},{"bufferView":0,"byteOffset":216,"componentType":5126,"count":6,"type":"VEC4"},
            {"bufferView":0,"byteOffset":312,"componentType":5126,"count":2,"type":"SCALAR","min":[0],"max":[1]},{"bufferView":0,"byteOffset":320,"componentType":5126,"count":2,"type":"VEC3"}],"nodes":)" + nodes + "," + more + R"(,"meshes":)" + primitives + "}").empty() ? std::string() : (folder.write("b.bin", {b.begin(), b.end()}), folder.path(name));
    };
    const std::string grows = quads("grows.gltf", R"([{"mesh":0}],"scenes":[{"nodes":[0]}])", R"("animations":[{"channels":[{"sampler":0,"target":{"node":0,"path":"scale"}}],"samplers":[{"input":4,"output":5}]}])", R"([{"primitives":[{"attributes":{"POSITION":0}}]}])");
    check(opened(v, gpu, grows).empty() && std::abs(v.scene->bounds->size - 100 * std::sqrt(2.0)) < 1, "a model that grows from nothing is framed by what it becomes", v.error + format("%g", v.scene ? v.scene->bounds->size : 0));
    std::array<Image, 2> skins;
    for (const int off : {0, 1}) {
        const std::string place = off ? R"("translation":[0,0,-5],)" : "";
        const std::string file = quads("skins.gltf", R"([{)" + place + R"("mesh":0,"skin":0},{"mesh":1,"skin":1},{},{"translation":[0,0,-1]}],"scenes":[{"nodes":[0,1,2,3]}])", R"("skins":[{"joints":[2]},{"joints":[3]}],
            "materials":[{"alphaMode":"BLEND","pbrMetallicRoughness":{"baseColorFactor":[1,0,0,0.5]},"extensions":{"KHR_materials_unlit":{}}},{"alphaMode":"BLEND","pbrMetallicRoughness":{"baseColorFactor":[0,0,1,0.5]},"extensions":{"KHR_materials_unlit":{}}}])",
            R"([{"primitives":[{"material":0,"attributes":{"POSITION":0,"JOINTS_0":2,"WEIGHTS_0":3}}]},{"primitives":[{"material":1,"attributes":{"POSITION":0,"JOINTS_0":2,"WEIGHTS_0":3}}]}])");
        if (check(opened(v, gpu, file).empty(), "two skins open", v.error)) skins[size_t(off)] = v.snapshot();
    }
    const auto front = at(skins[0], {0, 0, 0});
    check(front[0] > front[2] && apart(skins[0], skins[1]) == 0, "see-through skins are in order by their joints, wherever their nodes are", show({double(front[0]), double(front[1]), double(front[2])}));
    const std::string map = R"("materials":[{"normalTexture":{"index":0}}],"textures":[{"source":0}],"images":[{"uri":"colors of four.png"}])";
    folder.write("colors of four.png", [] { const Bytes png = fileBytes(fixture("gltf/colors of four.png")); return std::string(png.begin(), png.end()); }());
    std::array<Image, 2> flat;
    for (const int has : {0, 1}) {
        const std::string file = quads("flat.gltf", R"([{"mesh":0}],"scenes":[{"nodes":[0]}])", map, std::string(R"([{"primitives":[{)") + (has ? R"("material":0,)" : "") + R"("attributes":{"POSITION":0,"TEXCOORD_0":1}}]}])");
        if (check(opened(v, gpu, file).empty(), "a flat part opens", v.error)) v.setMode(2), flat[size_t(has)] = v.snapshot(), v.setMode(0);
    }
    const auto plain = at(flat[0], {1, 1, 0});
    check(std::abs(plain[0] - 128) <= 2 && plain[2] >= 253 && apart(flat[0], flat[1]) > 1, "a part without normals has its normal map", show({double(plain[0]), double(plain[1]), double(plain[2])}));

    // A line color that cameras bring goes when they do, to none picked, whatever is open by then.
    const std::string red = folder.write("red.json", R"({"cameras":[{"img_name":"a","width":100,"height":100,"position":[0,0,9],"rotation":[[1,0,0],[0,-1,0],[0,0,-1]],"fx":100,"fy":100}],"settings":{"lineColor":"#ff0000"}})");
    check(opened(v, gpu, red).empty() && v.settings.lineColor, "cameras bring a line color", v.error);
    v.setCapture(nullptr);
    check(!v.settings.lineColor, "and take it along");

    // A folder stands for the model in it, and without an image it opens and says so.
    const Bytes text = fileBytes(fixture("gltf/still.gltf")), bin = fileBytes(fixture("gltf/still.bin"));
    folder.write("model/sub/still.gltf", {text.begin(), text.end()});
    folder.write("model/sub/still.bin", {bin.begin(), bin.end()});
    v.openAll({folder.path("model")});
    finish(v, gpu);
    check(v.error.empty() && v.scene->name == "still.gltf" && std::find(v.scene->rows.begin(), v.scene->rows.end(), std::pair<std::string, std::string>{"Missing", "colors of four.png"}) != v.scene->rows.end(), "a folder opens the model in it", v.error);
    std::string away(text.begin(), text.end());
    away.replace(away.find("still.bin"), 9, "/still.bin");
    check(has(opened(v, gpu, folder.write("model/away.gltf", away)), "needs /still.bin"), "a file elsewhere on the computer isn't read", v.error);
    check(opened(v, gpu, folder.write("after.ply", TrianglePly)).empty() && v.settings.up == "-y" && v.camera.up[1] == -1, "Up goes back for a mesh", v.settings.up);
    v.clear();
}

// Meshes with textures or colors on their vertices, and points, from .ply and .zply (as the page's tests/textures.mjs).
void textures(Gpu &gpu, const Folder &folder)
{
    using Rgb8 = std::array<int, 3>;
    constexpr Rgb8 Red{230, 20, 20}, Green{20, 200, 20}, Blue{20, 20, 230}, Yellow{230, 230, 20}, Magenta{250, 0, 250};
    const auto png = [&](const std::string &name, uint32_t size, const std::function<Rgb8(uint32_t, uint32_t)> &color) {
        Image i{size, size, std::vector<uint8_t>(size_t(size) * size * 4, 255)};
        for (uint32_t y = 0; y < size; y++) for (uint32_t x = 0; x < size; x++) for (size_t c = 0; c < 3; c++) i.pixels[(size_t(y) * size + x) * 4 + c] = uint8_t(color(x, y)[c]);
        const std::string at = folder.write(name, "");
        savePng(at, i);
        const Bytes b = fileBytes(at);
        return std::string(b.begin(), b.end());
    };
    const auto corner = [&](uint32_t x, uint32_t y) { return y < 32 ? (x < 32 ? Red : Green) : (x < 32 ? Blue : Yellow); }; // from the top left
    const std::string quarters = png("textured/quarters.png", 64, corner), plain = png("textured/plain.png", 16, [&](uint32_t, uint32_t) { return Blue; });
    png("textured/checker.png", 1024, [](uint32_t x, uint32_t y) { return (x + y) % 2 ? Rgb8{255, 255, 255} : Rgb8{0, 0, 0}; });
    png("textured/deep/er/quarters.png", 64, corner);
    png("elsewhere/quarters.png", 64, corner);

    // A square from (-1, -1) to (1, 1), 5 away. The camera's y goes down, and the coordinates' v goes up.
    const auto lines = [](const std::vector<std::string> &all) {
        std::string out;
        for (const std::string &l : all) out += l + "\n";
        return out;
    };
    const auto ply = [&](const std::vector<std::string> &names, const std::vector<std::string> &props, const std::vector<std::string> &vertices, const std::vector<std::string> &faceProps, const std::vector<std::string> &faces) {
        std::vector<std::string> h = {"ply", "format ascii 1.0"};
        for (const std::string &n : names) h.push_back("comment TextureFile " + n);
        h.push_back("element vertex " + std::to_string(vertices.size()));
        for (const char *p : {"float x", "float y", "float z"}) h.push_back(std::string("property ") + p);
        for (const std::string &p : props) h.push_back("property " + p);
        if (!faces.empty()) h.insert(h.end(), {"element face " + std::to_string(faces.size()), "property list uchar int vertex_indices"});
        for (const std::string &p : faceProps) h.push_back("property " + p);
        h.push_back("end_header");
        return lines(h) + lines(vertices) + lines(faces);
    };
    const std::vector<std::string> square = {"-1 -1 5", "1 -1 5", "1 1 5", "-1 1 5"}, uvs = {" 0 1", " 1 1", " 1 0", " 0 0"}, one = {"4 0 1 2 3"};
    const std::string corners = "8 0 1 1 1 1 0 0 0", list = "list uchar float texcoord";
    const auto with = [](std::vector<std::string> to, const std::vector<std::string> &more) {
        for (size_t k = 0; k < to.size(); k++) to[k] += more[k % more.size()];
        return to;
    };
    const auto onCorners = [&](const std::string &name, const std::string &given) { return ply(name.empty() ? std::vector<std::string>{} : std::vector{name}, {}, square, {list}, {one[0] + " " + given}); };
    const auto write = [&](const std::string &name, const std::string &text) { return folder.write("textured/" + name, text); };

    Viewer v(gpu, "");
    v.setBox(400, 300, 1);
    // The square is from 100 to 300 across and 50 to 250 down.
    const auto look = [&](int mode = -1) {
        FixedCamera f;
        f.R = {1, 0, 0, 0, 1, 0, 0, 0, 1};
        f.lens = {500, 500, 200, 150};
        f.width = 400;
        f.height = 300;
        v.camera.fixed = f;
        if (mode >= 0) v.setMode(mode);
        return v.snapshot();
    };
    const auto at = [](const Image &i, size_t x, size_t y) { return Rgb8{i.pixels[(y * i.width + x) * 4], i.pixels[(y * i.width + x) * 4 + 1], i.pixels[(y * i.width + x) * 4 + 2]}; };
    const auto like = [](const Rgb8 &a, const Rgb8 &b, int most = 3) { return std::abs(a[0] - b[0]) <= most && std::abs(a[1] - b[1]) <= most && std::abs(a[2] - b[2]) <= most; };
    const auto say = [](const Rgb8 &c) { return format(" %d", c[0]) + format(",%d", c[1]) + format(",%d", c[2]); };
    const auto isQuarters = [&](const std::string &what) {
        const Image i = look();
        const Rgb8 a = at(i, 130, 80), b = at(i, 270, 80), c = at(i, 130, 220), d = at(i, 270, 220);
        check(v.error.empty() && v.settings.mode == 0 && like(a, Red) && like(b, Green) && like(c, Blue) && like(d, Yellow), what, v.error + say(a) + say(b) + say(c) + say(d));
    };
    const auto opens = [&](const std::string &place) {
        v.clear();
        opened(v, gpu, place);
    };

    // gsoup.Texture's own layout: binary, double positions, triangles, and a chart.
    std::string gsoup = "ply\nformat binary_little_endian 1.0\ncomment TextureFile quarters.png\nelement vertex 4\nproperty double x\nproperty double y\nproperty double z\n"
                        "element face 2\nproperty list uchar int vertex_indices\nproperty list uchar float texcoord\nproperty int chart\nend_header\n";
    const auto raw = [&](const auto &x) { gsoup.append(reinterpret_cast<const char *>(&x), sizeof x); };
    for (const std::array<double, 3> &p : {std::array{-1., -1., 5.}, {1., -1., 5.}, {1., 1., 5.}, {-1., 1., 5.}}) raw(p);
    const float uvOf[4][2] = {{0, 1}, {1, 1}, {1, 0}, {0, 0}};
    for (const std::array<int32_t, 3> &ids : {std::array{0, 1, 2}, {0, 2, 3}}) {
        gsoup += char(3), raw(ids), gsoup += char(6);
        for (const int32_t i : ids) raw(uvOf[i]);
        raw(int32_t(0));
    }

    const std::string named = onCorners("quarters.png", corners);
    const std::vector<std::pair<std::string, std::string>> files = {{"corners.ply", named}, {"gsoup.ply", gsoup}, {"path.ply", onCorners("C:\\scans\\My Out\\quarters.png", corners)},
        {"up.ply", onCorners("../../quarters.png", corners)}, {"deep.ply", onCorners("./deep/er/quarters.png", corners)}, {"u.ply", ply({"quarters.png"}, {"float u", "float v"}, with(square, uvs), {}, one)},
        {"s.ply", ply({"quarters.png"}, {"float s", "float t"}, with(square, uvs), {}, one)}, {"texture_u.ply", ply({"quarters.png"}, {"float texture_u", "float texture_v"}, with(square, uvs), {}, one)}};
    for (const auto &[name, text] : files) {
        opens(write(name, text));
        isQuarters(name + " has the texture beside it");
    }
    check(!v.scene->rows.empty() && v.scene->rows.back() == Rows::value_type{"Texture", "quarters.png, 64 × 64"}, "the panel says which");
    for (const auto &[name, text] : std::vector<std::pair<std::string, std::string>>{{"after", zipOf({{"a.ply", named}, {"quarters.png", quarters}})}, {"before", zipOf({{"quarters.png", quarters}, {"a.ply", named}})},
             {"folder", zipOf({{"out/plain/quarters.png", plain}, {"out/mesh.ply", onCorners("textures/quarters.png", corners)}, {"out/textures/quarters.png", quarters}})},
             {"case", zipOf({{"a.ply", files[2].second}, {"Quarters.PNG", quarters}})}, {"only", zipOf({{"a.ply", onCorners("", corners)}, {"picture.png", quarters}})}}) {
        opens(folder.write("zipped/" + name + ".zply", text));
        isQuarters(name + ".zply has its own");
    }

    // From another folder, opened with it.
    const std::string alone = folder.write("alone/corners.ply", named);
    v.clear();
    v.openAll({folder.path("elsewhere/quarters.png"), alone});
    finish(v, gpu);
    isQuarters("a picture that's opened with a mesh is its texture");
    v.openAll({folder.path("elsewhere/quarters.png")});
    finish(v, gpu);
    check(has(v.error, "quarters.png is a picture") && v.scene, "a picture alone says so", v.error);

    opens(write("repeated.ply", onCorners("quarters.png", "8 0 2 2 2 2 0 0 0")));
    Image i = look();
    check(like(at(i, 110, 60), Red) && like(at(i, 210, 60), Red) && like(at(i, 110, 160), Red) && like(at(i, 210, 160), Red) && like(at(i, 190, 140), Yellow), "a texture repeats", say(at(i, 210, 160)));
    opens(write("far.ply", onCorners("checker.png", corners)));
    i = look();
    for (const auto &[x, y] : {std::pair<size_t, size_t>{130, 80}, {201, 151}, {270, 221}}) check(like(at(i, x, y), {128, 128, 128}, 12), "a texture that's far away is smoothed", say(at(i, x, y)));

    // The left third has the second texture, the middle the first, and the right none, but colors.
    const std::vector<std::string> thirds = {"-1 -1 5", "-0.4 -1 5", "-0.4 1 5", "-1 1 5", "0.4 -1 5", "0.4 1 5", "1 -1 5", "1 1 5"}, colors = {"uchar red", "uchar green", "uchar blue"};
    const std::vector<std::string> strips = {"4 4 6 7 5 0 -1", "4 1 4 5 2 " + corners + " 0", "4 0 1 2 3 " + corners + " 1"};
    opens(write("several.ply", ply({"quarters.png", "plain.png"}, colors, with(thirds, {" 250 0 250"}), {list, "int texnumber"}, strips)));
    i = look();
    check(v.error.empty() && like(at(i, 130, 80), Blue) && like(at(i, 180, 80), Red) && like(at(i, 220, 220), Yellow) && like(at(i, 270, 150), Magenta), "several textures each have their faces, and those without have colors", v.error + say(at(i, 130, 80)) + say(at(i, 180, 80)) + say(at(i, 270, 150)));
    opens(write("lacking.ply", ply({"quarters.png", "gone.png"}, colors, with(thirds, {" 250 0 250"}), {list, "int texnumber"}, strips)));
    i = look();
    check(has(v.error, "gone.png, wasn't found") && like(at(i, 130, 80), Magenta) && like(at(i, 180, 80), Red), "without one of them, its faces have their colors too", v.error + say(at(i, 130, 80)));

    // Without its texture.
    write("bad.png", "not a picture");
    for (const auto &[place, what] : std::vector<std::pair<std::string, const char *>>{{alone, "quarters.png, wasn't found"}, {folder.write("zipped/without.zply", zipOf({{"a.ply", named}})), "quarters.png, wasn't found"},
             {write("bad.ply", onCorners("bad.png", corners)), "bad.png, can't be read"}}) {
        opens(place);
        i = look();
        check(has(v.error, what) && v.scene && v.settings.mode == 1 && modesOf(v.scene.get())[0] == 1 && drawn(i) > 0.3, nameOf(place) + " without its texture says so, and shows the mesh", v.error);
    }

    opens(write("corners.ply", named));
    i = look(2);
    check(like(at(i, 130, 80), at(i, 270, 220)) && !like(at(i, 130, 80), Red, 40), "normals are the mesh's", say(at(i, 130, 80)));

    // Colors on vertices and faces, and points.
    const std::vector<std::string> bytes = {" 200 0 0", " 0 200 0", " 0 200 0", " 200 0 0"}, shares = {" 0.784 0 0", " 0 0.784 0", " 0 0.784 0", " 0.784 0 0"};
    const std::string onVertices = ply({}, colors, with(square, bytes), {}, one);
    std::vector<std::string> dots;
    for (int k = 0; k < 1600; k++) dots.push_back(format("%g ", (k % 40) / 20. - 0.975) + format("%g", (k / 40) / 20. - 0.975) + (k % 40 >= 20 ? " 5 0 200 0" : " 5 200 0 0"));
    const std::string points = ply({}, colors, dots, {}, {});
    for (const std::string &place : {write("uchar.ply", onVertices), write("uchar.zply", zipOf({{"a.ply", onVertices}})), write("double.ply", ply({}, {"double red", "double green", "double blue"}, with(square, shares), {}, one)),
             write("diffuse.ply", ply({}, {"uchar diffuse_red", "uchar diffuse_green", "uchar diffuse_blue"}, with(square, bytes), {}, one))}) {
        opens(place);
        i = look();
        check(v.error.empty() && v.settings.mode == 0 && like(at(i, 103, 150), {197, 3, 0}, 6) && like(at(i, 200, 150), {100, 100, 0}, 6) && like(at(i, 297, 150), {3, 197, 0}, 6), nameOf(place) + " has its vertices' colors", v.error + say(at(i, 103, 150)) + say(at(i, 200, 150)));
    }
    for (const std::string &place : {write("points.ply", points), write("points.zply", zipOf({{"a.ply", points}}))}) {
        opens(place);
        i = look();
        check(v.error.empty() && v.scene->kind == Kind::Points && v.scene->count == 1600 && like(at(i, 152, 152), {200, 0, 0}) && like(at(i, 252, 152), {0, 200, 0}), nameOf(place) + " has its points' colors", v.error + say(at(i, 152, 152)));
    }
}

// Points with normals and radii, as tests/surfels.mjs checks them on the page.
void surfels(Gpu &gpu, const Folder &folder)
{
    using Rgb8 = std::array<int, 3>;
    const Rgb8 Red{200, 0, 0}, Green{0, 200, 0}, Blue{0, 0, 200}, None{0, 0, 0};
    const std::string normal = "nx ny nz", radius = "radius", color = "red green blue";
    // A line a point, of x y z and the rest that `props` names.
    const auto ply = [](const std::string &props, const std::vector<std::string> &points) {
        std::string out = "ply\nformat ascii 1.0\nelement vertex " + std::to_string(points.size()) + "\n";
        std::istringstream names("x y z " + props);
        for (std::string n; names >> n;) out += (n == "red" || n == "green" || n == "blue" ? "property uchar " : "property float ") + n + "\n";
        out += "end_header\n";
        for (const std::string &p : points) out += p + "\n";
        return out;
    };
    const auto write = [&](const std::string &name, const std::string &text) { return folder.write("surfels/" + name, text); };
    const std::string all = normal + " " + radius + " " + color;
    // The camera is at the origin and looks along z, with 100 pixels to a unit at 5 away: one that faces it, one that's turned 60° around y,
    // and one that faces away.
    const std::vector<std::string> three = {"-1 0 5 0 0 -1 0.4 200 0 0", "1 0 5 0.8660254 0 -0.5 0.8 0 200 0", "0 -0.9 5 0 0 1 0.2 0 0 200"};

    Viewer v(gpu, "");
    v.setBox(400, 300, 1);
    const auto look = [&](int mode = -1) {
        FixedCamera f;
        f.lens = {500, 500, 200, 150};
        f.width = 400;
        f.height = 300;
        v.camera.fixed = f;
        if (mode >= 0) v.setMode(mode);
        return v.snapshot();
    };
    const auto at = [](const Image &i, size_t x, size_t y) { return Rgb8{i.pixels[(y * i.width + x) * 4], i.pixels[(y * i.width + x) * 4 + 1], i.pixels[(y * i.width + x) * 4 + 2]}; };
    const auto like = [](const Rgb8 &a, const Rgb8 &b, int most = 3) { return std::abs(a[0] - b[0]) <= most && std::abs(a[1] - b[1]) <= most && std::abs(a[2] - b[2]) <= most; };
    struct Pixel {
        size_t x, y;
        Rgb8 color;
    };
    const auto has = [&](const Image &i, const std::vector<Pixel> &pixels, const std::string &what) {
        std::string wrong = v.error;
        for (const Pixel &p : pixels) if (const Rgb8 c = at(i, p.x, p.y); !like(c, p.color)) wrong += format(" (%zu, %zu) is %d,%d,%d", p.x, p.y, c[0], c[1], c[2]);
        check(wrong.empty(), what, wrong);
    };
    const std::vector<Pixel> isThree = {{100, 150, Red}, {138, 150, Red}, {143, 150, None}, {100, 188, Red}, {100, 193, None}, {272, 150, Green}, {265, 150, None}, {320, 150, Green}, {327, 150, None}, {300, 75, Green},
        {300, 65, None}, {200, 60, Blue}, {218, 60, Blue}, {223, 60, None}};
    for (const std::string &place : {write("three.ply", ply(all, three)), write("three.zply", zipOf({{"a.ply", ply(all, three)}})), write("compare.ply", ply(normal + " scalar_Radius " + color, three))}) {
        v.clear();
        opened(v, gpu, place);
        check(v.scene->surfels && v.settings.pointShape == 3, nameOf(place) + " opens as surfels");
        has(look(), isThree, nameOf(place) + ": across their normals, as large as they are, with their colors");
    }
    check(v.scene->rows.back() == Rows::value_type{"Radii", "the file's, typically 0.400"} && std::abs(v.pointRadius() - 0.4) < 1e-6, "the panel says how large", v.scene->rows.back().second);
    v.settings.pointSize = std::log10(2);
    has(look(), {{177, 150, Red}, {200, 97, Blue}, {183, 150, None}}, "Point size makes them all larger");
    v.settings.pointSize = 0;
    has(look(2), {{300, 150, {238, 128, 64}}, {100, 150, {128, 128, 0}}, {200, 60, {128, 128, 0}}}, "normals are the file's, turned toward the camera");
    const Image deep = look(3);
    check(!like(at(deep, 272, 150), at(deep, 320, 150), 10) && like(at(deep, 70, 150), at(deep, 130, 150), 1), "each has its own depth all over");
    v.settings.pointShape = 0;
    has(look(0), {{225, 150, Green}, {375, 150, Green}, {385, 150, None}, {138, 150, Red}}, "as discs, they face the camera");

    opened(v, gpu, write("plain.ply", ply(normal + " " + radius, {"-1 0 5 0 0 -1 0.4", "1 0 5 0.8660254 0 -0.5 0.8"})));
    const Image plain = look();
    check(v.settings.mode == 1 && v.settings.pointShape == 3 && !like(at(plain, 100, 150), None, 20) && !like(at(plain, 300, 150), at(plain, 100, 150), 10) && like(at(plain, 265, 150), None), "without colors, they're shaded by their normals");
    opened(v, gpu, write("through.ply", ply(all, {"0 0 5 0 0 -1 0.8 200 0 0", "0 0 5 0.70710678 0 -0.70710678 0.8 0 200 0"})));
    has(look(), {{170, 150, Green}, {195, 150, Green}, {205, 150, Red}, {230, 150, Red}}, "they meet where they cross");
    const std::string left = "-0.2 0 5 0 0 -1 0.5 200 0 0", right = "0.2 0 5 0 0 -1 0.5 0 200 0";
    for (const auto &[name, points] : {std::pair<std::string, std::vector<std::string>>{"overlap.ply", {left, right}}, {"reversed.ply", {right, left}}}) {
        opened(v, gpu, write(name, ply(all, points)));
        has(look(), {{160, 150, Red}, {196, 150, Red}, {204, 150, Green}, {240, 150, Green}, {196, 180, Red}, {204, 120, Green}}, name + ": where they overlap, the one with the nearer center shows");
    }
    opened(v, gpu, write("lacking.ply", ply(all, {"-1 0 5 0 0 -1 0 200 0 0", "0 0 5 0 0 0 0.4 0 200 0", "1 0 5 0 0 -1 0.4 0 0 200"})));
    has(look(), {{100, 150, Red}, {138, 150, Red}, {143, 150, None}, {200, 150, Green}, {238, 150, Green}, {300, 150, Blue}}, "one without a radius has a typical one, and one without a normal faces the camera");

    // The shape goes back.
    opened(v, gpu, write("sizes.ply", ply(radius + " " + color, {"-1 0 5 0.4 200 0 0", "1 0 5 0.8 0 200 0"})));
    check(v.settings.pointShape == 0, "without normals they're discs");
    has(look(), {{138, 150, Red}, {143, 150, None}, {225, 150, Green}}, "with their own radii");
    v.settings.pointShape = 2;
    opened(v, gpu, write("three.ply", ply(all, three)));
    const int then = v.settings.pointShape;
    opened(v, gpu, write("normals.ply", ply(normal + " " + color, {"-1 0 5 0 0 -1 200 0 0", "1 0 5 0 0 -1 0 200 0"})));
    check(then == 3 && v.settings.pointShape == 2 && v.scene->radius == 0, "without radii, the shape is what it was before the surfels");
    v.settings.pointShape = 3;
    v.settings.pointSize = -0.6;
    has(look(), {{100, 150, Red}, {300, 150, Green}}, "but surfels can be picked, all as large");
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
    models(*gpu, folder);
    textures(*gpu, folder);
    surfels(*gpu, folder);
    return report("render");
}
