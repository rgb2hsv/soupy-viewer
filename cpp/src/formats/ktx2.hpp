#pragma once
// KTX2 textures, as glTF has them (KHR_texture_basisu): Basis Universal's ETC1S or UASTC, turned into what the graphics card reads.
#include "../model.hpp"

namespace soupy
{
bool isKtx2(ByteSpan bytes);
// As BC7's blocks if the card reads them, or as pixels. Levels wider or higher than `largest` are left out.
TextureImage decodeKtx2(ByteSpan bytes, bool bc7, uint32_t largest, const std::string &name);
} // namespace soupy
