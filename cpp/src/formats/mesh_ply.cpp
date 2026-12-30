// A PLY's mesh: its faces as triangles.
#include "ply.hpp"

namespace soupy
{
std::shared_ptr<Scene> loadMesh(ByteSpan bytes, const PlyHeader &header, double t0)
{
    // Faces become triangle fans, each with which of its edges are the polygon's, and the face's color if it has one.
    std::vector<uint32_t> tris;
    std::vector<uint8_t> edges, faceColors;
    size_t polygons = 0;
    bool onFaces = false;
    const auto readFaces = [&](const PlyElement &e, PlyReader &reader) {
        if (e.name != "face") return reader.skip(e);
        const PlyProperty *ids = nullptr, *channels[3] = {};
        for (const PlyProperty &p : e.props) {
            if (!ids && p.list && (p.name == "vertex_indices" || p.name == "vertex_index")) ids = &p;
            for (size_t c = 0; c < 3; c++) if (!p.list && p.name == Rgb[c]) channels[c] = &p;
        }
        if (!ids) throw std::runtime_error(header.name + "'s faces have no vertex_indices");
        onFaces = channels[0] && channels[1] && channels[2];
        const double scale = onFaces && isFloat(channels[0]->type) ? 255 : 1;
        std::vector<double> corner;
        uint8_t color[3] = {};
        for (size_t f = 0; f < e.count; f++) {
            corner.clear();
            for (const PlyProperty &p : e.props) {
                const double n = p.list ? reader.value(p.countType) : 1;
                for (double j = 0; j < n; j++) {
                    const double v = reader.value(p.type);
                    if (&p == ids) corner.push_back(v);
                    for (size_t c = 0; c < 3; c++) if (&p == channels[c]) color[c] = toByte(v * scale);
                }
            }
            if (corner.size() < 3) continue;
            polygons++;
            for (size_t j = 1; j + 1 < corner.size(); j++) {
                for (const double v : {corner[0], corner[j], corner[j + 1]}) tris.push_back(v >= 0 && v < 4294967295.0 ? uint32_t(v) : UINT32_MAX);
                // Bit i: the edge facing corner i is one of the polygon's own (not a diagonal of the fan).
                edges.push_back(uint8_t(1 | (j + 2 == corner.size() ? 2 : 0) | (j == 1 ? 4 : 0)));
                if (onFaces) faceColors.insert(faceColors.end(), color, color + 3);
            }
        }
    };
    const PlyTables tables = plyBody(bytes, header, readFaces);
    const PlyTable &v = vertexTable(tables, header);
    const size_t n = v.count, triangles = edges.size();
    auto s = std::make_shared<Scene>();
    s->kind = Kind::Mesh;
    s->name = header.name;
    s->count = s->capacity = uint32_t(n);
    std::vector<float> &positions = s->centers;
    positions.resize(n * 3);
    const auto at = three(v, Axes), directions = three(v, NormalAxes), colors = three(v, Rgb);
    for (size_t i = 0; i < n; i++) for (size_t a = 0; a < 3; a++) positions[i * 3 + a] = float(at[a](i));
    for (const uint32_t i : tris) if (i >= n) throw std::runtime_error(header.name + " has a face with vertex " + std::to_string(i) + ", of " + std::to_string(n));
    std::vector<float> normals(n * 3);
    const bool fileNormals = v.hasAll(NormalAxes), onVertices = v.hasAll(Rgb);
    if (fileNormals) for (size_t i = 0; i < n; i++) for (size_t a = 0; a < 3; a++) normals[i * 3 + a] = float(directions[a](i));
    else // Area-weighted face normals, summed at the vertices: smooth where faces share vertices.
        for (size_t t = 0; t < triangles; t++) {
            Vec3 p[3];
            for (size_t k = 0; k < 3; k++) for (size_t a = 0; a < 3; a++) p[k][a] = positions[size_t(tris[t * 3 + k]) * 3 + a];
            const Vec3 c = cross(p[1] - p[0], p[2] - p[0]);
            for (size_t k = 0; k < 3; k++) for (size_t a = 0; a < 3; a++) {
                float &sum = normals[size_t(tris[t * 3 + k]) * 3 + a];
                sum = float(sum + c[a]);
            }
        }
    const double scale = onVertices && isFloat(header.element("vertex")->find("red")->type) ? 255 : 1;
    // Three corners a triangle, each with its own position, color (and edges in alpha) and normal.
    s->corners = triangles * 3;
    s->position.resize(s->corners * 3);
    s->color.assign(s->corners * 4, 0);
    s->normal.assign(s->corners * 4, 0);
    s->hasColors = onFaces || onVertices;
    parallelFor(s->corners, [&](size_t from, size_t to) {
        for (size_t c = from; c < to; c++) {
            const size_t t = c / 3, i = tris[c];
            for (size_t a = 0; a < 3; a++) {
                s->position[c * 3 + a] = positions[i * 3 + a];
                if (onFaces) s->color[c * 4 + a] = faceColors[t * 3 + a];
                else if (onVertices) s->color[c * 4 + a] = toByte(colors[a](i) * scale);
            }
            s->color[c * 4 + 3] = edges[t];
            packNormal({normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]}, &s->normal[c * 4]);
        }
    });
    s->rows = {{"File", header.name}, {"Size", megabytes(double(bytes.size()))}, {"Vertices", grouped(n)}, {"Polygons", grouped(polygons)}, {"Triangles", grouped(triangles)},
        {"Colors", onFaces ? "on faces" : onVertices ? "on vertices" : "none (matcap)"}, {"Normals", fileNormals ? "the file's" : "averaged from the faces"}};
    s->decodeMs = nowMs() - t0;
    return s;
}
} // namespace soupy
