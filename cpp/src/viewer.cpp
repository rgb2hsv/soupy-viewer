#include "viewer.hpp"

#include "formats/fog.hpp"
#include "formats/formats.hpp"
#include "formats/mlod.hpp"
#include "json.hpp"

#include <cstring>
#include <limits>
#include <utility>

namespace soupy
{
namespace fs = std::filesystem;

// The meshlets' outlines are 2.5 times the wireframe's lines: a quarter of the mean edge, as meshlet-viewer's, to begin with.
constexpr double OutlineRatio = 2.5;
// The least blur of a dithered picture, in the canvas's pixels: less leaves more grain, and more loses more detail than grain.
constexpr double DitherBlur = 1;

bool isCameras(const std::string &name)
{
    const std::string n = lower(name);
    return endsWith(n, ".json") || endsWith(n, ".yml") || endsWith(n, ".yaml");
}

const char *modeName(int mode, const Scene *s)
{
    // Meshlets' own colors are their levels'.
    if (mode == 0 && s && s->kind == Kind::Meshlets) return "LOD levels";
    if (mode == 0 && s && s->kind == Kind::Volume) return "Density";
    static constexpr const char *Names[] = {"Color", "Matcap", "Normals", "Depth", "Triangles", "Double-sided", "View-dependent", "Grid size", "Opacity", "Quad area",
        "Base color", "Metallic", "Roughness", "Specular", "Occlusion", "Emissive", "Opacity", "Normal map", "UVs"};
    return Names[mode];
}

std::vector<int> modesOf(const Scene *s)
{
    std::vector<int> modes = {1, 2, 3};
    if (!s || s->hasColors || s->textured || s->kind == Kind::Model) modes.insert(modes.begin(), 0);
    if (s && s->kind == Kind::Meshlets) modes.push_back(4);
    if (s && s->kind == Kind::Soup) {
        if (s->sides == 2) modes.push_back(QuadViews::DoubleSided);
        if (s->shDegree > 0 && s->withHarmonics > 0) modes.push_back(QuadViews::ViewDependent);
        modes.push_back(QuadViews::GridSize);
        if (s->hasOpacities) modes.push_back(QuadViews::TexelOpacity);
        modes.push_back(QuadViews::Area);
    }
    if (s && s->model) {
        // In the materials' data, as formats/gltf.cpp has it: 4 to 6 the light given off, 8 how metallic, 12 whether it's unlit, 13 whether it's specular-glossiness.
        const auto any = [&](const std::function<bool(const Model::Material &)> &is) {
            return std::any_of(s->model->draws.begin(), s->model->draws.end(), [&](const Model::Draw &d) { return is(s->model->materials[d.material]); });
        };
        const auto add = [&](int mode, const std::function<bool(const Model::Material &)> &is) { if (any(is)) modes.push_back(mode); };
        const auto lit = [](const Model::Material &m) { return m.data[12] == 0; };
        modes.push_back(ModelViews::BaseColor);
        add(ModelViews::Metallic, [&](const auto &m) { return lit(m) && m.data[13] == 0 && m.data[8] > 0; });
        add(ModelViews::Roughness, lit);
        add(ModelViews::Specular, lit);
        add(ModelViews::Occlusion, [&](const auto &m) { return lit(m) && m.textures[3] >= 0; });
        add(ModelViews::Emissive, [&](const auto &m) { return lit(m) && (m.data[4] > 0 || m.data[5] > 0 || m.data[6] > 0); });
        add(ModelViews::Opacity, [](const auto &m) { return m.mode != 0; });
        add(ModelViews::NormalMap, [](const auto &m) { return m.textures[2] >= 0; });
        add(ModelViews::Uvs, [](const auto &m) { return std::any_of(m.textures.begin(), m.textures.end(), [](int t) { return t >= 0; }); });
    }
    return modes;
}

std::array<double, 2> areaRange(Scene &s)
{
    if (s.areas && s.areas->first == s.count) return s.areas->second;
    std::vector<double> logs;
    for (size_t p = 0, every = std::max<size_t>(1, s.count / 65536); p < s.count; p += every) {
        // Corners 0 and 1 from the center: the diagonals are twice those, so the area is twice their cross product.
        const float *q = &s.poly[p * 24 + 4];
        const double area = 2 * length(cross({q[0], q[1], q[2]}, {q[4], q[5], q[6]}));
        if (area > 0) logs.push_back(std::log(area));
    }
    std::sort(logs.begin(), logs.end());
    const auto at = [&](double share) { return logs[size_t(double(logs.size() - 1) * share)]; };
    const std::array<double, 2> range = logs.empty() ? std::array<double, 2>{0, 1} : std::array<double, 2>{at(0.02), at(0.98)};
    s.areas = {s.count, range};
    return range;
}

// ---------- Opening ----------
namespace
{
struct Superseded {}; // another file was opened

bool isModel(const std::string &place) { return endsWith(lower(place), ".gltf") || endsWith(lower(place), ".glb"); }
// The model in a folder: one that's right in it, if there is one.
std::string modelIn(const std::string &folder)
{
    std::error_code failed;
    std::vector<std::pair<int, std::string>> found;
    size_t seen = 0;
    for (auto e = fs::recursive_directory_iterator(pathOf(folder), fs::directory_options::skip_permission_denied, failed); !failed && e != fs::recursive_directory_iterator() && seen < 4096; e.increment(failed), seen++) // not all of a disk
        if (isModel(textOf(e->path().filename())) && !e->is_directory(failed)) found.emplace_back(e.depth(), textOf(e->path()));
    return found.empty() ? folder : std::min_element(found.begin(), found.end())->second;
}
// Where a file is that a glTF names. One on this computer has only those that go with it there.
std::string besideModel(const std::string &place, const std::string &uri)
{
    if (isUrl(place)) return resolved(place, uri);
    const std::string path = unescaped(uri);
    if (isUrl(uri) || pathOf(path).has_root_path()) throw std::runtime_error("that isn't beside it");
    const std::string at = beside(place, path);
    std::error_code failed;
    if (fs::exists(pathOf(at), failed) && !fs::is_regular_file(pathOf(at), failed)) throw std::runtime_error("that isn't a file"); // a device may never end
    return at;
}

std::string whole(const std::string &place) { return isUrl(place) ? place : textOf(fs::absolute(pathOf(place)).lexically_normal()); }
} // namespace

struct Viewer::Job {
    uint64_t ticket = 0;
    std::string place, name;
    bool example = false;
    Opening how;
    std::thread thread;
    std::atomic<bool> done = false;
};

// A loader's sink: what it's given goes to the drawing's thread.
class Viewer::Feed : public Sink
{
  public:
    Feed(Viewer &viewer, std::shared_ptr<Job> own) : v(viewer), job(std::move(own)) {}
    void check() override
    {
        if (job->ticket != v.opening) throw Superseded{};
    }
    // What takes long is done here, on the loader's threads.
    Card card() const override { return {v.gpu.readsBc7, v.gpu.properties.limits.maxImageDimension2D}; }
    void begin(std::shared_ptr<Scene> s) override
    {
        widths.clear();
        for (const Layer &l : s->layers) widths.push_back({l.width, l.height});
        soup = s;
        if (!s->bounds) s->bounds = boundsOf(*s);
        s->feature = featureSize(*s);
        send([this_ = &v, job = job, s = std::move(s), staged = v.renderer.stage(*soup)] { this_->place(s, staged, *job); });
    }
    void stage(const std::string &text, double fraction) override
    {
        send([this_ = &v, name = job->name, text, fraction] { this_->progress = {true, name, text, fraction}; });
    }
    void quads(uint32_t from, uint32_t to) override
    {
        const BufferPtr lattice = soup->lattice.empty() ? nullptr : v.gpu.staged(&soup->lattice[size_t(from) * 8], size_t(to - from) * 32);
        send([this_ = &v, from, to, lattice, poly = v.gpu.staged(&soup->poly[size_t(from) * 24], size_t(to - from) * 96), centers = v.renderer.stageCenters(*soup, from, to)] {
            this_->renderer.addQuads(*poly, lattice.get(), *centers, from, to);
            this_->scene->count = to;
            this_->grown = true;
        });
    }
    void page(uint32_t layer, std::vector<uint8_t> pixels) override
    {
        send([this_ = &v, layer, at = widths[layer], p = v.gpu.staged(pixels)] {
            this_->renderer.addPage(layer, at[0], at[1], *p);
            this_->grown = true;
        });
    }
    void harmonics(uint32_t row, std::vector<float> data) override
    {
        send([this_ = &v, row, p = v.gpu.staged(data), bytes = data.size() * 4] {
            this_->renderer.addHarmonics(row, *p, bytes);
            this_->grown = true;
        });
    }
    void opacities(std::vector<uint32_t> words) override
    {
        send([this_ = &v, p = v.gpu.staged(words), bytes = words.size() * 4] {
            this_->renderer.addOpacities(*p, bytes);
            this_->grown = true;
        });
    }
    void over(uint32_t layer, std::vector<int16_t> texels) override
    {
        send([this_ = &v, layer, at = widths[layer], p = v.gpu.staged(texels)] {
            this_->renderer.addOver(layer, at[0], at[1], *p);
            this_->grown = true;
        });
    }
    void splatHarmonics(int degree, uint32_t shTexels, std::vector<uint32_t> halves) override
    {
        send([this_ = &v, degree, shTexels, p = v.gpu.staged(halves), bytes = halves.size() * 4] {
            this_->renderer.setSplatHarmonics(*p, bytes);
            this_->scene->shTexels = shTexels;
            this_->scene->shDegree = this_->settings.degree = degree;
            this_->dirty = true;
        });
    }
    void splatTextures(std::vector<uint32_t> texels) override
    {
        send([this_ = &v, p = v.gpu.staged(texels), bytes = texels.size() * 4] {
            this_->renderer.setSplatTextures(*p, bytes);
            this_->dirty = true;
        });
    }
    void tree(std::shared_ptr<Bvh> bvh) override
    {
        const uint32_t n = uint32_t(bvh->items.size());
        send([this_ = &v, bvh, n, centers = v.renderer.stageCenters(*soup, 0, n, &bvh->items)] {
            this_->renderer.setLeaves(*centers, n);
            this_->scene->bvh = bvh;
            this_->grown = true;
        });
    }
    void finished(Rows rows, double decodeMs, double loadMs) override
    {
        send([this_ = &v, rows = std::move(rows), decodeMs, loadMs] {
            Scene &s = *this_->scene;
            s.partial = false;
            s.rows = rows;
            s.decodeMs = decodeMs;
            s.loadMs = loadMs;
            s.feature = featureSize(s); // now of all its quads
            this_->dirty = true;
            this_->hideProgress();
        });
    }
    // Run there, unless another file was opened meanwhile.
    void send(std::function<void()> fn)
    {
        check();
        v.post([this_ = &v, ticket = job->ticket, fn = std::move(fn)] {
            if (ticket == this_->opening) fn();
        });
    }

  private:
    Viewer &v;
    std::shared_ptr<Job> job;
    std::vector<std::array<uint32_t, 2>> widths;
    std::shared_ptr<const Scene> soup; // the scene it began
};

Viewer::Viewer(Gpu &g, const std::string &from) : renderer(g), gpu(g), examplesPlace(from.empty() ? "" : beside(isUrl(from) ? from + "/" : whole(from) + "/", ""))
{
    addControls();
    if (examplesPlace.empty()) return;
    // The examples, as index.json lists them: each a name, its metadata's file and the encodings that has. Without the list, there's no box of them.
    try {
        const std::string list = beside(examplesPlace, "index.json");
        if (!isUrl(list) && !fs::exists(pathOf(list))) return;
        const Bytes bytes = openSource(list, "index.json")->all();
        const rapidjson::Document doc = parseJson(bytes, list);
        for (const Json &e : doc.GetArray()) {
            Example own{text(e, "name"), text(e, "metadata"), {}};
            for (const Json &encoding : need(e, "encodings").GetArray()) own.encodings.push_back(encoding.GetString());
            examples.push_back(std::move(own));
        }
    } catch (const std::exception &e) {
        examples.clear();
        std::fprintf(stderr, "No examples: %s\n", e.what());
    }
}

Viewer::~Viewer()
{
    opening++;
    for (const auto &j : jobs) if (j->thread.joinable()) j->thread.join();
}

void Viewer::post(std::function<void()> fn)
{
    std::lock_guard lock(mutex);
    posted.push_back(std::move(fn));
}

bool Viewer::pump(double ms)
{
    const double from = nowMs();
    for (;;) {
        std::function<void()> fn;
        {
            std::lock_guard lock(mutex);
            if (posted.empty()) break;
            fn = std::move(posted.front());
            posted.pop_front();
        }
        fn();
        if (nowMs() - from > ms) return true;
    }
    std::erase_if(jobs, [](const std::shared_ptr<Job> &j) {
        if (!j->done) return false;
        j->thread.join();
        return true;
    });
    return false;
}

bool Viewer::loading() const
{
    std::lock_guard lock(mutex);
    return !posted.empty() || std::any_of(jobs.begin(), jobs.end(), [](const auto &j) { return !j->done; });
}

bool Viewer::isExample(const std::string &place) const { return !examplesPlace.empty() && place == beside(examplesPlace, nameOf(place)); }

// Where an example is read from. Their scenes are in Git LFS: a checkout without them has only a pointer to each, and then
// they come from GitHub's host for LFS files.
std::string Viewer::exampleSource(const std::string &file) const
{
    const std::string own = beside(examplesPlace, file);
    if (isUrl(own) || isCameras(file)) return own;
    std::error_code failed;
    const auto size = fs::file_size(pathOf(own), failed);
    bool pointer = bool(failed);
    if (!failed && size < 1024) {
        const Bytes b = fromDisk(own, file)->all();
        pointer = std::string(b.begin(), b.end()).starts_with("version https://git-lfs.github.com/spec/");
    }
    return pointer ? beside("https://media.githubusercontent.com/media/rgb2hsv/soupy-viewer/main/docs/examples/", file) : own;
}

// The metadata of an example that's opened by its own place, if there is any: garden-metadata.json for garden-soup.zsoup and every
// other garden-*, or garden.*. An example opens without it if it can't be read.
std::shared_ptr<Metadata> Viewer::exampleMetadata(const std::string &name) const
{
    std::string own; // the nearest
    for (const Example &e : examples) {
        std::string start = e.metadata;
        if (endsWith(start, "-metadata.json")) start.resize(start.size() - 14);
        if (name.starts_with(start) && name.size() > start.size() && (name[start.size()] == '-' || name[start.size()] == '.') && e.metadata.size() > own.size()) own = e.metadata;
    }
    if (own.empty()) return nullptr;
    try {
        return loadCameras(openSource(beside(examplesPlace, own), own)->all(), own);
    } catch (const std::exception &e) {
        std::fprintf(stderr, "No %s: %s\n", own.c_str(), e.what());
        return nullptr;
    }
}

void Viewer::openAll(const std::vector<std::string> &places)
{
    // A folder stands for the model in it, and a model's own files are only read as it names them.
    for (const std::string &p : places) {
        std::error_code failed;
        const std::string at = !isUrl(p) && fs::is_directory(pathOf(p), failed) ? modelIn(p) : p;
        if (isModel(nameOf(at))) return open(at);
    }
    // Cameras go with a scene, so opening them doesn't stop one that's coming.
    std::vector<std::string> pictures;
    for (const std::string &p : places) if (isPicture(nameOf(p))) pictures.push_back(whole(p));
    const auto scenes = std::find_if(places.begin(), places.end(), [](const auto &p) { return !isCameras(nameOf(p)) && !isPicture(nameOf(p)); });
    const auto own = std::find_if(places.begin(), places.end(), [](const auto &p) { return isCameras(nameOf(p)); });
    if (scenes != places.end()) open(*scenes, {nullptr, false, "", pictures});
    if (own != places.end()) open(*own, {nullptr, scenes != places.end(), "", {}});
    if (scenes == places.end() && own == places.end() && !pictures.empty()) error = nameOf(pictures[0]) + " is a picture: open the mesh that it's on, and it's found beside it";
}

void Viewer::openExample(const std::string &metadata, const std::string &encoding)
{
    pressed = {metadata, encoding};
    open(beside(examplesPlace, metadata), {nullptr, false, encoding, {}});
}

void Viewer::open(const std::string &place, const Opening &how)
{
    auto job = std::make_shared<Job>();
    job->place = whole(place);
    job->name = nameOf(job->place);
    job->example = isExample(job->place);
    job->how = how;
    // Cameras don't stop a scene that's still coming, unless they're to open another.
    job->ticket = isCameras(job->name) && how.encoding.empty() ? opening.load() : ++opening;
    error.clear();
    progress = {true, job->name, "Opening", -1};
    jobs.push_back(job);
    job->thread = std::thread([this, job] { work(job); });
}

// A mesh's texture: one that was opened with it, or beside it.
std::optional<Picture> Viewer::textureFor(const Job &job, const std::string &name, const std::function<void()> &check) const
{
    const std::string file = withinFolder(name), end = endOf(name);
    std::vector<std::string> places;
    for (const std::string &p : job.how.pictures) if (name.empty() ? job.how.pictures.size() == 1 : lower(nameOf(p)) == lower(end)) places.push_back(p);
    if (!name.empty()) for (const std::string &f : {file, end}) places.push_back(job.example ? exampleSource(f) : beside(job.place, f));
    for (const std::string &p : places) {
        std::error_code failed;
        if (!isUrl(p) && !fs::is_regular_file(pathOf(p), failed)) continue;
        try {
            const std::unique_ptr<ByteSource> source = openSource(p, nameOf(p), check);
            source->progress = [&](ByteSource &) { check(); };
            return Picture{nameOf(p), source->all()};
        } catch (const std::exception &) {
            if (!isUrl(p)) throw;
        }
    }
    return {};
}

// On a thread of its own.
void Viewer::work(const std::shared_ptr<Job> &job)
{
    Feed feed(*this, job);
    try {
        const auto check = [&] { feed.check(); };
        const std::string from = job->example ? exampleSource(job->name) : job->place;
        const std::unique_ptr<ByteSource> source = openSource(from, job->name, check);
        source->other = [&](const std::string &uri) { return openSource(besideModel(from, uri), nameOf(uri), check)->all(); };
        if (!job->how.own && job->example && !isCameras(job->name)) job->how.own = exampleMetadata(job->name);
        double shownAt = -1e9;
        source->progress = [&](ByteSource &s) {
            check();
            if (s.ended) return feed.stage("Finishing", 1);
            if (nowMs() - shownAt < 50) return;
            shownAt = nowMs();
            feed.stage(s.verb + " " + s.soFar(), s.total ? double(s.got) / double(s.total) : -1);
        };
        if (const std::shared_ptr<Metadata> m = loadFile(*source, feed, [&](const std::string &name) { return textureFor(*job, name, check); })) feed.send([this, m, job] { gotCameras(m, *job); });
    } catch (const Superseded &) { // the newer one shows its own progress
    } catch (const std::exception &e) {
        post([this, job, what = std::string(e.what())] {
            if (job->ticket == opening) failed(what, *job);
        });
    }
    job->done = true;
}

void Viewer::failed(const std::string &what, const Job &job)
{
    error = what;
    hideProgress();
    if (!scene && job.how.own && job.how.own->capture) setCapture(job.how.own); // the cameras alone, then
    showExample(); // the button of the one that didn't open may be pressed
}

// The pressed button is the open scene's, if it's an example.
void Viewer::showExample()
{
    pressed = {};
    if (!scene || !scene->example || !scene->metadata) return;
    for (const auto &[key, file] : scene->metadata->encodings) if (beside(examplesPlace, file) == scene->place) pressed = {scene->metadata->name, key};
}

// A scene in place of the one before it.
void Viewer::place(const std::shared_ptr<Scene> &s, const Renderer::Staged &staged, const Job &job)
{
    const auto &own = job.how.own;
    const bool withCameras = own && own->capture;
    // The same example in another encoding takes its place in the view: the camera and the settings stay as they are, to compare them.
    const bool swaps = scene && scene->example && job.example && scene->metadata && own && scene->metadata->name == own->name && (!withCameras || (cameras && cameras->name == own->name));
    try {
        renderer.upload(s.get(), staged);
    } catch (const std::exception &e) {
        const std::string what = e.what();
        clear();
        error = what;
        return;
    }
    s->example = job.example;
    s->metadata = own;
    s->place = job.place;
    scene = s;
    error = s->warning;
    settings.degree = s->shDegree;
    if (s->kind == Kind::Meshlets) {
        setLevel(std::min(settings.lodLevel, s->levels - 1));
        frozen = false;
    }
    setMode(settings.mode); // what's picked stays if it's one that this scene has
    if (s->volume) showVolume(s->volume->current);
    resetAdapter();
    showExample();
    dirty = true;
    if (swaps) return;
    const auto kept = [&](const char *name) { // cameras that stay for this scene may have said what this is
        return !job.example && !own && cameras && std::any_of(cameras->given.begin(), cameras->given.end(), [&](const auto &g) { return g.first == name; });
    };
    if (!kept("spin")) setSpin(false);
    if (!kept("mode")) {
        std::erase_if(replaced, [](const Replaced &r) { return r.name == "mode"; }); // it starts over, so it doesn't go back to what it was
        setMode(modesOf(s.get())[0]);
    }
    if (!kept("pointShape")) startShape(*s);
    camera.fixed.reset();
    camera.given.reset();
    // A capture's cameras stay for the next scene, which may be another of the same capture. A scene with metadata has its own,
    // and an example those or none.
    if (job.example || own) {
        const bool same = withCameras && cameras && cameras->name == own->name; // another scene of the capture: its frustums stay as they are
        if (withCameras && !same) showFrustums(false, true);
        if (withCameras || cameras) setCapture(withCameras ? own : nullptr);
    }
    setUpFor(s.get());
    camera.up = upOf(settings.up);
    frame();
    startPlaying();
    if (cameras) showCapture();
    if (!colmap.empty()) useColmap(colmap);
}

// Surfels are drawn as such when they open.
void Viewer::startShape(const Scene &s)
{
    constexpr int Surfel = 3;
    if (s.surfels) {
        std::erase_if(replaced, [](const Replaced &r) { return r.name == "pointShape"; });
        if (settings.pointShape != Surfel) shapeBefore = std::exchange(settings.pointShape, Surfel);
    } else if (shapeBefore) {
        if (settings.pointShape == Surfel) settings.pointShape = *shapeBefore;
        shapeBefore.reset();
    }
}

void Viewer::gotCameras(const std::shared_ptr<Metadata> &m, const Job &job)
{
    const std::string &encoding = job.how.encoding;
    if (!encoding.empty() && !m->encoding(encoding)) return failed(job.name + " has no " + encoding + " among its encodings", job);
    const std::string file = !encoding.empty() ? *m->encoding(encoding) : m->scene.value_or(""), at = !file.empty() && !job.how.alone ? beside(job.place, file) : "";
    if (!at.empty() && (!encoding.empty() || !(scene && scene->place == at))) return open(at, {m, false, "", {}});
    hideProgress();
    if (!m->capture) return;
    if (frustumsHidden) showFrustums(true); // these were opened to be seen
    setCapture(m);
}

void Viewer::clear()
{
    opening++; // a file still opening stops
    renderer.upload(nullptr);
    scene.reset();
    inView.reset();
    setSpin(false);
    if (cameras) setCapture(nullptr);
    setUpFor(nullptr);
    startPlaying();
    camera.fixed.reset();
    error.clear();
    showExample();
    setMode(0);
    hideProgress();
    dirty = true;
}

// ---------- Settings ----------
void Viewer::setMode(int mode)
{
    const auto modes = modesOf(scene.get());
    settings.mode = std::find(modes.begin(), modes.end(), mode) == modes.end() ? modes[0] : mode;
    dirty = true;
}
void Viewer::setSpin(bool on)
{
    if (settings.spin == on) return;
    settings.spin = on;
    if (cameras) showCapture();
    dirty = true;
}
void Viewer::spinByHand(bool on)
{
    settings.spin = on;
    dirty = true;
    if (!cameras) return;
    if (on) {
        settings.up = "capture";
        orbitCapture();
    }
    showCapture();
}
void Viewer::setUp(const std::string &axis)
{
    upBefore.reset();
    settings.up = axis;
    camera.up = upOf(axis);
    leaveFixed();
    if (scene || cameras) frame();
    dirty = true;
}
void Viewer::setScale(double scale)
{
    settings.scale = scale;
    resetAdapter();
    dirty = true;
}
void Viewer::setAdapt(bool on)
{
    settings.adapt = on;
    resetAdapter();
    dirty = true;
}
// What it can save depends on the scene: a model without see-through materials has nothing to dither.
void Viewer::resetAdapter() { adapter.reset(scene ? scene->kind : Kind::Soup, scene && (seesThrough(*scene) || (scene->volume && settings.fog))); }
std::array<double, 3> Viewer::lineColorAtFirst() const { return scene && scene->kind == Kind::Meshlets ? std::array<double, 3>{0, 0, 0} : std::array<double, 3>{0.35, 0.85, 1}; }
void Viewer::setLineColor(const std::array<double, 3> &color)
{
    const auto first = lineColorAtFirst();
    bool same = true;
    for (size_t c = 0; c < 3; c++) same &= std::abs(color[c] - first[c]) < 0.5 / 255;
    if (same) settings.lineColor.reset();
    else settings.lineColor = color;
    dirty = true;
}
bool Viewer::hasEnvironment() const { return scene && scene->model && scene->model->environment; }
// Files whose up is +y: a glTF, and OpenVDB's by custom, but not a gsoup TSDF, which is where its capture was.
static bool upIsY(const Scene *s) { return s && (s->kind == Kind::Model || (s->volume && !s->volume->grid().onlyActive)); }
bool Viewer::hasUpY() const { return upIsY(scene.get()); }
// What it was before one was opened comes back with the next file that isn't, unless it was changed since.
void Viewer::setUpFor(const Scene *s)
{
    if (upIsY(s)) {
        if (!upBefore && settings.up != "y" && settings.up != "capture") upBefore = std::exchange(settings.up, "y");
    } else if (upBefore) {
        if (settings.up != "capture") settings.up = *upBefore;
        upBefore.reset();
    }
}

// ---------- An OpenVDB file's grids ----------
// What the settings are for a grid that's just been opened or picked.
void Viewer::showVolume(size_t which)
{
    const Volume::Grid &g = scene->volume->grids[which];
    settings.grid = int(which);
    settings.sliceAt = g.places;
    settings.byWeight = settings.byWeight && g.weights != Volume::None;
    setFog(!g.distance);
}
void Viewer::setGrid(size_t which)
{
    if (!volume() || which >= volume()->grids.size() || which == volume()->current) return;
    const Bounds before = *scene->bounds;
    try {
        renderer.setGrid(volume()->grids[which]);
    } catch (const std::exception &e) {
        error = e.what();
        return;
    }
    error = scene->warning;
    showGrid(*scene, which);
    showVolume(which);
    // The camera stays, unless this one is elsewhere.
    if (length(scene->bounds->mid - before.mid) > 0.25 * before.size || std::abs(std::log(scene->bounds->size / before.size)) > 0.7) leaveFixed(), frame();
}
void Viewer::setFog(bool on)
{
    settings.fog = on;
    if (scene && scene->volume) scene->hasColors = on;
    if (volume()) setMode(modesOf(scene.get())[0]);
    resetAdapter();
}
double Viewer::surfaceValue() const
{
    const Volume::Grid &g = volume()->grid();
    return g.distance ? 0 : g.low + settings.surfaceAt * (g.high - g.low);
}
Vec3 Viewer::slicePlace() const
{
    const Bounds &b = volume()->grid().bounds;
    Vec3 p;
    for (size_t k = 0; k < 3; k++) p[k] = b.low[k] + settings.sliceAt[k] * (b.high[k] - b.low[k]);
    return p;
}

// ---------- A model's animation ----------
const Model::Clip *Viewer::clip() const { return scene && scene->model && size_t(playback.clip) < scene->model->clips.size() ? &scene->model->clips[size_t(playback.clip)] : nullptr; }
void Viewer::startPlaying() { playback = {0, 0, playback.speed, true}; }
void Viewer::setClip(int which)
{
    playback.clip = which;
    playback.time = 0;
    dirty = true;
}
void Viewer::setTime(double time)
{
    const Model::Clip *c = clip();
    playback.time = std::clamp(time, 0.0, c ? c->duration : 0);
    playback.playing = false;
    dirty = true;
}
bool Viewer::plays() const
{
    const Model::Clip *c = clip();
    return c && playback.playing && c->duration > 0 && playback.speed > 0;
}

void Viewer::setLevel(uint32_t level)
{
    settings.lodLevel = level;
    sweepPhase = level;
    dirty = true;
}

// The settings that a metadata.json may give its scene, and with more of them, the command line: the panel's controls by their names, each
// with a value as the control has it (true or false, a number, one of a menu's values, or a color as #rrggbb).
void Viewer::addControls()
{
    const auto check = [&](const char *name, bool &value, std::function<void(bool)> set = nullptr) {
        controls[name] = {Control::Check, 0, 0, 0, [&value] { return GivenValue(value); }, [&value, set](const GivenValue &g) {
            const bool on = std::get<bool>(g);
            if (set) set(on);
            else value = on;
        }, nullptr};
    };
    const auto range = [&](const char *name, double low, double high, double step, double &value, std::function<void()> then = nullptr) {
        controls[name] = {Control::Range, low, high, step, [&value] { return GivenValue(value); }, [&value, then](const GivenValue &g) {
            value = std::get<double>(g);
            if (then) then();
        }, nullptr};
    };
    const auto menu = [&](const char *name, std::vector<std::string> options, std::function<std::string()> get, std::function<void(const std::string &)> set) {
        controls[name] = {Control::Menu, 0, 0, 0, [get] { return GivenValue(get()); }, [set](const GivenValue &g) { set(std::get<std::string>(g)); }, [options] { return options; }};
    };
    const auto overlay = [this] { showCapture(); };
    Settings &s = settings;
    menu("mode", {}, [&s] { return std::to_string(s.mode); }, [this](const std::string &v) { setMode(std::stoi(v)); });
    controls["mode"].options = [this] {
        std::vector<std::string> out;
        for (const int m : modesOf(scene.get())) out.push_back(std::to_string(m));
        return out;
    };
    check("outline", s.outline);
    range("lineWidth", -2, 0.5, 0.05, s.lineWidth);
    check("cells", s.cells);
    check("meshletOutline", s.meshletOutline);
    static const std::vector<std::string> Shapes = {"disc", "cone", "sphere", "surfel"};
    menu("pointShape", Shapes, [&s] { return Shapes[size_t(s.pointShape)]; }, [&s](const std::string &v) { s.pointShape = int(std::find(Shapes.begin(), Shapes.end(), v) - Shapes.begin()); });
    range("pointSize", -1, 1, 0.05, s.pointSize);
    check("harmonics", s.harmonics);
    check("overflow", s.overflow);
    range("opacity", 0, 2, 0.01, s.opacity);
    range("blur", 0, 2, 0.05, s.blur);
    check("normalize", s.normalize);
    controls["fill"] = {Control::Range, 0, 64, 1, [&s] { return GivenValue(double(s.fill)); }, [&s](const GivenValue &g) { s.fill = int(std::get<double>(g)); }, nullptr};
    controls["seams"] = {Control::Range, 0, 64, 1, [&s] { return GivenValue(double(s.seams)); }, [&s](const GivenValue &g) { s.seams = int(std::get<double>(g)); }, nullptr};
    const auto color = [&](const char *name, std::function<std::array<double, 3>()> get, std::function<void(const std::array<double, 3> &)> set) {
        controls[name] = {Control::Color, 0, 0, 0, [get] {
            const std::array<double, 3> c = get();
            const auto byte = [](double v) { return int(std::lround(v * 255)); };
            return GivenValue(format("#%02x%02x%02x", byte(c[0]), byte(c[1]), byte(c[2])));
        }, [set](const GivenValue &g) {
            const std::string &v = std::get<std::string>(g);
            std::array<double, 3> to{};
            for (size_t c = 0; c < 3; c++) to[c] = std::stoi(v.substr(1 + c * 2, 2), nullptr, 16) / 255.0;
            set(to);
        }, nullptr};
    };
    color("background", [&s] { return s.background; }, [&s](const auto &c) { s.background = c; });
    color("lineColor", [this] { return lineColor(); }, [this](const auto &c) { setLineColor(c); });
    check("depthFrustums", s.depthFrustums, [this](bool on) {
        settings.depthFrustums = on;
        showCapture();
    });
    range("frustumSize", -1.5, 1, 0.05, s.frustumSize, overlay);
    check("orbitPath", s.orbitPath, [this](bool on) {
        settings.orbitPath = on;
        showCapture();
    });
    range("fov", 10, 120, 1, camera.fov, [this] { leaveFixed(); });
    check("spin", s.spin, [this](bool on) { spinByHand(on); });
    range("spinSpeed", -90, 90, 1, s.spinSpeed);
    // The command line's too.
    const std::set<std::string> metadata = [&] {
        std::set<std::string> names;
        for (const auto &[name, c] : controls) names.insert(name);
        return names;
    }();
    check("frustums", s.frustums, [this](bool on) {
        showFrustums(on);
        showCapture();
    });
    check("adapt", s.adapt, [this](bool on) { setAdapt(on); });
    check("cull", s.cull);
    check("uvGrid", s.uvGrid);
    check("environment", s.environment);
    controls["clip"] = {Control::Range, 0, 1023, 1, [this] { return GivenValue(double(playback.clip)); }, [this](const GivenValue &g) {
        setClip(scene && scene->model ? std::clamp(int(std::get<double>(g)), 0, std::max(0, int(scene->model->clips.size()) - 1)) : 0);
    }, nullptr};
    range("clipSpeed", 0, 3, 0.1, playback.speed);
    controls["clipTime"] = {Control::Range, 0, 1e6, 0, [this] { return GivenValue(playback.time); }, [this](const GivenValue &g) { setTime(std::get<double>(g)); }, nullptr};
    check("play", playback.playing);
    menu("grid", {}, [this] { return volume() ? volume()->grid().name : std::string(); }, [this](const std::string &v) {
        for (size_t k = 0; k < volume()->grids.size(); k++) if (volume()->grids[k].name == v) return setGrid(k);
    });
    controls["grid"].options = [this] {
        std::vector<std::string> out;
        if (volume()) for (const Volume::Grid &g : volume()->grids) out.push_back(g.name);
        return out;
    };
    menu("render", {"surface", "fog"}, [&s] { return s.fog ? "fog" : "surface"; }, [this](const std::string &v) { if ((v == "fog") != settings.fog) setFog(v == "fog"); });
    range("density", -2, 2, 0.05, s.density);
    range("surfaceAt", 0, 1, 0.01, s.surfaceAt);
    check("slices", s.slices);
    range("sliceX", 0, 1, 0, s.sliceAt[0]);
    range("sliceY", 0, 1, 0, s.sliceAt[1]);
    range("sliceZ", 0, 1, 0, s.sliceAt[2]);
    menu("sliceColors", {"values", "weight"}, [&s] { return s.byWeight ? "weight" : "values"; }, [&s](const std::string &v) { s.byWeight = v == "weight"; });
    menu("up", {"-y", "y", "z", "-z", "capture"}, [&s] { return s.up; }, [this](const std::string &v) { if (v != "capture" || cameras) setUp(v); });
    menu("scale", {"1", "0.5", "2"}, [&s] { return shortest(s.scale); }, [this](const std::string &v) { setScale(std::stod(v)); });
    menu("lodMode", {"auto", "fixed"}, [&s] { return s.lodAuto ? "auto" : "fixed"; }, [&s](const std::string &v) { s.lodAuto = v == "auto"; });
    range("lodError", 0.1, std::pow(10, 1.8), 0, s.lodError);
    range("uvCells", 1, 256, 0, s.uvCells);
    controls["lodLevel"] = {Control::Range, 0, 1023, 1, [&s] { return GivenValue(double(s.lodLevel)); }, [this](const GivenValue &g) {
        setLevel(std::min(uint32_t(std::get<double>(g)), scene ? scene->levels - 1 : 1023));
    }, nullptr};
    controls["degree"] = {Control::Range, 0, 3, 1, [&s] { return GivenValue(double(s.degree)); }, [this](const GivenValue &g) {
        settings.degree = std::min(int(std::get<double>(g)), scene ? scene->shDegree : 3);
    }, nullptr};
    for (auto &[name, c] : controls) c.inMetadata = metadata.contains(name);
}

bool Viewer::give(const std::string &name, const GivenValue &value, bool metadata)
{
    const auto found = controls.find(name);
    if (found == controls.end() || (metadata && !found->second.inMetadata)) return false;
    const Control &c = found->second;
    GivenValue fits = value;
    switch (c.kind) {
    case Control::Check:
        if (!std::holds_alternative<bool>(value)) return false;
        break;
    case Control::Range: {
        // As the page's sliders take it: a number out of its range is brought into it, and onto its steps.
        const double *v = std::get_if<double>(&value);
        if (!v || !std::isfinite(*v)) return false;
        double to = std::clamp(*v, c.low, c.high);
        if (c.step > 0) to = std::clamp(c.low + std::round((to - c.low) / c.step) * c.step, c.low, c.high);
        fits = std::round(to * 1e9) / 1e9;
        break;
    }
    case Control::Menu: {
        const double *v = std::get_if<double>(&value);
        const std::string own = v ? shortest(*v) : std::holds_alternative<std::string>(value) ? std::get<std::string>(value) : "";
        const auto options = c.options();
        if (std::find(options.begin(), options.end(), own) == options.end()) return false;
        fits = own;
        break;
    }
    case Control::Color: {
        const std::string *v = std::get_if<std::string>(&value);
        if (!v || v->size() != 7 || (*v)[0] != '#' || v->find_first_not_of("0123456789abcdefABCDEF", 1) != std::string::npos) return false;
        fits = lower(*v);
    }
    }
    c.set(fits);
    dirty = true;
    return true;
}

static bool same(const GivenValue &a, const GivenValue &b)
{
    if (a.index() != b.index()) return false;
    if (const bool *v = std::get_if<bool>(&a)) return *v == std::get<bool>(b);
    if (const double *v = std::get_if<double>(&a)) return *v == std::get<double>(b);
    if (const std::string *v = std::get_if<std::string>(&a)) return *v == std::get<std::string>(b);
    return false;
}

// They last as long as the cameras do: then each goes back to what it was, unless it was changed by hand meanwhile.
void Viewer::useSettings(const Metadata *from)
{
    const auto before = std::exchange(replaced, {});
    for (const Replaced &r : before) if (same(controls[r.name].get(), r.now)) {
        if (same(r.before, std::string())) settings.lineColor.reset(), dirty = true;
        else controls[r.name].set(r.before);
    }
    if (!from) return;
    for (const auto &[name, value] : from->given) {
        const auto found = controls.find(name);
        const bool known = found != controls.end() && found->second.inMetadata;
        if (known && (name == "fov" || name == "spin") && camera.fixed && camera.fixed->active) continue; // the given camera says how to look
        if (known && name == "spin" && !spinsWhenGiven) continue;
        const GivenValue was = !known ? GivenValue(false) : name == "lineColor" && !settings.lineColor ? GivenValue(std::string()) : found->second.get();
        if (give(name, value, true)) replaced.push_back({name, was, found->second.get()});
        else std::fprintf(stderr, "%s: settings has %s, which %s\n", from->name.c_str(), name.c_str(), known ? "was given something that isn't a value for it" : "isn't a setting");
    }
}

void Viewer::restore(const State &s)
{
    settings = s.settings;
    camera = s.camera;
    playback = s.playback;
    upBefore = s.upBefore;
    sweepPhase = settings.lodLevel;
    if (volume()) {
        if (const size_t which = size_t(settings.grid); which != volume()->current && which < volume()->grids.size()) {
            renderer.setGrid(volume()->grids[which]);
            showGrid(*scene, which);
        }
        scene->hasColors = settings.fog;
    }
    showCapture();
}

// ---------- The capture ----------
// The image's distance from its camera's center: a quarter of the scene's radius, but at most a
// tenth of the way to what the cameras look at (a scene's background makes its radius many times that), times the slider's
// power of 10.
double Viewer::frustumDepth() const
{
    const Capture &c = *capture();
    return std::min(scene ? 0.125 * scene->bounds->size : std::numeric_limits<double>::infinity(), 0.1 * (c.distance ? c.distance : c.size)) * std::pow(10, settings.frustumSize);
}
void Viewer::showCapture()
{
    overlay = cameras ? captureOverlay(*capture(), frustumDepth(), settings.frustums, settings.depthFrustums, settings.orbitPath && !settings.spin) : std::vector<float>{};
    renderer.setOverlay(overlay);
    dirty = true;
}
// Cameras that come with a scene are there to stand it upright: their frustums start hidden, as they would cover it. The
// Frustums button shows them, and they're back for the next cameras that are opened for themselves.
void Viewer::showFrustums(bool on, bool hidden)
{
    frustumsHidden = hidden;
    settings.frustums = on;
    dirty = true;
}
std::string Viewer::attribution() const
{
    if (scene && scene->metadata && !scene->metadata->attribution.empty()) return scene->metadata->attribution;
    return cameras ? cameras->attribution : "";
}
void Viewer::setCapture(std::shared_ptr<const Metadata> c)
{
    useSettings(nullptr); // back to what they were before the last ones'
    cameras = std::move(c);
    camera.fixed = camera.given; // a photo of the cameras before it
    if (!cameras) {
        if (settings.up == "capture") {
            settings.up = "-y";
            if (hasUpY()) {
                if (!upBefore) upBefore = "-y";
                settings.up = "y";
            }
            camera.up = upOf(settings.up);
            if (scene) frame();
        }
        showCapture();
        return;
    }
    showCapture();
    // Turning already, with nothing else to look at, or with the scene's pose or view: go to the cameras' orbit or that view, unless
    // the command line says where to look from. Otherwise the view stays.
    if (settings.spin || !scene || ((capture()->pose || cameras->from) && !(camera.fixed && camera.fixed->active))) {
        settings.up = "capture";
        if (cameras->from) startView();
        else orbitCapture();
    } else if (settings.up == "capture") orbitCapture();
    useSettings(cameras.get());
}
// The orbit the capture's cameras are about on, from the side the eye is on now (or that of `eye`).
void Viewer::orbitCapture(std::optional<Vec3> eye)
{
    const Capture &c = *capture();
    if (!eye) eye = camera.fixed && camera.fixed->active ? camera.fixed->eye : eyeOf();
    const auto [e0, e1] = basisOf(c.normal);
    const Vec3 from = *eye - c.center;
    camera.up = c.normal;
    camera.target = c.center;
    camera.distance = c.distance ? c.distance : framed(scene ? scene->bounds->size : c.size); // the whole scene's, for cameras that have none
    camera.pitch = std::clamp(c.pitch, -1.55, 1.55);
    camera.yaw = std::atan2(dot(from, e1), dot(from, e0));
    leaveFixed();
    dirty = true;
}
// Where the metadata's view has the scene open: where that photo was taken, upright, looking at the center.
void Viewer::startView()
{
    const Capture &c = *capture();
    const Vec3 at = c.list[*cameras->from].center, from = at - c.center;
    const double distance = length(from);
    orbitCapture(at);
    if (!(distance > 0)) return;
    camera.distance = distance;
    camera.pitch = std::clamp(std::asin(std::clamp(dot(from, c.normal) / distance, -1.0, 1.0)), -1.55, 1.55);
}
// A photo's lens in a canvas of W x H pixels, the whole photo as large as fits in its middle.
static std::array<double, 4> photoLens(const Photo &p, double W, double H)
{
    const double k = std::min(W / p.width, H / p.height);
    return {p.fx * k, p.fy * k, 0.5 * W + (p.cx - 0.5 * p.width) * k, 0.5 * H + (p.cy - 0.5 * p.height) * k};
}
// Sees the scene as one of the capture's photos does: its pose, field of view and principal point. Its own frustum's image
// is then the photo's edge. Dragging goes on from there, orbiting a point ahead around the plane's normal (upright, so a
// tilted photo levels).
void Viewer::viewPhoto(size_t which)
{
    const Capture &c = *capture();
    const Photo &p = c.list[which];
    setSpin(false);
    const Vec3 back = unit(p.forward) * -1;
    const auto [e0, e1] = basisOf(c.normal);
    settings.up = "capture";
    camera.up = c.normal;
    const double ahead = dot(c.center - p.center, p.forward);
    camera.distance = ahead > 1e-3 * c.size ? ahead : c.distance ? c.distance : c.size;
    camera.target = p.center - back * camera.distance;
    camera.pitch = std::clamp(std::asin(std::clamp(dot(back, camera.up), -1.0, 1.0)), -1.55, 1.55);
    camera.yaw = std::atan2(dot(back, e1), dot(back, e0));
    camera.fov = 2 * std::atan(0.5 * H / photoLens(p, W, H)[1]) * 180 / Pi;
    FixedCamera f;
    f.R = {p.right[0], p.right[1], p.right[2], p.down[0], p.down[1], p.down[2], p.forward[0], p.forward[1], p.forward[2]};
    f.T = {-dot(p.right, p.center), -dot(p.down, p.center), -dot(p.forward, p.center)};
    f.eye = p.center;
    f.photo = p;
    camera.fixed = f;
    dirty = true;
}
std::optional<size_t> Viewer::photoAt(double x, double y) const
{
    if (!cameras || !settings.frustums) return {};
    const double scale = W / shown[0];
    const Projection p = projection();
    std::optional<size_t> best;
    double least = std::numeric_limits<double>::infinity();
    const Capture &c = *capture();
    for (size_t i = 0; i < c.list.size(); i++) {
        const Vec3 &at = c.list[i].center;
        const double X = dot(row(p.R, 0), at) + p.T[0], Y = dot(row(p.R, 1), at) + p.T[1], Z = dot(row(p.R, 2), at) + p.T[2];
        if (Z < 1e-3 * c.size) continue;
        const double away = std::hypot(p.lens[0] * X / Z + p.lens[2] - x * scale, p.lens[1] * Y / Z + p.lens[3] - y * scale);
        if (away <= 8 * scale && away < least) least = away, best = i;
    }
    return best;
}

// ---------- The camera ----------
Vec3 Viewer::upOf(const std::string &axis) const
{
    if (axis == "capture" && cameras) return capture()->normal;
    const double sign = axis[0] == '-' ? -1 : 1;
    return axis.back() == 'z' ? Vec3{0, 0, sign} : Vec3{0, sign, 0};
}
Vec3 Viewer::eyeOf() const
{
    const auto [e0, e1] = basisOf(camera.up);
    const double cp = std::cos(camera.pitch);
    return camera.target + (e0 * (cp * std::cos(camera.yaw)) + e1 * (cp * std::sin(camera.yaw)) + camera.up * std::sin(camera.pitch)) * camera.distance;
}
// World to camera, COLMAP's way: x right, y down, z forward.
Mat3 Viewer::pose(Vec3 &eye) const
{
    eye = eyeOf();
    const Vec3 z = unit(camera.target - eye), x = unit(cross(z, camera.up)), y = cross(z, x);
    return {x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2]};
}
// The view's pose and its lens (fx, fy, cx, cy) in the canvas's pixels.
Projection Viewer::projection() const
{
    if (camera.fixed && camera.fixed->active) {
        const FixedCamera &f = *camera.fixed;
        return {f.R, f.T, f.eye, f.photo ? photoLens(*f.photo, W, H) : f.lens};
    }
    Projection p;
    p.R = pose(p.eye);
    for (int k = 0; k < 3; k++) p.T[size_t(k)] = -dot(row(p.R, k), p.eye);
    const double f = 0.5 * H / std::tan(camera.fov * Pi / 360);
    p.lens = {f, f, 0.5 * W, 0.5 * H};
    return p;
}
// The scene, or with the capture's normal up, its metadata's view (where Orbit starts too), else the capture's orbit from its first camera's side.
void Viewer::frame()
{
    if (settings.up == "capture" && cameras) {
        if (cameras->from) startView();
        else orbitCapture(capture()->list[0].center);
        return;
    }
    camera.target = scene ? scene->bounds->mid : capture()->center;
    camera.distance = framed(scene ? scene->bounds->size : 2 * capture()->size);
    camera.yaw = hasUpY() && settings.up == "y" ? Pi : -Pi / 2; // a glTF faces +z
    camera.pitch = 0.15;
}
void Viewer::reset()
{
    if (!scene && !cameras) return;
    camera.fixed = camera.given;
    if (camera.fixed) camera.fixed->active = true;
    else frame();
    dirty = true;
}
void Viewer::orbitBy(double dx, double dy)
{
    leaveFixed(); // moving leaves the photo's camera for the orbit
    camera.yaw -= dx * 0.005;
    camera.pitch = std::clamp(camera.pitch + dy * 0.005, -1.55, 1.55);
    dirty = true;
}
void Viewer::panBy(double dx, double dy)
{
    leaveFixed();
    Vec3 eye;
    const Mat3 R = pose(eye);
    const double s = camera.distance * std::tan(camera.fov * Pi / 360) * 2 / shown[1];
    camera.target = camera.target + row(R, 0) * (-dx * s) + row(R, 1) * (-dy * s);
    dirty = true;
}
void Viewer::zoomBy(double factor)
{
    leaveFixed();
    camera.distance *= factor;
    wheeledAt = nowMs();
    dirty = true;
}
static void checkColmap(const std::vector<double> &values)
{
    if (values.size() != 13 || !std::all_of(values.begin(), values.end(), [](double v) { return std::isfinite(v); }) || !(values[7] > 0 && values[8] > 0) || !(values[11] >= 1 && values[12] >= 1) || values[11] > 16384 || values[12] > 16384)
        throw std::runtime_error("A COLMAP camera takes 13 numbers, with focal lengths above 0 and a size of 1 to 16384: qw,qx,qy,qz,tx,ty,tz,fx,fy,cx,cy,width,height");
}
void Viewer::setColmap(const std::vector<double> &values)
{
    checkColmap(values);
    colmap = values;
}
void Viewer::lookFrom(const std::vector<double> &values)
{
    checkColmap(values);
    useColmap(values);
}
// Its pose becomes the orbit's, around a point ahead of it.
void Viewer::useColmap(const std::vector<double> &v)
{
    const double qw = v[0], qx = v[1], qy = v[2], qz = v[3];
    FixedCamera f;
    f.R = {1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy), 2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx),
        2 * (qx * qz - qw * qy), 2 * (qy * qz + qw * qx), 1 - 2 * (qx * qx + qy * qy)};
    f.T = {v[4], v[5], v[6]};
    f.eye = (row(f.R, 0) * v[4] + row(f.R, 1) * v[5] + row(f.R, 2) * v[6]) * -1;
    f.lens = {v[7], v[8], v[9], v[10]};
    f.width = uint32_t(std::lround(v[11]));
    f.height = uint32_t(std::lround(v[12]));
    const Vec3 forward = row(f.R, 2), down = row(f.R, 1);
    const double toMiddle = dot(camera.target - f.eye, forward);
    camera.fixed = camera.given = f;
    camera.up = down * -1;
    if (toMiddle > 0) camera.distance = toMiddle;
    camera.target = f.eye + forward * camera.distance;
    const auto [e0, e1] = basisOf(camera.up);
    const Vec3 back = forward * -1;
    camera.pitch = std::asin(std::clamp(dot(back, camera.up), -1.0, 1.0));
    camera.yaw = std::atan2(dot(back, e1), dot(back, e0));
    dirty = true;
}

// ---------- Drawing ----------
void Viewer::setBox(double width, double height, double ratio)
{
    const std::array<double, 2> now{std::max(1.0, width), std::max(1.0, height)};
    if (now != box || ratio != screen) dirty = true;
    box = now;
    screen = ratio;
}
void Viewer::resize(double scale)
{
    const auto &f = camera.fixed;
    if (f && f->active && !f->photo) {
        const double fit = std::min({1.0, box[0] / f->width, box[1] / f->height});
        W = f->width;
        H = f->height;
        shown = {W * fit, H * fit};
        return;
    }
    const double ratio = screen * settings.scale * scale;
    W = uint32_t(std::clamp(std::round(box[0] * ratio), 1.0, 16384.0));
    H = uint32_t(std::clamp(std::round(box[1] * ratio), 1.0, 16384.0));
    shown = box;
}

void Viewer::draw(const Quality &quality, std::function<void(double)> done, bool still)
{
    resize(quality.scale);
    const Projection p = projection();
    Scene *s = scene.get();
    const bool soup = s && s->kind == Kind::Soup, meshlets = s && s->kind == Kind::Meshlets;
    if (meshlets) {
        if (!frozen) lodEye = p.eye, lodScale = p.lens[1];
        Choice by;
        by.eye = lodEye;
        by.scale = lodScale;
        by.nearest = s->bounds->size * 2.5e-4;
        by.threshold = settings.lodError;
        if (!settings.lodAuto) by.level = settings.lodLevel;
        chooseMeshlets(*s, by);
    }
    const bool lines = settings.outline || settings.cells;
    const int mode = settings.mode;
    const bool dithers = quality.opaque && s && (soup || s->kind == Kind::Splats || (mode == 0 && seesThrough(*s)) || (s->volume && settings.fog));
    // Only a soup's own colors: its shading isn't what it was trained to look like, and lines would blur with it. In the canvas's
    // pixels, as it was in the photos'.
    const double blurs = soup && mode == 0 && !lines ? s->pictureBlur : 0, perPixel = W / shown[0]; // the canvas's pixels to one of the page's
    View v;
    v.R = p.R;
    v.T = p.T;
    v.eye = p.eye;
    v.lens = p.lens;
    v.W = W;
    v.H = H;
    v.mode = mode;
    v.normalize = soup && settings.normalize;
    v.opaque = dithers;
    v.pictureBlur = dithers && !lines ? std::max(blurs, DitherBlur) : blurs * quality.scale;
    v.fill = soup && settings.fill > 0 && !lines ? std::max(1, int(std::lround(settings.fill * perPixel))) : 0;
    // Quads' own colors, sorted: without all of what they're trained with, there's more between them than seams.
    const bool blends = soup && settings.seams > 0 && mode == 0 && !lines && !quality.opaque && !quality.plain;
    v.seams = blends && still ? settings.seams / 255.0 : 0;
    v.seamReach *= perPixel;
    v.seamHold *= perPixel;
    seamsLeft = blends && !still;
    v.cut = meshlets ? &s->cut : nullptr;
    v.meshletWidth = meshlets && settings.meshletOutline ? OutlineRatio * lineWidth() : 0;
    const bool grid = meshlets && s->hasUvs && settings.uvGrid;
    v.uvCells = grid ? settings.uvCells : 0;
    v.background = settings.background;
    v.lineColor = lineColor();
    v.environment = settings.environment && hasEnvironment();
    if (s && s->model) poseIfMoved(*s->model, clip(), playback.time);
    v.outline = settings.outline && !grid;
    v.partial = soup && s->partial;
    v.cells = soup && settings.cells;
    v.blend = soup && s->blend && !quality.plain;
    v.overflow = settings.overflow && !quality.plain;
    v.opacity = settings.opacity;
    v.blur = settings.blur;
    if (soup) v.sigma = s->sigma, v.exponent = s->exponent, v.centered = s->centered, v.beyond = s->beyond, v.j = s->j;
    const int degree = s && settings.harmonics && !quality.opaque && !quality.plain ? std::min(settings.degree, s->shDegree) : 0;
    v.bases = (degree + 1) * (degree + 1);
    v.shTexels = s && s->kind == Kind::Splats ? s->shTexels : 0;
    if (s && mode == 3) v.depthRange = depthRange(*s, p.R, p.T);
    else if (soup && mode == QuadViews::Area) v.depthRange = areaRange(*s);
    v.linePixels = 2 * perPixel;
    v.nearest = s ? s->bounds->size * 1e-3 : cameras ? capture()->size * 1e-3 : 0.01;
    v.lineWidth = lineWidth();
    v.pointRadius = pointRadius();
    v.pointShape = settings.pointShape;
    v.hasColors = s && !soup && s->hasColors; // a soup's says whether it's partial, in the same place
    v.overStep = s ? s->overStep : 1.0 / 255;
    inView.reset();
    if (settings.cull && s && s->bvh) {
        visibleLeaves(*s, v, v.opaque, leaves);
        v.visible = &leaves;
        inView = leaves.count;
    }
    if (volume()) {
        v.volume.grid = &volume()->grid();
        v.volume.fog = settings.fog;
        v.volume.slices = settings.slices;
        v.volume.byWeight = settings.byWeight;
        v.volume.density = 10 * std::pow(10, settings.density);
        v.volume.surfaceAt = surfaceValue();
        v.volume.at = slicePlace();
    }
    renderer.draw(v, std::move(done));
}

Image Viewer::snapshot()
{
    draw({});
    dirty = false;
    drawnId = 0;
    return {W, H, gpu.read(*renderer.canvas)};
}

// Whether the camera is on the move: something moves it (a drag, keys, Orbit or the wheel), and it isn't just being held still.
bool Viewer::moves(double now, bool driven)
{
    const Camera &c = camera;
    const std::array<double, 10> is{c.yaw, c.pitch, c.distance, c.fov, c.target[0], c.target[1], c.target[2], c.up[0], c.up[1], c.up[2]};
    const std::array<double, 4> size{box[0], box[1], screen, settings.scale};
    const bool changed = is != was || size != sizeWas;
    if (is != was) movedAt = now;
    was = is, sizeWas = size;
    driven = driven || (settings.spin && (scene || cameras)) || now - wheeledAt < Settled;
    if (changed && !driven) changedAt = now;
    return driven && now - movedAt < Settled;
}

bool Viewer::lively() const
{
    return dirty || grown || drawnId || seamsLeft || renderer.busy() || ((scene || cameras) && settings.spin) || plays() || (scene && scene->kind == Kind::Meshlets && settings.lodSweep) || loading();
}

void Viewer::step(double now, const std::string &held, bool fast, bool dragging)
{
    const double dt = lastStep < 0 ? 0 : std::min(0.1, (now - lastStep) / 1000);
    lastStep = now;
    const bool any = scene || cameras;
    if (settings.spin && any && !dragging) {
        // Around the up axis, as dragging turns it; it leaves the given camera for the orbit.
        leaveFixed();
        camera.yaw -= settings.spinSpeed * Pi / 180 * dt;
        dirty = true;
    }
    // WASD moves the camera (and the point it orbits) while held: W and S along the view, A and D across it, Q and E down
    // and up; Shift is faster. Moving leaves the given camera for the orbit, as dragging does.
    if (!held.empty() && any) {
        Vec3 eye, by{};
        const Mat3 R = pose(eye);
        for (const char key : held) {
            const double sign = std::strchr("wde", key) ? 1 : -1;
            by = by + (key == 'w' || key == 's' ? row(R, 2) : key == 'a' || key == 'd' ? row(R, 0) : camera.up) * sign;
        }
        // A distance a second like the eye's from the point it orbits, so it moves as quickly close up as far away.
        camera.target = camera.target + by * (camera.distance * (fast ? 3 : 0.75) * dt);
        leaveFixed();
        dirty = true;
    }
    // Sweeping: the levels from the finest to the coarsest and back, a second each. The phase is in levels, up to 2 (levels - 1).
    if (settings.lodSweep && scene && scene->kind == Kind::Meshlets && scene->levels > 1) {
        const uint32_t top = scene->levels - 1;
        sweepPhase = std::fmod(sweepPhase + dt, 2.0 * top);
        const uint32_t at = uint32_t(sweepPhase), level = at <= top ? at : 2 * top - at;
        if (level != settings.lodLevel) settings.lodLevel = level, dirty = true;
    }
    if (plays()) { // around to its start at its end
        playback.time = std::fmod(playback.time + dt * playback.speed, clip()->duration);
        dirty = true;
    }
    // More of a file that's still coming shows every 100 ms, or once the GPU has been free twice as long as the last draw took, so that
    // a slow one doesn't hold up the file.
    if (renderer.busy()) busyAt = now;
    if (grown && now - drewAt > 100 && now - busyAt > 2 * (busyAt - drewAt)) dirty = true;
    // Once the camera and the animation stop, all that was left out while they moved is drawn.
    const bool turns = moves(now, dragging || !held.empty()), moving = (turns || plays()) && settings.adapt && scene;
    const Quality quality = moving ? adapter.quality() : Quality{};
    const bool still = !turns && now - changedAt >= Settled; // nor is the panel changing the view, or the window its size
    if ((!quality.id && drawnId) || (still && seamsLeft)) dirty = true;
    // At most one draw waits for another: more would only fall behind the camera.
    if (dirty && renderer.waiting() < 2) {
        dirty = grown = false;
        drewAt = busyAt = now;
        drawnId = quality.id;
        drawnWith = quality.says;
        const double from = nowMs();
        const auto recorded = std::make_shared<double>(0);
        draw(quality, [this, moving, id = quality.id, from, recorded](double gpuMs) {
            if (moving) adapter.took(id, std::isfinite(gpuMs) ? *recorded + gpuMs : nowMs() - from, nowMs());
        }, still);
        *recorded = nowMs() - from;
        frames.push_back(now);
    }
    while (!frames.empty() && frames.front() < now - 1000) frames.pop_front();
    redraws = frames.size() > 1 ? double(frames.size() - 1) * 1000 / (frames.back() - frames.front()) : 0;
}
} // namespace soupy
