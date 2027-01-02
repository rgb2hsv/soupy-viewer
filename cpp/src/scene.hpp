#pragma once
// An open file: what the renderer draws, and what the panel says about it.
#include "util.hpp"

#include <atomic>
#include <bit>
#include <memory>
#include <optional>

namespace soupy
{
struct Bvh;
struct Metadata;
struct Model;
struct Volume;

enum class Kind { Soup, Splats, Mesh, Points, Meshlets, Model, Volume };

// Which of a hierarchy's meshlets are drawn (chooseMeshlets).
struct Cut {
    std::vector<uint32_t> indices; // their corners
    size_t corners = 0, meshlets = 0;
    uint32_t version = 0;          // changes when they do
};

struct Layer {
    uint32_t cells = 0, page = 0;
    std::string uri, type;
    uint32_t width = 0, height = 0;
};

// A mesh's picture.
struct Texture {
    std::string name, problem; // problem: why it isn't here, if it was found
    bool found = false;
    uint32_t width = 0, height = 0;
    std::vector<uint8_t> pixels; // RGBA, and after it each level that's half the size of the one before, down to a texel. Gone once it's uploaded
    uint32_t levels() const { return uint32_t(std::bit_width(std::max(width, height))); }
    size_t levelAt(uint32_t level) const // where one starts, in bytes
    {
        size_t at = 0;
        for (uint32_t k = 0; k < level; k++) at += size_t(std::max(1u, width >> k)) * std::max(1u, height >> k) * 4;
        return at;
    }
};
// Corners that have the same texture, or none: -1.
struct Part {
    int texture = -1;
    uint32_t first = 0, count = 0;
};

struct Scene {
    Kind kind = Kind::Soup;
    std::string name;
    Rows rows;
    double decodeMs = -1, loadMs = -1;
    uint32_t count = 0;    // quads, Gaussians, points or vertices, of those that are in
    uint32_t capacity = 0; // of all that will be
    std::vector<float> centers; // 3 each
    int shDegree = 0;
    bool hasColors = true;
    std::optional<Bounds> bounds;
    double feature = 1e-3; // a typical quad's side, Gaussian's size, edge or spacing

    // A soup's. poly is 6 texels of 4 floats a quad: center and optical depth, corners 0 and 1 from it and the rows of each side's cells, each side's
    // columns, layer and texel, and each side's row of harmonics, then its grid of opacities: the cells along it, 0 for none, and its first word.
    std::vector<float> poly, sh;
    std::vector<float> lattice; // if cells keep a size of their own, 4 a side: their width and height, or 0 if they divide it evenly, and where its center is among them
    int sides = 1;
    uint32_t withHarmonics = 0;
    bool partial = false, blend = false, hasOpacities = false;
    double sigma = 1, beyond = 0, exponent = 2, pictureBlur = 0, overStep = 1.0 / 255;
    bool centered = false; // its quads fade half on each side of their edges, not from there on
    std::array<double, 3> j{1, 1, 1};
    std::vector<Layer> layers;
    uint32_t atlasWidth = 1, atlasHeight = 1;
    size_t opacityRoom = 0;           // words
    std::vector<uint32_t> opacities;  // those of a soup PLY, as its atlas:
    std::vector<uint16_t> atlasHalf;  // half floats, in place of pages of bytes
    std::vector<int16_t> over;        // the parts past 0 to 1, in steps of overStep
    std::optional<std::pair<uint32_t, std::array<double, 2>>> areas; // areaRange's, for a number of quads

    // Gaussians': 4 texels each, center and opacity; covariance xx xy xz yy; yz zz and normal x y; base color and normal z. 2D Gaussian Splatting's
    // are flat: in place of the covariance, they have their two axes, each as long as its deviation.
    std::vector<float> splat;
    bool flat = false;
    bool billboards = false; // flat ones that are BBSplat's, whose textures have how see-through they are in place of a Gaussian
    uint32_t shTexels = 1;
    std::vector<uint32_t> shHalf; // 8 half floats a texel

    // A mesh's, meshlets' and points': three corners a triangle, each with its own position, color (and edges in alpha) and normal.
    std::vector<float> position, uv;
    std::vector<uint8_t> color;
    std::vector<int8_t> normal;
    size_t corners = 0;
    // Points' radii: a typical one, or 0 if the file has none, and each over that, or one 1 for all of them.
    double radius = 0;
    std::vector<float> radii;
    bool surfels = false; // they have normals too
    // A mesh's with texture coordinates: its corners are in the order of the parts.
    std::vector<Texture> textures;
    std::vector<Part> parts;
    bool textured = false; // it has at least one of its textures
    std::string warning;   // what's missing

    // Meshlets'.
    bool hasUvs = false;
    size_t meshlets = 0;
    uint32_t levels = 1;
    std::vector<uint32_t> first, levelOf;
    std::vector<float> lods; // 12 a meshlet
    std::vector<uint8_t> chosen;
    Cut cut;

    std::shared_ptr<Model> model; // a glTF's (model.hpp)
    std::shared_ptr<Volume> volume; // an OpenVDB file's (volume.hpp)

    std::shared_ptr<Bvh> bvh;
    std::string place;                        // its path or URL
    bool example = false;
    std::shared_ptr<const Metadata> metadata; // what named it
};

// Where a loader, on its own thread, puts what it has as it comes. What it's been given of a scene, it leaves alone.
class Sink
{
  public:
    virtual ~Sink() = default;
    // Throws if the file isn't wanted anymore. Any thread may ask.
    virtual void check() {}
    // What the graphics card takes: BC7's blocks, and textures how wide.
    struct Card {
        bool bc7 = true;
        uint32_t largest = 16384;
    };
    virtual Card card() const { return {}; }
    // A scene to draw: all of it, or a soup's or Gaussians' first part.
    virtual void begin(std::shared_ptr<Scene> scene) = 0;
    // How far it is: a fraction, or below 0 for a stage that can't say.
    virtual void stage(const std::string &text, double fraction) = 0;
    // More quads, in the scene's poly and centers: `to` of them now.
    virtual void quads(uint32_t from, uint32_t to) = 0;
    // An atlas page's pixels, RGBA.
    virtual void page(uint32_t layer, std::vector<uint8_t> pixels) = 0;
    // 15 texels of 4 floats a side, from a side's row on.
    virtual void harmonics(uint32_t row, std::vector<float> data) = 0;
    // Every quad's texels' opacities (formats/opacities.hpp).
    virtual void opacities(std::vector<uint32_t> words) = 0;
    // A page's colors past 0 to 1: 4 int16s a texel of the page.
    virtual void over(uint32_t layer, std::vector<int16_t> texels) = 0;
    // The Gaussians' harmonics.
    virtual void splatHarmonics(int degree, uint32_t shTexels, std::vector<uint32_t> halves) = 0;
    // Gaussians' textures, in place of their base colors: two words an entry. Flat ones', GStex's: each one's first texel and how many it has along its first axis, one
    // Gaussian more, and then the texels, in half floats: red and green, and blue. Others', Texture-GS's, which have one cube map around them all: where the texels begin and
    // how many the cube's sides have; 7 entries a Gaussian, all floats, which are where its center is on the sphere that the cube is around (x y z), how that changes with
    // the place in the world (3 x 3, by rows), how far from the center that's followed, and a 0; and then the texels, face by face (+x -x +y -y +z -z).
    // Billboards', BBSplat's: how many texels a texture's sides have, and a 0; and then the texels, two an entry, a byte each of red, green, blue and alpha from the lowest up.
    virtual void splatTextures(std::vector<uint32_t> texels) = 0;
    // The tree that what's in view is found by, once all of the quads or Gaussians are in.
    virtual void tree(std::shared_ptr<Bvh> bvh) = 0;
    // All of the file is here: what the panel says about it now, and how long it took, or below 0 for one of the times that isn't shown.
    virtual void finished(Rows rows, double decodeMs, double loadMs) = 0;
};

// A Gaussian's variance along x, y or z.
inline double varianceOf(const Scene &s, size_t i, size_t axis)
{
    static constexpr size_t Diagonal[] = {4, 7, 9};
    const float *p = &s.splat[i * 16];
    return s.flat ? double(p[4 + axis]) * p[4 + axis] + double(p[7 + axis]) * p[7 + axis] : std::max(0.0, double(p[Diagonal[axis]]));
}

Bounds boundsOf(const Scene &s);
double featureSize(const Scene &s);
// The near and far ends of what the depth shading colors.
std::array<double, 2> depthRange(const Scene &s, const Mat3 &R, const Vec3 &T);
} // namespace soupy
