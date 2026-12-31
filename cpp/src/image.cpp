#include "image.hpp"

#include <avif/avif.h>
#include <webp/decode.h>

#include "util.hpp"

#include <algorithm>
#include <cstring>
#include <memory>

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
static bool isAvif(ByteSpan bytes) { return bytes.size() > 12 && !std::memcmp(&bytes[4], "ftypavif", 8); }
static void needSize(uint32_t width, uint32_t height, uint32_t wantedWidth, uint32_t wantedHeight)
{
    if (width != wantedWidth || height != wantedHeight) throw std::runtime_error(format("%u × %u texels, not %u × %u", width, height, wantedWidth, wantedHeight));
}
static Image decodeAvif(ByteSpan bytes, uint32_t width, uint32_t height)
{
    const auto need = [](avifResult r) { if (r != AVIF_RESULT_OK) throw std::runtime_error(avifResultToString(r)); };
    const std::unique_ptr<avifDecoder, decltype(&avifDecoderDestroy)> decoder(avifDecoderCreate(), avifDecoderDestroy);
    if (!decoder) throw std::bad_alloc();
    decoder->maxThreads = 1; // pictures are decoded side by side already
    // For the pictures inside, too, which can be larger than the file says at first.
    decoder->imageSizeLimit = uint32_t(std::clamp<uint64_t>(uint64_t(width) * height, 1, AVIF_DEFAULT_IMAGE_SIZE_LIMIT));
    need(avifDecoderSetIOMemory(decoder.get(), bytes.data(), bytes.size()));
    need(avifDecoderParse(decoder.get()));
    needSize(decoder->image->width, decoder->image->height, width, height);
    need(avifDecoderNextImage(decoder.get()));
    needSize(decoder->image->width, decoder->image->height, width, height);
    Image out;
    out.width = decoder->image->width;
    out.height = decoder->image->height;
    out.pixels.resize(size_t(out.width) * out.height * 4);
    avifRGBImage rgb;
    avifRGBImageSetDefaults(&rgb, decoder->image); // RGBA
    rgb.depth = 8;
    rgb.pixels = out.pixels.data();
    rgb.rowBytes = out.width * 4;
    need(avifImageYUVToRGB(decoder->image, &rgb));
    return out;
}

Image decodeImage(ByteSpan bytes, uint32_t width, uint32_t height)
{
    if (isAvif(bytes)) return decodeAvif(bytes, width, height);
    int w = 0, h = 0;
    if (WebPGetInfo(bytes.data(), bytes.size(), &w, &h)) needSize(uint32_t(w), uint32_t(h), width, height);
    Image out = decodeImage(bytes);
    needSize(out.width, out.height, width, height);
    return out;
}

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
