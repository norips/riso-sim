"use strict";
// Pure helpers for how inks are represented in a Photoshop document.
// No Photoshop APIs here, so this file is unit-tested with node.
//
// Each ink is a top-level layer group named "RISO · <ink name> <#HEX>".
// The hex is part of the name so custom inks survive save/reopen without
// extra metadata. Inside the group the plugin keeps three locked helper
// layers (ink colour, greyscale guard, paper) around the user's own layers.

const PREFIX = "RISO \u00b7 ";
const PAPER_LAYER = "RISO \u00b7 Paper";

const HELPER = {
  ink: "[ink colour]",
  guard: "[greyscale guard]",
  paper: "[paper]",
};

const DRAW_LAYER = "Draw here";

function normalizeHex(value) {
  if (typeof value !== "string") throw new Error("invalid hex colour: " + value);
  let v = value.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(v)) v = v.split("").map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/i.test(v)) throw new Error("invalid hex colour: " + value);
  return "#" + v.toUpperCase();
}

function hexToRgb(value) {
  const v = normalizeHex(value).slice(1);
  return {
    red: parseInt(v.slice(0, 2), 16),
    green: parseInt(v.slice(2, 4), 16),
    blue: parseInt(v.slice(4, 6), 16),
  };
}

function inkGroupName(ink) {
  const name = String(ink.name || "").trim() || "Custom";
  return PREFIX + name + " " + normalizeHex(ink.hex);
}

// Returns {name, hex} for an ink group name, or null for any other layer.
function parseInkGroupName(layerName) {
  if (typeof layerName !== "string" || !layerName.startsWith(PREFIX)) return null;
  const m = /^(.*?)\s+(#[0-9a-fA-F]{6})\s*$/.exec(layerName.slice(PREFIX.length));
  if (!m || !m[1].trim()) return null;
  return { name: m[1].trim(), hex: m[2].toUpperCase() };
}

function isHelperLayerName(layerName) {
  return Object.values(HELPER).includes(layerName);
}

// Photoshop lists layers top to bottom; riso prints the bottom ink first.
// Takes [{name, id}, ...] in Photoshop order, returns inks in print order.
function inksInPrintOrder(topLevelLayers) {
  const inks = [];
  for (const layer of topLevelLayers) {
    const ink = parseInkGroupName(layer.name);
    if (ink) inks.push(Object.assign({ id: layer.id }, ink));
  }
  return inks.reverse();
}

function slug(text) {
  return (
    String(text)
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "ink"
  );
}

// "01-fluorescent-pink.png", numbered in print order (index 0 = first drum).
function masterFileName(index, inkName, ext) {
  const n = String(index + 1).padStart(2, "0");
  return n + "-" + slug(inkName) + "." + (ext || "png");
}

module.exports = {
  PREFIX,
  PAPER_LAYER,
  HELPER,
  DRAW_LAYER,
  normalizeHex,
  hexToRgb,
  inkGroupName,
  parseInkGroupName,
  isHelperLayerName,
  inksInPrintOrder,
  slug,
  masterFileName,
};
