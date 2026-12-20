"use strict";

const DEFAULT_INKS = ["Fluorescent Pink", "Blue", "Yellow", "Black", "Green", "Orange"];
const PAPERS = [
  ["White", "#FAFAF7"],
  ["Natural", "#EEEBDF"],
  ["Cream", "#F3EBD6"],
  ["Recycled", "#E9E5DA"],
  ["Kraft", "#C9A77C"],
  ["Black", "#26262A"],
];
const OPTION_KEYS = ["screen", "dpi", "lpi", "grain_size", "dot_gain", "scatter", "ink_spread", "mottle", "clumping", "unevenness",
  "banding", "speckle", "paper_texture", "misregistration", "seed"];
const STORAGE_KEY = "risosim.options.v3"; // bumped whenever defaults are recalibrated
const PREVIEW_KEY = "risosim.preview.v1";

const $ = (sel, el = document) => el.querySelector(sel);
const state = { inks: [], layers: [], options: {}, zoom: "fit" };
const worker = new Worker("worker.js");
let nextLocalId = 1;

// --------------------------------------------------------------------- setup

async function init() {
  state.inks = await (await fetch("inks.json")).json();
  worker.onmessage = onWorkerMessage;
  setupOptions();
  setupDrop();
  setupPresets();
  setupSeparation();
  setupToolbar();
  // re-render only when the stage really changed size (mobile browsers fire
  // resize when their address bar slides in and out)
  let stageSize = "";
  window.addEventListener("resize", debounce(() => {
    const st = $("#stage"), size = `${st.clientWidth}x${st.clientHeight}`;
    if (size !== stageSize && state.zoom === "fit") scheduleRender(0);
    stageSize = size;
  }, 300));
  for (const b of document.querySelectorAll("#tabs button")) {
    b.addEventListener("click", () => {
      document.body.classList.toggle("tab-right", b.dataset.tab === "right");
      for (const o of document.querySelectorAll("#tabs button")) {
        o.classList.toggle("on", o === b);
        o.setAttribute("aria-selected", o === b);
      }
      // if the page was scrolled down, start the new tab at its top, right under the tabs
      const panel = $(`#${b.dataset.tab}`);
      const y = panel.getBoundingClientRect().top + window.scrollY - $("#tabs").getBoundingClientRect().bottom;
      if (window.scrollY > y) window.scrollTo(0, y);
    });
  }
}

function defaults() {
  const d = {};
  for (const k of OPTION_KEYS) {
    const el = document.getElementById(k);
    d[k] = el.tagName === "SELECT" ? (el.querySelector("option[selected]") || el.options[0]).value : el.defaultValue;
  }
  d.paper = "#EEEBDF";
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
    el.addEventListener("input", () => { readOptions(); scheduleRender(); if (k === "dpi") renderLayerList(); });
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
  $("#download-masters").addEventListener("click", downloadAll);
  const ps = $("#preview-size");
  const saved = localStorage.getItem(PREVIEW_KEY);
  if (saved && [...ps.options].some(o => o.value === saved)) ps.value = saved;
  ps.addEventListener("change", () => { localStorage.setItem(PREVIEW_KEY, ps.value); scheduleRender(0); });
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
  const files = [...fileList].filter(f => f.type.startsWith("image/") || /\.(png|jpe?g|gif|bmp|webp|avif)$/i.test(f.name));
  for (const f of files) {
    setStatus(`Loading ${f.name}…`);
    let master, thumb;
    try {
      ({ master, thumb } = await decodeMaster(f));
    } catch (err) {
      setStatus(`${f.name}: this browser can't read that file. Export the master as PNG or JPEG.`, true);
      continue;
    }
    // The first master sets the print resolution when its file records one,
    // so grain and texture are drawn at their real physical size.
    if (!state.layers.length) {
      const dpi = readDpi(new Uint8Array(await f.slice(0, 65536).arrayBuffer()));
      if (dpi) {
        $("#dpi").value = dpi;
        readOptions();
        setStatus(`${f.name}: ${dpi} dpi from the file`);
      }
    }
    addMaster(master, thumb, f.name);
  }
  renderLayerList();
  scheduleRender(0);
}

function addMaster(master, thumb, name, ink) {
  const id = `m${nextLocalId}`;
  worker.postMessage({ type: "add", id, master });
  const used = new Set(state.layers.map(l => l.ink));
  ink = ink || DEFAULT_INKS.find(i => !used.has(i)) || "Black";
  state.layers.push({
    key: nextLocalId++, master_id: id, master, thumb, name, width: master.width, height: master.height,
    ink, density: 1, opacity: null, offset_x: 0, offset_y: 0, rotation: 0, angle: null,
    invert: false, visible: true,
  });
}

function masterThumb(master) {
  const k = Math.min(1, 160 / Math.max(master.width, master.height));
  const tw = Math.max(1, Math.round(master.width * k)), th = Math.max(1, Math.round(master.height * k));
  const small = RisoEngine.resizeMaster(master, tw, th);
  const c = document.createElement("canvas");
  c.width = small.width;
  c.height = small.height;
  const img = new ImageData(small.width, small.height);
  for (let i = 0; i < small.data.length; i++) {
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = small.data[i];
    img.data[i * 4 + 3] = 255;
  }
  c.getContext("2d").putImageData(img, 0, 0);
  return c.toDataURL();
}

function setupPresets() {
  const sel = $("#preset");
  for (const p of RisoPresets) sel.add(new Option(p.name, p.id));
  const pair = $("#pair");
  let chosen = [];
  const renderInks = () => {
    const box = $("#preset-inks");
    box.innerHTML = "";
    chosen.forEach((name, i) => {
      const row = document.createElement("div");
      row.className = "ink-row";
      const num = document.createElement("span");
      num.className = "n";
      num.textContent = i + 1;
      const sw = document.createElement("span");
      sw.className = "swatch";
      sw.style.background = inkHex(name);
      const s2 = document.createElement("select");
      s2.setAttribute("aria-label", `Chart ink ${i + 1}`);
      for (const ink of state.inks) s2.add(new Option(ink.name + (ink.fluorescent ? " ✦" : ""), ink.name));
      s2.value = name;
      s2.addEventListener("change", () => {
        chosen[i] = s2.value;
        const match = [...pair.options].find(o => o.value === chosen.join("|"));
        if (match) pair.value = match.value;
        else {
          if (![...pair.options].some(o => o.value === "")) pair.add(new Option("Custom", ""));
          pair.value = "";
        }
        renderInks();
      });
      row.append(num, sw, s2);
      box.append(row);
    });
  };
  const describe = () => {
    const p = RisoPresets.find(x => x.id === sel.value);
    if (!p) return;
    $("#pair-row").hidden = !p.pairs;
    if (p.pairs) {
      pair.innerHTML = "";
      // the chart's own suggested inks come first, then the classic sets
      const list = [p.inks, ...p.pairs.filter(x => x.join() !== p.inks.join())];
      list.forEach(inks => pair.add(new Option(inks.join(" + "), inks.join("|"))));
    }
    chosen = p.inks.slice();
    renderInks();
    $("#preset-desc").textContent = p.description;
  };
  pair.addEventListener("change", () => { if (pair.value) { chosen = pair.value.split("|"); renderInks(); } });
  sel.addEventListener("change", describe);
  describe();
  $("#preset-load").addEventListener("click", () => loadPreset(sel.value, chosen.slice()));
}

/** Replace the current masters with a built-in test chart. */
function loadPreset(id, inkList = null) {
  const p = RisoPresets.find(x => x.id === id);
  if (!p) return;
  const inks = inkList || p.inks;
  for (const l of state.layers) worker.postMessage({ type: "remove", id: l.master_id });
  state.layers = [];
  $("#dpi").value = 300; // charts are drawn at 300 dpi
  readOptions();
  p.masters().forEach(([name, master], i) => addMaster(master, masterThumb(master), `${p.name}: ${name}`, inks[i]));
  renderLayerList();
  scheduleRender(0);
}

// --------------------------------------------------------- colour separation

// Ready-made ink sets for the separation, most important ink first: with
// fewer channels the first inks are used, with more the rest are picked
// automatically to suit the image.
const SEP_STYLES = [
  { id: "auto", name: "Auto (best for the image)", inks: [] },
  { id: "classic", name: "Classic (blue, pink, yellow, black)", inks: ["Blue", "Fluorescent Pink", "Yellow", "Black"] },
  { id: "pop", name: "Fluo pop", inks: ["Fluorescent Pink", "Aqua", "Fluorescent Yellow", "Medium Blue"] },
  { id: "vintage", name: "Vintage", inks: ["Teal", "Bright Red", "Sunflower", "Midnight"] },
  { id: "duo", name: "Duotone blue + pink", inks: ["Medium Blue", "Fluorescent Pink"] },
  { id: "blackred", name: "Black + red", inks: ["Black", "Bright Red"] },
  { id: "sunset", name: "Sunset", inks: ["Purple", "Fluorescent Orange", "Yellow"] },
  { id: "ocean", name: "Ocean", inks: ["Medium Blue", "Aqua", "Mint"] },
  { id: "forest", name: "Forest", inks: ["Hunter Green", "Kelly Green", "Light Lime"] },
  { id: "mono", name: "Monochrome black", inks: ["Black"] },
  { id: "custom", name: "Custom: pick each ink", inks: [] },
];
// Looks: how the image is turned into masters, with the inks, channel count
// and press settings that suit them. `look` goes to RisoSeparate.separateLook.
const SEP_LOOKS = [
  { id: "photo", name: "Photo (natural)", inkSet: "auto", count: 3, look: {},
    press: {}, about: "Faithful separation of the photo." },
  { id: "pop", name: "Pop art", inkSet: "classic", count: 3,
    look: { colors: 5, smooth: 0.004, saturation: 1.4, contrast: 0.35 },
    press: { screen: "dots", lpi: 28 }, about: "Five flat colour areas, punchy colours and bold halftone dots (28 lpi)." },
  { id: "poster", name: "Screen print poster", inkSet: "auto", count: 3,
    look: { colors: 6, smooth: 0.003, contrast: 0.2, levels: 4 },
    press: {}, about: "Flat shapes, each ink snapped to 4 flat tones: hard edges, no gradients." },
  { id: "duotone", name: "Graphic duotone", inkSet: "duo", count: 2,
    look: { contrast: 0.5, ramp: [0.35, 1] },
    press: {}, about: "High contrast, two inks following the image's light and dark: the bright ink fills the light tones, the dark ink the shadows." },
  { id: "vintage", name: "Vintage grain", inkSet: "auto", count: 3,
    look: { saturation: 0.75, contrast: -0.25 },
    press: { grain_size: 0.8, misregistration: 3, unevenness: 0.08, paper: "#F3EBD6" },
    about: "Muted inks, softer contrast, coarse grain, a little misregistration, on cream paper." },
  { id: "lineart", name: "Line art + flat colour", inkSet: "classic", count: 3,
    look: { colors: 5, smooth: 0.004, saturation: 1.2, outline: true, lineWidth: 0.004 },
    press: {}, about: "Flat colour fills with a black outline around every shape; the last ink prints the outline." },
];
// press settings a look may change; the rest of a look's press stays at the defaults
const LOOK_PRESS_KEYS = ["screen", "lpi", "grain_size", "misregistration", "unevenness", "paper"];
const sep = { image: null, name: "", dpi: null, inks: [], worker: null, seq: 0 };

function currentLook() { return SEP_LOOKS.find(x => x.id === $("#sep-look").value) || SEP_LOOKS[0]; }

function setupSeparation() {
  const lookSel = $("#sep-look"), style = $("#sep-style"), count = $("#sep-count");
  for (const lk of SEP_LOOKS) lookSel.add(new Option(lk.name, lk.id));
  for (const st of SEP_STYLES) style.add(new Option(st.name, st.id));
  const applyStyle = () => {
    const st = SEP_STYLES.find(x => x.id === style.value), n = Number(count.value);
    const outline = !!currentLook().look.outline;
    const fills = outline ? n - 1 : n;
    if (st.id !== "custom") sep.inks = Array.from({ length: fills }, (_, i) => st.inks[i] || "");
    else sep.inks = Array.from({ length: fills }, (_, i) => sep.inks[i] || "");
    if (outline) sep.inks.push("Black");
    renderSepInks();
  };
  const applyLook = () => {
    const lk = currentLook();
    count.value = lk.count;
    style.value = lk.inkSet;
    // the look's press settings, everything else it could change back to the defaults
    const d = defaults();
    for (const k of LOOK_PRESS_KEYS) {
      const v = k in lk.press ? lk.press[k] : d[k];
      const el = $(`#${k}`);
      if (el) el.value = typeof v === "string" ? v.toLowerCase() : v;
    }
    readOptions();
    applyStyle();
    if (state.layers.length) scheduleRender();
  };
  lookSel.addEventListener("change", applyLook);
  style.addEventListener("change", applyStyle);
  count.addEventListener("change", applyStyle);
  applyStyle();

  $("#sep-file").addEventListener("change", async e => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try {
      const bmp = await createImageBitmap(f);
      const c = document.createElement("canvas");
      c.width = bmp.width;
      c.height = bmp.height;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      sep.image = { width: bmp.width, height: bmp.height, data: ctx.getImageData(0, 0, bmp.width, bmp.height).data };
      const t = document.createElement("canvas"), k = Math.min(1, 80 / Math.max(bmp.width, bmp.height));
      t.width = Math.max(1, Math.round(bmp.width * k));
      t.height = Math.max(1, Math.round(bmp.height * k));
      t.getContext("2d").drawImage(bmp, 0, 0, t.width, t.height);
      bmp.close();
      $("#sep-thumb").src = t.toDataURL();
      $("#sep-thumb").hidden = false;
      sep.name = f.name.replace(/\.[^.]+$/, "");
      sep.dpi = readDpi(new Uint8Array(await f.slice(0, 65536).arrayBuffer()));
      $("#sep-name").textContent = `${f.name} · ${sep.image.width}×${sep.image.height}px`;
      $("#sep-run").disabled = false;
    } catch (err) {
      setStatus(`${f.name}: this browser can't read that file. Try PNG or JPEG.`, true);
    }
  });
  $("#sep-run").addEventListener("click", runSeparation);
}

function renderSepInks() {
  const box = $("#sep-inks");
  box.innerHTML = "";
  sep.inks.forEach((name, i) => {
    const row = document.createElement("div");
    row.className = "ink-row";
    const num = document.createElement("span");
    num.className = "n";
    num.textContent = i + 1;
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = name ? inkHex(name) : "conic-gradient(#ffe800, #ff48b0, #0078bf, #00a95c, #ffe800)";
    const sel = document.createElement("select");
    sel.setAttribute("aria-label", `Ink ${i + 1}`);
    sel.add(new Option("Auto (best for the image)", ""));
    for (const ink of state.inks) if (ink.name !== "White") sel.add(new Option(ink.name + (ink.fluorescent ? " ✦" : ""), ink.name));
    sel.value = name;
    sel.addEventListener("change", () => {
      sep.inks[i] = sel.value;
      $("#sep-style").value = "custom";
      renderSepInks();
    });
    row.append(num, sw, sel);
    box.append(row);
  });
  const auto = sep.inks.filter(x => !x).length;
  $("#sep-desc").textContent = currentLook().about + " " + (auto
    ? `${auto === sep.inks.length ? "All inks" : `${auto} ink${auto > 1 ? "s" : ""}`} will be chosen from the catalogue to match the image. `
    : "") + "Inks print lightest first; you can change inks and order afterwards.";
}

function runSeparation() {
  if (!sep.image) return;
  const btn = $("#sep-run");
  btn.disabled = true;
  if (!sep.worker) {
    sep.worker = new Worker("worker.js");
  }
  const seq = ++sep.seq;
  const byName = n => state.inks.find(i => i.name === n);
  const lk = currentLook();
  const outlineInk = lk.look.outline ? byName(sep.inks[sep.inks.length - 1] || "Black") : null;
  const fills = lk.look.outline ? sep.inks.slice(0, -1) : sep.inks;
  const fixed = fills.filter(Boolean).map(byName);
  const candidates = state.inks.filter(i => i.name !== "White" && i.name !== outlineInk?.name);
  setStatus(fixed.length < fills.length ? "Choosing inks…" : "Separating…");
  sep.worker.onmessage = e => {
    const msg = e.data;
    if (msg.seq !== seq) return;
    if (msg.type === "progress") {
      setStatus(`${msg.stage === "pick" ? "Choosing inks" : "Separating"}… ${Math.round(msg.value * 100)}%`);
      return;
    }
    btn.disabled = false;
    if (msg.type === "error") { setStatus(msg.message, true); return; }
    for (const l of state.layers) worker.postMessage({ type: "remove", id: l.master_id });
    state.layers = [];
    if (sep.dpi) $("#dpi").value = sep.dpi;
    readOptions();
    msg.masters.forEach((m, i) => addMaster(m, masterThumb(m), `${sep.name}: ${msg.inks[i].name}`, msg.inks[i].name));
    renderLayerList();
    scheduleRender(0);
    setStatus(`Separated into ${msg.inks.map(i => i.name).join(", ")}`);
  };
  // the image is copied, not transferred, so it can be separated again with other inks
  sep.worker.postMessage({
    type: "separate", seq, image: sep.image, inks: fixed, candidates, count: fills.length,
    look: { ...lk.look, outline: outlineInk },
    options: { paper: state.options.paper, dot_gain: state.options.dot_gain, scatter: state.options.scatter },
  });
}

/** Resolution stored in a PNG (pHYs) or JPEG (JFIF) header, or null. */
function readDpi(b) {
  const u32 = i => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    for (let i = 8; i + 8 <= b.length;) {
      const len = u32(i), type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
      if (type === "pHYs" && i + 17 <= b.length && b[i + 16] === 1) {
        const dpi = Math.round(u32(i + 8) * 0.0254); // pixels per metre -> per inch
        return dpi >= 50 && dpi <= 2400 ? dpi : null;
      }
      if (type === "IDAT") break;
      i += 12 + len;
    }
  } else if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 4 < b.length;) {
      if (b[i] !== 0xff) break;
      const marker = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
      if (marker === 0xe0 && String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]) === "JFIF") {
        const unit = b[i + 11], x = (b[i + 12] << 8) | b[i + 13];
        const dpi = unit === 1 ? x : unit === 2 ? Math.round(x * 2.54) : 0;
        return dpi >= 50 && dpi <= 2400 ? dpi : null;
      }
      if (marker === 0xda) break;
      i += 2 + len;
    }
  }
  return null;
}

/** Decode an image file in the browser into a greyscale master and a thumbnail. */
async function decodeMaster(file) {
  const bmp = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const rgba = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  const master = RisoEngine.rgbaToMaster(rgba, bmp.width, bmp.height);

  const t = document.createElement("canvas");
  const k = Math.min(1, 160 / Math.max(bmp.width, bmp.height));
  t.width = Math.max(1, Math.round(bmp.width * k));
  t.height = Math.max(1, Math.round(bmp.height * k));
  const tctx = t.getContext("2d");
  tctx.fillStyle = "#fff";
  tctx.fillRect(0, 0, t.width, t.height);
  tctx.filter = "grayscale(1)";
  tctx.drawImage(bmp, 0, 0, t.width, t.height);
  bmp.close();
  return { master, thumb: t.toDataURL() };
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
    $(".thumb", li).src = layer.thumb;
    $(".name", li).textContent = layer.name;
    $(".name", li).title = layer.name;
    const dpi = state.options.dpi || 300;
    const cm = v => (v / dpi * 2.54).toFixed(1);
    $(".dims", li).textContent = `${layer.width}×${layer.height}px · ${cm(layer.width)}×${cm(layer.height)} cm`;
    $(".dims", li).title = `${layer.width}×${layer.height} px, printed at ${dpi} dpi = ${cm(layer.width)} × ${cm(layer.height)} cm`;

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
    $(".save", li).addEventListener("click", () => saveBlob(masterPng(layer), masterFileName(layer, idx)));
    $(".vis", li).addEventListener("click", () => { layer.visible = !layer.visible; renderLayerList(); scheduleRender(); });
    $(".del", li).addEventListener("click", () => {
      state.layers.splice(idx, 1);
      worker.postMessage({ type: "remove", id: layer.master_id });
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
  $("#download-masters").disabled = !state.layers.length;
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

function job(maxSize) {
  return {
    layers: state.layers.map(l => ({
      master_id: l.master_id, ink: inkSpec(l), density: l.density, opacity: l.opacity,
      offset_x: l.offset_x, offset_y: l.offset_y, rotation: l.rotation, angle: l.angle,
      invert: l.invert, visible: l.visible,
    })),
    options: state.options,
    maxSize,
  };
}

function inkSpec(layer) {
  if (layer.ink.startsWith("#")) return { hex: layer.ink, opacity: 0.06 };
  const ink = state.inks.find(i => i.name === layer.ink);
  return { hex: ink.hex, opacity: ink.opacity };
}

// One render runs in the worker at a time. While it runs, only the newest
// request is kept, so dragging a slider never builds up a backlog.
const jobs = { seq: 0, busy: false, pending: null, waiters: new Map() };

function runJob(maxSize) {
  return new Promise((resolve, reject) => {
    const seq = ++jobs.seq;
    const req = { type: "render", seq, ...job(maxSize) };
    jobs.waiters.set(seq, { resolve, reject, t0: performance.now() });
    if (jobs.busy) {
      if (jobs.pending) {
        jobs.waiters.get(jobs.pending.seq)?.reject(new DOMException("superseded", "AbortError"));
        jobs.waiters.delete(jobs.pending.seq);
      }
      jobs.pending = req;
    } else {
      jobs.busy = true;
      worker.postMessage(req);
    }
  });
}

function onWorkerMessage(e) {
  const msg = e.data;
  const waiter = jobs.waiters.get(msg.seq);
  jobs.waiters.delete(msg.seq);
  if (jobs.pending) {
    worker.postMessage(jobs.pending);
    jobs.pending = null;
  } else {
    jobs.busy = false;
  }
  if (!waiter) return;
  if (msg.type === "error") waiter.reject(new Error(msg.message));
  else waiter.resolve({ ...msg, ms: performance.now() - waiter.t0 });
}

// While settings change quickly (dragging a slider) a half-size draft is
// rendered right away; the full preview follows once input pauses.
let draftTimer = null, refineTimer = null;
function scheduleRender(delay = 40) {
  clearTimeout(draftTimer);
  clearTimeout(refineTimer);
  if (delay === 0) { doRender(false); return; }
  draftTimer = setTimeout(() => doRender(true), delay);
  refineTimer = setTimeout(() => doRender(false), 350);
}

function previewMaxSize(draft) {
  if (state.zoom === "actual") return null; // 100%: full resolution
  const stage = $("#stage");
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const screen = Math.round(Math.max(stage.clientWidth, stage.clientHeight) * dpr);
  const choice = $("#preview-size").value;
  let size = choice === "screen" ? screen : Math.min(Number(choice), screen);
  if (draft) size = Math.round(size / 2);
  return Math.max(64, size);
}

let previewSeq = 0;
async function doRender(draft) {
  const canvas = $("#preview");
  if (!state.layers.length) {
    canvas.hidden = true; $("#empty").hidden = false; setStatus("");
    return;
  }
  // a draft of the full-resolution view would still be slow; skip it
  if (draft && state.zoom === "actual") return;
  const stage = $("#stage");
  const maxSize = previewMaxSize(draft);
  const mine = ++previewSeq;
  stage.classList.add("loading");
  setStatus(draft ? "Draft…" : "Printing…");
  try {
    const r = await runJob(maxSize);
    if (mine < shownSeq) return; // never paint an older result over a newer one
    shownSeq = mine;
    canvas.width = r.width;
    canvas.height = r.height;
    canvas.getContext("2d").putImageData(new ImageData(r.data, r.width, r.height), 0, 0);
    const dpr = window.devicePixelRatio || 1;
    canvas.style.width = state.zoom === "actual" ? `${r.width / dpr}px` : "";
    canvas.hidden = false; $("#empty").hidden = true;
    if (mine === previewSeq) {
      setStatus(draft ? "Draft" : `Preview ${r.width}×${r.height} px · ${(r.ms / 1000).toFixed(1)} s`);
    }
  } catch (err) {
    if (err.name !== "AbortError") setStatus(err.message, true);
  } finally {
    if (mine === previewSeq) stage.classList.remove("loading");
  }
}
let shownSeq = 0;

/** Full-resolution render of the current print as a PNG blob. */
async function previewPng() {
  const r = await runJob(null);
  const c = document.createElement("canvas");
  c.width = r.width;
  c.height = r.height;
  c.getContext("2d").putImageData(new ImageData(r.data, r.width, r.height), 0, 0);
  const blob = await new Promise(res => c.toBlob(res, "image/png"));
  return withDpi(new Uint8Array(await blob.arrayBuffer()), state.options.dpi);
}

async function download() {
  const btn = $("#download");
  btn.disabled = true;
  setStatus("Rendering full size…");
  try {
    saveBlob(await previewPng(), "riso-print.png");
    setStatus("Downloaded");
  } catch (err) {
    if (err.name !== "AbortError") setStatus(err.message, true);
  } finally {
    btn.disabled = !state.layers.length;
  }
}

/** Every master (greyscale, named by print order and ink) plus the preview, in one zip. */
async function downloadAll() {
  const btn = $("#download-masters");
  btn.disabled = true;
  setStatus("Packing masters…");
  try {
    const files = [];
    for (const [idx, layer] of state.layers.entries()) {
      files.push([masterFileName(layer, idx), await masterPng(layer)]);
    }
    setStatus("Rendering full-size preview…");
    files.push(["preview.png", await previewPng()]);
    saveBlob(zip(files), "riso-masters.zip");
    setStatus(`Downloaded ${state.layers.length} master${state.layers.length > 1 ? "s" : ""} + preview`);
  } catch (err) {
    if (err.name !== "AbortError") setStatus(err.message, true);
  } finally {
    btn.disabled = !state.layers.length;
  }
}

/** "1-medium-blue.png": print order first so the files sort in drum order. */
function masterFileName(layer, idx) {
  const ink = layer.ink.startsWith("#") ? `ink-${layer.ink.slice(1)}` : layer.ink;
  const slug = ink.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${idx + 1}-${slug || "ink"}.png`;
}

/** The master exactly as it goes to the drum: 8-bit greyscale PNG, black = ink, tagged with the print dpi. */
async function masterPng(layer) {
  const { width, height, data } = layer.master;
  const raw = new Uint8Array((width + 1) * height); // filter byte 0 + row
  for (let y = 0; y < height; y++) {
    const row = data.subarray(y * width, (y + 1) * width);
    const o = y * (width + 1) + 1;
    if (layer.invert) for (let x = 0; x < width; x++) raw[o + x] = 255 - row[x];
    else raw.set(row, o);
  }
  const idat = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8; // bit depth; colour type 0 = greyscale
  return new Blob([PNG_SIGNATURE, pngChunk("IHDR", ihdr), physChunk(state.options.dpi), pngChunk("IDAT", idat), pngChunk("IEND", new Uint8Array(0))],
    { type: "image/png" });
}

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function pngChunk(type, body) {
  const out = new Uint8Array(12 + body.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  v.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

function physChunk(dpi) {
  const body = new Uint8Array(9);
  const ppm = Math.round((dpi || 300) / 0.0254);
  new DataView(body.buffer).setUint32(0, ppm);
  new DataView(body.buffer).setUint32(4, ppm);
  body[8] = 1; // unit: metre
  return pngChunk("pHYs", body);
}

/**
 * Tag a browser-made PNG with the print dpi so it opens at print size. Safari
 * already writes its own pHYs (72 dpi), and a second one makes the file
 * invalid, so any existing pHYs is dropped and ours goes right after IHDR.
 */
function withDpi(png, dpi) {
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const parts = [png.subarray(0, 8)];
  for (let i = 8; i + 12 <= png.length;) {
    const end = i + 12 + v.getUint32(i);
    const type = String.fromCharCode(...png.subarray(i + 4, i + 8));
    if (type !== "pHYs") parts.push(png.subarray(i, end));
    if (type === "IHDR") parts.push(physChunk(dpi));
    i = end;
  }
  return new Blob(parts, { type: "image/png" });
}

let CRC_TABLE = null;
function crc32(bytes, crc = 0) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  crc = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return ~crc >>> 0;
}

/** Minimal uncompressed ("stored") zip; PNGs are already compressed. */
function zip(files) {
  return (async () => {
    const parts = [], central = [];
    let offset = 0;
    for (const [name, blob] of files) {
      const data = new Uint8Array(await blob.arrayBuffer());
      const fname = new TextEncoder().encode(name);
      const crc = crc32(data);
      const local = new Uint8Array(30 + fname.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8 names
      lv.setUint16(12, 0x21, true); // date 1980-01-01
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, fname.length, true);
      local.set(fname, 30);
      const dir = new Uint8Array(46 + fname.length);
      const dv = new DataView(dir.buffer);
      dv.setUint32(0, 0x02014b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 20, true);
      dv.setUint16(8, 0x0800, true);
      dv.setUint16(14, 0x21, true);
      dv.setUint32(16, crc, true);
      dv.setUint32(20, data.length, true);
      dv.setUint32(24, data.length, true);
      dv.setUint16(28, fname.length, true);
      dv.setUint32(42, offset, true);
      dir.set(fname, 46);
      parts.push(local, data);
      central.push(dir);
      offset += local.length + data.length;
    }
    const size = central.reduce((n, d) => n + d.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, size, true);
    ev.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: "application/zip" });
  })();
}

async function saveBlob(blob, name) {
  const url = URL.createObjectURL(await blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// -------------------------------------------------------------------- utils

function setStatus(msg, err = false) {
  const s = $("#status");
  s.textContent = msg;
  s.classList.toggle("err", err);
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

init();
