#include "textures.hpp"

#include "../image.hpp"
#include "../pool.hpp"

namespace soupy
{
bool isPicture(const std::string &name)
{
    const std::string n = lower(name);
    return endsWith(n, ".png") || endsWith(n, ".jpg") || endsWith(n, ".jpeg") || endsWith(n, ".webp");
}

static std::string slashed(std::string path)
{
    std::replace(path.begin(), path.end(), '\\', '/');
    while (path.starts_with("./")) path.erase(0, 2);
    return path;
}
std::string endOf(const std::string &path)
{
    const std::string s = slashed(path);
    return s.substr(s.rfind('/') + 1);
}
std::string withinFolder(const std::string &name)
{
    const std::string s = slashed(name);
    const bool leaves = s.starts_with("/") || s.find(':') != std::string::npos || ("/" + s + "/").find("/../") != std::string::npos;
    return leaves ? endOf(s) : s;
}

FindTexture texturesAmong(std::vector<Picture> files, std::string folder)
{
    return [files = std::move(files), folder = std::move(folder)](const std::string &name) -> std::optional<Picture> {
        const auto by = [&](const auto &same) { return std::find_if(files.begin(), files.end(), [&](const Picture &p) { return same(p.name); }); };
        auto found = files.end();
        if (name.empty()) found = files.size() == 1 ? files.begin() : files.end();
        else {
            const std::string path = lower(slashed(folder + slashed(name))), end = lower(endOf(name));
            found = by([&](const std::string &p) { return lower(slashed(p)) == path; });
            if (found == files.end()) found = by([&](const std::string &p) { return lower(endOf(p)) == end; });
        }
        if (found == files.end()) return {};
        return Picture{endOf(found->name), found->bytes};
    };
}

// Each level after the first is half the one before it, down to a texel.
static void addLevels(Texture &t)
{
    t.pixels.resize(t.levelAt(t.levels()));
    for (uint32_t k = 1; k < t.levels(); k++) {
        const uint32_t from = std::max(1u, t.width >> (k - 1)), below = std::max(1u, t.height >> (k - 1)), w = std::max(1u, t.width >> k), h = std::max(1u, t.height >> k);
        const uint8_t *in = &t.pixels[t.levelAt(k - 1)];
        uint8_t *out = &t.pixels[t.levelAt(k)];
        parallelFor(h, [&](size_t y0, size_t y1) {
            for (size_t y = y0; y < y1; y++) for (size_t x = 0; x < w; x++) {
                const size_t left = x * 2, right = std::min<size_t>(left + 1, from - 1), top = y * 2 * from, bottom = std::min<size_t>(y * 2 + 1, below - 1) * from;
                for (size_t c = 0; c < 4; c++)
                    out[(y * w + x) * 4 + c] = uint8_t((in[(top + left) * 4 + c] + in[(top + right) * 4 + c] + in[(bottom + left) * 4 + c] + in[(bottom + right) * 4 + c] + 2) / 4);
            }
        }, 64);
    }
}

void findTextures(std::vector<Texture> &textures, const FindTexture &find)
{
    if (!find) return;
    parallelFor(textures.size(), [&](size_t from, size_t to) {
        for (size_t k = from; k < to; k++) {
            Texture &t = textures[k];
            try {
                const std::optional<Picture> found = find(t.name);
                if (!found) continue;
                t.name = found->name;
                Image image = decodeImage(found->bytes);
                t.width = image.width;
                t.height = image.height;
                t.pixels = std::move(image.pixels);
                addLevels(t);
                t.found = true;
            } catch (const std::exception &e) {
                t.pixels = {};
                t.problem = "can't be read";
                std::fprintf(stderr, "%s: %s\n", t.name.c_str(), e.what());
            }
        }
    }, 1);
}

void describeTextures(Scene &s)
{
    size_t named = 0, missing = 0;
    std::string each;
    const Texture *first = nullptr;
    for (const Texture &t : s.textures) {
        s.textured = s.textured || t.found;
        if (t.name.empty()) continue;
        named++;
        if (!t.found && !missing++) first = &t;
        each += (each.empty() ? "" : "; ") + t.name + (t.found ? format(", %u × %u", t.width, t.height) : " (" + (t.problem.empty() ? "not found" : t.problem) + ")");
    }
    if (!named) each = "none named, but it has coordinates";
    else if (named > 4) each = std::to_string(named) + (missing ? ", " + std::to_string(missing) + " of them missing" : "");
    s.rows.push_back({"Texture", each});
    if (first) s.warning = s.name + "'s texture, " + first->name + ", " + (first->problem.empty() ? "wasn't found: it goes beside the mesh, or both in a .zply" : first->problem);
}
} // namespace soupy
