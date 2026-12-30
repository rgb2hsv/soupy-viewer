#pragma once
// Pictures: the atlas pages' formats in. (PNGs out are savePng, in the library's own header.)
#include "bytes.hpp"

#include <soupy/soupy.hpp>

namespace soupy
{
Image decodeImage(ByteSpan bytes); // WebP, PNG or JPEG
} // namespace soupy
