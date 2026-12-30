// glTF 2.0 (.gltf and .glb): a scene of kind Model. The page's js/formats/gltf.js makes the same arrays.
#include "../json.hpp"
#include "../model.hpp"
#include "../image.hpp"
#include "formats.hpp"
#include "half.hpp"
#include "ktx2.hpp"

#include <meshoptimizer.h>

#include <cstring>
#include <limits>
#include <mutex>
#include <set>
#include <unordered_map>

namespace soupy
{
namespace
{
// What a file may require. Others that it only uses are left out, as glTF means them to be.
constexpr const char *Extensions[] = {"KHR_lights_punctual", "KHR_materials_emissive_strength", "KHR_materials_pbrSpecularGlossiness", "KHR_materials_unlit", "KHR_mesh_quantization",
    "KHR_texture_basisu", "KHR_texture_transform", "EXT_lights_image_based", "EXT_meshopt_compression", "KHR_meshopt_compression", "EXT_texture_webp"};
constexpr uint32_t Magic = 0x46546c67, JsonPart = 0x4e4f534a, BinPart = 0x004e4942;
constexpr size_t MostNumbers = size_t(1) << 28; // in one array, however few bytes of the file ask for them

uint32_t word(ByteSpan b, size_t at)
{
    uint32_t v;
    std::memcpy(&v, b.data() + at, 4);
    return v;
}
bool isBinary(ByteSpan b) { return b.size() >= 12 && word(b, 0) == Magic; }

struct Type {
    size_t bytes = 0;
    double most = 0; // what stands for 1 in one that's normalized
};
Type typeOf(uint64_t component)
{
    switch (component) {
    case 5120: return {1, 127};
    case 5121: return {1, 255};
    case 5122: return {2, 32767};
    case 5123: return {2, 65535};
    case 5125: return {4, 0};
    case 5126: return {4, 0};
    default: return {};
    }
}
template <class T>
double valueAs(const uint8_t *p)
{
    T v;
    std::memcpy(&v, p, sizeof v);
    return double(v);
}
double valueAt(const uint8_t *p, uint64_t component)
{
    switch (component) {
    case 5120: return valueAs<int8_t>(p);
    case 5121: return valueAs<uint8_t>(p);
    case 5122: return valueAs<int16_t>(p);
    case 5123: return valueAs<uint16_t>(p);
    case 5125: return valueAs<uint32_t>(p);
    default: return valueAs<float>(p);
    }
}
int16_t snorm(double v) { return v == v ? int16_t(std::floor(std::clamp(v, -1.0, 1.0) * 32767 + 0.5)) : int16_t(0); }
uint16_t unorm(double v) { return v == v ? uint16_t(std::clamp(v, 0.0, 1.0) * 65535 + 0.5) : uint16_t(0); }

// So many numbers of a member, or what they are without it.
template <size_t N>
std::array<double, N> some(const Json *o, const char *key, std::array<double, N> other)
{
    const Json *v = o ? member(*o, key) : nullptr;
    if (!v) return other;
    if (!numbers(*v, N)) throw std::runtime_error(std::string("The JSON's ") + key + format(" isn't %zu numbers", N));
    for (size_t k = 0; k < N; k++) other[k] = (*v)[rapidjson::SizeType(k)].GetDouble();
    return other;
}
double some(const Json *o, const char *key, double other) { return o ? number(*o, key, other) : other; }
const Json *extension(const Json *o, const char *key)
{
    const Json *all = o ? member(*o, "extensions") : nullptr;
    return all ? member(*all, key) : nullptr;
}
std::string textOr(const Json &o, const char *key, const char *other)
{
    const Json *v = member(o, key);
    return v && v->IsString() ? std::string(v->GetString(), v->GetStringLength()) : other;
}

Bytes fromBase64(std::string_view s)
{
    Bytes out;
    out.reserve(s.size() / 4 * 3);
    uint32_t bits = 0;
    int held = 0;
    for (const char c : s) {
        const int v = c >= 'A' && c <= 'Z' ? c - 'A' : c >= 'a' && c <= 'z' ? c - 'a' + 26 : c >= '0' && c <= '9' ? c - '0' + 52 : c == '+' ? 62 : c == '/' ? 63 : -1;
        if (v < 0) {
            if (c == '=' || c == '\r' || c == '\n' || c == ' ') continue;
            throw std::runtime_error("damaged base64");
        }
        bits = bits << 6 | uint32_t(v);
        if ((held += 6) >= 8) out.push_back(uint8_t(bits >> (held -= 8)));
    }
    return out;
}

// A mesh's primitive, as corners: triangles, lines or points.
struct Primitive {
    std::vector<uint32_t> corners;
    uint32_t topology = 0, first = 0, count = 0, morphAt = 0;
    std::shared_ptr<const std::vector<float>> position, normal, tangent, uvs[2], color;
    size_t channels = 4; // of color
    std::vector<std::shared_ptr<const std::vector<uint32_t>>> joints;
    std::vector<std::shared_ptr<const std::vector<float>>> weights;
    std::vector<std::array<std::shared_ptr<const std::vector<float>>, 3>> targets;
    int material = -1;
    Vec3 center{};
    uint32_t most = 0; // its last joint
};

class Loader
{
  public:
    Loader(const Json &j, ByteSpan b, bool binary, ByteSource &s, Sink &t) : json(j), bin(b), hasBin(binary), source(s), sink(t), name(s.name) {}
    std::shared_ptr<Scene> load(size_t bytes);

  private:
    struct View {
        ByteSpan bytes;
        size_t stride = 0;
    };
    template <class T>
    struct Numbers {
        std::shared_ptr<const std::vector<T>> data;
        size_t size = 0, count = 0;
    };
    using Floats = Numbers<float>;
    using Wholes = Numbers<uint32_t>;

    [[noreturn]] void fail(const std::string &text) const { throw std::runtime_error(name + " " + text); }
    size_t sizeOf(const char *key) const
    {
        const Json *l = member(json, key);
        return l && l->IsArray() ? l->Size() : 0;
    }
    const Json &item(const char *key, uint64_t i) const
    {
        if (i >= sizeOf(key)) fail(std::string("has no ") + key + "[" + std::to_string(i) + "], which it uses");
        return (*member(json, key))[rapidjson::SizeType(i)];
    }
    static std::vector<uint32_t> listOf(const Json *o, const char *key)
    {
        std::vector<uint32_t> out;
        const Json *l = o ? member(*o, key) : nullptr;
        if (l) for (const Json &v : l->GetArray()) out.push_back(v.GetUint());
        return out;
    }

    void checkVersion() const;
    Bytes resolve(const std::string &uri) const;
    void readBuffers();
    ByteSpan partOf(uint64_t i, uint64_t offset, uint64_t length) const;
    const View &viewOf(uint64_t i);
    Bytes unpack(const Json &packed, uint64_t i) const;
    template <class T>
    Numbers<T> accessor(uint64_t i, std::unordered_map<uint64_t, Numbers<T>> &read);
    Floats floats(uint64_t i) { return accessor(i, readFloats); }
    Wholes wholes(uint64_t i) { return accessor(i, readWholes); }
    template <class T>
    Numbers<T> expect(Numbers<T> a, size_t size, size_t count, const std::string &what) const
    {
        if ((a.size != size && !(what == "COLOR_0" && a.size == 3)) || a.count != count) fail("has " + what + " that don't go with the positions");
        return a;
    }
    int useTexture(const Json *info, bool srgb);
    Model::Material materialOf(const Json &m);
    void readNodes();
    std::vector<Primitive> &primitivesOf(uint32_t mesh);
    Primitive primitiveOf(const Json &p);
    void readDraws();
    void readSkins();
    void fillCorners();
    void readClips();
    std::vector<std::shared_ptr<const TextureImage>> decodeImages(const std::vector<uint32_t> &which);
    void readEnvironment(const Json &light, const std::vector<std::array<uint32_t, 6>> &faces);

    const Json &json;
    ByteSpan bin;
    bool hasBin;
    ByteSource &source;
    Sink &sink;
    const std::string &name;
    Model model;
    std::vector<Bytes> loaded;    // the buffers' that aren't in the file
    std::vector<ByteSpan> buffers; // without data: one that there's only for viewers without meshopt's decoder
    std::vector<bool> given;
    std::map<uint64_t, Bytes> unpacked;
    std::map<uint64_t, View> views;
    std::unordered_map<uint64_t, Floats> readFloats;
    std::unordered_map<uint64_t, Wholes> readWholes;
    std::map<std::tuple<uint32_t, bool, int, int, int, int>, int> textureOf;
    std::map<uint32_t, std::vector<Primitive>> primitives;
    std::vector<std::pair<uint32_t, Primitive *>> drawn; // by draw: its skin, or UINT32_MAX, and what it draws
    std::map<uint32_t, std::shared_ptr<const TextureImage>> images;
    std::vector<std::string> missing;
    size_t vertices = 0, morphTexels = 0;
};

void Loader::checkVersion() const
{
    const Json *asset = member(json, "asset");
    const std::string least = asset ? textOr(*asset, "minVersion", "") : "", version = !least.empty() ? least : asset ? textOr(*asset, "version", "") : "";
    if (version.substr(0, version.find('.')) != "2" || (!least.empty() && least != "2.0" && least != "2")) fail("is glTF " + (version.empty() ? "without a version" : version) + ": this viewer opens 2.0");
    std::string unknown;
    if (const Json *required = member(json, "extensionsRequired"))
        for (const Json &e : required->GetArray())
            if (std::none_of(std::begin(Extensions), std::end(Extensions), [&](const char *k) { return !std::strcmp(k, e.GetString()); })) unknown += (unknown.empty() ? "" : " and ") + std::string(e.GetString());
    if (!unknown.empty()) fail("needs " + unknown + ", which this viewer doesn't have");
}

// The bytes that a URI stands for: those in it, or a file's beside this one.
Bytes Loader::resolve(const std::string &uri) const
{
    const size_t comma = uri.find(',');
    if (lower(uri.substr(0, 5)) == "data:" && comma != std::string::npos) {
        const std::string payload = unescaped(uri.substr(comma + 1));
        if (endsWith(lower(uri.substr(0, comma)), ";base64")) return fromBase64(payload);
        return {payload.begin(), payload.end()};
    }
    if (!source.other) fail("needs " + unescaped(uri) + ", which isn't in it");
    try {
        return source.other(uri);
    } catch (const std::runtime_error &e) { // not what stops it on purpose
        fail("needs " + unescaped(uri) + " (" + e.what() + ")");
    }
}

void Loader::readBuffers()
{
    const size_t n = sizeOf("buffers");
    loaded.resize(n);
    buffers.resize(n);
    given.assign(n, true);
    for (size_t i = 0; i < n; i++) {
        const Json &b = item("buffers", i);
        if (member(b, "uri")) buffers[i] = loaded[i] = resolve(text(b, "uri"));
        else if (i == 0 && hasBin) buffers[i] = bin;
        else given[i] = false;
    }
}

ByteSpan Loader::partOf(uint64_t i, uint64_t offset, uint64_t length) const
{
    if (i >= buffers.size() || !given[size_t(i)]) fail(format("has no bytes for buffers[%llu]", static_cast<unsigned long long>(i)));
    const ByteSpan b = buffers[size_t(i)];
    if (offset > b.size() || length > b.size() - offset) fail(format("has a part that reaches past the end of buffers[%llu]", static_cast<unsigned long long>(i)));
    return b.subspan(size_t(offset), size_t(length));
}

// What meshopt compressed. Its decoders take what they're asked for to be possible.
Bytes Loader::unpack(const Json &packed, uint64_t i) const
{
    const auto damaged = [&](const char *why) { fail(format("has compressed data that can't be read (bufferViews[%llu]: %s)", static_cast<unsigned long long>(i), why)); };
    const ByteSpan from = partOf(whole(packed, "buffer"), member(packed, "byteOffset") ? whole(packed, "byteOffset") : 0, whole(packed, "byteLength"));
    const uint64_t count = whole(packed, "count"), stride = whole(packed, "byteStride");
    const std::string mode = text(packed, "mode"), filter = textOr(packed, "filter", "NONE");
    const bool attributes = mode == "ATTRIBUTES", triangles = mode == "TRIANGLES";
    if (!attributes && !triangles && mode != "INDICES") damaged("an unknown mode");
    if (attributes ? stride < 4 || stride > 256 || stride % 4 : stride != 2 && stride != 4) damaged("a stride it can't have");
    if ((triangles && count % 3) || count > (uint64_t(from.size()) * 1100 + 4096) / stride) damaged("a count it can't have");
    Bytes out(size_t(count * stride));
    if (count) {
        using Decode = int (*)(void *, size_t, size_t, const unsigned char *, size_t);
        const Decode corners = meshopt_decodeVertexBuffer, indices = triangles ? Decode(meshopt_decodeIndexBuffer) : Decode(meshopt_decodeIndexSequence);
        if ((attributes ? corners : indices)(out.data(), size_t(count), size_t(stride), from.data(), from.size())) damaged("malformed");
    }
    if (filter == "NONE") return out;
    const bool narrow = stride == 4 || stride == 8;
    if (attributes && filter == "OCTAHEDRAL" && narrow) meshopt_decodeFilterOct(out.data(), size_t(count), size_t(stride));
    else if (attributes && filter == "QUATERNION" && stride == 8) meshopt_decodeFilterQuat(out.data(), size_t(count), size_t(stride));
    else if (attributes && filter == "EXPONENTIAL") meshopt_decodeFilterExp(out.data(), size_t(count), size_t(stride));
    else if (attributes && filter == "COLOR" && narrow) meshopt_decodeFilterColor(out.data(), size_t(count), size_t(stride));
    else damaged("a filter it can't have");
    return out;
}

const Loader::View &Loader::viewOf(uint64_t i)
{
    const auto found = views.find(i);
    if (found != views.end()) return found->second;
    const Json &v = item("bufferViews", i);
    View out;
    if (member(v, "byteStride")) out.stride = size_t(whole(v, "byteStride"));
    const Json *packed = extension(&v, "EXT_meshopt_compression");
    if (!packed) packed = extension(&v, "KHR_meshopt_compression");
    if (packed) out.bytes = unpacked[i] = unpack(*packed, i);
    else out.bytes = partOf(whole(v, "buffer"), member(v, "byteOffset") ? whole(v, "byteOffset") : 0, whole(v, "byteLength"));
    return views[i] = out;
}

// An accessor's numbers, close together: whole, or as floats, with integers that stand for -1 to 1 or 0 to 1 turned into those.
template <class T>
Loader::Numbers<T> Loader::accessor(uint64_t i, std::unordered_map<uint64_t, Numbers<T>> &read)
{
    constexpr bool Whole = std::is_same_v<T, uint32_t>;
    const auto found = read.find(i);
    if (found != read.end()) return found->second;
    const Json &a = item("accessors", i);
    const uint64_t component = whole(a, "componentType"), count = whole(a, "count");
    const std::string kind = text(a, "type");
    const size_t size = kind == "SCALAR" ? 1 : kind == "VEC2" ? 2 : kind == "VEC3" ? 3 : kind == "VEC4" || kind == "MAT2" ? 4 : kind == "MAT3" ? 9 : kind == "MAT4" ? 16 : 0;
    const Type type = typeOf(component);
    if (!type.bytes || !size || (Whole && component == 5126) || count > MostNumbers / size) fail(format("has an accessor of a kind it can't have (accessors[%llu])", static_cast<unsigned long long>(i)));
    const double most = !Whole && truthy(a, "normalized") ? type.most : 0;
    auto data = std::make_shared<std::vector<T>>();
    // n elements of a view, from `offset` on, to where `to` says.
    const auto elements = [&](const View &v, uint64_t offset, size_t stride, uint64_t n, auto to) {
        const size_t each = type.bytes * size, step = stride ? stride : each;
        if (n && (offset > v.bytes.size() || v.bytes.size() - offset < each || (v.bytes.size() - offset - each) / step < n - 1)) fail("has an accessor that reaches past its data");
        for (size_t k = 0; k < n; k++) {
            const uint8_t *const p = v.bytes.data() + offset + k * step;
            T *const out = to(k);
            for (size_t c = 0; c < size; c++) {
                const double x = valueAt(p + c * type.bytes, component);
                if constexpr (Whole) out[c] = x < 0 ? UINT32_MAX : uint32_t(x);
                else out[c] = float(most ? std::max(-1.0, x / most) : x);
            }
        }
    };
    const auto offsetOf = [](const Json &o) { return member(o, "byteOffset") ? whole(o, "byteOffset") : 0; };
    if (member(a, "bufferView")) {
        const View &v = viewOf(whole(a, "bufferView"));
        if (count > v.bytes.size()) fail("has an accessor that reaches past its data"); // before there's room for it
        data->resize(size_t(count) * size);
        elements(v, offsetOf(a), v.stride, count, [&](size_t k) { return data->data() + k * size; });
    } else data->resize(size_t(count) * size);
    if (const Json *sparse = member(a, "sparse")) {
        const Json &indices = need(*sparse, "indices"), &values = need(*sparse, "values");
        const uint64_t n = whole(*sparse, "count"), narrow = whole(indices, "componentType"), offset = offsetOf(indices);
        const Type index = typeOf(narrow);
        if (!index.bytes || narrow == 5126) fail("has sparse indices of a kind they can't be");
        const ByteSpan at = viewOf(whole(indices, "bufferView")).bytes;
        if (offset > at.size() || n > (at.size() - offset) / index.bytes) fail("has an accessor that reaches past its data");
        elements(viewOf(whole(values, "bufferView")), offsetOf(values), 0, n, [&](size_t k) {
            const double to = valueAt(at.data() + offset + k * index.bytes, narrow);
            if (!(to >= 0 && to < double(count))) fail(format("has a sparse index past its accessor (accessors[%llu])", static_cast<unsigned long long>(i)));
            return data->data() + size_t(to) * size;
        });
    }
    return read[i] = Numbers<T>{data, size, size_t(count)};
}

// A texture's place in the model's list, or -1 for none.
int Loader::useTexture(const Json *info, bool srgb)
{
    if (!info) return -1;
    const Json &t = item("textures", whole(*info, "index"));
    const Json *basis = extension(&t, "KHR_texture_basisu"), *webp = extension(&t, "EXT_texture_webp"), *from = basis ? basis : webp ? webp : &t;
    if (!member(*from, "source")) return -1;
    Model::Texture out;
    out.source = uint32_t(whole(*from, "source"));
    item("images", out.source);
    out.srgb = srgb;
    if (member(t, "sampler")) {
        const Json &s = item("samplers", whole(t, "sampler"));
        out.wrapS = int(number(s, "wrapS", out.wrapS));
        out.wrapT = int(number(s, "wrapT", out.wrapT));
        out.magFilter = int(number(s, "magFilter", out.magFilter));
        out.minFilter = int(number(s, "minFilter", out.minFilter));
    }
    const auto [place, made] = textureOf.try_emplace({out.source, srgb, out.wrapS, out.wrapT, out.magFilter, out.minFilter}, int(model.textures.size()));
    if (made) model.textures.push_back(out);
    return place->second;
}

Model::Material Loader::materialOf(const Json &m)
{
    const Json *pbr = member(m, "pbrMetallicRoughness"), *sg = extension(&m, "KHR_materials_pbrSpecularGlossiness"), *strength = extension(&m, "KHR_materials_emissive_strength");
    const Json *normal = member(m, "normalTexture"), *occlusion = member(m, "occlusionTexture");
    Model::Material out;
    const auto put = [&](size_t at, std::initializer_list<double> values) {
        for (const double v : values) out.data[at++] = float(v);
    };
    const std::string mode = textOr(m, "alphaMode", "OPAQUE");
    out.mode = mode == "MASK" ? 1 : mode == "BLEND" ? 2 : 0;
    out.doubleSided = truthy(m, "doubleSided");
    const auto base = some<4>(sg ? sg : pbr, sg ? "diffuseFactor" : "baseColorFactor", {1, 1, 1, 1});
    const auto light = some<3>(&m, "emissiveFactor", {0, 0, 0}), specular = some<3>(sg, "specularFactor", {1, 1, 1});
    const double times = some(strength, "emissiveStrength", 1);
    put(0, {base[0], base[1], base[2], base[3], light[0] * times, light[1] * times, light[2] * times, some(&m, "alphaCutoff", 0.5)});
    put(8, {some(pbr, "metallicFactor", 1), sg ? some(sg, "glossinessFactor", 1) : some(pbr, "roughnessFactor", 1), some(normal, "scale", 1), some(occlusion, "strength", 1)});
    put(12, {extension(&m, "KHR_materials_unlit") ? 1.0 : 0.0, sg ? 1.0 : 0.0, double(out.mode), 0, specular[0], specular[1], specular[2], 0});
    const Json *const infos[5] = {sg ? member(*sg, "diffuseTexture") : pbr ? member(*pbr, "baseColorTexture") : nullptr,
        sg ? member(*sg, "specularGlossinessTexture") : pbr ? member(*pbr, "metallicRoughnessTexture") : nullptr, normal, occlusion, member(m, "emissiveTexture")};
    for (size_t k = 0; k < 5; k++) {
        const int own = out.textures[k] = useTexture(infos[k], k == 0 || k == 4 || (k == 1 && sg));
        const Json *moved = extension(infos[k], "KHR_texture_transform");
        const auto offset = some<2>(moved, "offset", {0, 0}), scale = some<2>(moved, "scale", {1, 1});
        const double turn = some(moved, "rotation", 0), c = std::cos(turn), s = std::sin(turn), set = some(moved, "texCoord", some(infos[k], "texCoord", 0));
        if (own >= 0 && set > 1) fail(format("has a texture with TEXCOORD_%.0f: this viewer has 0 and 1", set));
        put(20 + 8 * k, {c * scale[0], s * scale[1], offset[0], set, -s * scale[0], c * scale[1], offset[1], own >= 0 ? 1.0 : 0.0});
    }
    return out;
}

// Nodes, parents before children, from the scene's roots.
void Loader::readNodes()
{
    const size_t n = sizeOf("nodes");
    model.nodes.resize(n);
    std::vector<bool> below(n), seen(n);
    for (size_t i = 0; i < n; i++) {
        const Json &from = item("nodes", i);
        Model::Node &to = model.nodes[i];
        if (member(from, "matrix")) to.matrix = some<16>(&from, "matrix", {});
        to.t = some<3>(&from, "translation", to.t);
        to.r = some<4>(&from, "rotation", to.r);
        to.s = some<3>(&from, "scale", to.s);
        for (const uint32_t c : listOf(&from, "children")) if (c < n) below[c] = true;
    }
    std::vector<uint32_t> stack;
    if (sizeOf("scenes")) stack = listOf(&item("scenes", member(json, "scene") ? whole(json, "scene") : 0), "nodes");
    else for (uint32_t i = 0; i < n; i++) if (!below[i]) stack.push_back(i);
    std::reverse(stack.begin(), stack.end());
    while (!stack.empty()) {
        const uint32_t i = stack.back();
        stack.pop_back();
        const Json &from = item("nodes", i);
        if (seen[i]) fail(format("has nodes[%u] in more than one place", i));
        seen[i] = true;
        model.order.push_back(i);
        const std::vector<uint32_t> children = listOf(&from, "children");
        for (auto c = children.rbegin(); c != children.rend(); ++c) {
            item("nodes", *c);
            if (seen[*c]) fail(format("has nodes[%u] in more than one place", *c));
            model.nodes[*c].parent = int(i);
            stack.push_back(*c);
        }
    }
}

Primitive Loader::primitiveOf(const Json &p)
{
    Primitive out;
    const Json *has = member(p, "attributes");
    if (!has || !member(*has, "POSITION")) return out;
    const Floats position = floats(whole(*has, "POSITION"));
    const size_t count = position.count;
    const auto part = [&](const std::string &key, size_t size) { return member(*has, key.c_str()) ? expect(floats(whole(*has, key.c_str())), size, count, key) : Floats(); };
    if (position.size != 3) fail("has POSITION that isn't in 3 dimensions");
    const uint64_t mode = member(p, "mode") ? whole(p, "mode") : 4;
    if (mode > 6) fail(format("has a primitive of mode %llu", static_cast<unsigned long long>(mode)));
    std::vector<uint32_t> at;
    if (member(p, "indices")) {
        at = *wholes(whole(p, "indices")).data;
        for (const uint32_t v : at) if (v >= count) fail("has indices past its vertices");
    } else {
        at.resize(count);
        for (size_t k = 0; k < count; k++) at[k] = uint32_t(k);
    }
    const size_t n = at.size();
    std::vector<uint32_t> &c = out.corners;
    if (mode == 0) c = std::move(at);
    else if (mode == 1) at.resize(n / 2 * 2), c = std::move(at);
    else if (mode == 4) at.resize(n / 3 * 3), c = std::move(at);
    else if (mode < 4) {
        for (size_t k = 0; k + 1 < n; k++) c.insert(c.end(), {at[k], at[k + 1]});
        if (mode == 2 && n > 1) c.insert(c.end(), {at[n - 1], at[0]});
    } else if (mode == 5) for (size_t k = 0; k + 2 < n; k++) c.insert(c.end(), {at[k], at[k + 1 + k % 2], at[k + 2 - k % 2]});
    else for (size_t k = 1; k + 1 < n; k++) c.insert(c.end(), {at[k], at[k + 1], at[0]});
    if (c.empty()) return out;
    out.topology = mode == 0 ? 2 : mode < 4 ? 1 : 0;
    out.count = uint32_t(count);
    out.position = position.data;
    out.normal = part("NORMAL", 3).data;
    if (out.normal) out.tangent = part("TANGENT", 4).data; // without normals, faces are flat, and tangents don't count
    out.uvs[0] = part("TEXCOORD_0", 2).data;
    out.uvs[1] = part("TEXCOORD_1", 2).data;
    const Floats color = part("COLOR_0", 4);
    out.color = color.data;
    out.channels = color.size;
    for (size_t k = 0;; k++) {
        const std::string joints = "JOINTS_" + std::to_string(k), weights = "WEIGHTS_" + std::to_string(k);
        if (!member(*has, joints.c_str()) || !member(*has, weights.c_str())) break;
        out.joints.push_back(expect(wholes(whole(*has, joints.c_str())), 4, count, joints).data);
        out.weights.push_back(part(weights, 4).data);
    }
    if (const Json *targets = member(p, "targets"))
        for (const Json &t : targets->GetArray()) {
            auto &to = out.targets.emplace_back();
            constexpr const char *Keys[] = {"POSITION", "NORMAL", "TANGENT"};
            for (size_t k = 0; k < 3; k++) if (member(t, Keys[k])) to[k] = expect(floats(whole(t, Keys[k])), 3, count, std::string(Keys[k]) + " targets").data;
        }
    if (member(p, "material")) {
        out.material = int(whole(p, "material"));
        item("materials", uint64_t(out.material));
    }
    out.morphAt = uint32_t(morphTexels);
    morphTexels += 3 * count * out.targets.size();
    if (morphTexels > MostNumbers / 4) fail("has more in its morph targets than this viewer takes");
    vertices += count;
    return out;
}

// Each mesh's primitives, once for all the nodes that have it.
std::vector<Primitive> &Loader::primitivesOf(uint32_t mesh)
{
    const auto [place, made] = primitives.try_emplace(mesh);
    if (made)
        if (const Json *list = member(item("meshes", mesh), "primitives"))
            for (const Json &p : list->GetArray()) {
                sink.check();
                Primitive one = primitiveOf(p);
                if (!one.corners.empty()) place->second.push_back(std::move(one));
            }
    return place->second;
}

void Loader::readDraws()
{
    int plain = -1; // the material of what has none
    for (const uint32_t i : model.order) {
        const Json &n = item("nodes", i);
        if (const Json *light = extension(&n, "KHR_lights_punctual")) {
            const Json *all = extension(&json, "KHR_lights_punctual"), *lights = all ? member(*all, "lights") : nullptr;
            const uint64_t k = whole(*light, "light");
            if (!lights || k >= lights->GetArray().Size()) fail(format("has no light %llu, which it uses", static_cast<unsigned long long>(k)));
            const Json &from = (*lights)[rapidjson::SizeType(k)], *spot = member(from, "spot");
            const double inner = std::cos(some(spot, "innerConeAngle", 0)), outer = std::cos(some(spot, "outerConeAngle", Pi / 4)), steep = 1 / std::max(0.001, inner - outer), intensity = number(from, "intensity", 1);
            const auto color = some<3>(&from, "color", {1, 1, 1});
            const std::string type = textOr(from, "type", "");
            model.lights.push_back({i, type == "point" ? 1 : type == "spot" ? 2 : 0, {color[0] * intensity, color[1] * intensity, color[2] * intensity}, number(from, "range", 0), {steep, -outer * steep}});
        }
        if (!member(n, "mesh")) continue;
        const uint64_t mesh = whole(n, "mesh");
        const Json &m = item("meshes", mesh);
        std::vector<Primitive> &own = primitivesOf(uint32_t(mesh));
        size_t targets = 0;
        for (const Primitive &p : own) targets = std::max(targets, p.targets.size());
        if (targets) {
            const Json *weights = member(n, "weights");
            if (!weights) weights = member(m, "weights");
            Model::Node &to = model.nodes[i];
            to.weights.resize(targets);
            if (weights) for (size_t k = 0; k < std::min<size_t>(targets, weights->GetArray().Size()); k++) to.weights[k] = float((*weights)[rapidjson::SizeType(k)].GetDouble());
            to.weightsAt = model.weightTexels;
            model.weightTexels += uint32_t((targets + 3) / 4);
        }
        for (Primitive &p : own) {
            if (p.material < 0 && plain < 0) {
                plain = int(model.materials.size());
                rapidjson::Document none;
                none.SetObject();
                model.materials.push_back(materialOf(none));
            }
            Model::Draw d;
            d.node = i;
            d.material = uint32_t(p.material < 0 ? plain : p.material);
            d.skinned = member(n, "skin") && !p.joints.empty();
            model.draws.push_back(d);
            drawn.emplace_back(d.skinned ? uint32_t(whole(n, "skin")) : UINT32_MAX, &p);
        }
    }
    if (model.draws.empty()) fail("has nothing to draw in its scene");
}

// Skins: a matrix for each joint, after the nodes'. Then where everything is in the pose.
void Loader::readSkins()
{
    size_t matrices = model.nodes.size();
    for (size_t k = 0; k < sizeOf("skins"); k++) {
        const Json &from = item("skins", k);
        Model::Skin to;
        to.joints = listOf(&from, "joints");
        for (const uint32_t j : to.joints) item("nodes", j);
        if (member(from, "inverseBindMatrices")) {
            const Floats inverse = floats(whole(from, "inverseBindMatrices"));
            if (inverse.size != 16 || inverse.count < to.joints.size()) fail("has a skin with too few matrices");
            to.inverse = *inverse.data;
        }
        to.matrixAt = uint32_t(matrices * 3);
        matrices += to.joints.size();
        model.skins.push_back(std::move(to));
    }
    model.lightsAt = uint32_t(matrices * 3) + model.weightTexels;
}

// The corners, by topology, so that a triangle's first is a multiple of 3.
void Loader::fillCorners()
{
    std::vector<Primitive *> all;
    for (auto &[mesh, own] : primitives) for (Primitive &p : own) all.push_back(&p);
    std::stable_sort(all.begin(), all.end(), [](const auto *a, const auto *b) { return a->topology < b->topology; });
    size_t corners = 0;
    for (Primitive *p : all) {
        p->first = uint32_t(corners);
        corners += p->corners.size();
        if (corners > MostNumbers) fail("has more corners than this viewer takes");
    }
    const bool deforms = morphTexels > 0 || std::any_of(model.draws.begin(), model.draws.end(), [](const auto &d) { return d.skinned; });
    model.cornerCount = corners;
    model.corners.resize(corners * CornerBytes);
    model.deform.resize(deforms ? corners * DeformBytes : 0);
    for (Primitive *of : all) {
        sink.check();
        Primitive &p = *of;
        constexpr double Most = std::numeric_limits<double>::infinity();
        Vec3 low{Most, Most, Most}, high{-Most, -Most, -Most};
        std::mutex mutex;
        parallelFor(p.corners.size(), [&](size_t from, size_t to) {
            Vec3 ownLow{Most, Most, Most}, ownHigh{-Most, -Most, -Most};
            uint32_t most = 0;
            for (size_t k = from; k < to; k++) {
                const size_t v = p.corners[k];
                uint8_t *const out = &model.corners[(p.first + k) * CornerBytes];
                const float *const at = p.position->data() + v * 3;
                std::memcpy(out, at, 12);
                for (size_t a = 0; a < 3; a++) {
                    if (at[a] < ownLow[a]) ownLow[a] = at[a];
                    if (at[a] > ownHigh[a]) ownHigh[a] = at[a];
                }
                int16_t turned[8] = {};
                if (p.normal) for (size_t a = 0; a < 3; a++) turned[a] = snorm((*p.normal)[v * 3 + a]);
                if (p.tangent) for (size_t a = 0; a < 4; a++) turned[4 + a] = snorm((*p.tangent)[v * 4 + a]);
                std::memcpy(out + 12, turned, 16);
                for (size_t s = 0; s < 2; s++) if (p.uvs[s]) std::memcpy(out + 28 + 8 * s, p.uvs[s]->data() + v * 2, 8);
                uint16_t color[4] = {65535, 65535, 65535, 65535};
                if (p.color) for (size_t a = 0; a < p.channels; a++) color[a] = unorm((*p.color)[v * p.channels + a]);
                std::memcpy(out + 44, color, 8);
                if (!deforms) continue;
                // The four largest shares, of all its sets, made to add up to 1.
                uint16_t four[4] = {}, packed[4] = {};
                double shares[4] = {}, sum = 0;
                for (size_t s = 0; s < p.joints.size(); s++)
                    for (size_t a = 0; a < 4; a++) {
                        const float share = (*p.weights[s])[v * 4 + a];
                        const uint32_t joint = (*p.joints[s])[v * 4 + a];
                        if (!(share > 0)) continue;
                        most = std::max(most, joint);
                        size_t least = 0;
                        for (size_t b = 1; b < 4; b++) if (shares[b] < shares[least]) least = b;
                        if (share > shares[least]) shares[least] = share, four[least] = uint16_t(joint);
                    }
                for (const double s : shares) sum += s;
                if (!(sum > 0)) shares[0] = sum = 1;
                for (size_t a = 0; a < 4; a++) packed[a] = unorm(shares[a] / sum);
                const uint32_t vertex = uint32_t(v);
                uint8_t *const deform = &model.deform[(p.first + k) * DeformBytes];
                std::memcpy(deform, four, 8);
                std::memcpy(deform + 8, packed, 8);
                std::memcpy(deform + 16, &vertex, 4);
            }
            std::lock_guard lock(mutex);
            for (size_t a = 0; a < 3; a++) low[a] = std::min(low[a], ownLow[a]), high[a] = std::max(high[a], ownHigh[a]);
            p.most = std::max(p.most, most);
        });
        p.center = (low + high) * 0.5;
    }
    for (size_t k = 0; k < model.draws.size(); k++) {
        Model::Draw &d = model.draws[k];
        const auto &[skin, p] = drawn[k];
        if (d.skinned && skin >= model.skins.size()) fail(format("has no skins[%u], which it uses", skin));
        if (d.skinned && p->most >= model.skins[skin].joints.size()) fail("has joints past its skin's");
        d.first = p->first;
        d.count = uint32_t(p->corners.size());
        d.topology = p->topology;
        d.center = p->center;
        d.matrixAt = d.skinned ? model.skins[skin].matrixAt : d.node * 3;
        d.morphAt = p->morphAt;
        d.vertices = p->count;
        d.targets = uint32_t(p->targets.size());
        if (d.targets) d.weightsAt = model.lightsAt - model.weightTexels + model.nodes[d.node].weightsAt;
    }
    model.morphs.resize(morphTexels * 4);
    for (const Primitive *p : all)
        for (size_t t = 0; t < p->targets.size(); t++)
            for (size_t k = 0; k < 3; k++)
                if (const auto &part = p->targets[t][k])
                    for (size_t v = 0; v < p->count; v++) std::memcpy(&model.morphs[(p->morphAt + (t * p->count + v) * 3 + k) * 4], part->data() + v * 3, 12);
}

// Clips: each channel's times and values, by the node and what of it they move.
void Loader::readClips()
{
    using Channel = Model::Channel;
    for (size_t i = 0; i < sizeOf("animations"); i++) {
        const Json &a = item("animations", i), *channels = member(a, "channels"), *samplers = member(a, "samplers");
        Model::Clip clip;
        clip.name = textOr(a, "name", "");
        if (clip.name.empty()) clip.name = "Animation " + std::to_string(i + 1);
        if (channels) for (const Json &c : channels->GetArray()) {
            const Json *target = member(c, "target");
            if (!target || !member(*target, "node")) continue;
            const std::string path = textOr(*target, "path", "");
            if (path != "translation" && path != "rotation" && path != "scale" && path != "weights") continue;
            const uint64_t k = whole(c, "sampler");
            if (!samplers || k >= samplers->GetArray().Size()) fail(format("has no sampler %llu, which animations[%zu] uses", static_cast<unsigned long long>(k), i));
            const Json &s = (*samplers)[rapidjson::SizeType(k)];
            const Floats times = floats(whole(s, "input")), values = floats(whole(s, "output"));
            const std::string kind = textOr(s, "interpolation", "LINEAR");
            Channel to;
            to.node = uint32_t(whole(*target, "node"));
            item("nodes", to.node);
            to.path = path == "translation" ? Channel::Path::Translation : path == "rotation" ? Channel::Path::Rotation : path == "scale" ? Channel::Path::Scale : Channel::Path::Weights;
            to.size = path == "weights" ? model.nodes[to.node].weights.size() : path == "rotation" ? 4 : 3;
            to.kind = kind == "CUBICSPLINE" ? Channel::Kind::Cubic : kind == "STEP" ? Channel::Kind::Step : Channel::Kind::Linear;
            to.times = times.data;
            to.values = values.data;
            if (times.data->empty() || (to.size && values.data->size() < times.data->size() * to.size * (to.kind == Channel::Kind::Cubic ? 3 : 1))) fail(format("has fewer values than times in animations[%zu]", i));
            if (!to.size) continue;
            const double end = times.data->back();
            if (std::isfinite(end)) clip.duration = std::max(clip.duration, end);
            clip.channels.push_back(std::move(to));
        }
        if (!clip.channels.empty()) model.clips.push_back(std::move(clip));
    }
}

// Half as wide and high, each pixel the middle of 4.
TextureImage halved(const TextureImage &p)
{
    TextureImage out;
    out.width = std::max(1u, p.width / 2);
    out.height = std::max(1u, p.height / 2);
    Bytes &to = out.levels.emplace_back(size_t(out.width) * out.height * 4);
    const Bytes &from = p.levels[0];
    parallelFor(out.height, [&](size_t first, size_t last) {
        for (size_t y = first; y < last; y++) for (size_t x = 0; x < out.width; x++) for (size_t c = 0; c < 4; c++) {
            const size_t x1 = std::min<size_t>(p.width - 1, 2 * x + 1), y1 = std::min<size_t>(p.height - 1, 2 * y + 1), x0 = std::min<size_t>(x1, 2 * x), y0 = std::min<size_t>(y1, 2 * y);
            const auto at = [&](size_t u, size_t v) { return uint32_t(from[(v * p.width + u) * 4 + c]); };
            to[(y * out.width + x) * 4 + c] = uint8_t((at(x0, y0) + at(x1, y0) + at(x0, y1) + at(x1, y1) + 2) / 4);
        }
    }, 64);
    return out;
}

// Images by their places in the file, each once, null for one that's missing. They're read one by one, and decoded at the same time.
std::vector<std::shared_ptr<const TextureImage>> Loader::decodeImages(const std::vector<uint32_t> &which)
{
    struct Job {
        uint32_t image;
        std::string called;
        Bytes file;
        ByteSpan bytes;
        std::shared_ptr<const TextureImage> out;
    };
    std::vector<Job> jobs;
    for (const uint32_t i : which) {
        const Json &g = item("images", i);
        if (images.count(i) || std::any_of(jobs.begin(), jobs.end(), [&](const Job &j) { return j.image == i; })) continue;
        sink.check();
        Job job{i, textOr(g, "name", ("images[" + std::to_string(i) + "]").c_str()), {}, {}, nullptr};
        const std::string uri = textOr(g, "uri", "");
        if (!uri.empty()) {
            const bool within = lower(uri.substr(0, 5)) == "data:";
            if (!within) job.called = unescaped(uri.substr(uri.rfind('/') + 1));
            try {
                job.file = resolve(uri);
            } catch (const std::runtime_error &) { // it isn't there; stopping isn't one of these
                if (within) throw;
                missing.push_back(job.called);
                images[i] = nullptr;
                continue;
            }
        } else job.bytes = viewOf(whole(g, "bufferView")).bytes;
        jobs.push_back(std::move(job));
    }
    const Sink::Card card = sink.card();
    parallelFor(jobs.size(), [&](size_t from, size_t to) {
        for (size_t k = from; k < to; k++) {
            sink.check();
            Job &job = jobs[k];
            const ByteSpan bytes = job.file.empty() ? job.bytes : ByteSpan(job.file);
            if (isKtx2(bytes)) {
                job.out = std::make_shared<const TextureImage>(decodeKtx2(bytes, card.bc7, card.largest, name + "'s " + job.called));
                continue;
            }
            Image image;
            try {
                image = decodeImage(bytes);
            } catch (const std::runtime_error &e) {
                fail("has an image that can't be read (" + job.called + ": " + e.what() + ")");
            }
            TextureImage p;
            p.width = image.width;
            p.height = image.height;
            p.levels.push_back(std::move(image.pixels));
            while (std::max(p.width, p.height) > card.largest) p = halved(p);
            job.out = std::make_shared<const TextureImage>(std::move(p));
        }
    }, 1);
    for (Job &job : jobs) images[job.image] = std::move(job.out);
    std::vector<std::shared_ptr<const TextureImage>> out;
    for (const uint32_t i : which) out.push_back(images.at(i));
    return out;
}

// What the real spherical harmonics of degrees 0 to 2 are times: irradiance's coefficients to it.
constexpr double HarmonicScales[] = {0.282095, -0.488603, 0.488603, -0.488603, 1.092548, -1.092548, 0.315392, -1.092548, 0.546274};

// The scene's environment map: a cube's faces by level, the rougher the smaller, as half floats.
void Loader::readEnvironment(const Json &light, const std::vector<std::array<uint32_t, 6>> &faces)
{
    std::array<double, 256> linear;
    for (size_t v = 0; v < 256; v++) linear[v] = double(v) <= 10.31475 ? double(v) / 255 / 12.92 : std::pow((double(v) / 255 + 0.055) / 1.055, 2.4);
    Model::Environment out;
    for (size_t k = 0; k < faces.size(); k++) {
        const auto found = decodeImages({faces[k].begin(), faces[k].end()});
        if (std::any_of(found.begin(), found.end(), [](const auto &f) { return !f; })) return; // missing, and said so
        const uint32_t size = found[0]->width;
        if (k == 0) out.size = size;
        if (k > 31 || !size || uint64_t(size) << k != out.size || std::any_of(found.begin(), found.end(), [&](const auto &f) { return f->width != size || f->height != size; }))
            fail("has an environment map whose faces aren't square, or each half as wide as the ones before");
        if (std::any_of(found.begin(), found.end(), [](const auto &f) { return f->blocks; })) fail("has an environment map in KTX2: this viewer reads those in PNG and JPEG");
        std::vector<uint16_t> &halves = out.levels.emplace_back(size_t(size) * size * 24);
        parallelFor(halves.size() / 4, [&](size_t from, size_t to) {
            for (size_t i = from; i < to; i++) {
                const size_t each = size_t(size) * size;
                const uint8_t *const p = &found[i / each]->levels[0][i % each * 4];
                // Colors are over alpha, for those past 1.
                for (size_t a = 0; a < 3; a++) halves[i * 4 + a] = toHalf(std::min(65504.0, linear[p[a]] * 255 / std::max<double>(1, p[3])));
                halves[i * 4 + 3] = 0x3c00;
            }
        }, 16384);
    }
    // 3 rows that turn a direction of the world into one of the cube's, with its last level and its brightness at the ends of the first two, then the
    // harmonics, brightness and all. The cube's faces are as seen from inside, which mirrors x (as three.js and Babylon.js have it).
    const Mat4 turn = matrixOf({}, some<4>(&light, "rotation", {0, 0, 0, 1}), {1, 1, 1});
    const double intensity = number(light, "intensity", 1);
    const std::array<double, 12> rows = {-turn[0], -turn[1], -turn[2], double(out.levels.size() - 1), turn[4], turn[5], turn[6], intensity, turn[8], turn[9], turn[10], 0};
    for (size_t k = 0; k < rows.size(); k++) out.texels[k] = float(rows[k]);
    const Json &irradiance = need(light, "irradianceCoefficients");
    for (size_t k = 0; k < 9; k++) for (size_t a = 0; a < 3; a++) out.texels[12 + 4 * k + a] = float(irradiance[rapidjson::SizeType(k)][rapidjson::SizeType(a)].GetDouble() * intensity * HarmonicScales[k] / Pi);
    model.environmentAt = uint32_t(model.lightsAt + 4 * model.lights.size());
    model.environment = std::move(out);
}

std::shared_ptr<Scene> Loader::load(size_t bytes)
{
    const double t0 = nowMs();
    checkVersion();
    readBuffers();
    for (size_t k = 0; k < sizeOf("materials"); k++) model.materials.push_back(materialOf(item("materials", k)));
    readNodes();
    readDraws();
    readSkins();
    fillCorners();
    readClips();
    // All of the images at once, so that they're decoded at the same time.
    std::vector<uint32_t> which;
    for (const Model::Texture &t : model.textures) which.push_back(t.source);
    const Json *around = sizeOf("scenes") ? extension(&item("scenes", member(json, "scene") ? whole(json, "scene") : 0), "EXT_lights_image_based") : nullptr, *environment = nullptr;
    std::vector<std::array<uint32_t, 6>> faces;
    if (around) {
        const Json *all = extension(&json, "EXT_lights_image_based"), *lights = all ? member(*all, "lights") : nullptr;
        const uint64_t k = whole(*around, "light");
        if (!lights || k >= lights->GetArray().Size()) fail(format("has no environment map %llu, which it uses", static_cast<unsigned long long>(k)));
        environment = &(*lights)[rapidjson::SizeType(k)];
        const Json *levels = member(*environment, "specularImages"), *irradiance = member(*environment, "irradianceCoefficients");
        if (!levels || !levels->IsArray() || levels->Empty() || std::any_of(levels->Begin(), levels->End(), [](const Json &f) { return !numbers(f, 6); }) || !irradiance || !irradiance->IsArray() || irradiance->Size() != 9
            || std::any_of(irradiance->Begin(), irradiance->End(), [](const Json &c) { return !numbers(c, 3); })) fail("has an environment map without all of its faces or irradiance");
        for (const Json &level : levels->GetArray()) {
            auto &to = faces.emplace_back();
            for (size_t f = 0; f < 6; f++) which.push_back(to[f] = level[rapidjson::SizeType(f)].GetUint());
        }
    }
    const auto found = decodeImages(which);
    for (size_t k = 0; k < model.textures.size(); k++) model.textures[k].image = found[k];
    if (environment) readEnvironment(*environment, faces);
    model.pose.assign((model.lightsAt + 4 * model.lights.size() + (model.environment ? EnvironmentTexels : 0)) * 4, 0);
    if (model.environment) std::copy(model.environment->texels.begin(), model.environment->texels.end(), model.pose.begin() + std::ptrdiff_t(model.environmentAt) * 4);

    size_t triangles = 0, joints = 0;
    for (const Model::Draw &d : model.draws) if (d.topology == 0) triangles += d.count / 3;
    for (const Model::Skin &k : model.skins) joints += k.joints.size();
    const auto counted = [](size_t n, const char *one) { return grouped(n) + " " + one + (n == 1 ? "" : "s"); };
    const Json &asset = need(json, "asset");
    auto s = std::make_shared<Scene>();
    Rows &rows = s->rows;
    rows = {{"File", name}, {"Size", megabytes(double(bytes))}, {"Format", "glTF " + textOr(asset, "version", "") + (hasBin ? ", binary" : "")}};
    const auto row = [&](const char *key, const std::string &value) { if (!value.empty()) rows.emplace_back(key, value); };
    const auto many = [&](size_t n) { return n ? grouped(n) : std::string(); };
    row("Made by", textOr(asset, "generator", ""));
    row("Triangles", grouped(triangles));
    row("Vertices", grouped(vertices));
    row("Drawn as", counted(model.draws.size(), "part"));
    row("Materials", grouped(model.materials.size()));
    std::string pictures = model.textures.empty() ? "" : counted(images.size(), "image"), absent, used;
    std::set<std::string> kinds;
    for (const Model::Texture &t : model.textures) if (t.image && !t.image->compressed.empty() && kinds.insert(t.image->compressed).second) pictures += ", " + t.image->compressed;
    row("Images", pictures);
    for (const std::string &m : missing) absent += (absent.empty() ? "" : ", ") + m;
    row("Missing", absent);
    row("Joints", many(joints));
    row("Animations", many(model.clips.size()));
    row("Lights", many(model.lights.size()));
    if (model.environment) row("Environment", format("%u × %u cube", model.environment->size, model.environment->size));
    if (const Json *extensions = member(json, "extensionsUsed")) for (const Json &e : extensions->GetArray()) used += (used.empty() ? "" : ", ") + std::string(e.GetString());
    row("Extensions", used);
    row("Copyright", textOr(asset, "copyright", ""));
    s->kind = Kind::Model;
    s->name = name;
    s->corners = model.cornerCount;
    s->model = std::make_shared<Model>(std::move(model));
    measureModel(*s);
    s->decodeMs = nowMs() - t0;
    return s;
}
} // namespace

bool isGltf(ByteSpan bytes, const std::string &name)
{
    if (isBinary(bytes)) return true;
    // Cameras and metadata are JSON too.
    const std::string_view all(reinterpret_cast<const char *>(bytes.data()), bytes.size());
    const std::string_view text = all.starts_with("\xef\xbb\xbf") ? all.substr(3) : all;
    const size_t first = text.find_first_not_of(" \t\r\n");
    if (first == std::string_view::npos || text[first] != '{') return false;
    if (endsWith(lower(name), ".gltf")) return true;
    if (text.find("\"asset\"") == std::string_view::npos) return false;
    const rapidjson::Document json = parseJson(bytes, name);
    const Json *asset = member(json, "asset");
    return asset && !textOr(*asset, "version", "").empty();
}

std::shared_ptr<Scene> loadGltf(ByteSpan bytes, ByteSource &source, Sink &sink)
{
    const std::string &name = source.name;
    ByteSpan text = bytes, bin;
    bool found = false, hasBin = false;
    if (isBinary(bytes)) {
        if (word(bytes, 4) != 2) throw std::runtime_error(name + format(" is version %u of .glb: this viewer opens version 2", word(bytes, 4)));
        const size_t end = word(bytes, 8);
        if (end > bytes.size()) throw std::runtime_error(name + " is cut off: " + megabytes(double(bytes.size())) + " of " + megabytes(double(end)));
        for (size_t at = 12; at + 8 <= end;) {
            const size_t length = word(bytes, at);
            const uint32_t type = word(bytes, at + 4);
            if (length > end - at - 8) throw std::runtime_error(name + " has a part that reaches past its end");
            if (type == JsonPart && !found) text = bytes.subspan(at + 8, length), found = true;
            else if (type == BinPart && !hasBin) bin = bytes.subspan(at + 8, length), hasBin = true;
            at += 8 + (length + 3) / 4 * 4;
        }
        if (!found) throw std::runtime_error(name + " has no glTF in it");
    }
    const rapidjson::Document json = parseJson(text, name);
    return Loader(json, bin, hasBin, source, sink).load(bytes.size());
}
} // namespace soupy
