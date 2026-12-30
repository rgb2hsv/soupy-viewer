#pragma once
// Models (glTF): what formats/gltf.cpp makes of one, their nodes' matrices at a time of a clip, and the order their parts are drawn in. The page's
// js/model.js does the same.
#include "bytes.hpp"

#include <map>
#include <optional>

namespace soupy
{
struct Scene;
struct View;

using Quat = std::array<double, 4>;  // x, y, z, w
using Mat4 = std::array<double, 16>; // by columns, as glTF has them

// A corner: position, 3 floats; normal and tangent, 4 snorm16s each; both sets of texture coordinates, 4 floats; color, 4 unorm16s.
constexpr size_t CornerBytes = 52;
// What more it has in a model with skins or morph targets: 4 joints, uint16s; their weights, unorm16s; which vertex it is.
constexpr size_t DeformBytes = 20;
constexpr size_t MaterialFloats = 60;
constexpr size_t EnvironmentTexels = 12;

// An image as the graphics card takes it: RGBA, or BC7's blocks, the largest level first.
struct TextureImage {
    uint32_t width = 0, height = 0;
    bool blocks = false;
    std::vector<Bytes> levels;
    std::string compressed; // what it was and became, or empty
};

struct Model {
    struct Node {
        std::optional<Mat4> matrix;
        Vec3 t{}, s{1, 1, 1};
        Quat r{0, 0, 0, 1};
        std::vector<float> weights; // its targets'
        uint32_t weightsAt = 0;
        int parent = -1;
    };
    struct Skin {
        std::vector<uint32_t> joints;
        std::vector<float> inverse; // 16 a joint, or none
        uint32_t matrixAt = 0;
    };
    struct Light {
        uint32_t node = 0;
        int type = 0; // directional, point or spot
        std::array<double, 3> color{};
        double range = 0;
        std::array<double, 2> cone{};
    };
    struct Draw {
        uint32_t node = 0, first = 0, count = 0;
        uint32_t topology = 0; // 0 triangles, 1 lines, 2 points
        uint32_t material = 0;
        uint32_t matrixAt = 0, morphAt = 0, vertices = 0, targets = 0, weightsAt = 0;
        bool skinned = false;
        Vec3 center{};
        // A skin moves its corners by its joints, and not by its node: for each joint, where its matrix is, and the means of the corners' places times
        // their weights for it, and of the weights. Added up, that's the mean of the corners.
        struct Pull {
            uint32_t matrixAt = 0;
            std::array<double, 4> sum{};
        };
        std::vector<Pull> pulls;
    };
    struct Material {
        std::array<float, MaterialFloats> data{}; // 15 texels, as shaders/model.frag has them
        int mode = 0;                             // opaque, mask or blend
        bool doubleSided = false;
        std::array<int, 5> textures{-1, -1, -1, -1, -1};
    };
    struct Texture {
        uint32_t source = 0;
        bool srgb = false;
        int wrapS = 10497, wrapT = 10497, magFilter = 9729, minFilter = 9987; // GL's numbers
        std::shared_ptr<const TextureImage> image; // null: missing
    };
    struct Channel {
        uint32_t node = 0;
        enum class Path { Translation, Rotation, Scale, Weights } path = Path::Translation;
        size_t size = 3;
        enum class Kind { Linear, Step, Cubic } kind = Kind::Linear;
        std::shared_ptr<const std::vector<float>> times, values;
    };
    struct Clip {
        std::string name;
        std::vector<Channel> channels;
        double duration = 0;
    };
    // Half floats, 6 faces a level, the rougher the smaller; and its texels of the pose.
    struct Environment {
        uint32_t size = 0;
        std::vector<std::vector<uint16_t>> levels;
        std::array<float, EnvironmentTexels * 4> texels{};
    };

    std::vector<Node> nodes;
    std::vector<uint32_t> order; // those in the scene, parents before children
    std::vector<Skin> skins;
    std::vector<Light> lights;
    std::vector<Draw> draws;
    std::vector<Material> materials;
    std::vector<Texture> textures;
    std::vector<Clip> clips;
    std::optional<Environment> environment;
    size_t cornerCount = 0;
    Bytes corners, deform;     // deform is empty in one that nothing deforms
    std::vector<float> morphs; // 4 a texel: what each target adds to each vertex's position, normal and tangent
    // 4 a texel: 3 rows of a matrix for each node, then for each joint of each skin; the weights of the nodes' targets; 4 texels a light; the environment's.
    std::vector<float> pose;
    uint32_t weightTexels = 0, lightsAt = 0, environmentAt = 0;
    uint32_t version = 0; // changes with the pose

    std::vector<Mat4> world;
    const Clip *posedClip = nullptr;
    double posedTime = 0;
};

Mat4 operator*(const Mat4 &a, const Mat4 &b);
Mat4 matrixOf(const Vec3 &t, const Quat &r, const Vec3 &s);
// Writes the pose for a time of a clip, or as the model stands without one.
void poseModel(Model &m, const Model::Clip *clip, double time);
// The same for drawing, only if anything has moved since.
void poseIfMoved(Model &m, const Model::Clip *clip, double time);
// What framing it, its lines' width and the depth shading go by, as it is when its first clip starts: its box, a typical edge, and some of its corners.
void measureModel(Scene &s);
// The draws of a view: those that are opaque or cut out, by material, then the see-through ones, far to near. Shadings but Color are opaque, and
// so is all that's dithered.
struct DrawOrder {
    std::vector<const Model::Draw *> solid, through;
};
DrawOrder orderDraws(const Model &m, const View &v);
// Whether a draw's matrix turns it inside out, which turns its triangles around. A skin's joints say it for all of it.
// Whether there's any it can be seen through.
bool seesThrough(const Scene &s);
bool mirrored(const Model &m, const Model::Draw &d);
} // namespace soupy
