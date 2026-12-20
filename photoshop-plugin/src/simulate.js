"use strict";
// Pure glue between the panel's masters and RisoSim's renderer (engine.js
// from the RisoSim web site). Unit-tested with node.

const naming = require("./naming.js");

// Library entry for an ink found in the document, matched by name then hex,
// so riso opacity comes along. Custom inks get the default opacity.
function libraryInk(library, ink) {
  const hex = naming.normalizeHex(ink.hex);
  const byName = library.find((i) => i.name.toLowerCase() === String(ink.name).toLowerCase());
  if (byName && naming.normalizeHex(byName.hex) === hex) return byName;
  const byHex = library.find((i) => naming.normalizeHex(i.hex) === hex);
  return byHex || { name: ink.name, hex, opacity: 0.06, fluorescent: false };
}

// masters: [{ink:{name,hex}, gray, width, height}] in print order.
function buildLayers(masters, library) {
  return masters.map((m) => ({
    master: { width: m.width, height: m.height, data: m.gray },
    ink: libraryInk(library, m.ink),
  }));
}

// Scale that fits the render in maxSide pixels (never upscales).
function previewScale(width, height, maxSide) {
  return Math.min(1, maxSide / Math.max(width, height));
}

// Size to read the masters at so a preview never touches full-size pixels.
// Returns null when the document already fits.
function previewSize(width, height, maxSide) {
  const scale = previewScale(width, height, maxSide);
  if (scale >= 1) return null;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

// canvas: the full document size, so misregistration, grain and screens keep
// their real-world size when the masters were read downscaled.
function renderOptions(settings, dpi, scale, canvas) {
  return {
    canvas: canvas || null,
    paper: naming.normalizeHex(settings.paper || "#EEEBDF"),
    screen: settings.screen || "grain",
    misregistration: Number(settings.misregistration) || 0,
    seed: Number(settings.seed) || 1,
    dpi: dpi || 300,
    scale,
  };
}

// Ensures the site URL ends with "/" so relative files resolve under it.
function siteBase(url) {
  const u = String(url || "").trim();
  if (!/^https?:\/\//i.test(u)) throw new Error("The RisoSim site address must start with https://");
  return u.endsWith("/") ? u : u + "/";
}

// Evaluates engine.js source (UMD: uses `module.exports` when given one).
function loadEngineSource(source) {
  const module = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function("module", "exports", source)(module, module.exports);
  const api = module.exports;
  if (!api || typeof api.render !== "function") throw new Error("engine.js has no render()");
  return api;
}

module.exports = { libraryInk, buildLayers, previewScale, previewSize, renderOptions, siteBase, loadEngineSource };
