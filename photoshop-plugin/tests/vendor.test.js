"use strict";
// The offline copies in vendor/ must match the web site's files.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const STATIC = path.join(__dirname, "..", "..", "src", "risosim", "static");
const VENDOR = path.join(__dirname, "..", "vendor");

for (const f of ["engine.js", "inks.json"]) {
  test(`vendor/${f} matches src/risosim/static/${f} (run npm run sync)`, () => {
    const a = fs.readFileSync(path.join(STATIC, f), "utf8").replace(/\r\n/g, "\n");
    const b = fs.readFileSync(path.join(VENDOR, f), "utf8").replace(/\r\n/g, "\n");
    assert.equal(b, a);
  });
}
