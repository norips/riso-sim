"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { encodeGrayPng, crc32 } = require("../src/png.js");
const { toGrayMaster } = require("../src/pixels.js");

function chunks(buf) {
  const out = {};
  let o = 8;
  while (o < buf.length) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString("latin1", o + 4, o + 8);
    const data = buf.subarray(o + 8, o + 8 + len);
    assert.equal(buf.readUInt32BE(o + 8 + len), crc32(buf, o + 4, o + 8 + len), type + " crc");
    out[type] = Buffer.concat([out[type] || Buffer.alloc(0), data]);
    o += 12 + len;
  }
  return out;
}

for (const [w, h] of [[1, 1], [7, 3], [400, 300]]) {
  test(`greyscale PNG ${w}x${h} decodes to the same pixels`, () => {
    const gray = new Uint8Array(w * h).map((_, i) => (i * 37) & 0xff);
    const buf = Buffer.from(encodeGrayPng(gray, w, h, 300));
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const c = chunks(buf);
    assert.equal(c.IHDR.readUInt32BE(0), w);
    assert.equal(c.IHDR.readUInt32BE(4), h);
    assert.equal(c.pHYs.readUInt32BE(0), Math.round(300 / 0.0254));
    const raw = zlib.inflateSync(c.IDAT); // also checks adler32
    for (let y = 0; y < h; y++) {
      assert.equal(raw[y * (w + 1)], 0);
      assert.deepEqual([...raw.subarray(y * (w + 1) + 1, (y + 1) * (w + 1))], [...gray.subarray(y * w, (y + 1) * w)]);
    }
  });
}

test("toGrayMaster: RGBA, transparent counts as white paper", () => {
  const rgba = new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 128]);
  assert.deepEqual([...toGrayMaster(rgba, 4, 1, 4)], [0, 255, 255, 127]);
});

test("toGrayMaster: RGB uses luminance", () => {
  assert.deepEqual([...toGrayMaster(new Uint8Array([255, 0, 0, 0, 255, 0]), 2, 1, 3)], [76, 150]);
});

test("toGrayMaster rejects wrong sizes", () => {
  assert.throws(() => toGrayMaster(new Uint8Array(5), 2, 1, 3));
});

test("RGBA PNG round-trips through zlib", () => {
  const { encodePng } = require("../src/png.js");
  const rgba = new Uint8Array(3 * 2 * 4).map((_, i) => (i * 11) & 0xff);
  const buf = Buffer.from(encodePng(rgba, 3, 2, 4));
  const c = chunks(buf);
  assert.equal(c.IHDR[9], 6);
  const raw = zlib.inflateSync(c.IDAT);
  assert.deepEqual([...raw.subarray(1, 13)], [...rgba.subarray(0, 12)]);
});

test("toBase64 matches Buffer for every padding case", () => {
  const { toBase64 } = require("../src/png.js");
  for (const len of [0, 1, 2, 3, 4, 5, 100]) {
    const b = new Uint8Array(len).map((_, i) => (i * 97 + 3) & 0xff);
    assert.equal(toBase64(b), Buffer.from(b).toString("base64"));
  }
});
