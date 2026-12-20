"use strict";

const DEFAULT_INKS = ["Fluorescent Pink", "Blue", "Yellow", "Black", "Green", "Orange"];
const PAPERS = [
  ["White", "#FAFAF7"],
  ["Natural", "#F6F3EC"],
  ["Cream", "#F3EBD6"],
  ["Recycled", "#E9E5DA"],
  ["Kraft", "#C9A77C"],
  ["Black", "#26262A"],
];
const OPTION_KEYS = ["screen", "dpi", "lpi", "grain_size", "dot_gain", "ink_spread", "unevenness",
  "banding", "speckle", "paper_texture", "misregistration", "seed"];
const STORAGE_KEY = "risosim.options.v1";

const $ = (sel, el = document) => el.querySelector(sel);
const state = { inks: [], layers: [], options: {}, zoom: "fit", renderSeq: 0, abort: null, objectUrl: null };
let nextLocalId = 1;

// --------------------------------------------------------------------- setup

async function init() {
  state.inks = await (await fetch("/api/inks")).json();
  setupOptions();
  setupDrop();
  setupToolbar();
  window.addEventListener("resize", debounce(() => state.zoom === "fit" && scheduleRender(), 300));
}

function defaults() {
  const d = {};
  for (const k of OPTION_KEYS) {
    const el = document.getElementById(k);
    d[k] = el.tagName === "SELECT" ? (el.querySelector("option[selected]") || el.options[0]).value : el.defaultValue;
  }
  d.paper = "#F6F3EC";
  return d;
}

function setupOptions() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}"); } catch { /* ignore */ }
  const opts = { ...defaults(), ...saved };

  for (const k of OPTION_KEYS) {
    const el = document.getElementById(k);
    el.value = opts[k];
    if (el.value === "" || (el.tagName === "SELECT" && el.selectedIndex < 0)) el.value = defaults()[k];
    el.addEventListener("input", () => { readOptions(); scheduleRender(); });
  }
  const paperEl = $("#paper");
  paperEl.value = opts.paper.toLowerCase();
  paperEl.addEventListener("input", () => { readOptions(); scheduleRender(); });

  const papers = $("#papers");
  for (const [name, hex] of PAPERS) {
    const b = document.createElement("button");
    b.type = "button";
    b.innerHTML = `<i style="background:${hex}"></i>${name}`;
    b.dataset.hex = hex.toLowerCase();
    b.addEventListener("click", () => { paperEl.value = hex.toLowerCase(); readOptions(); scheduleRender(); });
    papers.appendChild(b);
  }

  $("#reset").addEventListener("click", () => {
    const d = defaults();
    for (const k of OPTION_KEYS) document.getElementById(k).value = d[k];
    paperEl.value = d.paper.toLowerCase();
    readOptions(); scheduleRender();
  });
  readOptions();
}

function readOptions() {
  const o = {};
  for (const k of OPTION_KEYS) {
    const el = document.getElementById(k);
    o[k] = k === "screen" ? el.value : Number(el.value);
    const out = el.parentElement.querySelector("output");
    if (out) out.textContent = el.value;
  }
  o.paper = $("#paper").value;
  state.options = o;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(o));
  $("#am-opts").hidden = !(o.screen === "dots" || o.screen === "lines");
  $("#fm-opts").hidden = o.screen !== "grain";
  for (const b of $("#papers").children) b.classList.toggle("on", b.dataset.hex === o.paper.toLowerCase());
}

function setupDrop() {
  const drop = $("#drop"), input = $("#file");
  input.addEventListener("change", () => { addFiles(input.files); input.value = ""; });
  for (const ev of ["dragenter", "dragover"]) drop.addEventListener(ev, e => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault(); drop.classList.add("over");
  });
  for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, () => drop.classList.remove("over"));
  drop.addEventListener("drop", e => { e.preventDefault(); addFiles(e.dataTransfer.files); });
}

function setupToolbar() {
  $("#zoom-fit").addEventListener("click", () => setZoom("fit"));
  $("#zoom-100").addEventListener("click", () => setZoom("actual"));
  $("#reseed").addEventListener("click", () => {
    $("#seed").value = Math.floor(Math.random() * 1e6);
    readOptions(); scheduleRender();
  });
  $("#download").addEventListener("click", download);
}

function setZoom(z) {
  state.zoom = z;
  $("#zoom-fit").classList.toggle("on", z === "fit");
  $("#zoom-100").classList.toggle("on", z === "actual");
  $("#stage").className = z === "fit" ? "fit" : "actual";
  scheduleRender(0);
}

// -------------------------------------------------------------------- layers

async function addFiles(fileList) {
  const files = [...fileList].filter(f => f.type.startsWith("image/") || /\.(tiff?|psd|bmp|webp)$/i.test(f.name));
  for (const f of files) {
    setStatus(`Uploading ${f.name}…`);
    const body = new FormData();
    body.append("file", f);
    const res = await fetch("/api/masters", { method: "POST", body });
    if (!res.ok) { setStatus(`${f.name}: ${await errorText(res)}`, true); continue; }
    const info = await res.json();
    const used = new Set(state.layers.map(l => l.ink));
    const ink = DEFAULT_INKS.find(i => !used.has(i)) || "Black";
    state.layers.push({
      key: nextLocalId++, master_id: info.id, name: f.name, width: info.width, height: info.height,
      ink, density: 1, opacity: null, offset_x: 0, offset_y: 0, rotation: 0, angle: null,
      invert: false, visible: true,
    });
  }
  renderLayerList();
  scheduleRender(0);
}

function inkHex(name) {
  if (name.startsWith("#")) return name;
  const ink = state.inks.find(i => i.name === name);
  return ink ? ink.hex : "#000000";
}
function inkOpacity(name) {
  const ink = state.inks.find(i => i.name === name);
  return ink ? ink.opacity : 0.06;
}

function renderLayerList() {
  const list = $("#layers");
  list.innerHTML = "";
  const tpl = $("#layer-tpl");
  state.layers.forEach((layer, idx) => {
    const li = tpl.content.firstElementChild.cloneNode(true);
    li.dataset.key = layer.key;
    li.classList.toggle("hidden-layer", !layer.visible);
    $(".num", li).textContent = idx + 1;
    $(".thumb", li).src = `/api/masters/${layer.master_id}/thumb`;
    $(".name", li).textContent = layer.name;
    $(".name", li).title = layer.name;
    $(".dims", li).textContent = `${layer.width}×${layer.height}px`;

    const sel = $(".ink", li);
    for (const ink of state.inks) {
      const o = new Option(ink.name + (ink.fluorescent ? " ✦" : ""), ink.name);
      sel.add(o);
    }
    if (layer.ink.startsWith("#")) sel.add(new Option(`Custom ${layer.ink}`, layer.ink));
    sel.value = layer.ink;
    $(".swatch", li).style.background = inkHex(layer.ink);
    $(".custom", li).value = inkHex(layer.ink).toLowerCase();
    sel.addEventListener("change", () => { layer.ink = sel.value; layer.opacity = null; renderLayerList(); scheduleRender(); });
    $(".custom", li).addEventListener("change", e => { layer.ink = e.target.value.toUpperCase(); renderLayerList(); scheduleRender(); });

    bindRange(li, ".density", layer, "density");
    const op = $(".opacity", li);
    op.value = layer.opacity ?? inkOpacity(layer.ink);
    op.nextElementSibling.textContent = op.value;
    op.addEventListener("input", () => { layer.opacity = Number(op.value); op.nextElementSibling.textContent = op.value; scheduleRender(); });
    for (const k of ["offset_x", "offset_y", "rotation", "angle"]) {
      const el = $("." + k, li);
      el.value = layer[k] ?? "";
      el.addEventListener("input", () => { layer[k] = el.value === "" ? (k === "angle" ? null : 0) : Number(el.value); scheduleRender(); });
    }
    const inv = $(".invert", li);
    inv.checked = layer.invert;
    inv.addEventListener("change", () => { layer.invert = inv.checked; scheduleRender(); });

    $(".up", li).disabled = idx === 0;
    $(".down", li).disabled = idx === state.layers.length - 1;
    $(".up", li).addEventListener("click", () => move(idx, idx - 1));
    $(".down", li).addEventListener("click", () => move(idx, idx + 1));
    $(".vis", li).addEventListener("click", () => { layer.visible = !layer.visible; renderLayerList(); scheduleRender(); });
    $(".del", li).addEventListener("click", () => {
      state.layers.splice(idx, 1);
      fetch(`/api/masters/${layer.master_id}`, { method: "DELETE" });
      renderLayerList(); scheduleRender(0);
    });

    // only the grip starts a drag, so sliders inside the card keep working
    $(".grip", li).addEventListener("pointerdown", () => { li.draggable = true; });
    li.addEventListener("pointerup", () => { li.draggable = false; });
    li.addEventListener("dragstart", e => {
      li.classList.add("dragging");
      e.dataTransfer.setData("text/x-layer", String(idx));
      e.dataTransfer.effectAllowed = "move";
    });
    li.addEventListener("dragend", () => { li.classList.remove("dragging"); li.draggable = false; });
    li.addEventListener("dragover", e => {
      if (!e.dataTransfer.types.includes("text/x-layer")) return;
      e.preventDefault(); li.classList.add("drop-before");
    });
    li.addEventListener("dragleave", () => li.classList.remove("drop-before"));
    li.addEventListener("drop", e => {
      const from = Number(e.dataTransfer.getData("text/x-layer"));
      li.classList.remove("drop-before");
      if (Number.isNaN(from)) return;
      e.preventDefault();
      move(from, from < idx ? idx - 1 : idx);
    });
    list.appendChild(li);
  });
  $("#download").disabled = !state.layers.length;
}

function bindRange(li, sel, obj, key) {
  const el = $(sel, li);
  el.value = obj[key];
  el.nextElementSibling.textContent = el.value;
  el.addEventListener("input", () => { obj[key] = Number(el.value); el.nextElementSibling.textContent = el.value; scheduleRender(); });
}

function move(from, to) {
  if (to < 0 || to >= state.layers.length || from === to) return;
  const [l] = state.layers.splice(from, 1);
  state.layers.splice(to, 0, l);
  renderLayerList(); scheduleRender(0);
}

// ------------------------------------------------------------------- render

function payload(maxSize) {
  return {
    layers: state.layers.map(l => ({
      master_id: l.master_id, ink: l.ink, density: l.density, opacity: l.opacity,
      offset_x: l.offset_x, offset_y: l.offset_y, rotation: l.rotation, angle: l.angle,
      invert: l.invert, visible: l.visible,
    })),
    options: state.options,
    max_size: maxSize,
    format: "png",
  };
}

let renderTimer = null;
function scheduleRender(delay = 250) {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(doRender, delay);
}

async function doRender() {
  const img = $("#preview");
  if (!state.layers.length) {
    img.hidden = true; $("#empty").hidden = false; setStatus("");
    return;
  }
  const stage = $("#stage");
  const maxSize = state.zoom === "fit"
    ? Math.round(Math.max(stage.clientWidth, stage.clientHeight) * Math.min(window.devicePixelRatio || 1, 2))
    : null;
  state.abort?.abort();
  const ctrl = new AbortController();
  state.abort = ctrl;
  const seq = ++state.renderSeq;
  stage.classList.add("loading");
  setStatus("Printing…");
  const t0 = performance.now();
  try {
    const res = await fetch("/api/render", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload(maxSize)), signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(await errorText(res));
    const blob = await res.blob();
    if (seq !== state.renderSeq) return;
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(blob);
    img.src = state.objectUrl;
    img.hidden = false; $("#empty").hidden = true;
    const dpr = window.devicePixelRatio || 1;
    img.onload = () => {
      if (state.zoom === "actual") img.style.width = `${img.naturalWidth / dpr}px`;
      else img.style.width = "";
    };
    setStatus(`Rendered in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  } catch (err) {
    if (err.name !== "AbortError") setStatus(err.message, true);
  } finally {
    if (seq === state.renderSeq) stage.classList.remove("loading");
  }
}

async function download() {
  const btn = $("#download");
  btn.disabled = true;
  setStatus("Rendering full size…");
  try {
    const res = await fetch("/api/render", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload(null)),
    });
    if (!res.ok) throw new Error(await errorText(res));
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = "riso-print.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    setStatus("Downloaded");
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    btn.disabled = !state.layers.length;
  }
}

// -------------------------------------------------------------------- utils

function setStatus(msg, err = false) {
  const s = $("#status");
  s.textContent = msg;
  s.classList.toggle("err", err);
}

async function errorText(res) {
  try {
    const j = await res.json();
    if (typeof j.detail === "string") return j.detail;
    if (Array.isArray(j.detail)) return j.detail.map(d => `${d.loc.slice(1).join(".")}: ${d.msg}`).join("; ");
    return JSON.stringify(j.detail);
  } catch { return `${res.status} ${res.statusText}`; }
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

init();
