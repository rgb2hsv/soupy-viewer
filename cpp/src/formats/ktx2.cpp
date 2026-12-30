#include "ktx2.hpp"

#include <basisu_transcoder.h>

#include <bit>
#include <mutex>

namespace soupy
{
bool isKtx2(ByteSpan bytes)
{
    constexpr uint8_t Start[] = {0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a};
    return bytes.size() >= sizeof Start && std::equal(std::begin(Start), std::end(Start), bytes.begin());
}

TextureImage decodeKtx2(ByteSpan bytes, bool bc7, uint32_t largest, const std::string &name)
{
    static std::once_flag begun;
    std::call_once(begun, [] { basist::basisu_transcoder_init(); });
    constexpr uint32_t Most = 16384;
    basist::ktx2_transcoder file;
    if (bytes.size() > UINT32_MAX || !file.init(bytes.data(), uint32_t(bytes.size())) || file.get_width() > Most || file.get_height() > Most || !file.start_transcoding())
        throw std::runtime_error(name + " isn't a KTX2 texture of Basis Universal's, or it's damaged");
    // Blocks are 4 pixels wide and high, and so is what they fill.
    TextureImage out;
    out.blocks = bc7 && file.get_width() % 4 == 0 && file.get_height() % 4 == 0;
    out.compressed = out.blocks ? "KTX2 as BC7" : "KTX2 as RGBA";
    const uint32_t levels = std::min(std::max(1u, file.get_levels()), uint32_t(std::bit_width(std::max(file.get_width(), file.get_height())))); // no more than halving it gives, whatever it says
    for (uint32_t k = 0; k < levels; k++) {
        const uint32_t w = std::max(1u, file.get_width() >> k), h = std::max(1u, file.get_height() >> k);
        if (std::max(w, h) > largest) continue;
        const uint32_t units = out.blocks ? ((w + 3) / 4) * ((h + 3) / 4) : w * h;
        Bytes level(size_t(units) * (out.blocks ? 16 : 4));
        if (!file.transcode_image_level(k, 0, 0, level.data(), units, out.blocks ? basist::transcoder_texture_format::cTFBC7_RGBA : basist::transcoder_texture_format::cTFRGBA32)) throw std::runtime_error(name + " is damaged");
        if (out.levels.empty()) out.width = w, out.height = h;
        out.levels.push_back(std::move(level));
    }
    if (out.levels.empty()) throw std::runtime_error(name + " is larger than this graphics card has textures");
    return out;
}
} // namespace soupy
