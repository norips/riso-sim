"use strict";
// Copies the RisoSim web renderer and ink list into the plugin, so the panel
// still works offline. Run after changing web/: npm run sync
const fs = require("node:fs");
const path = require("node:path");

const STATIC = path.join(__dirname, "..", "..", "web");
const VENDOR = path.join(__dirname, "..", "vendor");
const FILES = ["engine.js", "inks.json"];

fs.mkdirSync(VENDOR, { recursive: true });
for (const f of FILES) {
  fs.copyFileSync(path.join(STATIC, f), path.join(VENDOR, f));
  console.log("vendor/" + f + " <- web/" + f);
}
module.exports = { STATIC, VENDOR, FILES };
