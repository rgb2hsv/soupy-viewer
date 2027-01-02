# Ignore background and fill gaps: design

**Since 2027-01-01** the colors come from Laplace's equation instead ([its design](2027-01-01-laplace-fill-design.md)). Growing and shrinking only say which gaps to fill.

**Why:** the background shows between springls and through those that cover a pixel only partly, so a view doesn't look like
a finished surface.

## What it does

- **Ignore background**, a checkbox, on at first: a springl pixel's color is divided by its coverage and drawn opaque, so the
  background shows only where there are no springls. Off, springls show over the background, as they were trained over black.
- **Fill gaps**, a slider from 0 (off) to 64 screen pixels, 12 at first: the radius. Once the camera has been still for 150 ms,
  empty gaps up to about twice the radius wide take the colors around them. The scene's outer edges stay where they are.
- A camera move, a resize or Orbit takes the fill away until the view is still again, unless **Fill while moving**, a checkbox,
  off at first, is on: then every frame is filled. Other settings keep the fill. Save PNG has it.
- The capture's cameras aren't filled over, and their colors don't spread.
- No fill with Wireframe or Outline cells, which are for looking at the springls themselves.
- These controls are for springls only. WebGPU and WebGL2 alike; WebGL2 without float targets keeps no coverage, so they're disabled.

Not covered: a gap that shows a farther surface isn't empty, so it isn't filled. Space narrower than the radius between the
scene and the screen's edge counts as a gap.

## How

- The float target starts at 0, so its alpha ends as the coverage, and the background comes in at the end. The cameras' lines
  write an alpha of 2, so where they show, alpha stays above 1. Coverage below 0.02 counts as empty.
- Seed: every covered pixel, in its springls' own color. Grow, radius times: an empty pixel takes the mean of its filled
  neighbors (left, right, up, down), one L1 step. Shrink, radius times: a filled pixel next to an empty one empties. That
  never reaches a seed, since what is left empty is farther than the radius from every seed.

Spreading without shrinking, as texture padding does, is simpler, but every outline would grow by the radius.

## Measured

Mean absolute error (0 to 255) against the garden's photos at four cameras, over black:

| | Ignore background off | On |
|---|---|---|
| The whole scene | 11.0 | 14.1 |
| Pixels a quarter to half covered | 10.4 | 40.2 |

Training leaves dark areas such as the hedge partly transparent over black, so they get lighter when the background is ignored.
Pixels the fill reaches go from 46.9 without it to 32.3.
