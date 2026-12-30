# Blend seams: design

**Why:** seen away from where its photos were taken, the drjohnson example's walls and ceiling show the edges of their quads. Each quad adds one
view-dependent color to all of its texels, and neighbors' only agree near the photos. A Poisson blend in screen space takes those steps out.

## What it does

- **Blend seams**, a slider under Fill gaps for quads, from 0 (off) to 64, **20 at first**: how large a step of color between quads can be, out of 255,
  before it's taken for a real edge. The smaller a step is than that, the more of it goes. Its setting is `seams`, for metadata, `--set` and the library.
- **Only while the camera is still.** A drag, the keys, the wheel or Orbit takes it away, and it's back 150 ms after the camera stops, as what Adapt
  while moving leaves out is, or at once when the mouse or the keys are let go. So does what the panel changes of the view, and the window's size.
  Turning Adapt while moving off doesn't change that.
- What's inside a quad, its texels' colors, stays. So do steps as large as the setting or larger (the root mean square of the channels'), if they're there without
  the harmonics too. What the harmonics alone make is never an edge, as they add one color to all of a quad.
- A correction reaches about 48 of the screen's pixels where nothing is near, which is over whole quads, and 1 at a real edge. Those aren't settings.
- **A blended picture is blurred** afterwards by what its file says (`picture_blur`), as any other is.
- Only for quads, in the Color shading. Not with Wireframe or Outline cells. Save PNG, `--screenshot`, `--bench` and the library's pictures have it,
  as they're of a camera that's still.
- At 0 the picture is the same, byte for byte, and nothing more is drawn, nor allocated if it was never on. If the card has no room for it, the picture has its seams.

## Not goals

- The page with WebGL2, which has no compute shaders: its slider is off there, and its quads look as they did.
- Stray quads, such as the pale shards by the right-hand doorway, and the beam above it, which stays patchy.
- Training quads whose view-dependent colors agree, which would remove the cause.

It would be a failure if door edges, moldings or picture frames looked softer, or if the picture visibly
jumped each time the camera stops.

## Approaches

1. **Each quad's own gradients, then a screened Poisson solve (chosen).** Quads' colors blend with weights, so a pixel's change to the next is the
   quads' own gradients, blended, plus what comes from the weights changing: the seams. A texture inside a quad is
   never taken for a seam; detail made of many small quads can be, which is what the cutoff is for. It costs two more targets while quads are drawn.
2. Finding seams in the finished picture, as an edge-keeping blur does. Cheaper, but it can't tell a faint seam from faint texture.
3. Blending the view-dependent colors of neighboring quads in the scene. Closer to the cause, but it needs to know which quads are neighbors, and
   changes colors where the photos agree with them. It isn't the screen-space blend that was asked for.

Picked after a prototype: approach 1, with a cutoff of 20. On at first for every qsoup, and only while the camera is still, was decided on reading this. The first
build's corrections reached 4 pixels, which only softened the edges of patches that are 50 to 100 across, as on the wall around drjohnson's fireplace. So it had to reach
farther, for the low frequencies, and that took the changes below.

Blending the harmonics alone, with all the gradients of the base colors kept, was tried too. It made that wall worse: neighbors' base colors differ, and their harmonics made up for it.

## How

1. **Draw.** A variant of the quads' shader also writes how much the quad's own color changes to the pixel on the right and to the one below, and its color without
   the harmonics, each blended as its color is. A quad in one color, or whose atlas page isn't in yet, has no gradient.
2. **Seams.** The picture's own differences, less those gradients, each divided by its coverage. Only between two pixels that quads cover: not at gaps,
   nor where the capture's cameras show.
3. **What to keep.** An edge is some pixels wide, so its size is that of the steps around it added up, 3 pixels each way: in the picture or without the harmonics, whichever
   is smaller. The share of it that's kept goes smoothly from none, at 0, to all of it at the setting. Kept edges also get a weight near 0, so corrections don't leak over them.
4. **Solve** for a correction `d` whose gradient cancels the rest, and which stays near 0: the least of `w |∇d + R|² + h |d|²`, where `R` is what's to go. `h` is
   `1 / 48²`, and up to 1 more within 2 pixels of a kept edge: there one side's steps go and the other's stay, which would add up to a wrong color over a long way.
5. **Add** `d` times the coverage, before Fill gaps, which works on the result.

The solver is conjugate gradients, 2 steps, each led by one multigrid V-cycle with two damped Jacobi steps down and two up on each level. V-cycles by themselves were enough
at 4 pixels. At 48 they diverge where weights jump.

[Kazhdan and Hoppe's streaming multigrid](https://hhoppe.com/smg.pdf) solves the same kind of problem. Its B-spline elements need the same weight everywhere, which the
kept edges rule out. Its smoother steps between levels made errors larger here, so each coarse value goes to its four pixels as it is.

The prototype didn't use depth to find real edges, though the first proposal did. The size of the color step was enough, so this doesn't either.

### On the page

With WebGPU the page has the same passes (`docs/js/shaders/webgpu/seams.js`), setting and rules, and at the same size on the screen its blended pictures are within
0.05 of 255 of the desktop's on average, as those without the blend are. Its textures can't be read and written at once, so its two steps are written out: the first
direction is kept, the second goes where the right side was, and the last pass adds up both. As the page may blend quads in 32-bit floats, drawing one more frame with it takes
longer than on the desktop: 20 to 50 ms for the four examples, once when the camera stops.

## Measured with the prototype, whose corrections reached 4 pixels

30 views that the setting wasn't tuned on, 15 at photos and 15 between them, against the official 3DGS splats: only two of the photos were at hand. Splats
are smooth, which favors blending, so the two photos decided between 20 and the sweep's best, 30.

| | Off | 20 | 30 |
|---|---|---|---|
| SSIM, views between photos | | +0.0067 | +0.0085 |
| SSIM, views at photos | | +0.0030 | +0.0025 |
| Views that are better | | 30 of 30 | 29 of 30 |
| The two photos, PSNR | 35.80, 35.80 | 35.82, 35.82 | 35.74, 35.75 |
| Drawing at 1920 × 1080, RTX 5070 Laptop | 4.0 ms | 9.2 ms | 9.3 ms |

At 20 the solver's colors are within 2 steps of 255 of a fully converged solution. Over 12 small steps of the camera the picture shimmers no more than without it
(0.80 of 255 on average, against 0.85), so it could stay on while the camera moves if that's ever wanted.

## Measured as built

At 0 all four examples are the same as before the change. Drawing at 1920 × 1080 takes about 9 ms with it and 4 ms without, once when the camera stops: 2 for the three more targets, 1
to find the edges and 2 to solve. The pictures are within 1 of 255 of a converged solution's. Against each example's splats, at 5 photos and at 5 views moved and turned away from them (1000 × 660):

| SSIM, with the file's blur | At photos | Away from them | Views that are better |
|---|---|---|---|
| drjohnson | +0.0019 | +0.0053 | 10 of 10 |
| playroom | +0.0014 | +0.0029 | 10 of 10 |
| truck | +0.0055 | +0.0058 | 10 of 10 |
| garden | -0.0010 | -0.0005 | 1 of 10 |

The wall by the fireplace is 39.46 dB from the splats', against 38.56 without blending and 38.81 with corrections that reach 4 pixels. The two photos are 35.74 and 35.71 dB, against 35.80 without.

That's with the file's blur, which the quads were trained through. Leaving it out of blended pictures was tried: it sharpens them, and takes them farther from the photos, to 35.37 and 35.04 dB.

## Checks

- `render`: a small step between two quads shrinks by at least half, also 20 pixels from it; one above the setting, and the texels inside a quad, stay within 1 of 255; a large one of the harmonics' goes; off, other shadings
  and lines give the same bytes as before; the capture's cameras stay; resizing works.
- `render`: no blend while the camera moves, with Adapt on or off, and one more draw with it once it stops. Metadata sets it and gives it back.
- `ui`: the slider sets it, and is dim outside of Color.
- The other examples (garden, playroom and truck), now that they have it too: before and after, at their opening views and others.
- `--bench` at 1920 × 1080: about 4 ms without it, as before.

## Left to the builder

- How the gradients are computed and stored, how many levels the solver has, and which textures it can share. The prototype's take roughly 200 MB at
  1920 × 1080, by count; fewer is better. As built it's about 55 MB, and what Fill gaps
  and the file's blur have at other times.
- The names in the code, and the READMEs' lines about the setting.
