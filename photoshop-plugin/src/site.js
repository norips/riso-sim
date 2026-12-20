"use strict";
// Loads the RisoSim renderer and ink list from the RisoSim web site, so the
// panel always uses the same engine as the site. Falls back to the copies in
// vendor/ when the site can't be reached (offline, site not deployed).

const { storage } = require("uxp");
const { siteBase, loadEngineSource } = require("./simulate.js");

const DEFAULT_SITE = "https://norips.github.io/riso-sim/";
const KEY = "risosim.site";

function getSite() {
  try {
    return localStorage.getItem(KEY) || DEFAULT_SITE;
  } catch (e) {
    return DEFAULT_SITE;
  }
}

function setSite(url) {
  const base = siteBase(url);
  localStorage.setItem(KEY, base);
  return base;
}

async function fetchText(url, timeoutMs) {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, Object.assign({ cache: "no-cache" }, ctrl ? { signal: ctrl.signal } : {}));
    if (!res.ok) throw new Error(url + ": HTTP " + res.status);
    return await res.text();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function readVendor(name) {
  const folder = await storage.localFileSystem.getPluginFolder();
  const vendor = await folder.getEntry("vendor");
  const file = await vendor.getEntry(name);
  return file.read({ format: storage.formats.utf8 });
}

let engineCache = null;

// Returns {engine, source: "site" | "bundled"}.
async function loadEngine(force) {
  if (engineCache && !force) return engineCache;
  try {
    const src = await fetchText(siteBase(getSite()) + "engine.js", 4000);
    engineCache = { engine: loadEngineSource(src), source: "site" };
  } catch (e) {
    console.warn("RisoSim site unreachable, using bundled engine:", e);
    engineCache = { engine: loadEngineSource(await readVendor("engine.js")), source: "bundled" };
  }
  return engineCache;
}

// Returns {inks, source: "site" | "bundled"}.
async function loadInks() {
  try {
    const list = JSON.parse(await fetchText(siteBase(getSite()) + "inks.json", 3000));
    if (Array.isArray(list) && list.length) return { inks: list, source: "site" };
    throw new Error("empty ink list");
  } catch (e) {
    return { inks: JSON.parse(await readVendor("inks.json")), source: "bundled" };
  }
}

module.exports = { DEFAULT_SITE, getSite, setSite, loadEngine, loadInks };
