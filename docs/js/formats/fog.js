// What soups of every kind say about how they're drawn: their blur and their fog's falloff.
"use strict";

// The Gaussian blur, in pixels, that a soup was trained to be drawn with, from its file's info: 0 if it doesn't say.
const MostPictureBlur = 4;
const pictureBlurOf = value => value > 0 ? Math.min(value, MostPictureBlur) : 0;
// What a soup's fade is like, for its rows. Centered: half on each side of a quad's edges, not from there on.
const falloffOf = (exponent, centered) => centered ? "centered on the edges" : exponent === 0 ? "smoothstep" : `exponent ${exponent}`;
const pictureBlurRow = pixels => pixels > 0 ? [["Blur", `${+pixels.toFixed(2)} px, as trained`]] : [];

function gamma(x) {
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x));
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  x -= 1;
  let a = c[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return Math.sqrt(2 * Math.PI) * Math.pow(t, x + 0.5) * Math.exp(-t) * a;
}

// The trainer's makeFogConst(): the moments of a soup's fog density, by its exponent. 0 is a smoothstep, SmoothReach (2.6) sigmas wide.
function fogMoments(n) {
  const r = 2.6;
  if (n === 0) return [r * Math.PI / 6, r * r / 6, r * r * r * Math.PI / 40];
  return [1, 2, 3].map(k => Math.pow(2, k / n) * gamma(k / n) / n);
}

// How far a quad's edges fade next to the most any of the scene's do, for the shader: 1/16 for each halving, below 1, on top of the front's rows of
// cells in poly.
const fadePart = halvings => Math.min(Math.max(halvings, 0) / 16, 0.999);
const sigmaText = (least, most) => most > least * 1.0001 ? `${least.toPrecision(3)} to ${most.toPrecision(3)}, each quad its own` : most.toPrecision(3);
