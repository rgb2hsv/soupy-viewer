#pragma once
// The file formats, and which one a file is.
#include "../bytes.hpp"
#include "../scene.hpp"

namespace soupy
{
struct Metadata;

// Reads a file of any kind: a scene goes to `sink`. Cameras, or a scene's metadata, are what it gives; else null.
std::shared_ptr<Metadata> loadFile(ByteSource &source, Sink &sink);

void loadZsoup(ByteSource &source, Sink &sink);
std::shared_ptr<Scene> loadPly(ByteSpan bytes, const std::string &name);
void loadSpz(Bytes bytes, const std::string &name, Sink &sink);
std::shared_ptr<Scene> loadMlod(ByteSpan bytes, const std::string &name);
// Whether it's glTF, and one, with the files beside it from `source.other`.
bool isGltf(ByteSpan bytes, const std::string &name);
std::shared_ptr<Scene> loadGltf(ByteSpan bytes, ByteSource &source, Sink &sink);
std::shared_ptr<Metadata> loadCameras(ByteSpan bytes, const std::string &name);
std::shared_ptr<Metadata> loadCalibration(ByteSpan bytes, const std::string &name);
} // namespace soupy
