"use strict";
// The bundled ink library must match the server's src/risosim/inks.py.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const inks = require("../src/inks.js");

test("bundled inks match inks.py", () => {
  const py = fs.readFileSync(path.join(__dirname, "..", "..", "src", "risosim", "inks.py"), "utf8");
  const re = /Ink\("([^"]+)",\s*"(#[0-9A-Fa-f]{6})"(?:,\s*([0-9.]+))?(?:,\s*(True|False))?\)/g;
  const fromPy = [...py.matchAll(re)].map((m) => ({
    name: m[1],
    hex: m[2].toUpperCase(),
    opacity: m[3] === undefined ? 0.06 : Number(m[3]),
    fluorescent: m[4] === "True",
  }));
  assert.ok(fromPy.length > 50);
  assert.deepEqual(inks, fromPy);
});
