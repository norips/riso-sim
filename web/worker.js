/* Renders off the main thread so the UI stays responsive. */
"use strict";
importScripts("engine.js");

const masters = new Map();

self.onmessage = e => {
  const msg = e.data;
  if (msg.type === "add") {
    masters.set(msg.id, msg.master);
  } else if (msg.type === "remove") {
    masters.delete(msg.id);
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

  const visible = [];
  for (const l of layers) {
    const master = masters.get(l.master_id);
    if (!master) throw new Error("master not loaded");
    if (l.visible === false) continue;
    visible.push({ ...l, master });
  }
  const opts = { ...options, scale, canvas: { width: base.width, height: base.height } };
  if (!visible.length) {
    const blank = { width: 1, height: 1, data: new Uint8Array([255]) };
    return RisoEngine.render([{ master: blank, ink: { hex: "#000000", opacity: 0 } }], opts);
  }
  return RisoEngine.render(visible, opts);
}
