// Texels' opacities: a quad can have a grid of shares of its opacity, the same for both its sides, which blend between the cells' centers.
"use strict";

// The shaders have them 2 bits each, 16 to a 32-bit word from its low bits up, and each quad's from a word of its own on. They hold how much
// is missing, in thirds, so a word that isn't there yet is solid.
const opacityWords = side => Math.ceil(side * side / 16);

// Packs one quad's into `words` from `first` on: share(cell) is a cell's, from 0 to 3.
function packOpacities(words, first, side, share) {
  for (let cell = 0; cell < side * side; cell++) words[first + (cell >> 4)] |= 3 - share(cell) << (cell & 15) * 2;
}

// The panel's row about them, from the cells along each quad's grid.
function opacityRow(sides) {
  let quads = 0, texels = 0;
  for (const n of sides) { quads += n > 0; texels += n * n; }
  return ["Texel opacity", `${texels.toLocaleString()} texels on ${quads.toLocaleString()} quads`];
}
