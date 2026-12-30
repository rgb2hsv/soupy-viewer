#pragma once
// Half floats (IEEE 754 binary16).
#include <bit>
#include <cmath>
#include <cstdint>
#include <limits>

namespace soupy
{
inline double fromHalf(uint32_t h)
{
    const int e = int(h >> 10 & 31);
    const uint32_t m = h & 1023;
    const double sign = h & 0x8000 ? -1 : 1;
    if (e == 0) return sign * std::ldexp(double(m), -24);
    if (e == 31) return m ? std::numeric_limits<double>::quiet_NaN() : sign * std::numeric_limits<double>::infinity();
    return sign * std::ldexp(1 + m / 1024.0, e - 15);
}
// Rounding to nearest.
inline uint16_t toHalf(double v)
{
    const uint32_t x = std::bit_cast<uint32_t>(float(v)), sign = x >> 16 & 0x8000, m = x & 0x7fffff;
    const int whole = int(x >> 23 & 0xff), e = whole - 112;
    if (whole == 0xff) return uint16_t(sign | 0x7c00 | (m ? 0x200 : 0));
    if (e >= 31) return uint16_t(sign | 0x7c00);
    if (e <= 0) return uint16_t(e < -10 ? sign : sign | (((m | 0x800000) >> (1 - e)) + 0x1000) >> 13);
    return uint16_t(sign | (uint32_t(e << 10) + ((m + 0x1000) >> 13)));
}
} // namespace soupy
