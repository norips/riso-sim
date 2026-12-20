"use strict";
// Turn pixel data from Photoshop's Imaging API into an 8-bit greyscale master.
// Pure function, unit-tested with node.

// data: Uint8Array, interleaved; components: 1 (G), 2 (GA), 3 (RGB) or 4 (RGBA).
// Transparent pixels count as white paper (no ink).
function toGrayMaster(data, width, height, components) {
  const n = width * height;
  if (data.length !== n * components) {
    throw new Error("expected " + n * components + " values, got " + data.length);
  }
  const out = new Uint8Array(n);
  const hasAlpha = components === 2 || components === 4;
  for (let i = 0, j = 0; i < n; i++, j += components) {
    let g;
    if (components <= 2) {
      g = data[j];
    } else {
      g = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
    }
    if (hasAlpha) {
      const a = data[j + components - 1] / 255;
      g = g * a + 255 * (1 - a);
    }
    out[i] = Math.round(g);
  }
  return out;
}

module.exports = { toGrayMaster };
