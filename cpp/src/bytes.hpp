#pragma once
// A file's bytes as they come: from a download, a disk or memory.
#include "util.hpp"

#include <memory>
#include <span>

namespace soupy
{
using Bytes = std::vector<uint8_t>;
using ByteSpan = std::span<const uint8_t>;

class ByteSource
{
  public:
    std::string name;
    uint64_t total = 0;                         // how many there are, or 0 if that isn't known
    std::string verb = "Reading";               // what's happening: Downloading or Reading
    std::function<void(ByteSource &)> progress; // called as they come; stops the file by throwing
    std::function<Bytes(const std::string &uri)> other; // a file beside this one, by its URI there, or null for what has none
    uint64_t got = 0;
    bool ended = false;

    virtual ~ByteSource() = default;
    // Waits for more bytes, after those held; false at the end.
    bool more();
    size_t held() const { return buffer.size() - at; }
    // The next n bytes, or as many as there are, left where they are. Good until the next call to more(), peek() or all().
    ByteSpan peek(size_t n);
    ByteSpan holding() const { return {buffer.data() + at, held()}; }
    // The next n bytes, which have to be held. Good until the next call too.
    ByteSpan take(size_t n);
    // All that's left.
    Bytes all();
    std::string soFar() const;

  protected:
    // Up to n bytes into out; 0 at the end.
    virtual size_t read(uint8_t *out, size_t n) = 0;

  private:
    Bytes buffer;
    size_t at = 0;
};

std::unique_ptr<ByteSource> fromMemory(Bytes bytes, std::string name);
std::unique_ptr<ByteSource> fromDisk(const std::string &path, std::string name);
// By running curl, which has to be installed. Only http and https. `waiting` is called while there's nothing yet: it stops it by throwing.
std::unique_ptr<ByteSource> fromUrl(const std::string &url, std::string name, std::function<void()> waiting = nullptr);
bool isUrl(std::string_view place);
// A file on a disk or at a URL.
std::unique_ptr<ByteSource> openSource(const std::string &place, std::string name, std::function<void()> waiting = nullptr);

// A URL's part with its %20s decoded.
std::string unescaped(std::string_view s);
// The end of a path or a URL, without its query, and with its %20s decoded if it's a URL.
std::string nameOf(const std::string &place);
// A file by its path from another's folder.
std::string beside(const std::string &place, const std::string &file);
// What a URI is in a file at a URL, as browsers have it, but for its #.
std::string resolved(const std::string &url, const std::string &uri);
} // namespace soupy
