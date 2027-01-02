#pragma once
// The file formats, and which one a file is.
#include "../bytes.hpp"
#include "../scene.hpp"
#include "textures.hpp"

namespace soupy
{
struct Metadata;

// Reads a file of any kind: a scene goes to `sink`. Cameras, or a scene's metadata, are what it gives; else null. `find` finds a mesh's textures, unless
// it's in a .zply, which has them.
std::shared_ptr<Metadata> loadFile(ByteSource &source, Sink &sink, const FindTexture &find = nullptr);

void loadZsoup(ByteSource &source, Sink &sink);
std::shared_ptr<Scene> loadPly(ByteSpan bytes, const std::string &name, const FindTexture &find = nullptr);
void loadSpz(Bytes bytes, const std::string &name, Sink &sink);
void loadFlat(ByteSource &source, const std::string &format, Sink &sink); // a .2dgs, .gstex, .texgs or .bbsplat, as flatFormatOf() says
std::shared_ptr<Scene> loadMlod(ByteSpan bytes, const std::string &name);
// Whether it's glTF, and one, with the files beside it from `source.other`.
bool isGltf(ByteSpan bytes, const std::string &name);
std::shared_ptr<Scene> loadGltf(ByteSpan bytes, ByteSource &source, Sink &sink);
// Whether it's OpenVDB's, and one's grids. showGrid makes another of them the scene's.
bool isVdb(ByteSpan bytes);
std::shared_ptr<Scene> loadVdb(ByteSpan bytes, const std::string &name, Sink &sink);
void showGrid(Scene &s, size_t which);
std::shared_ptr<Metadata> loadCameras(ByteSpan bytes, const std::string &name);
std::shared_ptr<Metadata> loadCalibration(ByteSpan bytes, const std::string &name);
} // namespace soupy
