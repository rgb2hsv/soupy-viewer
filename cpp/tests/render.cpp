// Pictures and what opens them, on the graphics card (or a software one), without a window: small made-up scenes only.
#include "check.hpp"
#include "json.hpp"
#include "pool.hpp"
#include "vdb.hpp"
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
    const std::string flat = folder.write("many-flat.ply", plyOf(manyGaussians(20000), true));
    for (const std::string &file : {quads, splats, flat}) {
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

// The largest step between pixels beside each other, in a row's red.
int steepest(const Image &i, uint32_t y)
{
    int most = 0;
    for (uint32_t x = 1; x < i.width; x++) most = std::max(most, std::abs(int(i.pixels[(size_t(y) * i.width + x) * 4]) - int(i.pixels[(size_t(y) * i.width + x - 1) * 4])));
    return most;
}
int farthest(const Image &a, const Image &b)
{
    if (a.pixels.size() != b.pixels.size()) return 256;
    int most = 0;
    for (size_t k = 0; k < a.pixels.size(); k++) most = std::max(most, std::abs(int(a.pixels[k]) - int(b.pixels[k])));
    return most;
}

// Blend seams: small steps between quads go, and nothing else does.
void seams(Gpu &gpu, const Folder &folder)
{
    Viewer v(gpu, "");
    const auto look = [&](uint32_t width, uint32_t height) {
        v.setBox(width, height, 1);
        v.lookFrom({1, 0, 0, 0, 0, 0, 4, 200, 200, width / 2.0, height / 2.0, double(width), double(height)});
    };
    const auto with = [&](int seams) {
        v.settings.seams = seams;
        return v.snapshot();
    };
    check(v.settings.seams == 20, "Blend seams starts at 20", std::to_string(v.settings.seams));
    // Two quads side by side that fill the view, so many steps of 255 apart.
    const auto pair = [&](double step) {
        const Vec3 a{4, 0, 0}, b{0, 4, 0}, dark{0.5, 0.5, 0.5}, light{0.5 + step / 255, 0.5 + step / 255, 0.5 + step / 255};
        const std::string error = opened(v, gpu, folder.write(format("pair%g.ply", step), plyOf(std::vector<Quad>{{{-4, 0, 0}, a, b, dark}, {{4, 0, 0}, a, b, light}})));
        look(240, 180);
        return check(error.empty(), "two quads open", error);
    };
    if (!pair(8)) return;
    const Image seam = with(0), blended = with(64);
    check(steepest(seam, 90) >= 3 && steepest(blended, 90) * 2 <= steepest(seam, 90), "a small step between quads goes", std::to_string(steepest(seam, 90)) + " to " + std::to_string(steepest(blended, 90)));
    const auto red = [](const Image &i, uint32_t x) { return int(i.pixels[(90 * i.width + x) * 4]); };
    check(std::abs(red(blended, 5) - red(seam, 5)) <= 1 && std::abs(red(blended, 234) - red(seam, 234)) <= 1, "and the quads keep their colors far away from it");
    check(red(blended, 100) - red(seam, 100) >= 2 && red(seam, 140) - red(blended, 140) >= 2, "but not 20 pixels away, so that no patch is left", std::to_string(red(blended, 100) - red(seam, 100)) + ", " + std::to_string(red(seam, 140) - red(blended, 140)));
    for (const int mode : {1, 2, 3}) {
        v.settings.mode = mode;
        check(with(0).pixels == with(64).pixels, "other shadings don't blend", std::to_string(mode));
    }
    v.settings.mode = 0;
    for (bool *lines : {&v.settings.outline, &v.settings.cells}) {
        *lines = true;
        check(with(0).pixels == with(64).pixels, "nor do lines");
        *lines = false;
    }
    // Sizes with one level, a few and all of them, one after the other.
    for (const auto &[width, height] : {std::pair{1u, 1u}, {3u, 200u}, {200u, 5u}, {241u, 179u}}) {
        look(width, height);
        check(with(64).pixels.size() == size_t(width) * height * 4 && drawn(with(64)) > 0.99, "it draws at " + std::to_string(width) + " by " + std::to_string(height));
    }
    // A window with fewer pixels than the picture makes the reach longer than a 16-bit float has room for, squared.
    {
        const Vec3 a{0.5, 0, 0}, b{0, 0.5, 0};
        const std::string error = opened(v, gpu, folder.write("alone.ply", plyOf(std::vector<Quad>{{{-0.5, 0, 0}, a, b, {0.5, 0.5, 0.5}}, {{0.5, 0, 0}, a, b, {0.53, 0.53, 0.53}}})));
        if (!check(error.empty(), "quads with nothing around them open", error)) return;
        look(240, 180);
        v.setBox(30, 22, 1);
        const Image wide = with(64);
        check(wide.width == 240 && std::abs(red(wide, 100) - 128) < 12 && std::abs(red(wide, 140) - 128) < 12 && red(wide, 5) == 0, "quads with nothing around them stay when the reach is very long",
            std::to_string(red(wide, 100)) + ", " + std::to_string(red(wide, 140)) + ", " + std::to_string(red(wide, 5)));
    }
    if (!pair(60)) return;
    check(farthest(with(0), with(20)) <= 1, "a large step stays", std::to_string(farthest(with(0), with(20))));

    // A capture's cameras, before and behind the quads.
    if (!pair(8)) return;
    const auto lines = [&](const Image &i) {
        std::vector<size_t> at;
        const Image without = [&] { v.settings.frustums = false; v.showCapture(); const Image o = with(0); v.settings.frustums = true; v.showCapture(); return o; }();
        for (size_t k = 0; k < i.pixels.size(); k += 4) if (std::abs(int(i.pixels[k + 2]) - int(without.pixels[k + 2])) > 60) at.push_back(k);
        return at;
    };
    opened(v, gpu, folder.write("before.json", R"([{"img_name":"a.png","position":[0,0,-2],"rotation":[[1,0,0],[0,1,0],[0,0,1]],"width":640,"height":480,"fx":500,"fy":500}])"));
    v.settings.frustums = true;
    v.showCapture();
    look(240, 180);
    const Image plain = with(0), over = with(20);
    const std::vector<size_t> at = lines(plain);
    bool same = !at.empty();
    for (const size_t k : at) same &= std::equal(&plain.pixels[k], &plain.pixels[k] + 4, &over.pixels[k]);
    check(same, "the capture's cameras keep their colors", std::to_string(at.size()) + " pixels");
    v.clear();

    const auto soup = [&](const std::string &name, int grid, int degree, const std::vector<std::string> &rows, double blur = 0) {
        std::ostringstream s;
        s << "ply\nformat ascii 1.0\nelement soup_info 1\n";
        for (const char *k : {"grid", "grid_sides", "sh_degree", "exponent", "grid_reach", "scene_units", "step", "picture_blur"}) s << "property float " << k << "\n";
        s << "element polygon " << rows.size() << "\n";
        for (int k = 0; k < 4; k++) for (const char c : {'x', 'y', 'z'}) s << "property float " << c << k << "\n";
        s << "property float log_sigma\nproperty float opacity\n";
        for (int k = 0; k < grid * grid * 3; k++) s << "property float f_dc_" << k << "\n";
        for (int k = 0; k < ((degree + 1) * (degree + 1) - 1) * 3; k++) s << "property float f_rest_" << k << "\n";
        s << "end_header\n" << grid << " 1 " << degree << " 2 0 1 0 " << blur << "\n";
        for (const std::string &row : rows) s << row << "\n";
        const std::string error = opened(v, gpu, folder.write(name, s.str()));
        look(240, 180);
        return check(error.empty(), name + " opens", error);
    };
    // One quad with a grid of 4 by 4 colors: all of that is its own, as is what's past 1, which isn't shown.
    for (const double bright : {0.0, 0.45}) {
        std::string row = "-8 -8 0 8 -8 0 8 8 0 -8 8 0 -4 12";
        for (int k = 0; k < 16; k++) for (int c = 0; c < 3; c++) row += " " + std::to_string((bright + ((k * 7 + c) % 5 - 2) * 0.03) / C0);
        if (!soup("cells.ply", 4, 0, {row})) return;
        check(steepest(with(0), 40) > 5 && farthest(with(0), with(64)) <= 1, "a quad's own colors stay", std::to_string(farthest(with(0), with(64))));
        const Image unblurred = with(64);
        if (!soup("blurred.ply", 4, 0, {row}, 2)) return;
        check(farthest(with(64), unblurred) > 1 && farthest(with(0), with(64)) <= 1, "a blended picture is blurred too, as its file says", std::to_string(farthest(with(64), unblurred)) + ", " + std::to_string(farthest(with(0), with(64))));
    }
    // Two quads whose harmonics alone are 60 of 255 apart: too much for an edge of their own colors, but it isn't one.
    {
        std::vector<std::string> rows;
        for (const double side : {-1.0, 1.0}) {
            const double x = 4 * side, rest = side * 30 / 255 / 0.4886025119029199;
            std::string row;
            for (const auto &[i, j] : {std::pair{-4, -4}, {4, -4}, {4, 4}, {-4, 4}}) row += std::to_string(x + i) + " " + std::to_string(j) + " 0 ";
            row += "-4 12 0 0 0";
            for (int c = 0; c < 3; c++) for (int b = 0; b < 3; b++) row += " " + std::to_string(b == 1 ? rest : 0.0); // Y along z
            rows.push_back(row);
        }
        if (!soup("harmonics.ply", 1, 1, rows)) return;
        const Image apart = with(0), together = with(20);
        check(steepest(apart, 90) >= 20 && steepest(together, 90) * 4 <= steepest(apart, 90), "a step of the harmonics' goes, however large", std::to_string(steepest(apart, 90)) + " to " + std::to_string(steepest(together, 90)));
    }
}

// Fill gaps: their colors are what Laplace's equation has between the quads' around them, and nothing else changes.
void gaps(Gpu &gpu, const Folder &folder)
{
    Viewer v(gpu, "");
    const auto look = [&](uint32_t width, uint32_t height) {
        v.setBox(width, height, 1);
        v.lookFrom({1, 0, 0, 0, 0, 0, 4, 200, 200, width / 2.0, height / 2.0, double(width), double(height)}); // 50 pixels a unit
    };
    const auto with = [&](int fill, int seams = 0) {
        v.settings.fill = fill;
        v.settings.seams = seams;
        return v.snapshot();
    };
    const auto box = [](double x0, double y0, double x1, double y1, const Vec3 &color) {
        return Quad{{(x0 + x1) / 2, (y0 + y1) / 2, 0}, {(x1 - x0) / 2, 0, 0}, {0, (y1 - y0) / 2, 0}, color};
    };
    const auto open = [&](const std::string &name, const std::vector<Quad> &quads) {
        const std::string error = opened(v, gpu, folder.write(name, plyOf(quads)));
        look(240, 180);
        return check(error.empty(), name + " opens", error);
    };
    const auto empty = [](const Image &i, size_t p) { return !i.pixels[p * 4] && !i.pixels[p * 4 + 1] && !i.pixels[p * 4 + 2]; };
    // What the empty pixels of a picture should be, by many steps of relaxation.
    const auto laplace = [&](const Image &i) {
        const int w = int(i.width), h = int(i.height);
        std::vector<Vec3> color(size_t(w) * size_t(h));
        std::vector<int> gap;
        for (int p = 0; p < w * h; p++) {
            for (size_t c = 0; c < 3; c++) color[size_t(p)][c] = i.pixels[size_t(p) * 4 + c];
            if (empty(i, size_t(p))) gap.push_back(p), color[size_t(p)] = {128, 128, 128};
        }
        for (int n = 0; n < 1500; n++) for (const int p : gap) {
            Vec3 sum{0, 0, 0};
            int count = 0;
            for (const auto &[on, q] : {std::pair{p % w > 0, p - 1}, {p % w < w - 1, p + 1}, {p >= w, p - w}, {p < w * (h - 1), p + w}}) if (on) {
                for (size_t c = 0; c < 3; c++) sum[c] += color[size_t(q)][c];
                count++;
            }
            for (size_t c = 0; c < 3; c++) color[size_t(p)][c] += 1.9 * (sum[c] / count - color[size_t(p)][c]);
        }
        return color;
    };
    // How far the filled pixels are from that, at most and on average; how many aren't filled, and how many others changed.
    struct Off { double most = 0, mean = 0; size_t filled = 0, left = 0, changed = 0; };
    const auto compare = [&](const Image &before, const Image &after) {
        const std::vector<Vec3> right = laplace(before);
        Off o;
        for (size_t p = 0; p < right.size(); p++) {
            if (!empty(before, p)) { o.changed += !std::equal(&before.pixels[p * 4], &before.pixels[p * 4] + 4, &after.pixels[p * 4]); continue; }
            if (empty(after, p)) { o.left++; continue; }
            o.filled++;
            for (size_t c = 0; c < 3; c++) {
                const double off = std::abs(after.pixels[p * 4 + c] - right[p][c]);
                o.most = std::max(o.most, off), o.mean += off / 3;
            }
        }
        o.mean /= double(std::max<size_t>(o.filled, 1));
        return o;
    };
    const auto said = [](const Off &o) { return format("%g at most, %.2f on average", o.most, o.mean) + ", " + std::to_string(o.filled) + " filled, " + std::to_string(o.left) + " left, " + std::to_string(o.changed) + " others changed"; };

    // Four quads in four colors around a hole 60 pixels wide and 40 high.
    const Vec3 red{0.9, 0.2, 0.1}, blue{0.1, 0.2, 0.9}, green{0.2, 0.8, 0.2}, gray{0.6, 0.6, 0.6};
    if (!open("hole.ply", {box(-4, -4, -0.6, 4, red), box(0.6, -4, 4, 4, blue), box(-0.6, -4, 0.6, -0.4, green), box(-0.6, 0.4, 0.6, 4, gray)})) return;
    const Image hole = with(0);
    Off o = compare(hole, with(40));
    check(o.filled > 1500 && !o.left && !o.changed && o.most <= 3 && o.mean <= 1, "a hole has Laplace's colors", said(o));
    o = compare(hole, with(4));
    check(o.left > 1000 && !o.changed, "one wider than twice the radius stays", said(o));
    // Blended seams, and then the gaps between their colors. Nothing of a hole goes into the quads around it.
    o = compare(with(0, 20), with(40, 20));
    check(o.filled > 1500 && !o.left && !o.changed && o.most <= 3 && o.mean <= 1, "so it does where seams are blended", said(o));

    // A strip along the picture's edge, and a narrow gap across it: nothing's known past the edge.
    if (!open("strip.ply", {box(-4, -1.5, -0.05, 4, red), box(0.05, -1.5, 4, 4, blue)})) return;
    const Image strip = with(0);
    o = compare(strip, with(24));
    check(o.filled > 2500 && !o.left && !o.changed && o.most <= 3 && o.mean <= 1, "a strip along the edge too", said(o));

    // Quads with nothing around them: the gap between them fills, and their outer edges stay.
    if (!open("object.ply", {box(-1, -1, -0.08, 1, red), box(0.08, -1, 1, 1, blue)})) return;
    const Image object = with(0);
    o = compare(object, with(4));
    check(o.filled > 200 && o.filled < 900 && o.left > 30000 && !o.changed && o.most <= 3 && o.mean <= 1, "the scene's outer edges stay", said(o));
    for (const auto &[width, height] : {std::pair{1u, 1u}, {3u, 200u}, {200u, 5u}, {241u, 179u}}) {
        look(width, height);
        check(with(4, 20).pixels.size() == size_t(width) * height * 4, "it draws at " + std::to_string(width) + " by " + std::to_string(height));
    }
}


// It waits until the camera is still.
void seamsAtRest(Gpu &gpu, const Folder &folder)
{
    const std::string file = folder.write("some.ply", plyOf(manyQuads(500)));
    Viewer v(gpu, ""), other(gpu, ""); // the other one draws what it's compared to, so that v's own draws are all it goes by
    for (Viewer *each : {&v, &other}) {
        each->setBox(240, 180, 1);
        if (!check(opened(*each, gpu, file).empty(), "a soup opens", each->error)) return;
    }
    double now = 1000;
    const auto step = [&](double by, bool turn, bool dragging, const std::string &held = "") {
        if (turn) v.orbitBy(3, 0);
        v.step(now += by, held, false, dragging);
        gpu.flush();
        return Image{v.W, v.H, gpu.read(*v.renderer.canvas)};
    };
    const auto with = [&](int seams) {
        other.camera = v.camera;
        other.settings.seams = seams;
        return other.snapshot();
    };
    v.settings.seams = 64;
    for (const bool adapt : {true, false}) {
        const std::string when = adapt ? ", adapting" : ", not adapting";
        v.settings.adapt = adapt;
        Image moving = step(16, true, true);
        check(with(0).pixels != with(64).pixels, "blending changes the picture" + when);
        check(moving.pixels == with(0).pixels, "it isn't blended while the camera moves" + when);
        check(v.lively(), "and the window goes on, to blend it later" + when);
        const Image held = step(200, false, true);
        check(held.pixels == with(64).pixels && !v.lively(), "it is once a drag is held still" + when);
        moving = step(16, true, true);
        check(moving.pixels == with(0).pixels, "and isn't once the drag goes on" + when);
        const Image let = step(16, false, false);
        check(let.pixels == with(64).pixels && !v.lively(), "and is once it's let go" + when);
        moving = step(16, false, false, "w");
        check(moving.pixels == with(0).pixels, "nor is it while a key moves the camera" + when);
        const Image after = step(16, false, false);
        check(after.pixels == with(64).pixels, "and is once the key is up" + when);
        v.settings.spin = true;
        moving = step(16, false, false);
        check(moving.pixels == with(0).pixels, "nor while Orbit turns" + when);
        v.settings.spin = false;
        const Image stopped = step(16, false, false);
        check(stopped.pixels == with(64).pixels && !v.lively(), "and is once that stops, and then it rests" + when);
    }
    // The wheel has no end but time.
    v.zoomBy(1.1);
    v.wheeledAt = now + 16;
    const Image wheeled = step(16, false, false);
    check(wheeled.pixels == with(0).pixels && v.lively(), "nor while the wheel turns");
    const Image rested = step(200, false, false);
    check(rested.pixels == with(64).pixels && !v.lively(), "and is a moment after it");
    // The panel moves the camera too, and the window's size changes what's in view.
    v.camera.fov += 5;
    v.redraw();
    const Image zoomed = step(16, false, false);
    check(zoomed.pixels == with(0).pixels && v.lively(), "nor while the panel changes the field of view");
    const Image open = step(200, false, false);
    check(open.pixels == with(64).pixels && !v.lively(), "and is a moment after that");
    for (Viewer *each : {&v, &other}) each->setBox(200, 150, 1);
    v.redraw();
    const Image smaller = step(16, false, false);
    check(smaller.pixels == with(0).pixels && v.lively(), "nor while the window's size changes");
    const Image fitted = step(200, false, false);
    check(fitted.pixels == with(64).pixels && !v.lively(), "and is a moment after that too");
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
    settle(R"("fill":2,"seams":0)");
    check(v.settings.seams == 0, "Blend seams is one of them", std::to_string(v.settings.seams));
    check(v.settings.fill == 2 && v.settings.normalize && v.settings.mode == 1, "other cameras' come in their place", std::to_string(v.settings.mode));
    v.setCapture(nullptr);
    check(v.settings.fill == 4 && v.settings.seams == 20 && v.settings.normalize && v.settings.background[0] == 0, "without cameras they're as before", std::to_string(v.settings.fill));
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
// OpenVDB's grids: rays against what they'd hit, slices against the values there.
void volumes(Gpu &gpu, const Folder &folder)
{
    Viewer v(gpu, "");
    v.setBox(400, 400, 1);
    using Rgb = std::array<double, 3>;
    const auto pixel = [](const Image &i, double x, double y) {
        const size_t k = 4 * (size_t(std::clamp(y, 0., i.height - 1.)) * i.width + size_t(std::clamp(x, 0., i.width - 1.)));
        return Rgb{double(i.pixels[k]), double(i.pixels[k + 1]), double(i.pixels[k + 2])};
    };
    const auto at = [&](const Image &i, const Vec3 &p) {
        const Projection to = v.projection();
        const double z = dot(row(to.R, 2), p) + to.T[2];
        return pixel(i, to.lens[0] * (dot(row(to.R, 0), p) + to.T[0]) / z + to.lens[2], to.lens[1] * (dot(row(to.R, 1), p) + to.T[1]) / z + to.lens[3]);
    };
    const auto say = [](const Rgb &c) { return format("%.0f,", c[0]) + format("%.0f,", c[1]) + format("%.0f", c[2]); };
    const auto like = [](const Rgb &a, const Rgb &b, double most) { return std::abs(a[0] - b[0]) <= most && std::abs(a[1] - b[1]) <= most && std::abs(a[2] - b[2]) <= most; };
    const auto open = [&](const std::string &name, const std::vector<VdbGrid> &grids) { return check(opened(v, gpu, folder.write(name, vdbOf(grids))).empty() && v.volume(), name + " opens", v.error); };
    const auto lookAlong = [&](size_t axis) {
        v.camera.pitch = 0;
        for (const double yaw : {0., Pi / 2}) {
            v.camera.yaw = yaw;
            if (std::abs(eyeOf(v)[axis] - v.camera.target[axis]) > 0.9 * v.camera.distance) return;
        }
    };
    // How many of a picture's rays find a ball where there's none, or don't where it is, or on another side of it. Those that graze it may.
    const auto wrongs = [&](const Vec3 &center, double radius, double graze, double most, const std::function<bool(const Vec3 &)> &there = {}) {
        v.settings.slices = false;
        v.setMode(2);
        const Image i = v.snapshot();
        const Projection to = v.projection();
        size_t missed = 0, extra = 0, turned = 0, hits = 0;
        for (uint32_t y = 0; y < i.height; y += 2) for (uint32_t x = 0; x < i.width; x += 2) {
            const Vec3 d = unit(row(to.R, 0) * ((x + 0.5 - to.lens[2]) / to.lens[0]) + row(to.R, 1) * ((y + 0.5 - to.lens[3]) / to.lens[1]) + row(to.R, 2)), o = to.eye - center;
            const double b = dot(o, d), off = std::sqrt(std::max(0., dot(o, o) - b * b));
            if (std::abs(off - radius) < graze) continue;
            const Rgb c = pixel(i, x, y);
            const bool drawn = c[0] + c[1] + c[2] > 0;
            if (off > radius) {
                extra += drawn;
                continue;
            }
            const Vec3 n = (o + d * (-b - std::sqrt(radius * radius - off * off))) * (1 / radius);
            if (there && !there(center + n * radius)) continue;
            hits++;
            if (!drawn) missed++;
            else if (!like(c, {127.5 + 127.5 * n[0], 127.5 + 127.5 * n[1], 127.5 + 127.5 * n[2]}, most)) turned++;
        }
        return hits < 500 ? "only " + std::to_string(hits) + " rays" : missed + extra + turned ? std::to_string(missed) + " missed, " + std::to_string(extra) + " extra, " + std::to_string(turned) + " turned of " + std::to_string(hits) : "";
    };

    // A ball from many sides, by its distances.
    const Vec3 center{0.1, -0.06, 0.03};
    if (open("ball.vdb", {levelSet("ball", ballAt(center, 1), -32, 32, 1 / 24.)})) {
        check(!v.settings.fog && v.settings.mode == 1 && v.settings.up == "y", "a level set opens as a surface, upright");
        const Image first = v.snapshot();
        check(drawn(first) > 0.1, "and shows");
        for (const auto &[yaw, pitch] : {std::pair{0., 0.}, {0.7, 0.4}, {2.4, -0.9}, {-Pi / 2, 0.}, {Pi / 4, 1.5}}) {
            v.camera.yaw = yaw, v.camera.pitch = pitch;
            const std::string wrong = wrongs(center, 1, 0.02, 9);
            check(wrong.empty(), "rays hit the ball where it is, from " + format("%g, ", yaw) + format("%g", pitch), wrong);
        }
        v.frame();
        v.camera.distance = 0.3; // inside it
        v.camera.target = center;
        check(drawn(v.snapshot()) > 0.99, "from inside, it's all around");
        v.frame();

        // Slices, with hardly any fog around them.
        v.settings.slices = true;
        v.setFog(true);
        v.settings.density = -2;
        lookAlong(2);
        const Bounds &box = v.volume()->grid().bounds;
        v.settings.sliceAt = {0, 0, (center[2] - box.low[2]) / (box.high[2] - box.low[2])};
        check(near(v.slicePlace(), {box.low[0], box.low[1], center[2]}, 1e-9), "a slice's slider says where it is");
        const Image cut = v.snapshot();
        const auto along = [&](double r) { return at(cut, center + Vec3{0.6, 0.8, 0} * r); };
        const double band = 3 / 24.;
        check(like(along(1 + band / 2), {147, 182, 237}, 14), "in front of the surface it's blue", say(along(1 + band / 2)));
        check(like(along(1 - band / 2), {235, 157, 150}, 14), "and red behind it", say(along(1 - band / 2)));
        bool yellow = false;
        for (double r = 0.985; r < 1.015; r += 0.0025) yellow = yellow || like(along(r), {255, 215, 40}, 14);
        check(yellow, "and yellow at it");
        check(like(along(1.3), {25, 32, 38}, 3), "and glass where there are no distances", say(along(1.3)));
    }

    // Turned, moved and scaled by its transform, far below 0.
    {
        const double c = std::cos(0.5) / 20, s = std::sin(0.5) / 20;
        const Vec3 middle{3, -2, 5};
        VdbGrid g;
        g.name = "turned", g.background = 0.15;
        g.say("class", "level set");
        g.matrix = {c, 0, s, 0, 0, 0.05, 0, 0, -s, 0, c, 0, 0, 0, 0, 1};
        const auto place = [&](const Vec3 &p) { return Vec3{p[0] * c - p[2] * s, p[1] * 0.05, p[0] * s + p[2] * c}; };
        const Voxel from{-5000, -140, 4090};
        const Vec3 shift = middle - place({from[0] + 24., from[1] + 24., from[2] + 24.});
        for (size_t k = 0; k < 3; k++) g.matrix[12 + k] = shift[k];
        for (int x = 0; x < 49; x++) for (int y = 0; y < 49; y++) for (int z = 0; z < 49; z++) {
            const Voxel at{from[0] + x, from[1] + y, from[2] + z};
            const double d = length(place({double(at[0]), double(at[1]), double(at[2])}) + shift - middle) - 1;
            if (std::abs(d) < 0.15) g.voxels[at] = d;
            else if (d < 0) g.inactive[at] = -0.15;
        }
        if (open("turned.vdb", {g})) {
            v.camera.yaw = 0.4, v.camera.pitch = 0.3;
            const std::string wrong = wrongs(middle, 1, 0.03, 10);
            check(wrong.empty(), "a transform turns and moves it", wrong);
        }
    }

    // springls' octree, with depths side by side.
    const Vec3 inside{15, 16.5, 17};
    if (open("octree.vdb", octree(ballAt(inside, 9), 4, 3, "", [](const Vec3 &p) { return p[0] < 12; }))) {
        for (const auto &[yaw, pitch] : {std::pair{0.3, 0.2}, {2.5, -0.5}, {-1.2, 1.1}}) {
            v.camera.yaw = yaw, v.camera.pitch = pitch;
            const std::string wrong = wrongs(inside, 9, 0.3, 16);
            check(wrong.empty(), "an octree's surface is whole across its depths, from " + format("%g", yaw), wrong);
        }
        v.settings.sliceAt = {0.5, 0.5, 0.53125};
        v.snapshot();
        const auto &flat = v.renderer.slices[2];
        if (check(flat && flat->width == flat->height && flat->width > 100, "its slices are drawn flat")) {
            const Image i{flat->width, flat->height, gpu.read(*flat)};
            const auto on = [&](double x, double y) { return pixel(i, x / 32 * i.width, (1 - y / 32) * i.height); };
            const auto depth = [](size_t d, double shade) {
                const uint32_t c = DepthColors[d];
                return Rgb{std::min(255., (c >> 16) * shade), std::min(255., (c >> 8 & 255) * shade), std::min(255., (c & 255) * shade)};
            };
            check(like(on(2.5, 2.5), depth(0, 1), 2), "with the coarsest blocks in their color", say(on(2.5, 2.5)));
            check(like(on(inside[0] + 9.8, inside[1] + 0.3), depth(2, 1), 2), "the finest in theirs", say(on(inside[0] + 9.8, inside[1] + 0.3)));
            check(like(on(inside[0] + 8.2, inside[1] + 0.3), depth(2, 1.25), 2), "lighter inside", say(on(inside[0] + 8.2, inside[1] + 0.3)));
            bool white = false, line = false;
            for (double k = -0.3; k < 0.3; k += 0.05) white = white || like(on(inside[0] + 9 + k, inside[1] + 0.3), {255, 255, 255}, 2);
            for (double k = -0.3; k < 0.3; k += 0.05) line = line || like(on(8 + k, 2.5), depth(0, 0.55), 2);
            check(white && line, "with the surface in white, and outlines");
        }
    }

    // A TSDF that wasn't seen all around: no surface where nothing was seen, or too little.
    const auto seen = [](const Vec3 &p) { return p[2] < 0 ? 40. : p[2] < 0.4 ? 1. : 0.; };
    if (open("tsdf.vdb", tsdf(ballAt({0, 0, 0}, 1), seen, -28, 28, 1 / 20.))) {
        check(v.settings.up == "-y", "a TSDF keeps the capture's way up");
        v.camera.target = {0, 0, 0}, v.camera.distance = 4, v.camera.pitch = 0.1;
        v.camera.yaw = -Pi / 2 - 0.3;
        const std::string wrong = wrongs({0, 0, 0}, 1, 0.05, 9, [](const Vec3 &p) { return p[2] < -0.1; });
        check(wrong.empty(), "a TSDF's surface is where it was seen", wrong);
        v.settings.slices = true;
        v.setFog(true);
        v.settings.density = -2;
        lookAlong(0);
        v.settings.sliceAt = {0.5, 0, 0};
        const double x = v.slicePlace()[0], r = 1.03;
        const auto side = [&](const Image &i, double z) { return at(i, {x, std::sqrt(r * r - x * x - z * z), z}); };
        const Image distances = v.snapshot();
        v.settings.byWeight = true;
        const Image weights = v.snapshot();
        check(like(side(distances, -0.5), {212, 226, 248}, 22), "its slices are by distance", say(side(distances, -0.5)));
        check(like(side(weights, -0.5), {95, 190, 105}, 12), "or by weight", say(side(weights, -0.5)));
    }

    // A cube of 1s, right at its blocks' edges: as fog, by its thickness, and as a surface from every side.
    VdbGrid cube;
    cube.name = "cube";
    cube.scale(1 / 16.);
    cube.say("class", "fog volume");
    for (int x = -16; x < 16; x++) for (int y = -16; y < 16; y++) for (int z = -16; z < 16; z++) cube.voxels[{x, y, z}] = 1;
    VdbGrid tiles = cube, bits = cube;
    bits.type = "bool", bits.metadata.clear();
    tiles.voxels.clear();
    for (int x = -16; x < 16; x += 8) for (int y = -16; y < 16; y += 8) for (int z = -16; z < 16; z += 8) tiles.tiles.push_back({{x, y, z}, 8, 1});
    std::vector<Image> same;
    for (const auto &[name, g] : {std::pair{"cube.vdb", cube}, {"bits.vdb", bits}, {"tiles.vdb", tiles}}) {
        v.settings.slices = false;
        if (!open(name, {g})) continue;
        check(v.settings.fog && modesOf(v.scene.get()).size() == 4 && v.settings.mode == 0, std::string(name) + " opens as fog");
        v.camera.yaw = 0, v.camera.pitch = 0;
        for (const double density : {-1., -0.5, 0.}) {
            v.settings.density = density;
            const double through = std::exp(-10 * std::pow(10, density) * 2 / v.scene->bounds->size), light = pixel(v.snapshot(), 200, 200)[0] / 255;
            check(std::abs(1 - through - light) < 0.04, std::string(name) + "'s fog is as thick as it is", format("%.3f", light) + format(" for %.3f", 1 - through));
        }
        v.settings.density = 0;
        same.push_back(v.snapshot());
        v.setFog(false);
        v.setMode(2);
        for (const auto &[yaw, pitch, n] : {std::tuple{0., 0., Vec3{1, 0, 0}}, {Pi / 2, 0., Vec3{0, 0, -1}}, {Pi, 0., Vec3{-1, 0, 0}}, {-Pi / 2, 0., Vec3{0, 0, 1}}, {0., 1.55, Vec3{0, 1, 0}}, {0., -1.55, Vec3{0, -1, 0}}}) {
            v.camera.yaw = yaw, v.camera.pitch = pitch;
            Vec3 eye;
            v.pose(eye);
            Vec3 toward{};
            for (size_t k = 0; k < 3; k++) if (std::abs(eye[k] - v.camera.target[k]) > 0.9 * v.camera.distance) toward[k] = eye[k] > v.camera.target[k] ? 1 : -1;
            const Rgb c = pixel(v.snapshot(), 190, 210);
            check(like(c, {127.5 + 127.5 * toward[0], 127.5 + 127.5 * toward[1], 127.5 + 127.5 * toward[2]}, 3), std::string(name) + " has a surface toward " + show(toward), say(c));
        }
    }
    check(same.size() == 3 && same[0].pixels == same[1].pixels, "a mask's fog is that of 1s");
    check(same.size() == 3 && apart(same[0], same[2]) < 3, "and tiles' about that of their voxels", same.size() == 3 ? format("%.2f apart", apart(same[0], same[2])) : "");

    // For slow cards, the same fog with grain: fewer steps, at random.
    VdbGrid cloud = levelSet("cloud", ballAt({0, 0, 0}, 1), -28, 28, 1 / 20., 60);
    cloud.metadata.clear();
    cloud.say("class", "fog volume");
    cloud.background = 0;
    for (auto &[at, d] : cloud.voxels) d = std::max(0., -d) * (1 + std::sin(at[0] * 0.4) * 0.5);
    if (open("cloud.vdb", {cloud})) {
        Quality rough;
      rough.opaque = true;
      const auto mean = [](const Image &i) {
          double sum = 0;
          for (size_t k = 0; k < i.pixels.size(); k += 4) sum += i.pixels[k];
          return sum / double(i.pixels.size() / 4);
      };
      for (const int mode : {0, 2}) {
          v.setMode(mode);
          const Image full = v.snapshot(), grain = pictureOf(v, gpu, rough);
          check(grain.pixels != full.pixels && std::abs(mean(grain) - mean(full)) < 0.06 * mean(full) && apart(grain, full) < 8, "dithered, mode " + std::to_string(mode) + " is the same fog with grain", format("%.2f", mean(grain)) + format(" against %.2f", mean(full)) + format(", %.2f apart", apart(grain, full)));
      }
      v.setFog(false);
      check(pictureOf(v, gpu, rough).pixels == v.snapshot().pixels, "and a surface, which has nothing to blend, stays as it is");
    }

    // From one grid to another, and to something else.
    v.settings.slices = true;
    if (open("both.vdb", {cube, levelSet("ball", ballAt(center, 1), -32, 32, 1 / 24.)})) {
        check(v.volume()->current == 1 && !v.settings.fog, "a level set comes first");
        const Image ball = v.snapshot();
        check(!v.give("grid", std::string("none"), false) && v.give("grid", std::string("cube"), false) && v.volume()->current == 0 && v.settings.fog && v.error.empty(), "a grid is picked by name", v.error);
        const Image other = v.snapshot();
        v.setGrid(1);
        check(apart(ball, other) > 1 && v.snapshot().pixels == ball.pixels, "and back again it's the same", format("%.3f apart", apart(ball, other)));
        const auto before = v.state();
        v.setGrid(0);
        v.restore(before);
        check(v.volume()->current == 1 && v.snapshot().pixels == ball.pixels, "or as it was before");
        check(v.give("render", std::string("fog"), false) && v.settings.fog && v.give("sliceX", 0.25, false) && v.settings.sliceAt[0] == 0.25 && v.give("slices", false, false), "its settings have names");
    }
    check(opened(v, gpu, folder.write("after.ply", TrianglePly)).empty() && !v.volume() && !v.renderer.slices[0] && v.settings.up == "-y", "what's opened next has none of it", v.error);
    v.orbitBy(200, 0); // it was edge-on
    check(drawn(v.snapshot()) > 0.01, "and shows", format("%.4f drawn", drawn(v.snapshot())));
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

// 2D Gaussian Splatting's splats, against its own renderer's picture: tests/2dgs.mjs has the page's.
void flatSplats(Gpu &gpu, const Folder &folder)
{
    Viewer v(gpu, "");
    v.setBox(400, 300, 1);
    const auto look = [&](int mode) {
        FixedCamera f;
        f.lens = {500, 500, 200, 150};
        f.width = 400;
        f.height = 300;
        v.camera.fixed = f;
        v.setMode(mode);
        return v.snapshot();
    };
    const auto most = [](const Image &a, const Image &b) {
        int worst = 0;
        for (size_t k = 0; k < std::min(a.pixels.size(), b.pixels.size()); k++) worst = std::max(worst, std::abs(int(a.pixels[k]) - int(b.pixels[k])));
        return worst;
    };
    const Image theirs = decodeImage(fileBytes(fixture("2dgs/expected.png")));
    for (const auto &[name, limit, mean] : {std::tuple<std::string, int, double>{"splats.ply", 4, 0.2}, {"splats.2dgs", 8, 1}}) {
        check(opened(v, gpu, fixture("2dgs/" + name)).empty() && v.scene && v.scene->flat && v.scene->count == 69 && v.scene->shDegree == 3, name + " opens as flat splats", v.error);
        const Image ours = look(0);
        check(apart(ours, theirs) < mean && most(ours, theirs) <= limit, name + " is drawn as 2DGS draws it", format("%g apart", apart(ours, theirs)) + format(", at most %d", most(ours, theirs)));
    }
    // GStex's, with textures, against its own renderer's.
    {
        const Image textured = decodeImage(fileBytes(fixture("gstex/expected.png")));
        check(opened(v, gpu, fixture("gstex/splats.gstex")).empty() && v.scene && v.scene->flat && v.scene->count == 48 && v.scene->shDegree == 3, "splats.gstex opens as flat splats", v.error);
        const Image ours = look(0);
        check(apart(ours, textured) < 0.7 && most(ours, textured) <= 32, "splats.gstex is drawn as GStex draws it", format("%g apart", apart(ours, textured)) + format(", at most %d", most(ours, textured)));
        check(apart(look(2), ours) > 1, "its normals don't have the textures");
        check(opened(v, gpu, fixture("2dgs/splats.2dgs")).empty() && apart(look(0), theirs) < 1, "a .2dgs after it has none", v.error);
    }
    // BBSplat's billboards, against its own rasterizer's.
    {
        const Image billboards = decodeImage(fileBytes(fixture("bbsplat/expected.png")));
        check(opened(v, gpu, fixture("bbsplat/splats.bbsplat")).empty() && v.scene && v.scene->flat && v.scene->billboards && v.scene->count == 48 && v.scene->shDegree == 3, "splats.bbsplat opens as billboards", v.error);
        const Image ours = look(0);
        check(apart(ours, billboards) < 0.7 && most(ours, billboards) <= 32, "splats.bbsplat is drawn as BBSplat draws it", format("%g apart", apart(ours, billboards)) + format(", at most %d", most(ours, billboards)));
        check(apart(look(2), ours) > 1, "its normals don't have the textures");
        check(opened(v, gpu, fixture("2dgs/splats.2dgs")).empty() && apart(look(0), theirs) < 1, "a .2dgs after it has none", v.error);
    }
    // Texture-GS's, with one texture around them all, against its own rasterizer's.
    {
        const Image wrapped = decodeImage(fileBytes(fixture("texgs/expected.png")));
        check(opened(v, gpu, fixture("texgs/splats.texgs")).empty() && v.scene && !v.scene->flat && v.scene->count == 48 && v.scene->shDegree == 3, "splats.texgs opens as splats that aren't flat", v.error);
        const Image ours = look(0);
        check(apart(ours, wrapped) < 0.7 && most(ours, wrapped) <= 32, "splats.texgs is drawn as Texture-GS draws it", format("%g apart", apart(ours, wrapped)) + format(", at most %d", most(ours, wrapped)));
        check(apart(look(2), ours) > 1, "its normals don't have the texture");
        check(opened(v, gpu, fixture("2dgs/splats.2dgs")).empty() && apart(look(0), theirs) < 1, "a .2dgs after it has none", v.error);
    }
    // Discs turned 60 degrees around y, one in view: its normal is toward the camera, and it has its own depth all over.
    const std::array<double, 4> turn{std::cos(Pi / 6), 0, std::sin(Pi / 6), 0};
    std::vector<Gaussian> discs;
    for (const Vec3 &center : {Vec3{0, 0, 5}, Vec3{30, 0, 4}, Vec3{-30, 0, 6}}) discs.push_back({center, 0.5, {1, 1, 1}, 12, {1, 1, 1}, turn});
    check(opened(v, gpu, folder.write("discs.ply", plyOf(discs, true))).empty(), "discs open", v.error);
    const auto at = [](const Image &i, size_t x, size_t y) { return std::array<int, 3>{i.pixels[(y * i.width + x) * 4], i.pixels[(y * i.width + x) * 4 + 1], i.pixels[(y * i.width + x) * 4 + 2]}; };
    const auto far = [](const std::array<int, 3> &a, const std::array<int, 3> &b) { return std::max({std::abs(a[0] - b[0]), std::abs(a[1] - b[1]), std::abs(a[2] - b[2])}); };
    check(far(at(look(2), 200, 150), {17, 126, 63}) <= 3, "a disc's normal is toward the camera", format("%d", at(look(2), 200, 150)[0]));
    const Image deep = look(3);
    check(far(at(deep, 190, 150), at(deep, 210, 150)) > 20, "it has its own depth all over");
    const Image plain = look(0);
    v.settings.outline = true;
    const Image ringed = look(0);
    check(far(at(ringed, 200, 50), at(plain, 200, 50)) > 20 && far(at(ringed, 200, 90), at(plain, 200, 90)) < 3, "its outline is at 2 deviations");
}
} // namespace

// Quads fade across their edges where their file says they were trained to, and from there on where it doesn't: tests/centered-edges.mjs has more.
void centeredEdges(Gpu &gpu, const Folder &folder)
{
    Viewer v(gpu, "");
    v.settings.fill = v.settings.seams = 0;
    v.settings.normalize = false;
    constexpr int W = 240, H = 180;
    constexpr double x0 = -0.703, x1 = 0.6, y0 = -0.5, y1 = 0.4;
    const auto file = [&](const std::string &name, const std::string &property, const std::string &value) {
        std::ostringstream s;
        s << "ply\nformat ascii 1.0\nelement soup_info 1\n";
        for (const char *k : {"grid", "grid_sides", "sh_degree", "exponent", "grid_reach", "scene_units", "step"}) s << "property float " << k << "\n";
        s << property << "element polygon 1\n";
        for (int k = 0; k < 4; k++) for (const char c : {'x', 'y', 'z'}) s << "property float " << c << k << "\n";
        s << "property float log_sigma\nproperty float opacity\nproperty float f_dc_0\nproperty float f_dc_1\nproperty float f_dc_2\nend_header\n1 1 0 2 0 1 0" << value << "\n";
        for (const auto &[x, y] : {std::pair{x0, y0}, {x1, y0}, {x1, y1}, {x0, y1}}) s << x << " " << y << " 0 ";
        s << "-11.5 12";
        for (int c = 0; c < 3; c++) s << " " << 0.5 / 0.28209479177387814;
        s << "\n";
        const std::string error = opened(v, gpu, folder.write(name, s.str()));
        v.setBox(W, H, 1);
        v.lookFrom({1, 0, 0, 0, 0, 0, 4, 400, 400, W / 2.0, H / 2.0, double(W), double(H)}); // 100 pixels a unit
        return check(error.empty(), name + " opens", error);
    };
    Image pictures[2];
    for (const bool centered : {false, true}) {
        if (!file(centered ? "centered.ply" : "plain.ply", centered ? "property int centered_edges\n" : "", centered ? " 1" : "")) return;
        const Image i = pictures[centered] = v.snapshot();
        double worst = 0, sum = 0;
        for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
            const double across = std::min(x + 0.5 - W / 2.0 - x0 * 100, W / 2.0 + x1 * 100 - x - 0.5), down = std::min(y + 0.5 - H / 2.0 - y0 * 100, H / 2.0 + y1 * 100 - y - 0.5);
            const bool inside = std::min(across, down) >= 0;
            const double u = (inside ? std::min(across, down) : -std::hypot(std::min(across, 0.0), std::min(down, 0.0))) / std::sqrt(0.3);
            const double alpha = !inside && 0.5 * u * u > 4.5 ? 0 : centered ? 0.5 * std::erfc(-u / std::sqrt(2.0)) : inside ? 1 : -std::expm1(-12 * std::exp(-0.5 * u * u));
            const double shown = i.pixels[size_t(y * W + x) * 4];
            worst = std::max(worst, std::abs(shown - 255 * alpha)), sum += shown / 255;
        }
        const double share = sum / ((x1 - x0) * (y1 - y0) * 1e4);
        check(worst < 3, centered ? "a quad fades across its edges as in the trainer" : "and from its edges on without it", format("%.2f of 255 off", worst));
        check(centered ? std::abs(share - 1) < 0.005 : share > 1.03, centered ? "so it covers its own area" : "so it covers more than its own area", format("%.3f of it", share));
        bool said = false;
        for (const auto &[key, value] : v.scene ? v.scene->rows : Rows{}) said |= key == "Falloff" && (value == "centered on the edges") == centered;
        check(said, "the file's rows say which", centered ? "centered" : "not centered");
    }
}

// Quads whose cells keep a size of their own, with a color at each cell's center (tests/cells.mjs has the same quads, and looks at all of their pixels).
void cells(Gpu &gpu)
{
    struct Side {
        int k, columns, rows; // k: twice the quad, plus 1 for the back
        double u, v, cu, cv;  // the cells' size down and to the right, and where the quad's center is among them
    };
    const double q = std::exp2(0.25);
    const Side sides[] = {{2, 5, 3, 0.25, 0.5, 2.25, 1.375}, {3, 2, 8, 0.5, 0.125, 1, 4}, {4, 1, 6, 1, 0.125, 0.5, 3}, {6, 4, 1, 0.125 * q, 1, 1.75, 0.25}, {8, 6, 3, 0.0625 * q, 0.5, 3.125, 1.5}, {9, 4, 3, 0.125, 0.5, 2, 1}};
    const double half[5][2] = {{0.45, 0.45}, {0.45, 0.45}, {0.45, 0.3}, {0.3, 0.45}, {0.2, 0.45}};
    Viewer v(gpu, "");
    v.setBox(600, 200, 1);
    for (const std::string name : {"cells/quads.ply", "cells/quads.zsoup"}) {
        if (!check(opened(v, gpu, fixture(name)).empty(), name + " opens", v.error)) continue;
        v.settings.fill = 0;
        v.settings.normalize = false;
        v.settings.background = {0, 0, 0};
        for (const bool back : {false, true}) {
            FixedCamera f;
            f.R = back ? Mat3{-1, 0, 0, 0, 1, 0, 0, 0, -1} : Mat3{1, 0, 0, 0, 1, 0, 0, 0, 1};
            f.T = f.eye = {0, 0, back ? 10. : 0.}; // -R transposed times T, which is the same
            f.lens = {500, 500, 300, 100};
            f.width = 600;
            f.height = 200;
            v.camera.fixed = f;
            v.settings.seams = 0;
            const Image i = v.snapshot();
            v.settings.seams = 64;
            const Image without = v.snapshot();
            double worst = 0, moved = 0;
            size_t seen = 0;
            for (const Side &s : sides) for (int y = 0; y < s.rows; y++) for (int x = 0; x < s.columns; x++) {
                const int p = s.k / 2;
                const double down = (x + 0.5 - s.cu) * s.u, right = (y + 0.5 - s.cv) * s.v;
                if ((s.k % 2 == 1) != back || std::abs(down) > half[p][0] - 0.03 || std::abs(right) > half[p][1] - 0.03) continue;
                const double across = p - 2 + right;
                const size_t at = (size_t(100 + 100 * down) * i.width + size_t(300 + 100 * (back ? -across : across))) * 4;
                // Half a pixel off the center, its neighbors blend in by up to this much.
                const double blended = 0.75 / 100 * (1 / s.u + 1 / s.v) * 255;
                for (int ch = 0; ch < 3; ch++) moved = std::max(moved, std::abs(double(i.pixels[at + size_t(ch)]) - without.pixels[at + size_t(ch)]));
                for (int ch = 0; ch < 3; ch++) worst = std::max(worst, std::abs(i.pixels[at + size_t(ch)] - (x * 7 + y * 11 + s.k * 5 + ch * 13) % 16 / 15.0 * 255) - blended);
                seen++;
            }
            check(seen > 5 && worst <= 4, name + (back ? " from behind" : " from the front") + " has its cells in place", format("%.1f of 255 off", worst) + format(" at %zu cells", seen));
            check(moved <= 2, name + "'s colors stay when seams are blended", format("%g of 255 off", moved));
        }
    }
}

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
    seams(*gpu, folder);
    seamsAtRest(*gpu, folder);
    gaps(*gpu, folder);
    metadata(*gpu, folder);
    examples(*gpu, folder);
    interrupted(*gpu, folder);
    models(*gpu, folder);
    volumes(*gpu, folder);
    textures(*gpu, folder);
    surfels(*gpu, folder);
    flatSplats(*gpu, folder);
    cells(*gpu);
    centeredEdges(*gpu, folder);
    return report("render");
}
