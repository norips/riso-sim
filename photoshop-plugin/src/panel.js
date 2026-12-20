"use strict";
// Panel UI wiring.

const { app, action } = require("photoshop");
const { storage, shell } = require("uxp");
const doc = require("./document.js");
const naming = require("./naming.js");
const site = require("./site.js");
const sim = require("./simulate.js");
const { encodeGrayPng, pngDataUrl } = require("./png.js");

const PREVIEW_SIDE = 720;
const $ = (id) => document.getElementById(id);

let inks = [];

function status(text, isError) {
  const el = $("status");
  el.textContent = text || "";
  el.className = isError ? "status error" : "status";
}

async function run(label, fn) {
  status(label + "…");
  try {
    const result = await fn();
    if ($("status").textContent === label + "…") status("");
    return result;
  } catch (e) {
    console.error(e);
    status(e && e.message ? e.message : String(e), true);
    return undefined;
  } finally {
    refreshList();
  }
}

async function loadInks() {
  const res = await site.loadInks();
  inks = res.inks;
  const select = $("inkSelect");
  select.innerHTML = "";
  for (const ink of inks) {
    const opt = document.createElement("option");
    opt.value = ink.name;
    opt.textContent = ink.name + (ink.fluorescent ? " (fluo)" : "");
    select.appendChild(opt);
  }
  select.value = "Fluorescent Pink";
  $("siteState").textContent = res.source === "site" ? "Connected to the RisoSim site." : "Site unreachable: using the bundled copy.";
}

function chosenInk() {
  const custom = $("customHex").value.trim();
  if (custom) return { name: "Custom", hex: naming.normalizeHex(custom) };
  const ink = inks.find((i) => i.name === $("inkSelect").value);
  if (!ink) throw new Error("Pick an ink first.");
  return ink;
}

function refreshList() {
  const list = $("inkList");
  list.innerHTML = "";
  let current = [];
  try {
    current = app.activeDocument ? doc.listInks(app.activeDocument) : [];
  } catch (e) {
    current = [];
  }
  $("empty").style.display = current.length ? "none" : "block";
  current.forEach((ink, i) => {
    const li = document.createElement("li");
    li.className = "ink";
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.backgroundColor = ink.hex;
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = i + 1 + ". " + ink.name;
    const btn = document.createElement("sp-action-button");
    btn.textContent = "Draw";
    btn.addEventListener("click", () => run("Selecting " + ink.name, () => doc.modal("Draw on ink", () => doc.drawOnInk(ink.id))));
    li.appendChild(sw);
    li.appendChild(name);
    li.appendChild(btn);
    list.appendChild(li);
  });
}

function updatePaperSwatch() {
  try {
    $("paperSwatch").style.backgroundColor = naming.normalizeHex($("paperHex").value);
  } catch (e) {
    $("paperSwatch").style.backgroundColor = "transparent";
  }
}

function settings() {
  return {
    paper: $("paperHex").value,
    screen: $("screen").value,
    misregistration: $("misreg").value,
    seed: $("seed").value,
  };
}

async function readMasters(maxSide) {
  return doc.modal("Read riso masters", (ctx) => doc.renderMasters(ctx, maxSide));
}

async function simulate(full) {
  // Preview: Photoshop downscales the masters while reading them, so neither
  // reading nor rendering touches full-size pixels.
  const masters = await readMasters(full ? 0 : PREVIEW_SIDE);
  const { engine, source } = await site.loadEngine();
  const layers = sim.buildLayers(masters, inks);
  const { fullWidth, fullHeight, dpi } = masters[0];
  const scale = full ? 1 : sim.previewScale(fullWidth, fullHeight, PREVIEW_SIDE);
  const canvas = { width: fullWidth, height: fullHeight };
  const started = Date.now();
  const render = engine.render(layers, sim.renderOptions(settings(), dpi, scale, canvas));
  const ms = Date.now() - started;
  if (full) {
    await doc.modal("Open RisoSim render", () => doc.openRenderAsDocument(render, "RisoSim render", dpi));
    status("Opened the full-size render as a new document.");
  } else {
    $("preview").src = pngDataUrl(render.data, render.width, render.height);
    $("preview").style.display = "block";
    status(
      "Preview " + render.width + "×" + render.height + " in " + ms + " ms (" +
        (source === "site" ? "RisoSim site" : "bundled") + " engine)."
    );
  }
}

async function exportMasters() {
  const folder = await storage.localFileSystem.getFolder();
  if (!folder) return;
  const masters = await readMasters();
  const job = { paper: $("paperHex").value, masters: [] };
  for (let i = 0; i < masters.length; i++) {
    const m = masters[i];
    const fileName = naming.masterFileName(i, m.ink.name);
    const file = await folder.createFile(fileName, { overwrite: true });
    const png = encodeGrayPng(m.gray, m.width, m.height, m.dpi);
    await file.write(png.buffer, { format: storage.formats.binary });
    job.masters.push({ file: fileName, ink: m.ink.name, hex: m.ink.hex, width: m.width, height: m.height });
  }
  const jobFile = await folder.createFile("job.json", { overwrite: true });
  await jobFile.write(JSON.stringify(job, null, 2));
  status("Exported " + masters.length + " masters to " + folder.nativePath);
}

async function saveSite() {
  site.setSite($("siteUrl").value);
  $("siteUrl").value = site.getSite();
  await site.loadEngine(true);
  await loadInks();
}

function init() {
  $("siteUrl").value = site.getSite();
  $("paperHex").addEventListener("input", updatePaperSwatch);
  updatePaperSwatch();
  $("setPaper").addEventListener("click", () =>
    run("Setting paper", () => doc.modal("Set riso paper", () => doc.ensurePaper($("paperHex").value)))
  );
  $("addInk").addEventListener("click", () =>
    run("Adding ink", () => {
      const ink = chosenInk();
      return doc.modal("Add riso ink", () => doc.addInk(ink));
    })
  );
  $("refresh").addEventListener("click", refreshList);
  $("showColours").addEventListener("change", (e) =>
    run("Updating preview", () => doc.modal("Toggle ink colours", () => doc.setInkColoursVisible(e.target.checked)))
  );
  $("simulate").addEventListener("click", () => run("Rendering preview", () => simulate(false)));
  $("newPull").addEventListener("click", () => {
    $("seed").value = String(1 + Math.floor(Math.random() * 1e6));
    run("Rendering preview", () => simulate(false));
  });
  $("openFull").addEventListener("click", () => run("Rendering full size", () => simulate(true)));
  $("exportMasters").addEventListener("click", () => run("Exporting masters", exportMasters));
  $("saveSite").addEventListener("click", () => run("Connecting to the site", saveSite));
  $("openSite").addEventListener("click", () => shell.openExternal(site.getSite()));

  // Keep the list in sync when the user switches documents or edits layers.
  let pending = null;
  const later = () => {
    clearTimeout(pending);
    pending = setTimeout(refreshList, 200);
  };
  action.addNotificationListener(["select", "open", "close", "make", "delete", "set", "move"], later);

  loadInks().catch((e) => status("Could not load the ink list: " + e.message, true));
  refreshList();
}

init();
