"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const s = require("../src/simulate.js");

const library = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "vendor", "inks.json"), "utf8"));
const engineSrc = fs.readFileSync(path.join(__dirname, "..", "vendor", "engine.js"), "utf8");

test("library inks keep their opacity; custom inks get a default", () => {
  assert.equal(s.libraryInk(library, { name: "Yellow", hex: "#ffe800" }).opacity, 0.03);
  assert.equal(s.libraryInk(library, { name: "Custom", hex: "#FF48B0" }).name, "Fluorescent Pink");
  assert.deepEqual(s.libraryInk(library, { name: "Custom", hex: "#123456" }), {
    name: "Custom", hex: "#123456", opacity: 0.06, fluorescent: false,
  });
});

test("siteBase validates and adds a trailing slash", () => {
  assert.equal(s.siteBase("https://x.github.io/riso-sim"), "https://x.github.io/riso-sim/");
  assert.throws(() => s.siteBase("x.github.io"));
});

test("previewScale never upscales", () => {
  assert.equal(s.previewScale(100, 50, 600), 1);
  assert.equal(s.previewScale(3000, 1200, 600), 0.2);
});

test("engine.js loaded from source renders the panel's masters", () => {
  const engine = s.loadEngineSource(engineSrc);
  const w = 40, h = 30;
  const solid = new Uint8Array(w * h).fill(0);
  const empty = new Uint8Array(w * h).fill(255);
  const layers = s.buildLayers(
    [
      { ink: { name: "Blue", hex: "#0078BF" }, gray: solid, width: w, height: h },
      { ink: { name: "Fluorescent Pink", hex: "#FF48B0" }, gray: empty, width: w, height: h },
    ],
    library
  );
  const out = engine.render(layers, s.renderOptions({ paper: "#FFFFFF", screen: "none", seed: 3 }, 300, 1));
  assert.equal(out.width, w);
  assert.equal(out.height, h);
  assert.equal(out.data.length, w * h * 4);
  const i = (15 * w + 20) * 4; // centre: solid blue, no pink
  assert.ok(out.data[i + 2] > out.data[i], "blue dominates red");
  assert.ok(out.data[i] < 120, "pink master is empty");
});

test("loadEngineSource rejects other scripts", () => {
  assert.throws(() => s.loadEngineSource("module.exports = {}"));
});

test("previewSize fits the longest side and skips small documents", () => {
  assert.deepEqual(s.previewSize(3000, 2000, 600), { width: 600, height: 400 });
  assert.equal(s.previewSize(500, 400, 600), null);
});

test("downscaled masters + full canvas give the same preview as full-size masters", () => {
  const engine = s.loadEngineSource(engineSrc);
  const W = 1200, H = 800, maxSide = 300;
  // Full-size master: a black disc.
  const full = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    full[y * W + x] = Math.hypot(x - W / 2, y - H / 2) < 250 ? 0 : 255;
  }
  const size = s.previewSize(W, H, maxSide);
  const small = new Uint8Array(size.width * size.height);
  const k = W / size.width;
  for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) {
    small[y * size.width + x] = full[Math.floor((y + 0.5) * k) * W + Math.floor((x + 0.5) * k)];
  }
  const settings = { paper: "#FFFFFF", screen: "grain", misregistration: 4, seed: 2 };
  const scale = s.previewScale(W, H, maxSide);
  const canvas = { width: W, height: H };
  const ink = { name: "Blue", hex: "#0078BF" };

  let t = Date.now();
  const a = engine.render(s.buildLayers([{ ink, gray: full, width: W, height: H }], library), s.renderOptions(settings, 300, scale, canvas));
  const tFull = Date.now() - t;
  t = Date.now();
  const b = engine.render(
    s.buildLayers([{ ink, gray: small, width: size.width, height: size.height }], library),
    s.renderOptions(settings, 300, scale, canvas)
  );
  const tSmall = Date.now() - t;

  assert.equal(b.width, size.width);
  assert.equal(b.height, size.height);
  assert.equal(a.width, b.width);
  let diff = 0;
  for (let i = 0; i < a.data.length; i += 4) diff += Math.abs(a.data[i] - b.data[i]);
  assert.ok(diff / (a.data.length / 4) < 12, "mean red difference " + diff / (a.data.length / 4));
  console.log(`preview from full-size masters ${tFull} ms, from downscaled masters ${tSmall} ms`);
});
