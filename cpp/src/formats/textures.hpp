#pragma once
// The pictures on a mesh: which ones its PLY names ("comment TextureFile"), and finding them.
#include "../bytes.hpp"
#include "../scene.hpp"

#include <optional>

namespace soupy
{
struct Picture {
    std::string name; // or its path, in a zip
    Bytes bytes;
};
// Finds a texture by the name that a mesh has for it, which is empty if it has none; nothing if there's no such file. Any thread may call it.
using FindTexture = std::function<std::optional<Picture>(const std::string &)>;

bool isPicture(const std::string &name); // by its name: a .png, .jpg, .jpeg or .webp
// Looks among files that came with the mesh: by a path from the mesh's folder, or else by name alone, as exporters may write where it was on their
// disk. For a mesh that names none, it's the only one there is.
FindTexture texturesAmong(std::vector<Picture> files, std::string folder = "");
// A texture's path from its mesh's folder. One that leads out of it is only its name.
std::string withinFolder(const std::string &name);
// The end of a path, whichever way its slashes lean.
std::string endOf(const std::string &path);

// Decodes a mesh's textures, those that `find` finds, and makes the smaller copies of them. One that can't be read says so in its `problem`.
void findTextures(std::vector<Texture> &textures, const FindTexture &find);
// Says in the scene's rows which textures it has, and in its warning what's missing, if anything is.
void describeTextures(Scene &s);
} // namespace soupy
