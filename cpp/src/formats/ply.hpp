#pragma once
// PLY files, as tables.
#include "formats.hpp"

#include <map>

namespace soupy
{
enum class PlyType { Int8, Uint8, Int16, Uint16, Int32, Uint32, Float32, Float64 };
size_t sizeOf(PlyType type);
inline bool isFloat(PlyType t) { return t == PlyType::Float32 || t == PlyType::Float64; }

struct PlyProperty {
    std::string name;
    PlyType type = PlyType::Float32, countType = PlyType::Uint8;
    bool list = false;
};
struct PlyElement {
    std::string name;
    size_t count = 0;
    std::vector<PlyProperty> props;
    const PlyProperty *find(std::string_view n) const;
};
struct PlyHeader {
    std::string name, format;
    std::vector<PlyElement> elements;
    std::vector<std::string> textures; // the files that a mesh's are in
    size_t start = 0;
    const PlyElement *element(std::string_view n) const;
};
PlyHeader plyHeader(ByteSpan bytes, const std::string &name);

// A property of an element's rows: column(row) is a value.
struct PlyColumn {
    const uint8_t *base = nullptr;
    size_t stride = 0;
    PlyType type = PlyType::Float32;
    bool swap = false;
    explicit operator bool() const { return base != nullptr; }
    double operator()(size_t row) const { return valueAt(base + row * stride, type, swap); }
    static double valueAt(const uint8_t *at, PlyType type, bool swap);
};

// An element without lists.
struct PlyTable {
    size_t count = 0;
    std::vector<double> text; // an ASCII file's values
    std::map<std::string, PlyColumn, std::less<>> columns;
    PlyColumn col(std::string_view n) const;
    bool has(std::string_view n) const { return columns.contains(n); }
    bool hasAll(const std::array<const char *, 3> &names) const;
};

// The values of the elements, in order.
class PlyReader
{
  public:
    PlyReader(ByteSpan bytes, const PlyHeader &header);
    double value(PlyType type);
    PlyTable table(const PlyElement &e);
    void skip(const PlyElement &e);

  private:
    std::runtime_error isShort() const;
    ByteSpan bytes;
    const PlyHeader &header;
    size_t at;
    bool ascii, swap;
};
using PlyTables = std::map<std::string, PlyTable, std::less<>>;
// Reads the elements in order. One with lists goes to onList, which must read all of it.
PlyTables plyBody(ByteSpan bytes, const PlyHeader &header, const std::function<void(const PlyElement &, PlyReader &)> &onList);
const PlyTable &vertexTable(const PlyTables &tables, const PlyHeader &header);

std::shared_ptr<Scene> loadSoupPly(ByteSpan bytes, const PlyHeader &header, double t0);
std::shared_ptr<Scene> loadSplats(ByteSpan bytes, const PlyHeader &header, double t0);
std::shared_ptr<Scene> loadMesh(ByteSpan bytes, const PlyHeader &header, double t0, const FindTexture &find);
std::shared_ptr<Scene> loadPoints(ByteSpan bytes, const PlyHeader &header, double t0);

using Three = std::array<const char *, 3>;
constexpr Three Axes = {"x", "y", "z"}, NormalAxes = {"nx", "ny", "nz"}, Rgb = {"red", "green", "blue"}, DiffuseRgb = {"diffuse_red", "diffuse_green", "diffuse_blue"};
inline std::array<PlyColumn, 3> three(const PlyTable &t, const Three &names) { return {t.col(names[0]), t.col(names[1]), t.col(names[2])}; }

// Rounds as the page does, halves up.
inline double rounded(double v) { return std::floor(v + 0.5); }
inline uint8_t toByte(double v) { return uint8_t(std::max(0.0, std::min(255.0, rounded(v)))); }
// A direction, 4 bytes of it; false for one of no length.
inline bool packNormal(const Vec3 &d, int8_t *out)
{
    const double l = length(d);
    if (!(l > 0)) return false;
    for (size_t a = 0; a < 3; a++) out[a] = int8_t(rounded(float(d[a] / l) * 127.0));
    return true;
}
} // namespace soupy
