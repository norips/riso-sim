"use strict";
// Minimal 8-bit greyscale / RGBA PNG encoder.
// UXP has no PNG encoder or zlib, so the image data is wrapped in "stored"
// (uncompressed) deflate blocks. Files are larger than a compressed PNG but
// valid everywhere, and Photoshop, RisoSim and riso drivers read them fine.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes) {
  let a = 1;
  let b = 0;
  const CHUNK = 5552; // largest n with no uint32 overflow before the modulo
  for (let i = 0; i < bytes.length; ) {
    const end = Math.min(i + CHUNK, bytes.length);
    for (; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// pixels: Uint8Array, row-major, `channels` values per pixel (1 = grey, 4 = RGBA).
// dpi: optional resolution written to the pHYs chunk.
function encodePng(pixels, width, height, channels, dpi) {
  if (channels !== 1 && channels !== 4) throw new Error("channels must be 1 or 4");
  const stride = width * channels;
  if (pixels.length !== stride * height) {
    throw new Error("expected " + stride * height + " values, got " + pixels.length);
  }
  // Raw scanlines: filter byte 0 (None) + row.
  const rowLen = stride + 1;
  const raw = new Uint8Array(rowLen * height);
  for (let y = 0; y < height; y++) {
    raw[y * rowLen] = 0;
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * rowLen + 1);
  }

  // zlib stream of stored blocks (max 65535 bytes each).
  const MAX = 65535;
  const nBlocks = Math.max(1, Math.ceil(raw.length / MAX));
  const zlib = new Uint8Array(2 + raw.length + nBlocks * 5 + 4);
  let p = 0;
  zlib[p++] = 0x78;
  zlib[p++] = 0x01;
  for (let b = 0; b < nBlocks; b++) {
    const start = b * MAX;
    const len = Math.min(MAX, raw.length - start);
    zlib[p++] = b === nBlocks - 1 ? 1 : 0;
    zlib[p++] = len & 0xff;
    zlib[p++] = (len >>> 8) & 0xff;
    zlib[p++] = ~len & 0xff;
    zlib[p++] = (~len >>> 8) & 0xff;
    zlib.set(raw.subarray(start, start + len), p);
    p += len;
  }
  const ad = adler32(raw);
  zlib[p++] = ad >>> 24;
  zlib[p++] = (ad >>> 16) & 0xff;
  zlib[p++] = (ad >>> 8) & 0xff;
  zlib[p++] = ad & 0xff;

  const chunks = [];
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = channels === 1 ? 0 : 6; // colour type: greyscale or RGBA
  chunks.push(["IHDR", ihdr]);
  if (dpi && dpi > 0) {
    const ppm = Math.round(dpi / 0.0254);
    const phys = new Uint8Array(9);
    const pv = new DataView(phys.buffer);
    pv.setUint32(0, ppm);
    pv.setUint32(4, ppm);
    phys[8] = 1; // unit: metre
    chunks.push(["pHYs", phys]);
  }
  chunks.push(["IDAT", zlib]);
  chunks.push(["IEND", new Uint8Array(0)]);

  let total = 8;
  for (const [, data] of chunks) total += 12 + data.length;
  const out = new Uint8Array(total);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  let o = 8;
  const ov = new DataView(out.buffer);
  for (const [type, data] of chunks) {
    ov.setUint32(o, data.length);
    for (let i = 0; i < 4; i++) out[o + 4 + i] = type.charCodeAt(i);
    out.set(data, o + 8);
    ov.setUint32(o + 8 + data.length, crc32(out, o + 4, o + 8 + data.length));
    o += 12 + data.length;
  }
  return out;
}

function encodeGrayPng(gray, width, height, dpi) {
  return encodePng(gray, width, height, 1, dpi);
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function toBase64(bytes) {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += B64[n >> 18] + B64[(n >> 12) & 63] + "==";
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + "=";
  }
  return out;
}

function pngDataUrl(rgba, width, height) {
  return "data:image/png;base64," + toBase64(encodePng(rgba, width, height, 4));
}

module.exports = { encodePng, encodeGrayPng, pngDataUrl, toBase64, crc32, adler32 };
