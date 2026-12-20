"use strict";
// Copies the RisoSim web renderer and ink list into the plugin, so the panel
// still works offline. Run after changing src/risosim/static/: npm run sync
const fs = require("node:fs");
const path = require("node:path");

const STATIC = path.join(__dirname, "..", "..", "src", "risosim", "static");
const VENDOR = path.join(__dirname, "..", "vendor");
const FILES = ["engine.js", "inks.json"];

fs.mkdirSync(VENDOR, { recursive: true });
for (const f of FILES) {
  fs.copyFileSync(path.join(STATIC, f), path.join(VENDOR, f));
  console.log("vendor/" + f + " <- src/risosim/static/" + f);
}
module.exports = { STATIC, VENDOR, FILES };
