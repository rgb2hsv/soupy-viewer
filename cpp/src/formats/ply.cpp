#include "ply.hpp"

#include <charconv>
#include <cstdlib>
#include <cstring>
#include <limits>

namespace soupy
{
size_t sizeOf(PlyType t)
{
    static constexpr size_t Sizes[] = {1, 1, 2, 2, 4, 4, 4, 8};
    return Sizes[size_t(t)];
}

static bool typeOf(const std::string &word, PlyType &type)
{
    static const std::map<std::string, PlyType> Types = {{"char", PlyType::Int8}, {"int8", PlyType::Int8}, {"uchar", PlyType::Uint8}, {"uint8", PlyType::Uint8},
        {"short", PlyType::Int16}, {"int16", PlyType::Int16}, {"ushort", PlyType::Uint16}, {"uint16", PlyType::Uint16}, {"int", PlyType::Int32}, {"int32", PlyType::Int32},
        {"uint", PlyType::Uint32}, {"uint32", PlyType::Uint32}, {"float", PlyType::Float32}, {"float32", PlyType::Float32}, {"double", PlyType::Float64}, {"float64", PlyType::Float64}};
    const auto found = Types.find(word);
    if (found == Types.end()) return false;
    type = found->second;
    return true;
}

const PlyProperty *PlyElement::find(std::string_view n) const
{
    for (const PlyProperty &p : props) if (p.name == n) return &p;
    return nullptr;
}
const PlyElement *PlyHeader::element(std::string_view n) const
{
    for (const PlyElement &e : elements) if (e.name == n) return &e;
    return nullptr;
}

PlyHeader plyHeader(ByteSpan bytes, const std::string &name)
{
    PlyHeader h;
    h.name = name;
    const std::string_view text(reinterpret_cast<const char *>(bytes.data()), std::min<size_t>(bytes.size(), 1 << 20));
    bool ended = false;
    for (size_t at = 0; text.starts_with("ply") && at < text.size() && !ended;) {
        const size_t end = text.find('\n', at);
        if (end == std::string_view::npos) break;
        std::vector<std::string> w;
        const auto space = [](char c) { return c == ' ' || c == '\t' || c == '\r'; };
        for (size_t i = at; i < end;) {
            while (i < end && space(text[i])) i++;
            const size_t from = i;
            while (i < end && !space(text[i])) i++;
            if (i > from) w.emplace_back(text.substr(from, i - from));
        }
        if (w.size() > 2 && w[0] == "comment" && lower(w[1]) == "texturefile") { // the rest of the line, as it may have spaces
            const size_t from = text.find(w[2], text.find(w[1], at + 7) + w[1].size());
            std::string_view file = text.substr(from, end - from);
            while (space(file.back())) file.remove_suffix(1);
            h.textures.emplace_back(file);
        }
        at = end + 1;
        if (w.empty()) continue;
        w.resize(std::max<size_t>(w.size(), 5));
        if (w[0] == "end_header") {
            h.start = at;
            ended = true;
        } else if (w[0] == "format") h.format = w[1];
        else if (w[0] == "element") h.elements.push_back({w[1], size_t(std::strtoull(w[2].c_str(), nullptr, 10)), {}});
        else if (w[0] == "property") {
            if (h.elements.empty()) throw std::runtime_error(name + ": a PLY property before any element");
            PlyProperty p;
            p.list = w[1] == "list";
            p.name = p.list ? w[4] : w[2];
            if (p.list && !typeOf(w[2], p.countType)) throw std::runtime_error(name + ": unknown PLY type " + w[2]);
            if (!typeOf(p.list ? w[3] : w[1], p.type)) throw std::runtime_error(name + ": unknown PLY type " + (p.list ? w[3] : w[1]));
            h.elements.back().props.push_back(p);
        }
    }
    if (!ended) throw std::runtime_error(name + " isn't a PLY file");
    if (h.format != "ascii" && h.format != "binary_little_endian" && h.format != "binary_big_endian") throw std::runtime_error(name + ": unknown PLY format " + h.format);
    return h;
}

template <class T>
static double valueOf(const uint8_t *at, bool swap)
{
    std::array<uint8_t, sizeof(T)> b;
    std::memcpy(b.data(), at, sizeof(T));
    if (swap) std::reverse(b.begin(), b.end());
    return double(std::bit_cast<T>(b));
}
double PlyColumn::valueAt(const uint8_t *at, PlyType type, bool swap)
{
    switch (type) {
    case PlyType::Int8: return double(int8_t(*at));
    case PlyType::Uint8: return double(*at);
    case PlyType::Int16: return valueOf<int16_t>(at, swap);
    case PlyType::Uint16: return valueOf<uint16_t>(at, swap);
    case PlyType::Int32: return valueOf<int32_t>(at, swap);
    case PlyType::Uint32: return valueOf<uint32_t>(at, swap);
    case PlyType::Float32: return valueOf<float>(at, swap);
    default: return valueOf<double>(at, swap);
    }
}

PlyColumn PlyTable::col(std::string_view n) const
{
    const auto found = columns.find(n);
    return found == columns.end() ? PlyColumn{} : found->second;
}
bool PlyTable::hasAll(const std::array<const char *, 3> &names) const { return has(names[0]) && has(names[1]) && has(names[2]); }

PlyReader::PlyReader(ByteSpan b, const PlyHeader &h)
    : bytes(b), header(h), at(h.start), ascii(h.format == "ascii"), swap((h.format == "binary_big_endian") != (std::endian::native == std::endian::big))
{
}
std::runtime_error PlyReader::isShort() const { return std::runtime_error(header.name + " ends before its PLY header says it does"); }

double PlyReader::value(PlyType type)
{
    if (ascii) {
        const auto space = [](uint8_t c) { return c == ' ' || (c >= 9 && c <= 13); };
        while (at < bytes.size() && space(bytes[at])) at++;
        const size_t from = at;
        while (at < bytes.size() && !space(bytes[at])) at++;
        if (at == from) throw isShort();
        const char *text = reinterpret_cast<const char *>(bytes.data());
        double v = std::numeric_limits<double>::quiet_NaN();
#ifdef __cpp_lib_to_chars
        std::from_chars(text + from + (bytes[from] == '+'), text + at, v);
#else // libc++ has it for whole numbers only, before LLVM 20
        const std::string word(text + from, text + at);
        char *end = nullptr;
        const double parsed = std::strtod(word.c_str(), &end);
        if (end != word.c_str()) v = parsed;
#endif
        return v;
    }
    const size_t size = sizeOf(type);
    if (size > bytes.size() - at) throw isShort();
    at += size;
    return PlyColumn::valueAt(&bytes[at - size], type, swap);
}

PlyTable PlyReader::table(const PlyElement &e)
{
    PlyTable t;
    t.count = e.count;
    const size_t np = e.props.size();
    if (ascii) {
        if (np && e.count > bytes.size() / np) throw isShort(); // a value takes at least a byte
        t.text.resize(e.count * np + 1); // never empty, so the columns are somewhere
        for (size_t i = 0; i < e.count * np; i++) t.text[i] = value(PlyType::Float64);
        for (size_t k = 0; k < np; k++) t.columns[e.props[k].name] = {reinterpret_cast<const uint8_t *>(t.text.data() + (e.count ? k : 0)), np * sizeof(double), PlyType::Float64, false};
        return t;
    }
    size_t stride = 0;
    for (const PlyProperty &p : e.props) stride += sizeOf(p.type);
    if (stride && e.count > (bytes.size() - at) / stride) throw isShort();
    size_t offset = 0;
    for (const PlyProperty &p : e.props) {
        t.columns[p.name] = {bytes.data() + at + offset, stride, p.type, swap};
        offset += sizeOf(p.type);
    }
    at += e.count * stride;
    return t;
}

void PlyReader::skip(const PlyElement &e)
{
    for (size_t i = 0; i < e.count; i++)
        for (const PlyProperty &p : e.props) {
            const double n = p.list ? value(p.countType) : 1;
            for (double k = 0; k < n; k++) value(p.type);
        }
}

PlyTables plyBody(ByteSpan bytes, const PlyHeader &header, const std::function<void(const PlyElement &, PlyReader &)> &onList)
{
    PlyTables tables;
    PlyReader reader(bytes, header);
    for (const PlyElement &e : header.elements) {
        if (std::any_of(e.props.begin(), e.props.end(), [](const PlyProperty &p) { return p.list; })) onList ? onList(e, reader) : reader.skip(e);
        else tables[e.name] = reader.table(e); // moving a table leaves its text, and so its columns, in place
    }
    return tables;
}

const PlyTable &vertexTable(const PlyTables &tables, const PlyHeader &header)
{
    const auto found = tables.find("vertex");
    if (found == tables.end()) throw std::runtime_error(header.name + "'s vertices have lists, which this viewer doesn't read");
    for (const char *c : Axes) if (!found->second.has(c)) throw std::runtime_error(header.name + "'s vertices have no " + c);
    return found->second;
}

std::shared_ptr<Scene> loadPly(ByteSpan bytes, const std::string &name, const FindTexture &find)
{
    const double t0 = nowMs();
    const PlyHeader header = plyHeader(bytes, name);
    if (header.element("polygon") || header.element("soup_info")) return loadSoupPly(bytes, header, t0);
    const PlyElement *vertex = header.element("vertex"), *face = header.element("face");
    if (!vertex || !vertex->count) throw std::runtime_error(name + " has no vertices");
    if (vertex->count > 0x7fffffff) throw std::runtime_error(name + " has too many vertices for this viewer");
    if (face && face->count) return loadMesh(bytes, header, t0, find);
    for (const char *n : {"f_dc_0", "opacity", "scale_0", "rot_0"}) if (!vertex->find(n)) return loadPoints(bytes, header, t0);
    return loadSplats(bytes, header, t0);
}

// A point cloud: vertices with no faces and none of a Gaussian's fields (COLMAP's fused.ply, a scan), with their colors,
// normals and radii if the file has them. Those with both normals and radii are surfels, as ElasticFusion writes them.
std::shared_ptr<Scene> loadPoints(ByteSpan bytes, const PlyHeader &header, double t0)
{
    const PlyTables tables = plyBody(bytes, header, nullptr);
    const PlyTable &v = vertexTable(tables, header);
    const size_t n = v.count;
    auto s = std::make_shared<Scene>();
    s->kind = Kind::Points;
    s->name = header.name;
    s->count = s->capacity = uint32_t(n);
    s->centers.resize(n * 3);
    s->color.assign(n * 4, 0);
    s->normal.assign(n * 4, 0);
    const Three *named = v.hasAll(Rgb) ? &Rgb : v.hasAll(DiffuseRgb) ? &DiffuseRgb : nullptr;
    s->hasColors = named != nullptr;
    const auto at = three(v, Axes), directions = three(v, NormalAxes), colors = three(v, named ? *named : Rgb);
    const double scale = named && isFloat(header.element("vertex")->find((*named)[0])->type) ? 255 : 1;
    const bool fileNormals = v.hasAll(NormalAxes);
    std::atomic<size_t> withNormals = 0;
    parallelFor(n, [&](size_t from, size_t to) {
        size_t have = 0;
        for (size_t i = from; i < to; i++) {
            for (size_t a = 0; a < 3; a++) s->centers[i * 3 + a] = float(at[a](i));
            if (named) for (size_t c = 0; c < 3; c++) s->color[i * 4 + c] = toByte(colors[c](i) * scale);
            s->color[i * 4 + 3] = 255;
            if (fileNormals) have += packNormal({directions[0](i), directions[1](i), directions[2](i)}, &s->normal[i * 4]); // without one, it's shaded as a sphere
        }
        withNormals += have;
    });
    // The radii are kept as multiples of a typical one, their median, which a point without one has.
    s->radii = {1};
    size_t withRadii = 0;
    for (const char *c : {"radius", "scalar_radius", "scalar_Radius"}) {
        const PlyColumn radius = v.col(c);
        if (!radius) continue;
        const auto isRadius = [](double r) { return r > 0 && std::isfinite(r); };
        std::vector<double> some;
        for (size_t i = 0, every = std::max<size_t>(1, n / 200000); i < n; i += every) if (const double r = radius(i); isRadius(r)) some.push_back(r);
        if (some.empty()) break;
        std::nth_element(some.begin(), some.begin() + ptrdiff_t(some.size() / 2), some.end());
        s->radius = some[some.size() / 2];
        s->radii.assign(n, 1);
        for (size_t i = 0; i < n; i++) if (const double r = radius(i); isRadius(r)) s->radii[i] = float(r / s->radius), withRadii++;
        s->surfels = withNormals > 0;
        break;
    }
    s->rows = {{"File", header.name}, {"Size", megabytes(double(bytes.size()))}, {"Points", grouped(n)}, {"Colors", named ? "on points" : "none (matcap)"},
        {"Normals", withNormals == n ? "the file's" : withNormals > 0 ? "the file's (" + grouped(withNormals) + "; spheres elsewhere)" : "none: shaded as spheres"}};
    if (withRadii) s->rows.push_back({"Radii", "the file's" + (withRadii < n ? " (" + grouped(withRadii) + ")" : "") + ", typically " + precise(s->radius, 3)});
    s->decodeMs = nowMs() - t0;
    return s;
}
} // namespace soupy
