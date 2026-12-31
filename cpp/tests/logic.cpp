// The tree and what's in view, adapting, numbers and names, cameras and metadata.
#include "adapt.hpp"
#include "bvh.hpp"
#include "capture.hpp"
#include "check.hpp"
#include "collect.hpp"
#include "json.hpp"
#include "pool.hpp"

#include <random>

using namespace soupy;

static View lookFrom(const Vec3 &eye, double yaw, double pitch)
{
    View v;
    const double a = std::cos(yaw), b = std::sin(yaw), c = std::cos(pitch), d = std::sin(pitch);
    v.R = {a, 0, -b, b * d, c, a * d, b * c, -d, a * c};
    v.eye = eye;
    for (int k = 0; k < 3; k++) v.T[size_t(k)] = -dot(row(v.R, k), eye);
    v.lens = {180, 170, 110, 90};
    v.W = 240;
    v.H = 180;
    return v;
}
static bool seen(const View &v, const Vec3 &p)
{
    const double x = dot(row(v.R, 0), p) + v.T[0], y = dot(row(v.R, 1), p) + v.T[1], z = dot(row(v.R, 2), p) + v.T[2];
    if (z < 1e-3) return false;
    const double u = v.lens[0] * x / z + v.lens[2], w = v.lens[1] * y / z + v.lens[3];
    return u >= 0 && u <= v.W && w >= 0 && w <= v.H;
}

static void trees()
{
    for (const size_t n : {1, 255, 256, 257, 5000, 60000}) for (const int kind : {0, 1, 2}) {
        const bool soup = kind == 0;
        const std::string what = std::to_string(n) + (soup ? " quads" : kind == 1 ? " Gaussians" : " flat Gaussians");
        Collect c;
        loadFile(*fromMemory(bytesOf(soup ? plyOf(manyQuads(n)) : plyOf(manyGaussians(n), kind == 2)), "many.ply"), c);
        Scene &s = *c.scene;
        setThreads(1);
        const auto alone = buildBvh(s, s.count);
        for (const unsigned t : {2u, 7u, 16u}) {
            setThreads(t);
            const auto tree = buildBvh(s, s.count);
            check(tree->items == alone->items && tree->boxes == alone->boxes && tree->blocks == alone->blocks, "the tree of " + what + " is the same with " + std::to_string(t) + " threads");
        }
        const Bvh &tree = *alone;
        std::vector<uint32_t> sorted = tree.items;
        std::sort(sorted.begin(), sorted.end());
        bool each = sorted.size() == n && tree.blocks == (n + LeafSize - 1) / LeafSize;
        for (size_t i = 0; i < sorted.size(); i++) each &= sorted[i] == i;
        check(each, "the tree has each of " + what + " once");

        // Whatever has a corner, or a Gaussian's center, in the picture is in a leaf that's drawn.
        s.bvh = alone;
        std::vector<uint32_t> leafOf(n);
        for (size_t i = 0; i < n; i++) leafOf[tree.items[i]] = uint32_t(i / LeafSize);
        Random random;
        size_t left = 0, drawn = 0;
        bool order = true;
        for (int k = 0; k < 30; k++) {
            View v = lookFrom({random.spread(14), random.spread(14), random.spread(14)}, random.spread(Pi), random.spread(1));
            v.sigma = s.sigma, v.exponent = s.exponent;
            Leaves out;
            visibleLeaves(s, v, k % 2, out);
            std::vector<bool> shows(tree.blocks);
            uint32_t count = 0;
            for (const uint32_t l : out.leaves) shows[l] = true, count += l + 1 == tree.blocks ? uint32_t(n - (tree.blocks - 1) * LeafSize) : LeafSize;
            order &= count == out.count && std::set<uint32_t>(out.leaves.begin(), out.leaves.end()).size() == out.leaves.size();
            // The short one has to come last.
            for (size_t i = 0; i + 1 < out.leaves.size(); i++) order &= out.leaves[i] + 1 != tree.blocks || n % LeafSize == 0;
            drawn += out.count;
            for (size_t p = 0; p < n; p++) {
                if (shows[leafOf[p]]) continue;
                const Vec3 center{s.centers[p * 3], s.centers[p * 3 + 1], s.centers[p * 3 + 2]};
                bool in = seen(v, center);
                if (soup) for (const auto &[i, j] : {std::pair{-1, -1}, {1, -1}, {1, 1}, {-1, 1}}) {
                    Vec3 corner = center;
                    // offsets 0 and 1 are to two corners that are next to each other: the others are opposite them
                    const float *o = &s.poly[p * 24 + (i == j ? 4 : 8)];
                    for (size_t a = 0; a < 3; a++) corner[a] += (i == -1 && j == -1) || (i == 1 && j == -1) ? o[a] : -o[a];
                    in |= seen(v, corner);
                }
                left += in;
            }
        }
        check(left == 0, "nothing in view of " + what + " is left out", std::to_string(left));
        check(order, "the leaves of " + what + " come once each, the short one last");
        if (n >= 60000) check(drawn < 30 * n * 6 / 10, "leaves out of view of " + what + " are left out", std::to_string(double(drawn) / double(30 * n)));
    }
    setThreads(4);
}

static void adapting()
{
    const auto run = [](Adapter &a, const std::function<double(const Quality &)> &cost, int frames, double t) {
        for (int k = 0; k < frames; k++) {
            const double ms = cost(a.quality());
            t += std::max(ms, 16.0);
            a.took(a.quality().id, ms, t);
        }
        return t;
    };
    const auto full = [](const Adapter &a) { return !a.quality().opaque && !a.quality().plain && a.quality().scale == 1 && a.quality().says == "full"; };
    Adapter a;
    run(a, [](const Quality &) { return 10.0; }, 100, 0);
    check(full(a), "a fast card draws everything", a.quality().says);
    const auto pixels = [](const Quality &q) { return (q.opaque ? 5 : 15) + 60 * q.scale * q.scale; };
    double t = run(a, pixels, 100, 0);
    check(a.quality().opaque && a.quality().scale == 0.5 && !a.quality().plain, "a slow one sorts nothing and draws fewer pixels", a.quality().says);
    check(pixels(a.quality()) < Budget, "as many as there's time for");
    run(a, [&](const Quality &q) { return pixels(q) / 10; }, 400, t);
    check(full(a), "and everything again once there's time", a.quality().says);
    Adapter b;
    run(b, [](const Quality &) { return 80.0; }, 60, 0);
    check(full(b), "what doesn't help isn't left out", b.quality().says);
    Adapter m(Kind::Mesh);
    run(m, [](const Quality &q) { return 100 * q.scale * q.scale; }, 100, 0);
    check(!m.quality().opaque && !m.quality().plain && m.quality().scale == 0.5, "a mesh only gets fewer pixels", m.quality().says);
    Adapter g(Kind::Model, true), h(Kind::Model);
    run(g, [](const Quality &q) { return q.opaque ? 20.0 : 60.0; }, 100, 0);
    check(g.quality().opaque && g.quality().scale == 1 && g.quality().says == "depth buffer", "a model's see-through parts are dithered first", g.quality().says);
    run(h, [](const Quality &q) { return 100 * q.scale * q.scale; }, 100, 0);
    check(!h.quality().opaque && h.quality().scale == 0.5, "and one without any only gets fewer pixels", h.quality().says);
    Adapter fog(Kind::Volume, true), surface(Kind::Volume);
    run(fog, [](const Quality &q) { return q.opaque ? 20.0 : 60.0; }, 100, 0);
    check(fog.quality().opaque && fog.quality().scale == 1 && fog.quality().says == "fewer steps", "fog is dithered first", fog.quality().says);
    run(surface, [](const Quality &q) { return 100 * q.scale * q.scale; }, 100, 0);
    check(!surface.quality().opaque && surface.quality().scale == 0.5, "and a volume's surface only gets fewer pixels", surface.quality().says);
}

static void words()
{
    check(precise(0.0099999997, 3) == "0.0100" && precise(0.01, 3) == "0.0100" && precise(1.5, 3) == "1.50" && precise(999.9, 3) == "1000" && precise(0.002, 2) == "0.0020", "significant digits", precise(0.0099999997, 3) + " " + precise(999.9, 3));
    check(grouped(1234567) == "1,234,567" && grouped(12) == "12" && megabytes(1 << 20) == "1.00 MB", "sizes and counts");
    check(nameOf("https://a.b/c/my%20scene.zsoup?x=1#y") == "my scene.zsoup" && nameOf("/a/b/c.ply") == "c.ply", "a file's name");
    {
        std::string wrong;
        for (const auto &[uri, to] : std::vector<std::pair<std::string, std::string>>{{"red.png?v=2", "https://a.b/c/red.png?v=2"}, {"/tex/red.png", "https://a.b/tex/red.png"}, {"//d.e/red.png", "https://d.e/red.png"},
                 {"http://d.e/a b.png#x", "http://d.e/a%20b.png"}, {"d/my%20e.png", "https://a.b/c/d/my%20e.png"}, {"../e f.png", "https://a.b/c/../e%20f.png"}, {"?v=2", "https://a.b/c/m.gltf?v=2"}})
            if (resolved("https://a.b/c/m.gltf?x=/y#z", uri) != to) wrong += uri + " is " + resolved("https://a.b/c/m.gltf?x=/y#z", uri) + "; ";
        if (resolved("https://a.b", "e.png") != "https://a.b/e.png") wrong += "one at the top";
        check(wrong.empty(), "a URI in a file at a URL", wrong);
    }
    check(beside("https://a.b/c/m.json?x", "d/my e.ply") == "https://a.b/c/d/my%20e.ply" && pathOf(beside("/a/b/m.json", "d/e.ply")) == pathOf("/a/b/d/e.ply"), "a file beside another");
    const std::string odd = "\xce\xa3-\xc3\xa9t\xc3\xa9.ply";
    const Folder folder;
    folder.write(odd, TrianglePly);
    check(fileBytes(folder.path(odd)) == bytesOf(TrianglePly) && nameOf(folder.path(odd)) == odd, "names that aren't English");
    check(has(errorOf([&] { fromDisk(folder.path("gone.ply"), "gone.ply"); }), "gone.ply") && has(errorOf([&] { fromDisk(folder.path(""), ""); }), "folder"), "a file that isn't there, or is a folder");
}

// 17 digits say exactly which double it is, so reading them must give that one.
static void jsonNumbers()
{
    std::mt19937_64 random(1);
    size_t wrong = 0;
    std::string first;
    for (int k = 0; k < 20000; k++) {
        const double v = (double(random() >> 11) / 9007199254740992.0 - 0.5) * std::pow(10., k % 40 - 20);
        const std::string text = format("[%.17g]", v);
        const rapidjson::Document read = parseJson(bytesOf(text), "n.json");
        const double got = read[0].GetDouble();
        if (got != v && !wrong++) first = text + " gave " + format("%.17g", got);
    }
    check(!wrong, "JSON's numbers are read exactly", format("%zu wrong: ", wrong) + first);
}

static std::shared_ptr<Metadata> metadata(const std::string &text, const std::string &name = "m.json")
{
    Collect c;
    return loadFile(*fromMemory(bytesOf(text), name), c);
}
static bool near(const Vec3 &a, const Vec3 &b, double e = 1e-6) { return length(a - b) <= e; }

// Two views as OpenCV's calibration sample writes them, in its older names: one straight on, 5 from the board, and one turned a
// quarter around z (rotation vector 0 0 pi/2) at 1 2 3. With the comments, a 2-channel matrix and data over several lines.
static const std::string OldYml = R"(%YAML:1.0
calibration_Time: "08/19/11 20:44:38"
nrOfFrames: 2
image_Width: 640
image_Height: 480
board_Width: 9
square_Size: 50.
# flags:  +fix_aspectRatio +fix_principal_point +zero_tangent_dist
flagValue: 14
Camera_Matrix: !!opencv-matrix
   rows: 3
   cols: 3
   dt: d
   data: [ 6.5746697810243404e+002, 0., 3.1950000000000000e+002, 0.,
       6.6e+002, 2.3950000000000000e+002, 0., 0., 1. ]
Extrinsic_Parameters: !!opencv-matrix
   rows: 2
   cols: 6
   dt: d
   data: [ 0., 0., 0., 0., 0., 5.,
       0., 0., 1.5707963267948966e+000, 1., 2.,
       3. ]
Image_points: !!opencv-matrix
   rows: 2
   cols: 2
   dt: "2f"
   data: [ 1., 2., 3., 4., 5., 6., 7., 8. ]
)";

static void cameras()
{
    const auto m = metadata(OldYml, "camera.yml");
    if (check(m && m->capture && m->capture->list.size() == 2, "OpenCV's .yml opens")) {
        const Photo &one = m->capture->list[0], &two = m->capture->list[1];
        check(std::abs(one.fx - 657.46697810243404) < 1e-9 && one.fy == 660 && one.cx == 319.5 && one.cy == 239.5 && one.width == 640 && one.height == 480, "its lens");
        check(near(one.center, {0, 0, -5}) && near(one.forward, {0, 0, 1}) && near(one.right, {1, 0, 0}), "a view from straight on");
        check(near(two.center, {-2, 1, -3}) && near(two.right, {0, -1, 0}), "and one that's turned", format("%g %g %g", two.center[0], two.center[1], two.center[2]));
    }
    std::string recent = "\xef\xbb\xbf";
    for (const char c : OldYml) recent += c == '\n' ? "\r\n" : std::string(1, c);
    for (const auto &[from, to] : {std::pair<std::string, std::string>{"Camera_Matrix", "camera_matrix"}, {"image_Width", "image_width"}, {"image_Height", "image_height"}, {"Extrinsic_Parameters", "extrinsic_parameters"}}) recent.replace(recent.find(from), from.size(), to);
    check(errorOf([&] { check(metadata(recent, "c.yml")->capture->list.size() == 2, "the newer names, with Windows' line ends"); }).empty(), "a newer .yml opens");
    check(has(errorOf([&] { metadata(OldYml.substr(0, OldYml.find("Extrinsic")), "c.yml"); }), "extrinsic_parameters"), "a .yml without poses says so");

    // Four cameras 4 from `at` that look at it, 1 up along z, with up along +z.
    const Vec3 at{1, 2, 3};
    std::string list;
    std::vector<Vec3> eyes;
    for (int k = 0; k < 4; k++) {
        const double a = k * Pi / 2;
        const Vec3 eye = at + Vec3{4 * std::cos(a), 4 * std::sin(a), 1}, z = unit(at - eye), x = unit(cross(z, {0, 0, 1})), y = cross(z, x);
        eyes.push_back(eye);
        list += format("%s{\"img_name\":\"%d.png\",\"width\":640,\"height\":480,\"fx\":500,\"fy\":500,\"position\":[%.17g,%.17g,%.17g],\"rotation\":[", k ? "," : "", k, eye[0], eye[1], eye[2]);
        for (size_t i = 0; i < 3; i++) list += format("%s[%.17g,%.17g,%.17g]", i ? "," : "", x[i], y[i], z[i]);
        list += "]}";
    }
    const auto plain = metadata("[" + list + "]");
    check(plain && plain->capture && !plain->capture->pose && plain->capture->list.size() == 4, "a plain array opens");
    check(near(plain->capture->center, at) && near(plain->capture->normal, {0, 0, 1}), "its center and up are the cameras'");
    const std::string pose = "\"pose\":{\"rotation\":[[0,1,0],[-1,0,0],[0,0,1]],\"translation\":[-6,5,-7]}";
    const auto posed = metadata("{" + pose + ",\"view\":\"2.png\",\"settings\":{\"fill\":0,\"normalize\":false,\"background\":\"#102030\"},\"cameras\":[" + list + "]}");
    check(near(posed->capture->center, {5, 6, 7}) && near(posed->capture->normal, {1, 0, 0}) && near(posed->capture->list[1].center, eyes[1]), "a pose says where the middle and up are");
    check(posed->from == 2u && posed->given.size() == 3, "a view, and settings");
    const auto refused = [&](const std::string &text, const char *why) {
        const std::string e = errorOf([&] { metadata(text, "bad.json"); });
        check(has(e, "bad.json") && has(e, why), text.substr(0, 60) + " is refused", e);
    };
    refused("{\"pose\":{\"rotation\":[[0,1,0],[-1,0,0],[0,0,1]]},\"cameras\":[" + list + "]}", "pose");
    refused("{\"view\":\"9.png\",\"cameras\":[" + list + "]}", "9.png");
    refused("{\"scene\":\"a.ply\"," + pose + "}", "pose needs cameras");
    for (const char *bad : {"{}", "[]", "{\"gsplats\":\"/etc/a.spz\"}", "{\"mesh\":\"a.json\"}"}) refused(std::string("{\"encodings\":") + bad + ",\"cameras\":[" + list + "]}", "encodings needs names");
    for (const char *bad : {"\"/etc/soup.ply\"", "\"https://example.com/soup.ply\"", "\"//example.com/soup.ply\"", "\"bad.json\"", "\"\"", "3"}) refused(std::string("{\"scene\":") + bad + ",\"cameras\":[" + list + "]}", "scene needs a .zsoup");
    refused("{\"cameras\":[1", "JSON");
    refused("{\"attribution\":3,\"cameras\":[" + list + "]}", "attribution needs text");
    check(posed->attribution.empty() && metadata("{\"attribution\":\"  Ada\\n\u00a9 2026 \",\"cameras\":[" + list + "]}")->attribution == "Ada\n\u00a9 2026", "an attribution is read, without the space around it");
    check(metadata("{\"scene\":\"a.ply\",\"attribution\":\"Ada\"}")->attribution == "Ada", "without cameras too");
}

int main()
{
    trees();
    adapting();
    words();
    jsonNumbers();
    cameras();
    return report("logic");
}
