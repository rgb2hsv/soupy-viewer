#pragma once
// Another program, and what it writes to its standard output.
#include <cstddef>
#include <memory>
#include <string>
#include <vector>

namespace soupy
{
class Process
{
  public:
    // Looked for on the PATH. No shell sees the arguments. Throws if it doesn't start.
    explicit Process(const std::vector<std::string> &command);
    ~Process(); // ends it
    Process(const Process &) = delete;
    // Some of its output, up to n bytes, once there's some: false if there's none within so many milliseconds. 0 bytes are its end.
    bool read(void *out, size_t n, int ms, size_t &got);
    int wait(); // for its end: its exit code

  private:
    struct Handles;
    std::unique_ptr<Handles> own;
};
} // namespace soupy
