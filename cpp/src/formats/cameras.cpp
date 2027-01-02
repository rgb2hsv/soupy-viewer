// A capture's cameras (cameras.json), a scene's metadata and a camera calibration.
#include "../capture.hpp"
#include "../json.hpp"
#include "formats.hpp"

#include <map>

namespace soupy
{
// 3DGS's layout: COLMAP's axes (x right, y down, z forward), position the center, rotation camera to world by rows. Distortion is ignored.
// Or a scene's metadata.json: an object with that array as cameras, and what to show the scene by. scene is the file to draw, by its path
// from the metadata's; encodings, that scene's files by what each has it as (qsoup, gsplats, mesh, ...), the first of them its scene without
// one; pose, a rotation (by rows) and a translation that put what the photos were taken around at the origin, with up along -y; view, the
// img_name of the photo to open from; settings, values for the panel's controls by their names; attribution, who made the
// scene, shown over the view. Each may be left out.
std::shared_ptr<Metadata> loadCameras(ByteSpan bytes, const std::string &name)
{
    const rapidjson::Document doc = parseJson(bytes, name);
    const auto error = [&](const std::string &what) { return std::runtime_error(name + what); };
    auto out = std::make_shared<Metadata>();
    out->name = name;
    const auto isScene = [](const Json &v) {
        if (!v.IsString()) return false;
        const std::string file = lower(v.GetString());
        if (file.empty() || file[0] == '/' || file[0] == '\\') return false;
        const size_t scheme = file.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789+.-");
        if (file[0] >= 'a' && file[0] <= 'z' && scheme != std::string::npos && file[scheme] == ':') return false;
        for (const char *end : {".zsoup", ".ply", ".zply", ".spz", ".2dgs", ".gstex", ".texgs", ".bbsplat", ".mlod"}) if (endsWith(file, end)) return true;
        return false;
    };
    const Json *cameras = &doc;
    std::optional<ScenePose> pose;
    std::optional<std::string> view;
    if (doc.IsObject()) {
        const Json *list = member(doc, "cameras"), *scene = member(doc, "scene"), *encodings = member(doc, "encodings");
        if (!(list && list->IsArray()) && !scene && !encodings) throw error(" isn't an array of cameras, as a cameras.json is");
        if (scene) {
            if (!isScene(*scene)) throw error(": scene needs a .zsoup, .ply, .zply, .spz, .2dgs, .gstex, .texgs, .bbsplat or .mlod by its path from the metadata's folder, such as \"garden-soup.zsoup\"");
            out->scene = scene->GetString();
        }
        if (encodings) {
            bool good = encodings->IsObject() && encodings->MemberCount() > 0;
            if (good) for (const auto &[key, file] : encodings->GetObject()) {
                good = good && isScene(file);
                if (good) out->encodings.emplace_back(key.GetString(), file.GetString());
            }
            if (!good) throw error(": encodings needs names, each with a .zsoup, .ply, .zply, .spz, .2dgs, .gstex, .texgs, .bbsplat or .mlod by its path from the metadata's folder, such as {\"gsplats\": \"garden-splats.spz\"}");
            if (!out->scene) out->scene = out->encodings[0].second;
        }
        const Json *given = member(doc, "settings"), *from = member(doc, "view"), *stand = member(doc, "pose");
        if (const Json *by = member(doc, "attribution")) {
            if (!by->IsString()) throw error(": attribution needs text, such as \"Photos by Ada Lovelace, CC BY 4.0\"");
            const std::string text = by->GetString();
            const size_t first = text.find_first_not_of(" \t\r\n"), last = text.find_last_not_of(" \t\r\n");
            if (first != std::string::npos) out->attribution = text.substr(first, last - first + 1);
        }
        // Only a scene's files, for one that no cameras are known of.
        if (!list) {
            for (const char *key : {"pose", "view", "settings"}) if (member(doc, key)) throw error(std::string(": ") + key + " needs cameras with it");
            return out;
        }
        if (stand) {
            const Json *R = member(*stand, "rotation"), *t = member(*stand, "translation");
            if (!R || !t || !R->IsArray() || R->Size() != 3 || !numbers((*R)[0], 3) || !numbers((*R)[1], 3) || !numbers((*R)[2], 3) || !numbers(*t, 3))
                throw error(": pose needs a rotation of 3 rows of 3 numbers and a translation of 3");
            // Scene = R world + t. The scene stays in the world, and is looked at around the world's -R't, with -R's second row up.
            const Vec3 rows[3] = {vec3((*R)[0]), vec3((*R)[1]), vec3((*R)[2])}, by = vec3(*t);
            pose = ScenePose{(rows[0] * by[0] + rows[1] * by[1] + rows[2] * by[2]) * -1, unit(rows[1] * -1)};
        }
        if (from) view = from->IsString() ? from->GetString() : written(*from);
        if (given) {
            if (!given->IsObject()) throw error(": settings needs names and values, such as {\"fill\": 0}");
            for (const auto &[key, value] : given->GetObject())
                out->given.emplace_back(key.GetString(), value.IsBool() ? GivenValue(value.GetBool()) : value.IsNumber() ? GivenValue(value.GetDouble())
                    : value.IsString() ? GivenValue(std::string(value.GetString())) : GivenValue(OtherJson{written(value)}));
        }
        cameras = list;
    }
    if (!cameras->IsArray()) throw error(" isn't an array of cameras, as a cameras.json is");
    if (cameras->Empty()) throw error(" has no cameras");
    std::vector<Photo> list;
    for (const Json &c : cameras->GetArray()) {
        const Json *own = member(c, "img_name");
        const bool named = own && ((own->IsString() && own->GetStringLength()) || (own->IsNumber() && own->GetDouble() != 0));
        const std::string label = named ? (own->IsString() ? own->GetString() : written(*own)) : "";
        const auto fail = [&](const std::string &what) { return error(format(": camera %zu", list.size()) + (named ? " (" + label + ")" : "") + " " + what); };
        const Json *position = member(c, "position"), *R = member(c, "rotation");
        if (!position || !numbers(*position, 3)) throw fail("needs a position of 3 numbers");
        if (!R || !R->IsArray() || R->Size() != 3 || !numbers((*R)[0], 3) || !numbers((*R)[1], 3) || !numbers((*R)[2], 3)) throw fail("needs a rotation of 3 rows of 3 numbers");
        for (const char *key : {"width", "height", "fx", "fy"}) if (!(number(c, key, 0) > 0)) throw fail(std::string("needs ") + key + " above 0");
        const Vec3 r0 = vec3((*R)[0]), r1 = vec3((*R)[1]), r2 = vec3((*R)[2]);
        Photo p{named ? label : std::to_string(list.size()), vec3(*position), {r0[0], r1[0], r2[0]}, {r0[1], r1[1], r2[1]}, {r0[2], r1[2], r2[2]},
            number(c, "width"), number(c, "height"), number(c, "fx"), number(c, "fy"), 0, 0, {}, {}};
        p.cx = number(c, "cx", p.width / 2);
        p.cy = number(c, "cy", p.height / 2);
        if (const Json *v = member(c, "near"); v && v->IsNumber()) p.near = v->GetDouble();
        if (const Json *v = member(c, "far"); v && v->IsNumber()) p.far = v->GetDouble();
        if (view && !out->from && p.name == *view) out->from = list.size();
        list.push_back(std::move(p));
    }
    if (view && !out->from) throw error(": view needs the img_name of one of its cameras, not " + written(*member(doc, "view")));
    out->capture = captureOf(std::move(list), pose);
    return out;
}

// ---------- A camera calibration (OpenCV's .yml) ----------
namespace
{
struct YamlMatrix {
    double rows = 0, cols = 0;
    int channels = 1;
    std::vector<double> data;
};
struct Yaml {
    std::map<std::string, double> numbers;
    std::map<std::string, YamlMatrix> matrices;
};
std::string trimmed(const std::string &s)
{
    const size_t from = s.find_first_not_of(" \t\r\n");
    return from == std::string::npos ? "" : s.substr(from, s.find_last_not_of(" \t\r\n") - from + 1);
}
// A number that's all of a string.
std::optional<double> numberIn(std::string s)
{
    s = trimmed(s);
    if (s.empty()) return {};
    char *end = nullptr;
    const double v = std::strtod(s.c_str(), &end);
    if (*end || !std::isfinite(v)) return {};
    return v;
}
std::string withoutComment(const std::string &s)
{
    for (size_t i = 1; i < s.size(); i++) if (s[i] == '#' && (s[i - 1] == ' ' || s[i - 1] == '\t')) return trimmed(s.substr(0, i));
    return trimmed(s);
}
// A line's key and what's after its colon, if it has them.
bool splitKey(const std::string &line, bool indented, std::string &key, std::string &rest)
{
    size_t at = line.find_first_not_of(" \t");
    if (at == std::string::npos || indented != (at > 0)) return false;
    const size_t from = at;
    while (at < line.size() && (std::isalnum(uint8_t(line[at])) || line[at] == '_' || (!indented && at > from && (line[at] == '.' || line[at] == '-')))) at++;
    if (at == from || (!indented && std::isdigit(uint8_t(line[from])))) return false;
    key = line.substr(from, at - from);
    at = line.find_first_not_of(" \t", at);
    if (at == std::string::npos || line[at] != ':') return false;
    rest = trimmed(line.substr(at + 1));
    return true;
}

// The top level of an OpenCV FileStorage YAML: each key's number or matrix (!!opencv-matrix: rows, cols, dt and its
// data, row by row with the channels together). The rest is skipped.
Yaml readOpenCvYaml(const std::string &all, const std::string &name)
{
    std::vector<std::string> lines;
    for (size_t at = all.starts_with("\xef\xbb\xbf") ? 3 : 0; at <= all.size();) {
        const size_t end = std::min(all.find('\n', at), all.size());
        lines.push_back(all.substr(at, end - at));
        if (!lines.back().empty() && lines.back().back() == '\r') lines.back().pop_back();
        at = end + 1;
    }
    Yaml out;
    std::string key, rest;
    for (size_t i = 0; i < lines.size(); i++) {
        if (!splitKey(lines[i], false, key, rest)) continue;
        if (!rest.starts_with("!!opencv-matrix")) {
            if (const auto v = numberIn(withoutComment(rest))) out.numbers[lower(key)] = *v;
            continue;
        }
        // A matrix: its fields on the indented lines after it, its data in brackets, over as many lines as it takes.
        YamlMatrix m;
        std::optional<double> rows, cols;
        bool whole = false;
        for (i++; i < lines.size() && (trimmed(lines[i]).empty() || lines[i][0] == ' ' || lines[i][0] == '\t'); i++) {
            std::string field, value;
            if (!splitKey(lines[i], true, field, value)) continue;
            if (field == "rows") rows = numberIn(withoutComment(value));
            else if (field == "cols") cols = numberIn(withoutComment(value));
            else if (field == "dt") {
                value.erase(std::remove_if(value.begin(), value.end(), [](char c) { return c == '"' || c == '\''; }), value.end());
                m.channels = std::max(1, std::atoi(value.c_str()));
            } else if (field == "data") {
                while (value.find(']') == std::string::npos && i + 1 < lines.size()) value += " " + lines[++i];
                const size_t from = value.find('['), to = value.find(']');
                whole = from != std::string::npos && to != std::string::npos && from < to;
                for (size_t at = from + 1; whole && at < to;) {
                    const size_t end = std::min(value.find(',', at), to);
                    const std::string one = trimmed(value.substr(at, end - at));
                    if (!one.empty()) {
                        const auto v = numberIn(one);
                        if (v) m.data.push_back(*v);
                        else whole = false;
                    }
                    at = end + 1;
                }
            }
        }
        i--;
        if (!rows || !cols || *rows < 0 || *cols < 0 || !whole || double(m.data.size()) != *rows * *cols * m.channels)
            throw std::runtime_error(name + ": " + key + " isn't a whole matrix (rows, cols, dt and as many numbers as they say)");
        m.rows = *rows;
        m.cols = *cols;
        out.matrices[lower(key)] = std::move(m);
    }
    return out;
}

// A rotation vector's matrix (Rodrigues').
Mat3 rodrigues(const Vec3 &v)
{
    const double t = length(v);
    if (t < 1e-12) return {1, 0, 0, 0, 1, 0, 0, 0, 1};
    const double a = v[0] / t, b = v[1] / t, c = v[2] / t, cos = std::cos(t), sin = std::sin(t), k = 1 - cos;
    return {cos + k * a * a, k * a * b - sin * c, k * a * c + sin * b, k * a * b + sin * c, cos + k * b * b, k * b * c - sin * a, k * a * c - sin * b, k * b * c + sin * a, cos + k * c * c};
}
} // namespace

// OpenCV's camera calibration sample (samples/cpp/calibration.cpp, tutorial_code/calib3d/camera_calibration), in its
// output's names, old (Camera_Matrix, image_Width, Extrinsic_Parameters) or new (camera_matrix, image_width,
// extrinsic_parameters): one camera, and each view's pose as a rotation vector and a translation, from the board to the
// camera. Each view is a camera of the capture, in the board's units and axes (the board in its z = 0 plane), with OpenCV's
// axes for the camera (x right, y down, z forward). Distortion is ignored.
std::shared_ptr<Metadata> loadCalibration(ByteSpan bytes, const std::string &name)
{
    const Yaml yaml = readOpenCvYaml(std::string(bytes.begin(), bytes.end()), name);
    const auto matrix = [&](const char *key) {
        const auto m = yaml.matrices.find(key);
        return m == yaml.matrices.end() ? nullptr : &m->second;
    };
    const auto value = [&](const char *key) {
        const auto v = yaml.numbers.find(key);
        return v == yaml.numbers.end() ? 0 : v->second;
    };
    const auto error = [&](const std::string &what) { return std::runtime_error(name + what); };
    const YamlMatrix *K = matrix("camera_matrix"), *poses = matrix("extrinsic_parameters");
    const double width = value("image_width"), height = value("image_height");
    const std::string known = "OpenCV's camera calibration output (camera_matrix, image_width, image_height and extrinsic_parameters)";
    if (!K || K->rows != 3 || K->cols != 3 || K->channels != 1) throw error(" has no camera_matrix of 3 by 3: soupy reads " + known);
    if (!(width > 0 && height > 0)) throw error(" has no image_width and image_height: soupy reads " + known);
    if (!poses) throw error(" has the camera but no extrinsic_parameters, the views' poses: calibrate with them written (-oe in OpenCV's calibration sample)");
    if (poses->cols * poses->channels != 6) throw error(": extrinsic_parameters has " + shortest(poses->cols * poses->channels) + " numbers a view, not 6 (a rotation vector and a translation)");
    if (!(poses->rows > 0)) throw error(" has no views");
    const double fx = K->data[0], cx = K->data[2], fy = K->data[4], cy = K->data[5];
    if (!(fx > 0 && fy > 0)) throw error(": camera_matrix's focal lengths aren't above 0");
    std::vector<Photo> list;
    for (size_t v = 0; v < size_t(poses->rows); v++) {
        const double *e = &poses->data[v * 6];
        const Mat3 R = rodrigues({e[0], e[1], e[2]});
        // World to camera: x_camera = R x + t. The center is -Rᵀt, and the camera's axes in the world are R's rows.
        list.push_back({format("view %zu", v), (row(R, 0) * e[3] + row(R, 1) * e[4] + row(R, 2) * e[5]) * -1, row(R, 0), row(R, 1), row(R, 2), width, height, fx, fy, cx, cy, {}, {}});
    }
    auto out = std::make_shared<Metadata>();
    out->name = name;
    out->capture = captureOf(std::move(list));
    return out;
}
} // namespace soupy
