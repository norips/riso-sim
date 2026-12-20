"use strict";
// Panel UI wiring.

const { app, action } = require("photoshop");
const { storage } = require("uxp");
const doc = require("./document.js");
const naming = require("./naming.js");
const BUNDLED_INKS = require("./inks.js");

const SERVER = "http://127.0.0.1:8000";
const $ = (id) => document.getElementById(id);

let inks = BUNDLED_INKS;

function status(text, isError) {
  const el = $("status");
  el.textContent = text || "";
  el.className = isError ? "status error" : "status";
}

async function run(label, fn) {
  status(label + "…");
  try {
    const result = await fn();
    status("");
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
  try {
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 1500) : null;
    const res = await fetch(SERVER + "/api/inks", ctrl ? { signal: ctrl.signal } : {});
    if (timer) clearTimeout(timer);
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list) && list.length) inks = list;
    }
  } catch (e) {
    // Server not running: the bundled library is the same list.
  }
  const select = $("inkSelect");
  select.innerHTML = "";
  for (const ink of inks) {
    const opt = document.createElement("option");
    opt.value = ink.name;
    opt.textContent = ink.name + (ink.fluorescent ? " (fluo)" : "");
    select.appendChild(opt);
  }
  select.value = "Fluorescent Pink";
}

function chosenInk() {
  const custom = $("customHex").value.trim();
  if (custom) {
    const hex = naming.normalizeHex(custom);
    return { name: "Custom", hex };
  }
  const name = $("inkSelect").value;
  const ink = inks.find((i) => i.name === name);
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

async function exportMasters() {
  const folder = await storage.localFileSystem.getFolder();
  if (!folder) return;
  const masters = await doc.modal("Export riso masters", (ctx) => doc.renderMasters(ctx));
  const job = { paper: $("paperHex").value, masters: [] };
  for (let i = 0; i < masters.length; i++) {
    const m = masters[i];
    const fileName = naming.masterFileName(i, m.ink.name);
    const file = await folder.createFile(fileName, { overwrite: true });
    await file.write(m.png.buffer, { format: storage.formats.binary });
    job.masters.push({ file: fileName, ink: m.ink.name, hex: m.ink.hex, width: m.width, height: m.height });
  }
  const jobFile = await folder.createFile("job.json", { overwrite: true });
  await jobFile.write(JSON.stringify(job, null, 2));
  status("Exported " + masters.length + " masters to " + folder.nativePath);
}

function init() {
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
  $("exportMasters").addEventListener("click", () => run("Exporting masters", exportMasters));

  // Keep the list in sync when the user switches documents or edits layers.
  let pending = null;
  const later = () => {
    clearTimeout(pending);
    pending = setTimeout(refreshList, 200);
  };
  action.addNotificationListener(["select", "open", "close", "make", "delete", "set", "move"], later);

  loadInks();
  refreshList();
}

init();
