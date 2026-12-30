#pragma once
// What everything here uses.
#include "pool.hpp"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <functional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace soupy
{
using Vec3 = std::array<double, 3>;
using Mat3 = std::array<double, 9>; // by rows

inline Vec3 operator-(const Vec3 &a, const Vec3 &b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
inline Vec3 operator+(const Vec3 &a, const Vec3 &b) { return {a[0] + b[0], a[1] + b[1], a[2] + b[2]}; }
inline Vec3 operator*(const Vec3 &a, double s) { return {a[0] * s, a[1] * s, a[2] * s}; }
inline double dot(const Vec3 &a, const Vec3 &b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
inline Vec3 cross(const Vec3 &a, const Vec3 &b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
inline double length(const Vec3 &a) { return std::hypot(a[0], a[1], a[2]); }
inline Vec3 unit(const Vec3 &a) { return a * (1 / length(a)); }
inline Vec3 row(const Mat3 &m, int r) { return {m[size_t(r) * 3], m[size_t(r) * 3 + 1], m[size_t(r) * 3 + 2]}; }

constexpr double Pi = 3.14159265358979323846;

// A box around something's middle, and how far across it is.
struct Bounds {
    Vec3 low{}, high{}, mid{};
    double size = 1;
};

// Milliseconds since the program started.
inline double nowMs()
{
    static const auto start = std::chrono::steady_clock::now();
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
}

using Rows = std::vector<std::pair<std::string, std::string>>; // the panel's: a name and a value

template <class... A>
std::string format(const char *f, A... a)
{
    const int n = std::snprintf(nullptr, 0, f, a...);
    std::string s(size_t(n) + 1, '\0');
    std::snprintf(s.data(), s.size(), f, a...);
    s.pop_back();
    return s;
}
std::string megabytes(double bytes);       // 1.23 MB
std::string grouped(uint64_t n);           // 1,234,567
std::string precise(double v, int digits); // so many significant digits
std::string shortest(double v);            // without zeros at its end
std::string lower(std::string s);
// Paths are in UTF-8 here, whatever the system has them in.
std::filesystem::path pathOf(const std::string &text);
std::string textOf(const std::filesystem::path &path);
bool endsWith(std::string_view s, std::string_view end);
} // namespace soupy
