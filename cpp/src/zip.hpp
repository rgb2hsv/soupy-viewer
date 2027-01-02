#pragma once
// Zips, read from the start as they come, so their files can be used before the rest is there. And gzip.
#include "bytes.hpp"
#include "formats/textures.hpp"

namespace soupy
{
// Gives each file in the order they're in. A zip's directory, at its end, isn't needed: each file has a header of its own.
class ZipReader
{
  public:
    explicit ZipReader(ByteSource &source);
    ~ZipReader();
    ZipReader(const ZipReader &) = delete;
    ZipReader &operator=(const ZipReader &) = delete;
    // The next file, past what wasn't read of the one before it; false after the last.
    bool next();
    std::string file;
    // More of the file's unpacked bytes, good until the next call; empty at its end.
    ByteSpan chunk();
    Bytes gather(); // the whole of it

  private:
    ByteSpan raw();
    std::runtime_error isShort() const;
    ByteSource &source;
    struct Inflater;
    std::unique_ptr<Inflater> inflater;
    bool open = false, described = false, deflated = false;
    uint64_t left = 0, passed = 0; // bytes still packed, or for one with a descriptor, those that have been read
};

// A gzip's contents. Throws if it's damaged or cut short.
Bytes gunzip(ByteSpan packed);

// Whether a zip is a zipped PLY (.zply), and which splats it has: "2dgs", 2D Gaussian Splatting's, "gstex", GStex's, "texgs", Texture-GS's, "bbsplat", BBSplat's, or "". By its name or
// by its first file's. Any other zip is a .zsoup.
bool isZply(ByteSource &source);
std::string flatFormatOf(ByteSource &source);
// The .ply's bytes: the first's, if there are several. And what finds its textures among the zip's pictures. What else is in the zip is passed over.
Bytes unzipPly(ByteSource &source, FindTexture &find);
} // namespace soupy
