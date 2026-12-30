// KTX2 textures, as glTF has them (KHR_texture_basisu): Basis Universal's ETC1S or UASTC, turned into what the graphics card reads.
"use strict";

// A decoder that most files don't need: js/vendor's, which index.html names in scripts that don't run, by their ids.
const vendors = new Map();
function vendor(id) {
  if (!vendors.has(id)) vendors.set(id, new Promise((resolve, reject) => {
    const from = $(id), script = document.createElement("script");
    if (from.dataset.src) {
      script.src = from.dataset.src;
      script.onload = resolve;
      script.onerror = () => { vendors.delete(id); reject(new Error(`${from.dataset.src} can't be loaded`)); };
      document.head.append(script);
    } else { // in the page itself (scripts/single-file.mjs)
      script.textContent = from.textContent;
      document.head.append(script);
      resolve();
    }
  }));
  return vendors.get(id);
}

let transcoder = null;
const loadBasis = () => transcoder || (transcoder = (async () => {
  await vendor("vendor-basis");
  const module = await BASIS({ wasmBinary: Uint8Array.from(atob(BasisWasm), c => c.charCodeAt(0)) });
  module.initializeBasis();
  return module;
})().catch(e => { transcoder = null; throw e; }));

const Ktx2Start = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
const isKtx2 = bytes => Ktx2Start.every((v, i) => bytes[i] === v);
// The transcoder's numbers for what it can make.
const BasisFormats = { bc7: 6, astc: 10, etc2: 1, rgba: 13 };

// { format, width, height, levels }: a level's bytes each, the largest first but for those over `largest` pixels wide or high, in the first of `formats` (bc7, astc, etc2), or as pixels ("rgba").
async function decodeKtx2(bytes, formats, largest, name) {
  const module = await loadBasis(), file = new module.KTX2File(bytes);
  try {
    if (!file.isValid() || !file.startTranscoding()) throw new Error(`${name} isn't a KTX2 texture of Basis Universal's, or it's damaged`);
    let width = file.getWidth(), height = file.getHeight(), first = 0;
    const count = Math.min(Math.max(1, file.getLevels()), 1 + Math.floor(Math.log2(Math.max(width, height)))); // no more than halving it gives, whatever it says
    for (; first < count && Math.max(width, height) > largest; first++) { width = Math.max(1, width >> 1); height = Math.max(1, height >> 1); }
    if (first === count) throw new Error(`${name} is larger than this graphics card has textures`);
    // Blocks are 4 pixels wide and high, and so is what they fill.
    const format = width % 4 || height % 4 ? "rgba" : formats[0] || "rgba", levels = [];
    for (let k = first; k < count; k++) {
      const data = new Uint8Array(file.getImageTranscodedSizeInBytes(k, 0, 0, BasisFormats[format]));
      if (!file.transcodeImage(data, k, 0, 0, BasisFormats[format], 0, -1, -1)) throw new Error(`${name} is damaged`);
      levels.push(data);
    }
    return { format, width, height, levels, compressed: `KTX2 as ${format.toUpperCase()}` };
  } finally {
    file.close();
    file.delete();
  }
}
