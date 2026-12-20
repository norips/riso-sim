/* Renders off the main thread so the UI stays responsive. */
"use strict";
importScripts("engine.js", "separate.js");

const masters = new Map();
// Downscaled copies of masters per preview size, so a preview only touches
// preview-sized pixels instead of re-shrinking the full-size master each time.
const scaled = new Map();
const MAX_SCALED = 24;

function scaledMaster(id, w, h) {
  const master = masters.get(id);
  if (!master) throw new Error("master not loaded");
  if (master.width <= w * 1.5 && master.height <= h * 1.5) return master;
  const key = `${id}@${w}x${h}`;
  let m = scaled.get(key);
  if (m) {
    scaled.delete(key); // refresh LRU position
  } else {
    m = RisoEngine.resizeMaster(master, w, h);
  }
  scaled.set(key, m);
  while (scaled.size > MAX_SCALED) scaled.delete(scaled.keys().next().value);
  return m;
}

self.onmessage = e => {
  const msg = e.data;
  if (msg.type === "add") {
    masters.set(msg.id, msg.master);
  } else if (msg.type === "remove") {
    masters.delete(msg.id);
    for (const key of [...scaled.keys()]) if (key.startsWith(`${msg.id}@`)) scaled.delete(key);
  } else if (msg.type === "separate") {
    // colour separation runs in its own worker instance, so the preview stays responsive
    try {
      const progress = (stage, value) => self.postMessage({ type: "progress", seq: msg.seq, stage, value });
      let inks = msg.inks;
      if (msg.count > inks.length) {
        inks = RisoSeparate.pickInks(msg.image, msg.candidates, msg.count, msg.options, inks, v => progress("pick", v));
      } else {
        inks = RisoSeparate.printOrder(inks.slice(0, msg.count));
      }
      const masters = RisoSeparate.separate(msg.image, inks, msg.options, v => progress("separate", v));
      self.postMessage({ type: "separated", seq: msg.seq, inks, masters }, masters.map(m => m.data.buffer));
    } catch (err) {
      self.postMessage({ type: "error", seq: msg.seq, message: String(err && err.message || err) });
    }
  } else if (msg.type === "render") {
    try {
      const result = renderJob(msg);
      self.postMessage({ type: "result", seq: msg.seq, ...result }, [result.data.buffer]);
    } catch (err) {
      self.postMessage({ type: "error", seq: msg.seq, message: String(err && err.message || err) });
    }
  }
};

function renderJob({ layers, options, maxSize }) {
  if (!layers.length) throw new Error("no masters");
  const base = masters.get(layers[0].master_id);
  if (!base) throw new Error("master not loaded");
  let scale = 1;
  const longest = Math.max(base.width, base.height);
  if (maxSize && longest > maxSize) scale = maxSize / longest;

  const w = Math.max(1, Math.round(base.width * scale));
  const h = Math.max(1, Math.round(base.height * scale));
  const visible = [];
  for (const l of layers) {
    if (!masters.has(l.master_id)) throw new Error("master not loaded");
    if (l.visible === false) continue;
    visible.push({ ...l, master: scaledMaster(l.master_id, w, h) });
  }
  const opts = { ...options, scale, canvas: { width: base.width, height: base.height } };
  if (!visible.length) {
    const blank = { width: 1, height: 1, data: new Uint8Array([255]) };
    return RisoEngine.render([{ master: blank, ink: { hex: "#000000", opacity: 0 } }], opts);
  }
  return RisoEngine.render(visible, opts);
}
