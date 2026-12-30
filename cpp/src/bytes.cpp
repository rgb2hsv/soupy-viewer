#include "bytes.hpp"

#include "process.hpp"

#include <cctype>
#include <cstdlib>
#include <cstring>
#include <fstream>

namespace soupy
{
bool ByteSource::more()
{
    if (ended) return false;
    constexpr size_t Chunk = 1 << 20;
    // What's been taken goes, once it's most of what's here.
    if (at == buffer.size()) buffer.clear(), at = 0;
    else if (at > Chunk && at > buffer.size() / 2) buffer.erase(buffer.begin(), buffer.begin() + std::ptrdiff_t(at)), at = 0;
    const size_t before = buffer.size();
    buffer.resize(before + Chunk);
    size_t n = 0;
    try {
        n = read(buffer.data() + before, Chunk);
    } catch (const std::runtime_error &e) { // not what stops it on purpose
        buffer.resize(before);
        throw std::runtime_error(verb + " " + name + " stopped after " + soFar() + " (" + e.what() + ")");
    }
    buffer.resize(before + n);
    got += n;
    ended = n == 0;
    if (progress) progress(*this);
    return !ended;
}

ByteSpan ByteSource::peek(size_t n)
{
    while (held() < n && more()) {}
    return {buffer.data() + at, std::min(n, held())};
}

ByteSpan ByteSource::take(size_t n)
{
    const ByteSpan out(buffer.data() + at, n);
    at += n;
    return out;
}

Bytes ByteSource::all()
{
    Bytes out;
    out.reserve(size_t(std::max<uint64_t>(total, held())));
    do {
        const ByteSpan chunk = take(held());
        out.insert(out.end(), chunk.begin(), chunk.end());
    } while (more());
    return out;
}

std::string ByteSource::soFar() const
{
    return total > got ? format("%.2f of ", double(got) / (1 << 20)) + megabytes(double(total)) : megabytes(double(got));
}

namespace
{
class Memory : public ByteSource
{
  public:
    explicit Memory(Bytes b) : bytes(std::move(b)) { total = bytes.size(); }

  protected:
    size_t read(uint8_t *out, size_t n) override
    {
        n = std::min(n, bytes.size() - next);
        if (n) std::memcpy(out, bytes.data() + next, n);
        next += n;
        return n;
    }

  private:
    Bytes bytes;
    size_t next = 0;
};

class Disk : public ByteSource
{
  public:
    explicit Disk(const std::string &path)
    {
        std::error_code failed;
        const std::filesystem::path at = pathOf(path);
        if (std::filesystem::is_directory(at, failed)) throw std::runtime_error(path + " is a folder");
        if (!std::filesystem::exists(at, failed)) throw std::runtime_error(path + " isn't there");
        file.open(at, std::ios::binary);
        if (!file) throw std::runtime_error(path + " can't be read");
        const auto size = std::filesystem::file_size(at, failed);
        total = failed ? 0 : size;
    }

  protected:
    size_t read(uint8_t *out, size_t n) override
    {
        if (!file) return 0;
        file.read(reinterpret_cast<char *>(out), std::streamsize(n));
        if (file.bad()) throw std::runtime_error("it can't be read");
        return size_t(file.gcount());
    }

  private:
    std::ifstream file;
};

// curl's output: each answer's headers, then the last one's body. (Windows has it since version 10.)
class Download : public ByteSource
{
  public:
    Download(const std::string &address, std::function<void()> whileWaiting) : url(address), waiting(std::move(whileWaiting))
    {
        verb = "Downloading";
        try {
            curl = std::make_unique<Process>(std::vector<std::string>{"curl", "--silent", "--location", "--include", "--proto", "=http,https", "--proto-redir", "=http,https", "--", url});
        } catch (const std::exception &e) {
            throw std::runtime_error(url + ": curl, which downloads it, didn't start (" + e.what() + ")");
        }
        readHeaders();
    }

  protected:
    size_t read(uint8_t *out, size_t n) override
    {
        if (!early.empty()) {
            n = std::min(n, early.size());
            std::memcpy(out, early.data(), n);
            early.erase(0, n);
            return n;
        }
        const size_t r = raw(out, n);
        if (r) return r;
        if (const int code = curl->wait()) throw std::runtime_error(format("curl's error %d", code));
        return 0;
    }

  private:
    size_t raw(void *out, size_t n)
    {
        size_t r = 0;
        while (!curl->read(out, n, 100, r)) if (waiting) waiting();
        return r;
    }
    void readHeaders()
    {
        char chunk[4096];
        for (;;) {
            size_t end;
            while ((end = early.find("\r\n\r\n")) == std::string::npos) {
                const size_t r = raw(chunk, sizeof chunk);
                if (!r || early.size() > (1 << 20)) throw std::runtime_error(url + " didn't answer");
                early.append(chunk, r);
            }
            const std::string head = early.substr(0, end + 2);
            early.erase(0, end + 4);
            const size_t space = head.find(' ');
            const int status = space == std::string::npos ? 0 : std::atoi(head.c_str() + space);
            const std::string low = lower(head);
            // A redirect, 100 Continue or a proxy's answer to CONNECT: another one comes.
            if (status < 200 || (status >= 300 && status < 400) || low.find(" connection established\r\n") != std::string::npos) continue;
            if (status != 200) throw std::runtime_error(url + ": " + head.substr(space + 1, head.find("\r\n") - space - 1));
            const size_t length = low.find("\r\ncontent-length:");
            if (length != std::string::npos) total = std::strtoull(low.c_str() + length + 17, nullptr, 10);
            return;
        }
    }
    std::string url, early;
    std::function<void()> waiting;
    std::unique_ptr<Process> curl;
};
} // namespace

std::unique_ptr<ByteSource> fromMemory(Bytes bytes, std::string name)
{
    auto s = std::make_unique<Memory>(std::move(bytes));
    s->name = std::move(name);
    return s;
}

std::unique_ptr<ByteSource> fromDisk(const std::string &path, std::string name)
{
    auto s = std::make_unique<Disk>(path);
    s->name = std::move(name);
    return s;
}

std::unique_ptr<ByteSource> fromUrl(const std::string &url, std::string name, std::function<void()> waiting)
{
    auto s = std::make_unique<Download>(url, std::move(waiting));
    s->name = std::move(name);
    return s;
}

bool isUrl(std::string_view place) { return place.starts_with("http://") || place.starts_with("https://"); }

std::unique_ptr<ByteSource> openSource(const std::string &place, std::string name, std::function<void()> waiting)
{
    return isUrl(place) ? fromUrl(place, std::move(name), std::move(waiting)) : fromDisk(place, std::move(name));
}

std::string nameOf(const std::string &place)
{
    if (!isUrl(place)) return textOf(pathOf(place).filename());
    std::string s = place.substr(0, place.find_first_of("?#"));
    return unescaped(s.substr(s.rfind('/') + 1));
}

std::string unescaped(std::string_view s)
{
    std::string out;
    for (size_t i = 0; i < s.size(); i++) {
        if (s[i] == '%' && i + 2 < s.size() && std::isxdigit(uint8_t(s[i + 1])) && std::isxdigit(uint8_t(s[i + 2]))) {
            out += char(std::stoi(std::string(s.substr(i + 1, 2)), nullptr, 16));
            i += 2;
        } else out += s[i];
    }
    return out;
}

std::string beside(const std::string &place, const std::string &file)
{
    if (!isUrl(place)) return textOf((pathOf(place).parent_path() / pathOf(file)).lexically_normal());
    std::string encoded;
    for (const char c : file) encoded += std::isalnum(uint8_t(c)) || (c && std::strchr("-_.~/", c)) ? std::string(1, c) : format("%%%02X", uint8_t(c));
    const std::string own = place.substr(0, place.find_first_of("?#"));
    return own.substr(0, own.rfind('/') + 1) + encoded;
}

std::string resolved(const std::string &url, const std::string &uri)
{
    std::string encoded; // what an address can't have, as spaces; what's written with % is so already
    for (const char c : uri.substr(0, uri.find('#'))) encoded += uint8_t(c) > ' ' && uint8_t(c) < 0x7f && !std::strchr("\"<>\\^`{|}", c) ? std::string(1, c) : format("%%%02X", uint8_t(c));
    if (isUrl(uri)) return encoded;
    const std::string own = url.substr(0, url.find_first_of("?#"));
    const size_t host = own.find("://") + 3, path = std::min(own.find('/', host), own.size());
    if (encoded.starts_with("//")) return own.substr(0, host - 2) + encoded;
    if (encoded.starts_with("/")) return own.substr(0, path) + encoded;
    if (encoded.starts_with("?")) return own + encoded;
    return (path == own.size() ? own + "/" : own.substr(0, own.rfind('/') + 1)) + encoded;
}
} // namespace soupy
