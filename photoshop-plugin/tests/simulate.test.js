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
