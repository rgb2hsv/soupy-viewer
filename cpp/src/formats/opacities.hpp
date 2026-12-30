#pragma once
// Texels' opacities: a quad can have a grid of shares of its opacity, the same for both its sides, which blend between the cells' centers.
#include "../util.hpp"

namespace soupy
{
// The shaders have them 2 bits each, 16 to a 32-bit word from its low bits up, and each quad's from a word of its own on. They hold how much
// is missing, in thirds, so a word that isn't there yet is solid.
inline size_t opacityWords(size_t side) { return (side * side + 15) / 16; }

// Packs one quad's into `words`, its own: share(cell) is a cell's, from 0 to 3.
template <class Share>
void packOpacities(uint32_t *words, size_t side, Share &&share)
{
    for (size_t cell = 0; cell < side * side; cell++) words[cell >> 4] |= (3u - uint32_t(share(cell))) << (cell & 15) * 2;
}

// The panel's row about them, from the cells along each quad's grid.
inline std::pair<std::string, std::string> opacityRow(const std::vector<uint8_t> &sides)
{
    uint64_t quads = 0, texels = 0;
    for (const uint64_t n : sides) quads += n > 0, texels += n * n;
    return {"Texel opacity", grouped(texels) + " texels on " + grouped(quads) + " quads"};
}
} // namespace soupy
