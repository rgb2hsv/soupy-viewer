#include "image.hpp"

#include <webp/decode.h>

#include <cstring>

#define STB_IMAGE_IMPLEMENTATION
#define STBI_ONLY_PNG
#define STBI_ONLY_JPEG
#define STBI_NO_STDIO
#include <stb_image.h>
#define STBIW_WINDOWS_UTF8
#define STB_IMAGE_WRITE_IMPLEMENTATION
#include <stb_image_write.h>

namespace soupy
{
Image decodeImage(ByteSpan bytes)
{
    Image out;
    int width = 0, height = 0;
    if (bytes.size() > 12 && !std::memcmp(bytes.data(), "RIFF", 4) && !std::memcmp(&bytes[8], "WEBP", 4)) {
        if (!WebPGetInfo(bytes.data(), bytes.size(), &width, &height)) throw std::runtime_error("damaged");
        out.pixels.resize(size_t(width) * size_t(height) * 4);
        if (!WebPDecodeRGBAInto(bytes.data(), bytes.size(), out.pixels.data(), out.pixels.size(), width * 4)) throw std::runtime_error("damaged");
    } else {
        int channels = 0;
        stbi_uc *pixels = stbi_load_from_memory(bytes.data(), int(bytes.size()), &width, &height, &channels, 4);
        if (!pixels) throw std::runtime_error(stbi_failure_reason());
        out.pixels.assign(pixels, pixels + size_t(width) * size_t(height) * 4);
        stbi_image_free(pixels);
    }
    out.width = uint32_t(width);
    out.height = uint32_t(height);
    return out;
}

void savePng(const std::string &path, const Image &image)
{
    if (!stbi_write_png(path.c_str(), int(image.width), int(image.height), 4, image.pixels.data(), int(image.width) * 4)) throw std::runtime_error(path + " can't be written");
}
} // namespace soupy
