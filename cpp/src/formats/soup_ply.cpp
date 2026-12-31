// A soup's PLY: separate quads, each with its corners, log sigma, opacity (a logit), an n x n grid of colors on each side (stored grid x grid
// apart; color = 0.5 + C0 f_dc) and harmonics on each side, or a packed soup's, whose sides keep their cells and harmonics in elements of
// their own. Drawn as a .zsoup is, but with nothing quantized: the colors go into a half-float atlas, and the parts past 0 to 1 in steps of
// 1/4096.
#include "fog.hpp"
#include "half.hpp"
#include "opacities.hpp"
#include "ply.hpp"

#include <limits>
#include <mutex>
#include <numeric>

namespace soupy
{
std::shared_ptr<Scene> loadSoupPly(ByteSpan bytes, const PlyHeader &header, double t0)
{
    const std::string &name = header.name;
    const auto error = [&](const std::string &what) { return std::runtime_error(name + what); };
    const PlyElement *polygonElement = header.element("polygon");
    if (!polygonElement) throw error(" has no polygons");
    if (!polygonElement->find("x0")) throw error(" is a connected soup (its polygons share vertices): this viewer reads separate quads");
    const PlyTables tables = plyBody(bytes, header, [&](const PlyElement &e, PlyReader &) { throw error("'s " + e.name + " has lists, which soups don't"); });
    const auto tableOf = [&](const char *n) {
        const auto found = tables.find(n);
        return found == tables.end() ? nullptr : &found->second;
    };
    const PlyTable *infoTable = tableOf("soup_info");
    if (!infoTable || infoTable->count != 1) throw error(" has no soup_info");
    const auto info = [&](const char *n, double other) {
        const PlyColumn c = infoTable->col(n);
        return c ? c(0) : other;
    };
    // Versions from 16 on have to say whether their edges are centered (see falloffOf()). Before it, they aren't.
    const double formatVersion = info("format_version", 0), centeredEdges = info("centered_edges", -1);
    if (formatVersion >= 16 && centeredEdges != 0 && centeredEdges != 1)
        throw error(" doesn't say whether its edges are centered (centered_edges in soup_info), which version " + shortest(formatVersion) + " has to");
    if (infoTable->has("texture_size")) throw error(" is a textured soup: this viewer reads soups with grids of colors");
    const PlyTable &t = *tableOf("polygon");
    const size_t polygons = t.count, sides = info("grid_sides", 1) == 2 ? 2 : 1;
    if (polygons == 0) throw error(" has no polygons");
    if (polygons > 0x7fffffff / 2) throw error(" has too many quads for this viewer");
    const int degree = int(info("sh_degree", 0));
    if (degree < 0 || degree > 3) throw error(format(" has harmonics of degree %d; this viewer draws them to 3", degree));
    const size_t grid = size_t(std::clamp(info("grid", 1), 1.0, 255.0)), perSide = size_t((degree + 1) * (degree + 1) - 1), rest = perSide * 3;
    const auto col = [&](const std::string &n) {
        const PlyColumn c = t.col(n);
        if (!c) throw error("'s polygons have no " + n);
        return c;
    };
    const PlyColumn cornersOf = t.col("corners"), logSigma = col("log_sigma"), logit = col("opacity");
    const bool packed = t.has("grid_side_0");
    PlyColumn xyz[4][3];
    for (int k = 0; k < 4; k++) for (int a = 0; a < 3; a++) xyz[k][a] = col(format("%c%d", 'x' + a, k));

    // Each side's cells along each side (sideN), and where its colors are, for side k = polygon * sides + side. harmRow[k] is its row of
    // harmonics, -1 for none. A packed soup stores only what each side uses: its cells are rows of color_cell and its harmonics
    // rows of harmonics, one side after another, as half floats when they're ushorts. A side
    // that stores nothing shows the other's cells, without harmonics (borrow[k] is the other's k, else -1).
    const size_t allSides = polygons * sides;
    std::vector<uint8_t> sideN(allSides);
    // From version 15 on, cells can keep a size of their own, so that a grid has rows (sideRows) and columns.
    std::vector<uint8_t> sideRows(allSides);
    const bool own = packed && t.has("texel_u_0");
    std::vector<float> lattice(own ? polygons * 8 : 0);
    std::vector<int64_t> harmRow(allSides, -1), borrow(allSides, -1);
    std::vector<uint64_t> cellStart(packed ? allSides : 0);
    std::vector<PlyColumn> dc, fr;
    bool halfColors = false, halfHarmonics = false;
    uint64_t storedCells = 0;
    if (packed) {
        const PlyTable *cellTable = tableOf("color_cell"), *harmTable = tableOf("harmonics");
        if (!cellTable) throw error(" is packed but has no color_cell");
        PlyColumn size[2], has[2], tall[2], sizes[2][4];
        for (size_t s = 0; s < sides; s++) {
            size[s] = col(format("grid_side_%d", int(s))), has[s] = col(format("rest_%d", int(s)));
            if (!own) continue;
            tall[s] = col(format("grid_rows_%d", int(s)));
            const char *names[4] = {"texel_u", "texel_v", "center_u", "center_v"};
            for (size_t a = 0; a < 4; a++) sizes[s][a] = col(format("%s_%d", names[a], int(s)));
        }
        uint64_t cells = 0;
        int64_t rows = 0;
        for (size_t p = 0; p < polygons; p++) for (size_t s = 0; s < sides; s++) {
            const size_t k = p * sides + s;
            const double n = size[s](p);
            if (!(n >= 0 && n <= double(grid))) throw error(format("'s polygon %zu has a grid_side_%d of ", p, int(s)) + shortest(n));
            const double down = own ? tall[s](p) : n;
            if (!(down >= 0 && down <= double(grid)) || (down > 0) != (n > 0)) throw error(format("'s polygon %zu has a grid_rows_%d of ", p, int(s)) + shortest(down));
            sideN[k] = uint8_t(n);
            sideRows[k] = uint8_t(down);
            cellStart[k] = cells;
            cells += uint64_t(sideN[k]) * sideRows[k];
            if (n > 0 && has[s](p) && degree > 0) harmRow[k] = rows++;
        }
        if (cells != cellTable->count) throw error("'s polygons store " + std::to_string(cells) + " cells, but its color_cell has " + std::to_string(cellTable->count));
        if (degree > 0 && (!harmTable || size_t(rows) != harmTable->count))
            throw error("'s polygons store " + std::to_string(rows) + " rows of harmonics, but its harmonics has " + std::to_string(harmTable ? harmTable->count : 0));
        for (size_t k = 0; k < allSides; k++) {
            if (sideN[k] > 0) continue;
            const size_t other = sides == 2 ? k ^ 1 : k;
            if (sideN[other] == 0) throw error(format("'s polygon %zu stores no colors", k / sides));
            borrow[k] = int64_t(other);
            sideN[k] = sideN[other];
            sideRows[k] = sideRows[other];
            cellStart[k] = cellStart[other];
        }
        for (size_t p = 0; own && p < polygons; p++) for (size_t shown = 0; shown < 2; shown++) {
            const size_t k = p * sides + std::min(shown, sides - 1), from = (borrow[k] >= 0 ? size_t(borrow[k]) : k) % sides;
            for (size_t a = 0; a < 4; a++) lattice[p * 8 + shown * 4 + a] = float(sizes[from][a](p));
        }
        const auto columns = [&](const PlyTable &table, const char *of, const char *names, size_t n, std::vector<PlyColumn> &out) {
            for (size_t i = 0; i < n; i++) {
                const std::string own = format("%s_%d", names, int(i));
                out.push_back(table.col(own));
                if (!out.back()) throw error(std::string("'s ") + of + " has no " + own);
            }
            const PlyProperty *first = n ? header.element(of)->find(format("%s_0", names)) : nullptr;
            return first && first->type == PlyType::Uint16;
        };
        halfColors = columns(*cellTable, "color_cell", "f_dc", 3, dc);
        if (degree > 0) halfHarmonics = columns(*harmTable, "harmonics", "f_rest", rest, fr);
        storedCells = cells;
    } else {
        const PlyColumn gridSide = t.col("grid_side");
        for (size_t i = 0; i < sides * grid * grid * 3; i++) dc.push_back(col("f_dc_" + std::to_string(i)));
        for (size_t i = 0; i < rest * sides; i++) fr.push_back(col("f_rest_" + std::to_string(i)));
        for (size_t p = 0; p < polygons; p++) {
            const double n = gridSide ? gridSide(p) : double(grid);
            if (!(n >= 1 && n <= double(grid))) throw error(format("'s polygon %zu has a grid_side of ", p) + shortest(n));
            for (size_t s = 0; s < sides; s++) {
                sideN[p * sides + s] = sideRows[p * sides + s] = uint8_t(n);
                if (degree > 0) harmRow[p * sides + s] = int64_t(p * sides + s);
            }
            storedCells += uint64_t(sideN[p * sides]) * sideN[p * sides] * sides;
        }
    }
    // A cell's f_dc, and a harmonic's.
    const auto colorAt = [&](size_t k, size_t cell, size_t ch) {
        if (!packed) return dc[(k % sides) * grid * grid * 3 + cell * 3 + ch](k / sides);
        const double v = dc[ch](size_t(cellStart[k]) + cell);
        return halfColors ? fromHalf(uint32_t(v)) : v;
    };
    const auto restAt = [&](size_t k, size_t b, size_t ch) {
        if (!packed) return fr[(k % sides) * rest + ch * perSide + b](k / sides);
        const double v = fr[ch * perSide + b](size_t(harmRow[k]));
        return halfHarmonics ? fromHalf(uint32_t(v)) : v;
    };

    auto scene = std::make_shared<Scene>();
    Scene &s = *scene;
    // Each quad's grid of its texels' opacities, 0 cells along it for none (texel_side and texel_opacity: a byte for each texel).
    std::vector<uint8_t> opacitySides;
    std::vector<uint32_t> opacityFirst;
    if (const PlyColumn side = t.col("texel_side")) {
        const PlyTable *table = tableOf("texel_opacity");
        const PlyColumn share = table ? table->col("opacity") : PlyColumn{};
        if (!share) throw error("'s polygons have grids of opacities, but it has no texel_opacity");
        uint64_t texels = 0;
        size_t words = 0;
        for (size_t p = 0; p < polygons; p++) {
            const double n = side(p);
            if (!(n >= 0 && n <= 32)) throw error(format("'s polygon %zu has a texel_side of ", p) + shortest(n));
            opacitySides.push_back(uint8_t(n));
            opacityFirst.push_back(uint32_t(words));
            texels += uint64_t(opacitySides[p]) * opacitySides[p];
            words += opacityWords(opacitySides[p]);
            s.hasOpacities |= n > 0;
        }
        if (texels != table->count) throw error("'s polygons have " + std::to_string(texels) + " opacities, but its texel_opacity has " + std::to_string(table->count));
        s.opacities.assign(words, 0);
        for (size_t p = 0, at = 0; p < polygons; p++) {
            const size_t n = opacitySides[p];
            packOpacities(s.opacities.data() + opacityFirst[p], n, [&](size_t cell) { return std::clamp(rounded(share(at + cell) / 85), 0.0, 3.0); });
            at += n * n;
        }
        s.opacityRoom = words;
    }

    // Every side's tile, of its cells with a border of one more, packed into rows of one height on layers of Page x Page. A side
    // that borrows the other's cells borrows its tile.
    constexpr uint32_t Page = 2048;
    double low = std::numeric_limits<double>::infinity(), high = -low, sigmaSum = 0;
    for (size_t p = 0; p < polygons; p++) {
        if (cornersOf && cornersOf(p) != 4) throw error(format("'s polygon %zu has ", p) + shortest(cornersOf(p)) + " corners: a qsoup's have 4");
        const double l = logSigma(p);
        low = std::min(low, l);
        high = std::max(high, l);
        sigmaSum += l;
    }
    std::vector<uint32_t> order;
    for (size_t k = 0; k < allSides; k++) if (borrow[k] < 0) order.push_back(uint32_t(k));
    std::stable_sort(order.begin(), order.end(), [&](uint32_t a, uint32_t b) { return sideRows[a] < sideRows[b]; });
    std::vector<std::array<uint32_t, 3>> place(allSides);
    uint32_t x = 0, y = 0, layer = 0, rowN = 0, usedHeight = 0;
    for (const uint32_t k : order) {
        const uint32_t size = sideRows[k] + 2u, across = sideN[k] + 2u;
        if (sideRows[k] != rowN || x + across > Page) {
            if (rowN) y += rowN + 2;
            x = 0;
            rowN = sideRows[k];
        }
        if (y + size > Page) layer++, y = 0;
        place[k] = {layer, x, y};
        usedHeight = layer ? Page : std::max(usedHeight, y + size);
        x += across;
    }
    for (size_t k = 0; k < allSides; k++) if (borrow[k] >= 0) place[k] = place[size_t(borrow[k])];
    const uint32_t layers = layer + 1;
    s.atlasWidth = Page;
    s.atlasHeight = usedHeight;
    s.atlasHalf.assign(size_t(Page) * usedHeight * layers * 4, 0);
    s.over.assign(s.atlasHalf.size(), 0);
    for (uint32_t page = 0; page < layers; page++) s.layers.push_back({0, page, "", "", Page, usedHeight});

    int64_t withHarmonics = 0;
    for (const int64_t r : harmRow) withHarmonics = std::max(withHarmonics, r + 1);
    s.poly.assign(polygons * 24, 0);
    s.sh.assign(size_t(withHarmonics) * 60, 0);
    s.centers.resize(polygons * 3);
    constexpr double C0 = 0.28209479177387814, OverSteps = 4096;
    const uint16_t one = toHalf(1);
    std::atomic<uint64_t> overflowCells = 0;
    parallelFor(polygons, [&](size_t from, size_t to) {
        uint64_t pastCells = 0;
        for (size_t p = from; p < to; p++) {
            float *out = &s.poly[p * 24];
            if (!opacitySides.empty()) out[22] = opacitySides[p], out[23] = float(opacityFirst[p]);
            for (size_t a = 0; a < 3; a++) {
                const double c[4] = {xyz[0][a](p), xyz[1][a](p), xyz[2][a](p), xyz[3][a](p)}, m = 0.25 * (c[0] + c[1] + c[2] + c[3]);
                s.centers[p * 3 + a] = out[a] = float(m);
                out[4 + a] = float(c[0] - m);
                out[8 + a] = float(c[1] - m);
            }
            const double v = logit(p);
            out[3] = float(v > 30 ? v : std::log1p(std::exp(v))); // the peak optical depth: -log(1 - sigmoid(v))
            for (size_t shown = 0; shown < 2; shown++) {
                const size_t side = std::min(shown, sides - 1), k = p * sides + side, n = sideN[k], m = sideRows[k];
                const auto [l, tx, ty] = place[k];
                const double tile[4] = {double(n), double(l), double(tx), double(ty)};
                for (size_t i = 0; i < 4; i++) out[12 + shown * 4 + i] = float(tile[i]);
                out[7 + shown * 4] = float(m);
                out[20 + shown] = float(harmRow[k]);
                if (shown != side || borrow[k] >= 0) continue;
                for (size_t ry = 0; ry < m + 2; ry++) for (size_t rx = 0; rx < n + 2; rx++) {
                    const auto within = [](size_t r, size_t last) { return std::clamp<size_t>(r, 1, last) - 1; };
                    const size_t cell = within(ry, m) * n + within(rx, n), at = ((l * size_t(usedHeight) + ty + ry) * Page + tx + rx) * 4;
                    const bool inside = rx >= 1 && rx <= n && ry >= 1 && ry <= m;
                    bool past = false;
                    for (size_t ch = 0; ch < 3; ch++) {
                        const double value = 0.5 + C0 * colorAt(k, cell, ch), clamped = std::clamp(value, 0.0, 1.0);
                        s.atlasHalf[at + ch] = toHalf(clamped);
                        const double e = rounded((value - clamped) * OverSteps);
                        s.over[at + ch] = int16_t(std::max(-32767.0, std::min(32767.0, e)));
                        past |= e != 0;
                    }
                    s.atlasHalf[at + 3] = one;
                    pastCells += past && inside;
                }
                // The shader wants a basis function's channels together.
                if (harmRow[k] >= 0) for (size_t b = 0; b < perSide; b++) for (size_t ch = 0; ch < 3; ch++) s.sh[(size_t(harmRow[k]) * 15 + b) * 4 + ch] = float(restAt(k, b, ch));
            }
        }
        overflowCells += pastCells;
    });
    const double sigma = std::exp(sigmaSum / double(polygons)), step = info("step", 0);
    s.name = name;
    s.lattice = std::move(lattice);
    s.count = s.capacity = uint32_t(polygons);
    s.sides = int(sides);
    s.withHarmonics = uint32_t(withHarmonics);
    s.sigma = sigma;
    s.beyond = info("grid_reach", 0) * sigma;
    s.blend = info("grid_blend", 0) == 1;
    s.pictureBlur = pictureBlurOf(info("picture_blur", 0));
    s.exponent = info("exponent", 2);
    s.centered = centeredEdges == 1;
    s.j = fogMoments(s.exponent);
    s.overStep = 1 / OverSteps;
    s.shDegree = degree;
    s.rows = {{"File", name}, {"Size", megabytes(double(bytes.size()))}, {"Format", packed ? "soup PLY, packed (not compressed)" : "soup PLY (not compressed)"}, {"Quads", grouped(polygons)},
        {"Cells", grouped(storedCells) + format(", up to %zu × %zu a side", grid, grid) + (own ? ", of a constant size" : "")}, {"Harmonics", degree > 0 ? format("degree %d", degree) : "none"},
        {"Colors past 0–1", grouped(overflowCells) + " cells"}};
    if (!opacitySides.empty()) s.rows.push_back(opacityRow(opacitySides));
    s.rows.emplace_back("Sigma", precise(sigma, 3) + (high - low > 1e-4 ? " (mean: they differ)" : ""));
    s.rows.emplace_back("Falloff", falloffOf(s.exponent, s.centered));
    addPictureBlurRow(s.rows, s.pictureBlur);
    s.rows.emplace_back("Units", info("scene_units", -1) == 0 ? "COLMAP's" : "the scene's");
    s.rows.emplace_back("Training step", grouped(uint64_t(std::max(0.0, step))));
    if (const PlyTable *points = tableOf("vertex"); points && points->count) s.rows.emplace_back("Points", grouped(points->count) + " (not drawn)");
    s.decodeMs = nowMs() - t0;
    return scene;
}
} // namespace soupy
