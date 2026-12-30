#include "util.hpp"

namespace soupy
{
std::string megabytes(double bytes) { return format("%.2f MB", bytes / (1 << 20)); }

std::string grouped(uint64_t n)
{
    std::string s = std::to_string(n);
    for (int at = int(s.size()) - 3; at > 0; at -= 3) s.insert(size_t(at), ",");
    return s;
}

std::string precise(double v, int digits)
{
    if (v == 0 || !std::isfinite(v)) return format("%.*f", digits - 1, v);
    const double a = std::abs(v);
    if (a < 1e-6 || a >= std::pow(10, digits)) return format("%.*e", digits - 1, v);
    const std::string rounded = format("%.*e", digits - 1, a); // whose exponent is the one after rounding: 0.00999999 is 0.0100
    return format("%.*f", std::max(0, digits - 1 - std::stoi(rounded.substr(rounded.find('e') + 1))), v);
}

std::string shortest(double v)
{
    std::string s = format("%.4f", v);
    while (s.back() == '0') s.pop_back();
    if (s.back() == '.') s.pop_back();
    return s;
}

std::string lower(std::string s)
{
    for (char &c : s) c = char(c >= 'A' && c <= 'Z' ? c + 32 : c);
    return s;
}

std::filesystem::path pathOf(const std::string &text) { return std::filesystem::path(std::u8string(text.begin(), text.end())); }
std::string textOf(const std::filesystem::path &path)
{
    const std::u8string s = path.u8string();
    return {s.begin(), s.end()};
}

bool endsWith(std::string_view s, std::string_view end) { return s.size() >= end.size() && s.substr(s.size() - end.size()) == end; }
} // namespace soupy
