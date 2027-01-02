# Fill gaps by Laplace's equation: design

**Why:** Fill gaps grew the colors around a gap into it a pixel at a time. In wide gaps that left streaks, and hard borders where the colors from two sides met.
It was also a step of its own after Blend seams, which already solves for colors over the whole picture.

## What it does

- **Gaps' colors are the solution of Laplace's equation** between the colors around them: smooth inside, and the same as the quads' at their edges, after those
  are blended.
- **It's part of Blend seams' equation.** That one takes away the steps of color that the quads' own gradients don't explain, and holds each pixel near its own color. In a gap no
  quad explains any step, and there's no color to hold on to, so what's left of the equation there is Laplace's.
- **Quads don't give way to gaps.** They're solved first, and the gaps after them with the result at their edges. In one go, a gap would pull the colors of the quads on its two sides
  toward each other.
- **In every frame**, as before. While the camera moves, or with Blend seams at 0, only the gaps are solved, between the quads' colors as they are.
- **Which gaps are filled hasn't changed**: those up to about twice the setting wide. What's covered grows by that many pixels and shrinks again, and what's then covered is filled.
  The scene's outer edges stay, and so do wider holes. The equation is solved for every empty pixel, as some of what's filled touches nothing that's covered.
- **A file's blur comes after the fill**, as it comes after the blend. It came before, so the pixels at a gap's edge are now blurred with the gap's colors, and not only with the quads'.
  What's dithered while the camera moves is blurred first, as until then its holes can't be told from gaps.
- At 0 the picture is the same, byte for byte, as it was.
- On the page with WebGL2, which has no Blend seams, the gaps are solved in the same way by fragment shaders.

## How

Multigrid V-cycles on the solver's own levels, as for the blend. For the gaps, the weight between two empty pixels is 1, and a covered pixel beside an empty one adds 1 to
what holds it and its color to the right side. Starting from nothing takes many cycles, so there's a first guess: the means of what's covered, at half the size, half of that, and so on,
then back up, interpolated where there are none. Two cycles go on from it.

Without the cycles, that guess alone looks smooth but is far from the solution: by 20 to 37 of 255 on average in a strip of sky, in a prototype.

It needs no texture that Blend seams doesn't have. With Blend seams at 0 it does need those, about 55 MB at 1920 × 1080. Without room for them, gaps stay.

## Checks

- `render` and `node tests/fill-gaps.mjs` compare a hole, a strip along the picture's edge and narrow gaps with Laplace's equation solved by many steps of relaxation: within 3 (on the page 4)
  of 255 at most, and 1 (1.5) on average. What's covered stays the same, and so do wider holes and outer edges.
