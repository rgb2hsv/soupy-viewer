#include "zip.hpp"

#include <zlib.h>

#include <cstring>

namespace soupy
{
namespace
{
uint32_t u16(const uint8_t *p) { return uint32_t(p[0] | p[1] << 8); }
uint32_t u32(const uint8_t *p) { return u16(p) | u16(p + 2) << 16; }
} // namespace

struct ZipReader::Inflater {
    z_stream stream{};
    Bytes out = Bytes(1 << 18);
    ByteSpan in;
    bool done = false;
    Inflater()
    {
        if (inflateInit2(&stream, -MAX_WBITS) != Z_OK) throw std::runtime_error("Out of memory");
    }
    ~Inflater() { inflateEnd(&stream); }
};

ZipReader::ZipReader(ByteSource &s) : source(s) {}
ZipReader::~ZipReader() = default;

std::runtime_error ZipReader::isShort() const { return std::runtime_error(source.name + " is cut short: it ends after " + source.soFar()); }

bool ZipReader::next()
{
    if (open) while (!chunk().empty()) {}
    open = false;
    constexpr uint32_t Local = 0x04034b50, Directory = 0x02014b50, End = 0x06054b50;
    const ByteSpan start = source.peek(30);
    if (start.size() < 4) throw isShort();
    const uint32_t signature = u32(start.data());
    if (signature == Directory || signature == End) { // every file has come
        do source.take(source.held());
        while (source.more());
        return false;
    }
    if (signature != Local) throw std::runtime_error(source.name + " is damaged: a file of its zip doesn't begin where the one before it ends");
    if (start.size() < 30) throw isShort();
    const uint32_t flags = u16(&start[6]), method = u16(&start[8]), packed = u32(&start[18]), nameLength = u16(&start[26]), size = 30 + nameLength + u16(&start[28]);
    if (source.peek(size).size() < size) throw isShort();
    const ByteSpan header = source.take(size);
    file.assign(reinterpret_cast<const char *>(header.data()) + 30, nameLength);
    const std::string own = source.name + "'s " + file;
    if (flags & 1) throw std::runtime_error(own + " is encrypted");
    if (method != 0 && method != 8) throw std::runtime_error(own + format(" is compressed in a way this viewer can't read (method %u)", method));
    if (packed == 0xffffffff) throw std::runtime_error(own + " is too large for this viewer");
    open = true;
    described = flags & 8;
    deflated = method == 8;
    left = packed;
    passed = 0;
    inflater = deflated ? std::make_unique<Inflater>() : nullptr;
    return true;
}

// The file's bytes as the zip has them. One whose size wasn't known when its header was written has it after them, in a descriptor: a signature,
// a checksum, and its size packed and unpacked. The signature could be in the file too, but not with the size that's come so far.
ByteSpan ZipReader::raw()
{
    if (!open) return {};
    if (!described) {
        if (!left) {
            open = false;
            return {};
        }
        if (!source.held() && !source.more()) throw isShort();
        const ByteSpan chunk = source.take(size_t(std::min<uint64_t>(left, source.held())));
        left -= chunk.size();
        return chunk;
    }
    for (;;) {
        const ByteSpan held = source.holding();
        size_t sure = held.size();
        bool ends = false;
        for (size_t at = 0; at < held.size(); at++) {
            const auto *p = static_cast<const uint8_t *>(std::memchr(held.data() + at, 0x50, held.size() - at));
            if (!p) break;
            at = size_t(p - held.data());
            if (at + 16 > held.size()) { // not all here to tell
                sure = at;
                break;
            }
            if (u32(p) != 0x08074b50 || u32(p + 8) != uint32_t(passed + at)) continue;
            sure = at;
            ends = true;
            break;
        }
        if (sure) {
            passed += sure;
            return source.take(sure);
        }
        if (ends) {
            source.take(16);
            open = false;
            return {};
        }
        if (!source.more()) throw isShort();
    }
}

ByteSpan ZipReader::chunk()
{
    if (!deflated) return raw();
    if (!inflater) return {};
    Inflater &i = *inflater;
    while (!i.done) {
        if (i.in.empty()) i.in = raw();
        const bool last = i.in.empty();
        i.stream.next_in = const_cast<Bytef *>(i.in.data());
        i.stream.avail_in = uInt(i.in.size());
        i.stream.next_out = i.out.data();
        i.stream.avail_out = uInt(i.out.size());
        const int result = inflate(&i.stream, Z_NO_FLUSH);
        i.in = i.in.subspan(i.in.size() - i.stream.avail_in);
        const size_t made = i.out.size() - i.stream.avail_out;
        if (result == Z_STREAM_END) {
            i.done = true;
            while (!raw().empty()) {} // nothing, but for a descriptor
        } else if ((result != Z_OK && result != Z_BUF_ERROR) || (last && !made)) throw std::runtime_error(source.name + "'s " + file + " is damaged");
        if (made) return {i.out.data(), made};
    }
    return {};
}

Bytes ZipReader::gather()
{
    Bytes out;
    if (!described && !deflated) out.reserve(size_t(left));
    for (ByteSpan c = chunk(); !c.empty(); c = chunk()) out.insert(out.end(), c.begin(), c.end());
    return out;
}

Bytes gunzip(ByteSpan packed)
{
    z_stream s{};
    if (inflateInit2(&s, 16 + MAX_WBITS) != Z_OK) throw std::runtime_error("Out of memory");
    Bytes out(std::max<size_t>(1 << 16, packed.size() * 2));
    size_t made = 0;
    int result = Z_OK;
    s.next_in = const_cast<Bytef *>(packed.data());
    for (size_t in = packed.size(); result == Z_OK;) { // in parts, as zlib counts in 32 bits
        constexpr size_t Most = 1 << 30;
        const size_t given = s.avail_in = uInt(std::min(in, Most));
        if (made == out.size()) out.resize(out.size() * 2);
        const size_t room = s.avail_out = uInt(std::min(out.size() - made, Most));
        s.next_out = out.data() + made;
        result = inflate(&s, Z_NO_FLUSH);
        in -= given - s.avail_in;
        made += room - s.avail_out;
    }
    inflateEnd(&s);
    if (result != Z_STREAM_END) throw std::runtime_error("damaged"); // zlib checks its checksum and size
    out.resize(made);
    return out;
}

// The name of a zip's first file.
static std::string firstFile(ByteSource &source)
{
    ByteSpan start = source.peek(30);
    if (start.size() < 30) return "";
    const size_t length = u16(&start[26]);
    start = source.peek(30 + length);
    return std::string(reinterpret_cast<const char *>(start.data()) + 30, start.size() - 30);
}

bool isZply(ByteSource &source) { return endsWith(lower(source.name), ".zply") || endsWith(lower(firstFile(source)), ".ply"); }

std::string flatFormatOf(ByteSource &source)
{
    const std::string first = firstFile(source);
    for (const std::string f : {"2dgs", "gstex", "texgs", "bbsplat"}) if (endsWith(lower(source.name), "." + f)) return f;
    for (const std::string f : {"2dgs", "gstex", "texgs", "bbsplat"}) if (first == f + ".json") return f;
    return "";
}

Bytes unzipPly(ByteSource &source, FindTexture &find)
{
    Bytes ply;
    bool found = false;
    std::string folder;
    std::vector<Picture> pictures;
    ZipReader zip(source);
    while (zip.next()) {
        if (zip.file.starts_with("__MACOSX/")) continue;
        const std::string name = zip.file;
        if (isPicture(name)) pictures.push_back({name, zip.gather()});
        if (found || !endsWith(lower(name), ".ply")) continue;
        ply = zip.gather();
        folder = name.substr(0, name.rfind('/') + 1);
        found = true;
    }
    if (!found) throw std::runtime_error(source.name + " holds no .ply");
    find = texturesAmong(std::move(pictures), folder);
    return ply;
}
} // namespace soupy
