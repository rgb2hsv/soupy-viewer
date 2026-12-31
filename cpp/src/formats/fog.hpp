#pragma once
// What soups of every kind say about how they're drawn: their blur and their fog's falloff.
#include "../util.hpp"

namespace soupy
{
// The Gaussian blur, in pixels, that a soup was trained to be drawn with, from its file's info: 0 if it doesn't say.
constexpr double MostPictureBlur = 4;
inline double pictureBlurOf(double value) { return value > 0 ? std::min(value, MostPictureBlur) : 0; }
inline void addPictureBlurRow(Rows &rows, double pixels)
{
    if (pixels > 0) rows.emplace_back("Blur", shortest(std::round(pixels * 100) / 100) + " px, as trained");
}
inline std::string falloffOf(double exponent, bool centered) { return centered ? "centered on the edges" : exponent == 0 ? "smoothstep" : "exponent " + shortest(exponent); }

// The moments of a soup's fog density, by its exponent. 0 is a smoothstep, SmoothReach (2.6) sigmas wide.
inline std::array<double, 3> fogMoments(double n)
{
    const double r = 2.6;
    if (n == 0) return {r * Pi / 6, r * r / 6, r * r * r * Pi / 40};
    std::array<double, 3> j;
    for (int k = 1; k <= 3; k++) j[size_t(k - 1)] = std::pow(2, k / n) * std::tgamma(k / n) / n;
    return j;
}
// How far a quad's edges fade next to the most any of the scene's do, for the shader: 1/16 for each halving, below 1, on top of the front's rows of
// cells in poly.
inline float fadePart(double halvings) { return float(std::clamp(halvings / 16, 0.0, 0.999)); }
inline std::string sigmaText(double least, double most) { return most > least * 1.0001 ? precise(least, 3) + " to " + precise(most, 3) + ", each quad its own" : precise(most, 3); }
} // namespace soupy
