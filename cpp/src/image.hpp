#pragma once
// Pictures: the atlas pages' formats in. (PNGs out are savePng, in the library's own header.)
#include "bytes.hpp"

#include <soupy/soupy.hpp>

namespace soupy
{
Image decodeImage(ByteSpan bytes); // WebP, PNG or JPEG
// Or AVIF. Refused before it's decoded unless it's of this size: a file of a few KB can hold a picture of gigabytes.
Image decodeImage(ByteSpan bytes, uint32_t width, uint32_t height);
} // namespace soupy
