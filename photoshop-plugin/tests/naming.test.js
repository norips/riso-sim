"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const n = require("../src/naming.js");

test("normalizeHex accepts short, long and unprefixed hex", () => {
  assert.equal(n.normalizeHex("#ff48b0"), "#FF48B0");
  assert.equal(n.normalizeHex("fff"), "#FFFFFF");
  assert.throws(() => n.normalizeHex("#12345"));
  assert.throws(() => n.normalizeHex("pink"));
});

test("ink group names round-trip", () => {
  const name = n.inkGroupName({ name: "Fluorescent Pink", hex: "#ff48b0" });
  assert.equal(name, "RISO \u00b7 Fluorescent Pink #FF48B0");
  assert.deepEqual(n.parseInkGroupName(name), { name: "Fluorescent Pink", hex: "#FF48B0" });
});

test("non-ink layers are ignored", () => {
  assert.equal(n.parseInkGroupName("Layer 1"), null);
  assert.equal(n.parseInkGroupName(n.PAPER_LAYER), null);
  assert.equal(n.parseInkGroupName("RISO \u00b7 #FF0000"), null);
});

test("print order is bottom of the layer stack first", () => {
  const layers = [
    { id: 3, name: "RISO \u00b7 Yellow #FFE800" },
    { id: 9, name: "Sketch" },
    { id: 2, name: "RISO \u00b7 Blue #0078BF" },
    { id: 1, name: n.PAPER_LAYER },
  ];
  assert.deepEqual(n.inksInPrintOrder(layers), [
    { id: 2, name: "Blue", hex: "#0078BF" },
    { id: 3, name: "Yellow", hex: "#FFE800" },
  ]);
});

test("master file names are numbered and slugged", () => {
  assert.equal(n.masterFileName(0, "Fluorescent Pink"), "01-fluorescent-pink.png");
  assert.equal(n.masterFileName(11, "Custom #ABC"), "12-custom-abc.png");
});

test("helper layers are recognised", () => {
  assert.ok(n.isHelperLayerName(n.HELPER.ink));
  assert.ok(!n.isHelperLayerName(n.DRAW_LAYER));
});
