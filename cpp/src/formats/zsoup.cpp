// The compressed soup (.zsoup): a zip of a glTF, its buffers and its atlas pages.
#include "../bvh.hpp"
#include "../image.hpp"
#include "../json.hpp"
#include "../zip.hpp"
#include "fog.hpp"
#include "formats.hpp"
#include "opacities.hpp"

#include <cstring>
#include <map>
#include <set>

// Drawn as it comes. A file of version 5 or later has everything in the order it's needed: the quads in chunks, the pages of their colors, then their
// harmonics and colors past 0 to 1. Version 6 is for quads whose texels have opacities (opacities.hpp), which come before the harmonics.
// Version 7 is for quads whose cells keep a size of their own, so that their grids have rows and columns, with or without opacities.
// Version 8 is for all of those, and has to say whether their edges are centered (falloffOf()). In version 9 each quad has a number for how far its edges
// fade; before, one is for all.
// Versions 3 and 4 have one buffer before the pages, with all the quads first, then the rest.
namespace soupy
{
namespace
{
constexpr const char *Extension = "GSOUP_springl_atlas";

struct Array {
    uint64_t start = 0;
    Bytes bytes;
    size_t got = 0;
    bool whole() const { return got == bytes.size(); }
};
struct Buffer {
    uint64_t length = 0;
    std::vector<Array *> arrays;
    bool read = false;
};
struct Atlas {
    uint32_t cells = 0, tilesPerPage = 1, columns = 1;
    uint64_t tiles = 0;
    size_t first = 0, pages = 0;
    // For cells of a constant size, of tiles with as many rows (cells), on shelves; and where the next one goes.
    uint32_t width = 0, shelvesPerPage = 1, x = 0, shelf = 0;
    uint64_t shelves = 0;
    size_t page = 0;
};
// Some quads: each center, corners 0 and 1 from it (3 numbers each), its opacity, the cells along its opacities' grid, and its sides' cells,
// whether they have harmonics, and tiles.
struct Quads {
    size_t count = 0;
    std::vector<double> centers, offsets;
    const uint8_t *opacity = nullptr, *opacitySides = nullptr, *fades = nullptr;
    std::vector<uint8_t> sideSizes, sideHarmonics;
    std::vector<uint32_t> sideTiles;
    // For cells of a constant size: rows, and 2 each of the cells' sizes and where the quad's center is among them. Else as many rows as columns.
    std::vector<uint8_t> sideRows;
    std::vector<double> sideTexels, sideCenters;
};

// Unpacks `count` rows of `columns` values from planes: every row's lowest byte of the first column, then the next bytes, then the next column.
template <class T>
std::vector<T> planes(const uint8_t *from, size_t count, size_t columns)
{
    std::vector<T> out(count * columns);
    for (size_t c = 0; c < columns; c++)
        for (size_t b = 0; b < sizeof(T); b++)
            for (size_t i = c; i < out.size(); i += columns) out[i] = T(out[i] | T(*from++) << (8 * b));
    return out;
}

class Reader
{
  public:
    Reader(rapidjson::Document document, ByteSource &source, Sink &sink);
    void read(ZipReader &zip);
    void readEarly(const std::string &file, const Bytes &bytes);
    void finish();

  private:
    std::array<int32_t, 3> place(uint32_t n, uint32_t rows, uint64_t tile);
    std::runtime_error error(const std::string &what) const { return std::runtime_error(name + what); }
    Array &array(const char *key)
    {
        const auto found = arrays.find(key);
        if (found == arrays.end()) throw std::runtime_error(std::string("The soup has no ") + key);
        return found->second;
    }
    void expect(const char *key, uint64_t length)
    {
        if (array(key).bytes.size() != length) throw std::runtime_error(std::string("The soup's ") + key + " has the wrong size");
    }
    Quads version3();
    Quads version4(size_t count, const std::function<const uint8_t *(const char *)> &bytes);
    void addQuads(const Quads &q);
    void addHarmonics(size_t to);
    void addOpacities();
    void addOverflow();
    void addPages(bool wait);
    void advance();
    void readBuffer(const std::string &file, Buffer &buffer, const std::function<ByteSpan()> &next);
    void readPage(size_t layer, Bytes bytes);

    const rapidjson::Document doc;
    ByteSource &source;
    Sink &sink;
    const double t0 = nowMs();
    const std::string name = source.name;
    const Json *x = nullptr, *info = nullptr;
    uint64_t version = 0;
    size_t polygons = 0, sides = 1, allSides = 0, rest = 0, withHarmonics = 0, harmonicsBits = 8, quadBytes = 0;
    uint32_t border = 1;
    bool texelOpacity = false, lattice = false;
    double scale = 1, sigma = 1, exponent = 2;
    Vec3 shift{};
    std::vector<Layer> layers;
    std::map<uint32_t, Atlas> atlases;
    std::map<std::string, Array, std::less<>> arrays;
    std::map<std::string, Buffer, std::less<>> buffers;
    std::vector<std::pair<const char *, size_t>> perQuad; // bytes that a quad takes in each array, in the order a chunk has them
    std::shared_ptr<Scene> scene;

    size_t count = 0; // of the quads that are in: scene->count is the drawing's
    std::vector<uint8_t> sideSizes, sideRows, opacitySides;
    std::vector<std::array<int32_t, 3>> places; // of the sides' tiles, as place() has them
    size_t rows = 0, words = 0, opacityTexels = 0, harmonicsRow = 0;
    uint8_t narrowest = 0; // of the fades
    bool hasOpacities = false;
    // What the quads before a chunk came to.
    std::array<uint32_t, 3> lastSteps{};
    std::array<uint32_t, 256> tilesSoFar{};

    std::map<size_t, Task<Image>> pages; // on other threads, and gone before what they use
    std::set<size_t> pagesIn;
    Task<std::shared_ptr<Bvh>> tree;
};

Reader::Reader(rapidjson::Document document, ByteSource &from, Sink &to) : doc(std::move(document)), source(from), sink(to)
{
    if (const Json *extensions = member(doc, "extensions")) x = member(*extensions, Extension);
    if (!x) throw error(" has no compressed soup (it was written with no-extension): only its mesh, for other glTF viewers");
    const double v = number(*x, "version");
    if (v != 3 && v != 4 && v != 5 && v != 6 && v != 7 && v != 8 && v != 9) throw error(" is a compressed soup of version " + shortest(v) + "; this viewer reads versions 3, 4, 5, 6, 7, 8 and 9");
    version = uint64_t(v);
    info = &need(*x, "info");
    polygons = size_t(whole(*x, "polygons"));
    if (polygons > 0x7fffffff / 2) throw error(" has too many quads for this viewer");
    sides = truthy(*info, "twoSided") ? 2 : 1;
    allSides = polygons * sides;
    const uint64_t degree = whole(*info, "shDegree");
    if (degree > 3) throw error(format(" has harmonics of degree %d; this viewer draws them to 3", int(degree)));
    rest = size_t(((degree + 1) * (degree + 1) - 1) * 3);
    border = version == 3 ? 1 : uint32_t(std::min<uint64_t>(whole(*x, "border"), 64));
    texelOpacity = truthy(*info, "texelOpacity");
    lattice = truthy(*info, "latticeTexels");
    if (version >= 8) {
        const Json *says = member(*info, "centeredEdges");
        if (!says || !says->IsBool()) throw error(format(" doesn't say whether its edges are centered (centeredEdges in its info), which version %d has to", int(version)));
    } else if (lattice != (version == 7)) throw error(" has cells of a constant size or not, but its version says otherwise");

    // Atlas pages: one layer each of a texture array as large as the largest. Cells of a constant size have them by rows.
    const auto addLayer = [&](const Atlas &atlas, const Json &image, uint32_t page, uint64_t width, uint64_t height) {
        const Json &all = need(doc, "images");
        if (!image.IsUint() || image.GetUint() >= all.GetArray().Size()) throw error("'s atlases aren't laid out as expected");
        const Json &own = all[image.GetUint()];
        if (width > 16384 || height > 16384) throw error("'s atlas pages are too large for this viewer");
        layers.push_back({atlas.cells, page, text(own, "uri"), text(own, "mimeType"), uint32_t(width), uint32_t(height)});
    };
    for (const Json &a : need(*x, "atlases").GetArray()) {
        Atlas atlas;
        if (lattice) {
            const uint64_t tall = whole(a, "rows"), width = whole(a, "width"), perPage = whole(a, "shelvesPerPage");
            const Json &images = need(a, "images");
            atlas.first = layers.size();
            atlas.pages = images.GetArray().Size();
            atlas.shelves = whole(a, "shelves");
            if (tall < 1 || tall > 255 || width < 1 || width > 16384 || perPage < 1 || perPage > 16384 || !atlas.pages || atlas.shelves > atlas.pages * perPage || atlas.shelves <= (atlas.pages - 1) * perPage)
                throw error("'s atlases aren't laid out as expected");
            atlas.cells = uint32_t(tall), atlas.width = uint32_t(width), atlas.shelvesPerPage = uint32_t(perPage);
            for (uint32_t page = 0; page < atlas.pages; page++) addLayer(atlas, images[page], page, width, std::min(perPage, atlas.shelves - page * perPage) * (tall + 2 * border));
            atlases[atlas.cells] = atlas;
            continue;
        }
        atlas.cells = uint32_t(whole(a, "cells"));
        atlas.tilesPerPage = uint32_t(whole(a, "tilesPerPage"));
        atlas.columns = uint32_t(whole(a, "columns"));
        atlas.tiles = whole(a, "tiles");
        atlas.first = layers.size();
        const Json &images = need(a, "images");
        atlas.pages = images.GetArray().Size();
        if (atlas.cells < 1 || atlas.cells > 255 || !atlas.columns || !atlas.tilesPerPage || atlas.tiles <= (std::max<uint64_t>(1, atlas.pages) - 1) * atlas.tilesPerPage)
            throw error("'s atlases aren't laid out as expected");
        const uint64_t t = atlas.cells + 2 * border;
        for (uint32_t page = 0; page < atlas.pages; page++) {
            const uint64_t tiles = std::min<uint64_t>(atlas.tilesPerPage, atlas.tiles - uint64_t(page) * atlas.tilesPerPage);
            addLayer(atlas, images[page], page, atlas.columns * t, (tiles + atlas.columns - 1) / atlas.columns * t);
        }
        atlases[atlas.cells] = atlas;
    }

    // Each buffer's arrays, filled as it comes.
    const Json &files = need(doc, "buffers"), &views = need(doc, "bufferViews");
    for (const Json &b : files.GetArray()) buffers[text(b, "uri")].length = whole(b, "byteLength");
    for (const auto &[key, index] : need(*x, "bufferViews").GetObject()) {
        if (!index.IsUint() || index.GetUint() >= views.GetArray().Size()) throw error("'s bufferViews aren't laid out as expected");
        const Json &view = views[index.GetUint()];
        const uint64_t file = member(view, "buffer") ? whole(view, "buffer") : 0;
        if (file >= files.GetArray().Size()) throw error("'s bufferViews aren't laid out as expected");
        Buffer &buffer = buffers[text(files[rapidjson::SizeType(file)], "uri")];
        Array &a = arrays[key.GetString()];
        a.start = member(view, "byteOffset") ? whole(view, "byteOffset") : 0;
        const uint64_t length = whole(view, "byteLength");
        if (length > buffer.length || a.start > buffer.length - length) throw error("'s bufferViews go past their buffer");
        a.bytes.resize(size_t(length));
        buffer.arrays.push_back(&a);
    }
    withHarmonics = array("harmonicsScales").bytes.size();
    harmonicsBits = size_t(whole(*x, "harmonicsBits"));
    if (harmonicsBits < 2 || harmonicsBits > 9) throw error(format(" has harmonics of %zu bits, which this viewer doesn't read", harmonicsBits));
    if (version == 3) perQuad = {{"centers", 12}, {"offsets", number(*x, "offsetBits") <= 8 ? 6 : 12}, {"opacity", 1}, {"sideSizes", sides}, {"sideHarmonics", sides}, {"sideTiles", 4 * sides}};
    else {
        perQuad = {{"centers", 12}, {"rotations", 8}, {"sizes", 4}, {"opacity", 1}, {"sideSizes", sides}, {"sideHarmonics", sides}};
        if (truthy(*info, "ownGrids")) perQuad.emplace_back("gridSides", 1);
        if (texelOpacity) perQuad.emplace_back("opacitySides", 1);
        if (lattice) perQuad.insert(perQuad.end(), {{"sideRows", sides}, {"sideTexels", 2 * sides}, {"sideCenters", 4 * sides}});
        if (version >= 9) perQuad.emplace_back("fades", 1);
    }
    for (const auto &[key, n] : perQuad) quadBytes += n;
    if (version >= 5) expect("springls", uint64_t(polygons) * quadBytes);
    else for (const auto &[key, n] : perQuad) expect(key, uint64_t(polygons) * n);
    expect("harmonics", (uint64_t(withHarmonics) * rest * harmonicsBits + 7) / 8);
    if (version < 7 && texelOpacity != (version >= 6)) throw error(" has opacities for its texels or not, but its version says otherwise");
    if (texelOpacity) array("texelOpacities");

    // The scene, in the file's units: COLMAP's (world = scene / sceneScale + sceneTranslation) unless saved in scene units.
    if (number(*info, "sceneUnits", -1) == 0) {
        scale = 1 / number(*info, "sceneScale");
        const Json &t = need(*info, "sceneTranslation");
        if (!numbers(t, 3)) throw error("'s sceneTranslation isn't 3 numbers");
        shift = vec3(t);
    }
    sigma = std::exp(number(*x, version >= 9 ? "fadeTop" : "logSigma")) * scale;
    exponent = number(*info, "exponent");
    scene = std::make_shared<Scene>();
    Scene &s = *scene;
    s.name = name;
    s.sides = int(sides);
    s.withHarmonics = uint32_t(withHarmonics);
    s.sigma = sigma;
    s.beyond = number(*info, "gridReach", 0) * sigma;
    s.blend = truthy(*info, "blendCells");
    s.pictureBlur = pictureBlurOf(number(*info, "pictureBlur", 0));
    s.exponent = exponent;
    s.centered = truthy(*info, "centeredEdges");
    s.j = fogMoments(exponent);
    s.poly.assign(polygons * 24, 0);
    if (lattice) s.lattice.assign(polygons * 8, 0);
    s.centers.assign(polygons * 3, 0);
    s.layers = layers;
    for (const Layer &l : layers) s.atlasWidth = std::max(s.atlasWidth, l.width), s.atlasHeight = std::max(s.atlasHeight, l.height);
    s.capacity = uint32_t(polygons);
    s.partial = true;
    s.shDegree = int(degree);
    s.hasOpacities = texelOpacity;
    if (texelOpacity) s.opacityRoom = (array("texelOpacities").bytes.size() + 3) / 4 + polygons; // each quad's last word can be part empty
    std::set<uint32_t> sizes;
    std::string cells;
    for (const Layer &l : layers) if (sizes.insert(l.cells).second) cells += (cells.empty() ? "" : ", ") + std::to_string(l.cells);
    s.rows = {{"File", name}};
    if (source.total) s.rows.emplace_back("Size", megabytes(double(source.total)));
    s.rows.emplace_back("Format", format("version %d", int(version)));
    s.rows.emplace_back("Quads", grouped(polygons));
    s.rows.emplace_back("Atlas pages", format("%zu (", layers.size()) + cells + (lattice ? " rows)" : " cells)"));
    addPictureBlurRow(s.rows, s.pictureBlur);
    if (const Json *spread = member(*x, "centerSpread")) {
        if (!spread->IsArray() || spread->Size() != 3 || !numbers((*spread)[0], 3) || !numbers((*spread)[1], 3) || !numbers((*spread)[2], 3)) throw error("'s centerSpread isn't 3 points");
        const auto world = [&](const Json &p) { return vec3(p) * scale + shift; };
        Bounds b{world((*spread)[0]), world((*spread)[2]), world((*spread)[1]), 1};
        const double size = length(b.high - b.low);
        b.size = size > 0 ? size : 1;
        s.bounds = b;
    }
    sideSizes.resize(allSides);
    sideRows.resize(allSides);
    places.resize(allSides);
    if (texelOpacity) opacitySides.resize(polygons);
    hasOpacities = !texelOpacity;
}

// A tile's layer, and the texel up and left of its first cell: its border's, if it has one.
std::array<int32_t, 3> Reader::place(uint32_t n, uint32_t rows, uint64_t tile)
{
    if (lattice) {
        // Side by side, in the order they come. One that doesn't fit begins the next shelf, or page.
        const auto own = atlases.find(rows);
        const uint32_t wide = n + 2 * border;
        if (own == atlases.end() || wide > own->second.width) throw error(" has a side whose tile isn't in its atlas");
        Atlas &a = own->second;
        if (a.x + wide > a.width) {
            a.x = 0;
            if (++a.shelf == a.shelvesPerPage) a.shelf = 0, a.page++;
        }
        if (a.page * a.shelvesPerPage + a.shelf >= a.shelves) throw error(" has a side whose tile isn't in its atlas");
        a.x += wide;
        return {int32_t(a.first + a.page), int32_t(a.x - wide + border) - 1, int32_t(a.shelf * (rows + 2 * border) + border) - 1};
    }
    const auto found = atlases.find(n);
    if (found == atlases.end() || tile >= found->second.tiles || tile / found->second.tilesPerPage >= found->second.pages) throw error(" has a side whose tile isn't in its atlas");
    const Atlas &a = found->second;
    const uint32_t t = n + 2 * border, j = uint32_t(tile % a.tilesPerPage);
    return {int32_t(a.first + tile / a.tilesPerPage), int32_t(j % a.columns * t + border) - 1, int32_t(j / a.columns * t + border) - 1}; // the pixel before its first, -1 at the edge
}

// Version 3's, all together.
Quads Reader::version3()
{
    Quads q;
    q.count = polygons;
    q.centers.resize(polygons * 3);
    q.offsets.resize(polygons * 6);
    const uint8_t *centers = array("centers").bytes.data(), *offsets = array("offsets").bytes.data(), *tiles = array("sideTiles").bytes.data();
    const bool small = number(*x, "offsetBits") <= 8;
    const double step = number(*x, "offsetStep");
    for (size_t i = 0; i < q.centers.size(); i++) {
        float v;
        std::memcpy(&v, centers + i * 4, 4);
        q.centers[i] = v;
    }
    for (size_t i = 0; i < q.offsets.size(); i++) q.offsets[i] = step * (small ? int(int8_t(offsets[i])) : int(int16_t(offsets[i * 2] | offsets[i * 2 + 1] << 8)));
    q.opacity = array("opacity").bytes.data();
    q.sideSizes = q.sideRows = array("sideSizes").bytes;
    q.sideHarmonics = array("sideHarmonics").bytes;
    q.sideTiles.resize(allSides);
    if (allSides) std::memcpy(q.sideTiles.data(), tiles, allSides * 4);
    return q;
}

// Versions 4 to 9's: sorted by place, in arrays whose bytes are in planes. Centers are differences of whole steps from the one before; a
// rectangle is a rotation and half its two sides' lengths. bytes(key) is an array's.
Quads Reader::version4(size_t n, const std::function<const uint8_t *(const char *)> &bytes)
{
    Quads q;
    q.count = n;
    q.centers.resize(n * 3);
    q.offsets.resize(n * 6);
    const Json &origin = need(*x, "centerOrigin");
    if (!numbers(origin, 3)) throw error("'s centerOrigin isn't 3 numbers");
    const Vec3 from = vec3(origin);
    const double step = number(*x, "centerStep");
    std::vector<uint32_t> steps = planes<uint32_t>(bytes("centers"), n, 3);
    for (size_t i = 0; i < steps.size(); i++) {
        steps[i] = (steps[i] >> 1 ^ (0 - (steps[i] & 1))) + (i < 3 ? lastSteps[i] : steps[i - 3]);
        q.centers[i] = from[i % 3] + step * steps[i];
    }
    if (n) std::copy(steps.end() - 3, steps.end(), lastSteps.begin());
    const std::vector<uint16_t> rotations = planes<uint16_t>(bytes("rotations"), n, 4), sizes = planes<uint16_t>(bytes("sizes"), n, 2);
    const uint64_t cornerBits = whole(*x, "cornerBits");
    if (cornerBits < 2 || cornerBits > 16) throw error("'s cornerBits aren't 2 to 16");
    const double most = double((1 << (cornerBits - 1)) - 1), low = number(*x, "sizeLow"), sizeStep = number(*x, "sizeStep");
    parallelFor(n, [&](size_t first, size_t last) {
        for (size_t p = first; p < last; p++) {
            const size_t largest = rotations[p * 4 + 3] & 3; // of x, y, z, w: left out, and positive
            double r[4] = {}, left = 1;
            for (size_t k = 0; k < 3; k++) {
                const double v = (rotations[p * 4 + k] - most) / (std::sqrt(2.0) * most);
                r[(largest + k + 1) & 3] = v;
                left -= v * v;
            }
            r[largest] = std::sqrt(std::max(0.0, left));
            const auto [a, b, c, w] = r;
            const double u = std::exp2(low + sizeStep * sizes[p * 2]), v = std::exp2(low + sizeStep * sizes[p * 2 + 1]);
            const Vec3 across = {1 - 2 * (b * b + c * c), 2 * (a * b + c * w), 2 * (a * c - b * w)}, up = {2 * (a * b - c * w), 1 - 2 * (a * a + c * c), 2 * (b * c + a * w)};
            for (size_t i = 0; i < 3; i++) {
                q.offsets[p * 6 + i] = -u * across[i] - v * up[i];
                q.offsets[p * 6 + 3 + i] = u * across[i] - v * up[i];
            }
        }
    });
    q.opacity = bytes("opacity");
    q.opacitySides = texelOpacity ? bytes("opacitySides") : nullptr;
    q.fades = version >= 9 ? bytes("fades") : nullptr;
    // Tiles count up for each cell size. Those of a constant size have rows too, and the sizes of their cells, in quarters of an octave from texelUnit with 0 for
    // cells that divide the quad evenly, and where its center is among them, in 1024ths of a cell from -1.
    q.sideSizes = planes<uint8_t>(bytes("sideSizes"), n, sides);
    q.sideHarmonics = planes<uint8_t>(bytes("sideHarmonics"), n, sides);
    for (const uint8_t size : q.sideSizes) q.sideTiles.push_back(size > 0 ? tilesSoFar[size]++ : 0);
    q.sideRows = lattice ? planes<uint8_t>(bytes("sideRows"), n, sides) : q.sideSizes;
    if (lattice) {
        const double unit = number(*x, "texelUnit");
        for (const uint8_t code : planes<uint8_t>(bytes("sideTexels"), n, 2 * sides)) q.sideTexels.push_back(code ? unit * std::exp2((code - 128) / 4.0) : 0);
        for (const uint16_t code : planes<uint16_t>(bytes("sideCenters"), n, 2 * sides)) q.sideCenters.push_back(code / 1024.0 - 1);
    }
    return q;
}

// Quads after those there are. Harmonics' rows count up over the sides that have them.
void Reader::addQuads(const Quads &q)
{
    const size_t from = count;
    std::copy(q.sideSizes.begin(), q.sideSizes.end(), sideSizes.begin() + std::ptrdiff_t(from * sides));
    std::copy(q.sideRows.begin(), q.sideRows.end(), sideRows.begin() + std::ptrdiff_t(from * sides));
    for (size_t j = 0; j < q.sideSizes.size(); j++) if (q.sideSizes[j] > 0) places[from * sides + j] = place(q.sideSizes[j], q.sideRows[j], q.sideTiles[j]);
    if (texelOpacity) std::copy_n(q.opacitySides, q.count, opacitySides.begin() + std::ptrdiff_t(from));
    for (size_t i = 0; i < q.count; i++) {
        const size_t p = from + i;
        float *out = &scene->poly[p * 24];
        for (size_t a = 0; a < 3; a++) {
            scene->centers[p * 3 + a] = out[a] = float(q.centers[i * 3 + a] * scale + shift[a]);
            out[4 + a] = float(q.offsets[i * 6 + a] * scale);
            out[8 + a] = float(q.offsets[i * 6 + 3 + a] * scale);
        }
        out[3] = float(-std::log(1 - std::clamp(q.opacity[i] / 255.0, 0.5 / 255, 1 - 0.5 / 255)));
        if (texelOpacity && q.opacitySides[i] > 0) {
            const size_t n = q.opacitySides[i];
            out[22] = float(n);
            out[23] = float(words);
            words += opacityWords(n);
            opacityTexels += n * n;
        }
        double own[2] = {-1, -1};
        for (size_t s = 0; s < sides; s++) if (q.sideHarmonics[i * sides + s]) own[s] = double(rows++);
        for (size_t s = 0; s < 2; s++) {
            // A side with no cells of its own (packed soups) shows the other's, without its harmonics, which only fit the directions that side was seen from;
            // one-sided soups show theirs on both.
            size_t side = std::min(s, sides - 1);
            if (q.sideSizes[i * sides + side] == 0 && sides == 2) side = 1 - s;
            const size_t j = i * sides + side;
            const uint32_t n = q.sideSizes[j];
            if (n > 0) {
                const auto &at = places[p * sides + side];
                out[7 + s * 4] = float(q.sideRows[j]);
                for (size_t k = 0; k < 4; k++) out[12 + s * 4 + k] = k ? float(at[k - 1]) : float(n);
                if (lattice && q.sideTexels[j * 2] > 0) for (size_t a = 0; a < 2; a++) {
                    scene->lattice[p * 8 + s * 4 + a] = float(q.sideTexels[j * 2 + a] * scale);
                    scene->lattice[p * 8 + s * 4 + 2 + a] = float(q.sideCenters[j * 2 + a]);
                }
            }
            out[20 + s] = float(own[std::min(s, sides - 1)]);
        }
        // From version 9 on, each has its own, in 16ths of a halving from the widest.
        if (q.fades) out[7] += fadePart(q.fades[i] / 16.0), narrowest = std::max(narrowest, q.fades[i]);
    }
    count = from + q.count;
    if (texelOpacity && count == polygons && (opacityTexels + 3) / 4 != array("texelOpacities").bytes.size()) throw std::runtime_error("The soup's texelOpacities don't match its quads");
    if (rows > withHarmonics || (count == polygons && rows != withHarmonics)) throw std::runtime_error("The soup's harmonics don't match its sides");
    if (from == 0) {
        scene->count = uint32_t(count);
        sink.begin(scene);
    } else sink.quads(uint32_t(from), uint32_t(count));
    // While the pages come.
    if (count == polygons) tree = Task<std::shared_ptr<Bvh>>([this, n = uint32_t(count)] { return buildBvh(*scene, n, [this] { sink.check(); }); });
}

// Harmonics: each side's scale, then its coefficients, in one stream of bits.
void Reader::addHarmonics(size_t to)
{
    std::vector<float> data((to - harmonicsRow) * 60);
    const Bytes &bytes = array("harmonics").bytes, &scales = array("harmonicsScales").bytes;
    const uint32_t mask = (1u << harmonicsBits) - 1, most = (1u << (harmonicsBits - 1)) - 1;
    const double top = number(*x, "harmonicsTop");
    parallelFor(to - harmonicsRow, [&](size_t first, size_t last) {
        for (size_t i = first; i < last; i++) {
            const size_t own = harmonicsRow + i;
            const double s = top * std::exp2(-scales[own] / 16.0) / most;
            size_t bit = own * rest * harmonicsBits;
            // rest[(b - 1) * 3 + c], and the shader wants a basis function's channels together.
            for (size_t j = 0; j < rest; j++, bit += harmonicsBits) {
                const size_t at = bit >> 3;
                const uint32_t two = bytes[at] | (at + 1 < bytes.size() ? uint32_t(bytes[at + 1]) << 8 : 0);
                data[i * 60 + j / 3 * 4 + j % 3] = float((double(two >> (bit & 7) & mask) - most) * s);
            }
        }
    }, 1024);
    sink.harmonics(uint32_t(harmonicsRow), std::move(data));
    harmonicsRow = to;
}

// Texels' opacities: 2 bits each, quad after quad with nothing between them.
void Reader::addOpacities()
{
    hasOpacities = true;
    const Bytes &bytes = array("texelOpacities").bytes;
    std::vector<uint32_t> data(words);
    for (size_t p = 0, at = 0, first = 0; p < polygons; p++) {
        const size_t n = opacitySides[p];
        packOpacities(data.data() + first, n, [&](size_t cell) { return bytes[(at + cell) >> 2] >> ((at + cell) & 3) * 2 & 3; });
        at += n * n;
        first += opacityWords(n);
    }
    if (!data.empty()) sink.opacities(std::move(data));
}

// The pages that have been decoded, or once all of them have.
void Reader::addPages(bool wait)
{
    if (!count && !wait) return;
    for (auto p = pages.begin(); p != pages.end();) {
        if (!wait && !p->second.ready()) {
            ++p;
            continue;
        }
        Image image = p->second.get();
        sink.page(uint32_t(p->first), std::move(image.pixels));
        p = pages.erase(p);
    }
    if (tree.valid() && (wait || tree.ready())) sink.tree(tree.get());
}

// Everything that can be decoded from what's come.
void Reader::advance()
{
    sink.check();
    if (version >= 5) {
        const Array &all = array("springls");
        const size_t chunk = size_t(whole(*x, "chunkSpringls"));
        while (count < polygons) {
            const size_t n = std::min(chunk, polygons - count), start = count * quadBytes;
            if (!n) throw std::runtime_error("The soup has chunks of no quads");
            if (all.got < start + n * quadBytes) break;
            addQuads(version4(n, [&](const char *key) {
                const uint8_t *at = all.bytes.data() + start;
                for (const auto &[own, size] : perQuad) {
                    if (!std::strcmp(own, key)) break;
                    at += size * n;
                }
                return at;
            }));
        }
    } else if (count == 0 && polygons && std::all_of(perQuad.begin(), perQuad.end(), [&](const auto &k) { return array(k.first).whole(); }))
        addQuads(version == 3 ? version3() : version4(polygons, [&](const char *key) { return array(key).bytes.data(); }));
    if (!hasOpacities && count == polygons && array("texelOpacities").whole()) addOpacities();
    addPages(false);
    // As many sides at once as make the copies worth it, or the last ones.
    constexpr size_t RowsAtOnce = 8192;
    while (count && rest > 0 && harmonicsRow < withHarmonics && array("harmonicsScales").whole()) {
        const Array &h = array("harmonics");
        const size_t here = h.whole() ? withHarmonics : h.got * 8 / (rest * harmonicsBits), to = std::min(here, harmonicsRow + RowsAtOnce);
        if (to < harmonicsRow + RowsAtOnce && to < withHarmonics) break;
        addHarmonics(to);
        sink.check();
    }
}

void Reader::readBuffer(const std::string &file, Buffer &buffer, const std::function<ByteSpan()> &next)
{
    uint64_t at = 0;
    for (ByteSpan chunk = next(); !chunk.empty(); chunk = next()) {
        for (Array *a : buffer.arrays) {
            const uint64_t from = std::max(at, a->start), to = std::min<uint64_t>(at + chunk.size(), a->start + a->bytes.size());
            if (from >= to) continue;
            std::memcpy(&a->bytes[size_t(from - a->start)], &chunk[size_t(from - at)], size_t(to - from));
            a->got = size_t(to - a->start);
        }
        at += chunk.size();
        advance();
    }
    if (at != buffer.length) throw error("'s " + file + " isn't the size the glTF says");
    buffer.read = true;
}

// Pages decode on their own while the rest comes.
void Reader::readPage(size_t layer, Bytes bytes)
{
    pagesIn.insert(layer);
    pages[layer] = Task<Image>([this, layer, bytes = std::move(bytes)] {
        sink.check();
        const Layer &l = layers[layer];
        Image image;
        try {
            image = decodeImage(bytes, l.width, l.height);
        } catch (const std::exception &e) {
            throw error("'s " + l.uri + " can't be read as an image (" + e.what() + ")");
        }
        return image;
    });
}

void Reader::read(ZipReader &zip)
{
    const std::string file = zip.file;
    if (const auto buffer = buffers.find(file); buffer != buffers.end()) readBuffer(file, buffer->second, [&] { return zip.chunk(); });
    else if (std::any_of(layers.begin(), layers.end(), [&](const Layer &l) { return l.uri == file; })) readEarly(file, zip.gather());
    advance();
}
void Reader::readEarly(const std::string &file, const Bytes &bytes)
{
    if (const auto buffer = buffers.find(file); buffer != buffers.end()) {
        bool given = false;
        readBuffer(file, buffer->second, [&] { return std::exchange(given, true) ? ByteSpan{} : ByteSpan(bytes); });
        return;
    }
    for (size_t l = 0; l < layers.size(); l++) if (layers[l].uri == file) return readPage(l, bytes);
}

// The colors past 0 to 1, in the order the cells come: polygon, side, row, column, over sides with tiles.
void Reader::addOverflow()
{
    const Bytes &overflow = array("overflow").bytes;
    std::vector<std::vector<int16_t>> over(layers.size());
    size_t at = 0;
    const auto varint = [&] {
        uint64_t v = 0;
        for (int shift = 0;; shift += 7) {
            if (at >= overflow.size() || shift > 56) throw std::runtime_error("The soup's colors past 0 to 1 are cut short");
            const uint8_t b = overflow[at++];
            v |= uint64_t(b & 0x7f) << shift;
            if (!(b & 0x80)) return v;
        }
    };
    uint64_t left = whole(*x, "overflowCells"), cellIndex = 0, mask = 0, next = 0;
    const auto advanceTo = [&](uint64_t from) { // the next one, from `from` on
        if (left == 0) {
            next = UINT64_MAX;
            return;
        }
        const uint64_t v = varint();
        mask = v % 8;
        next = from + v / 8;
    };
    advanceTo(0);
    for (size_t k = 0; k < allSides && left > 0; k++) {
        const uint32_t n = sideSizes[k], cells = n * sideRows[k];
        if (next < cellIndex + cells) {
            const auto [page, tx, ty] = places[k];
            const size_t layer = size_t(page), width = layers[layer].width;
            std::vector<int16_t> &texels = over[layer];
            if (texels.empty()) texels.resize(width * layers[layer].height * 4);
            while (next < cellIndex + cells) {
                const size_t cell = size_t(next - cellIndex), texel = ((size_t(ty + 1) + cell / n) * width + size_t(tx + 1) + cell % n) * 4;
                for (size_t ch = 0; ch < 3; ch++) {
                    if (!(mask >> ch & 1)) continue;
                    const uint64_t v = varint();
                    const int64_t steps = int64_t(std::min<uint64_t>(v / 2 + 1, 32767));
                    texels[texel + ch] = int16_t(v & 1 ? -steps : steps);
                }
                left--;
                advanceTo(next + 1);
            }
        }
        cellIndex += cells;
    }
    if (left > 0) throw std::runtime_error("The soup's colors past 0 to 1 don't match its cells");
    for (size_t l = 0; l < over.size(); l++) if (!over[l].empty()) sink.over(uint32_t(l), std::move(over[l]));
}

void Reader::finish()
{
    for (const auto &[file, buffer] : buffers) if (!buffer.read) throw std::runtime_error("The .zsoup has no " + file);
    for (size_t l = 0; l < layers.size(); l++) if (!pagesIn.contains(l)) throw std::runtime_error("The .zsoup has no " + layers[l].uri);
    advance();
    if (!count) throw error(" has no quads");
    addPages(true);
    addOverflow();
    Rows rowsNow = {{"File", name}, {"Size", megabytes(double(source.got))}};
    for (const auto &r : scene->rows) if (r.first != "File" && r.first != "Size") rowsNow.push_back(r);
    rowsNow.emplace_back("Harmonics", format("degree %d", scene->shDegree));
    rowsNow.emplace_back("Colors past 0–1", grouped(whole(*x, "overflowCells")) + " cells");
    if (texelOpacity) rowsNow.push_back(opacityRow(opacitySides));
    rowsNow.emplace_back("Sigma", sigmaText(sigma * std::exp2(-narrowest / 16.0), sigma));
    rowsNow.emplace_back("Falloff", falloffOf(exponent, scene->centered));
    rowsNow.emplace_back("Training step", grouped(uint64_t(std::max(0.0, number(*info, "step", 0)))));
    sink.finished(std::move(rowsNow), -1, nowMs() - t0);
}
} // namespace

void loadZsoup(ByteSource &source, Sink &sink)
{
    std::unique_ptr<Reader> soup;
    std::vector<std::pair<std::string, Bytes>> early; // files before the glTF, which says what they are
    ZipReader zip(source);
    while (zip.next()) {
        if (soup) {
            soup->read(zip);
            continue;
        }
        Bytes bytes = zip.gather();
        if (!endsWith(zip.file, ".gltf")) {
            early.emplace_back(zip.file, std::move(bytes));
            continue;
        }
        soup = std::make_unique<Reader>(parseJson(bytes, source.name + "'s " + zip.file), source, sink);
        for (const auto &[file, whole] : early) soup->readEarly(file, whole);
        early.clear();
    }
    if (!soup) throw std::runtime_error("The .zsoup holds no glTF");
    soup->finish();
}
} // namespace soupy
