#pragma once
// Pictures: the atlas pages' formats in, and PNGs out.
#include "bytes.hpp"

namespace soupy
{
struct Image {
    uint32_t width = 0, height = 0;
    std::vector<uint8_t> pixels; // RGBA
};
Image decodeImage(ByteSpan bytes); // WebP, PNG or JPEG
void savePng(const std::string &path, const Image &image);
} // namespace soupy
