"use strict";
// Photoshop side: build and read ink groups in the active document.
// Every function that changes the document must run inside
// core.executeAsModal; the panel does that through `modal()` below.

const { app, core, action, constants, imaging } = require("photoshop");
const naming = require("./naming.js");
const { toGrayMaster } = require("./pixels.js");
const { previewSize } = require("./simulate.js");

function activeDocument() {
  const doc = app.activeDocument;
  if (!doc) throw new Error("Open or create a document first.");
  return doc;
}

function modal(commandName, fn) {
  return core.executeAsModal((ctx) => fn(ctx), { commandName });
}

function rgbDescriptor(hex) {
  const c = naming.hexToRgb(hex);
  // batchPlay spells green "grain".
  return { _obj: "RGBColor", red: c.red, grain: c.green, blue: c.blue };
}

async function selectLayer(id) {
  await action.batchPlay(
    [{ _obj: "select", _target: [{ _ref: "layer", _id: id }], makeVisible: false }],
    {}
  );
}

// Makes a solid colour fill layer above the active layer and returns it.
async function makeSolidFill(doc, name, hex) {
  await action.batchPlay(
    [
      {
        _obj: "make",
        _target: [{ _ref: "contentLayer" }],
        using: {
          _obj: "contentLayer",
          name,
          type: { _obj: "solidColorLayer", color: rgbDescriptor(hex) },
        },
      },
    ],
    {}
  );
  const layer = doc.activeLayers[0];
  layer.name = name;
  return layer;
}

// Hue/Saturation at -100 saturation: whatever colour the user paints with,
// the ink only sees its lightness.
async function makeGreyscaleGuard(doc, name) {
  await action.batchPlay(
    [
      {
        _obj: "make",
        _target: [{ _ref: "adjustmentLayer" }],
        using: {
          _obj: "adjustmentLayer",
          name,
          type: {
            _obj: "hueSaturation",
            presetKind: { _enum: "presetKindType", _value: "presetKindCustom" },
            colorize: false,
            adjustment: [{ _obj: "hueSatAdjustmentV2", hue: 0, saturation: -100, lightness: 0 }],
          },
        },
      },
    ],
    {}
  );
  const layer = doc.activeLayers[0];
  layer.name = name;
  return layer;
}

async function makePixelLayer(doc, name) {
  if (typeof doc.createPixelLayer === "function") return doc.createPixelLayer({ name });
  return doc.createLayer({ name });
}

function findTopLevel(doc, id) {
  const layer = doc.layers.find((l) => l.id === id);
  if (!layer) throw new Error("That ink is no longer in the document. Press Refresh.");
  return layer;
}

function helper(group, key) {
  return (group.layers || []).find((l) => l.name === naming.HELPER[key]) || null;
}

function listInks(doc) {
  doc = doc || app.activeDocument;
  if (!doc) return [];
  return naming.inksInPrintOrder(doc.layers.map((l) => ({ name: l.name, id: l.id })));
}

// Paper colour layer at the bottom of the document, outside every ink.
async function ensurePaper(hex) {
  const doc = activeDocument();
  let paper = doc.layers.find((l) => l.name === naming.PAPER_LAYER);
  if (paper) {
    paper.allLocked = false;
    await selectLayer(paper.id);
    await action.batchPlay(
      [
        {
          _obj: "set",
          _target: [{ _ref: "contentLayer", _enum: "ordinal", _value: "targetEnum" }],
          to: { _obj: "solidColorLayer", color: rgbDescriptor(hex) },
        },
      ],
      {}
    );
  } else {
    await selectLayer(doc.layers[doc.layers.length - 1].id);
    paper = await makeSolidFill(doc, naming.PAPER_LAYER, hex);
    const others = doc.layers.filter((l) => l.id !== paper.id);
    const last = others[others.length - 1];
    if (last && last.isBackgroundLayer) {
      paper.move(last, constants.ElementPlacement.PLACEBEFORE);
    } else if (last) {
      paper.move(last, constants.ElementPlacement.PLACEAFTER);
    }
  }
  paper.allLocked = true;
  return paper;
}

// Adds an ink on top of the stack (printed last) and selects its draw layer.
async function addInk(ink) {
  const doc = activeDocument();
  const hex = naming.normalizeHex(ink.hex);
  await selectLayer(doc.layers[0].id);

  // Created bottom to top: each new layer lands above the previous one.
  const paper = await makeSolidFill(doc, naming.HELPER.paper, "#FFFFFF");
  const draw = await makePixelLayer(doc, naming.DRAW_LAYER);
  const guard = await makeGreyscaleGuard(doc, naming.HELPER.guard);
  const fill = await makeSolidFill(doc, naming.HELPER.ink, hex);
  fill.blendMode = constants.BlendMode.SCREEN;

  const group = await doc.createLayerGroup({
    name: naming.inkGroupName({ name: ink.name, hex }),
    fromLayers: [paper, draw, guard, fill],
    blendMode: constants.BlendMode.MULTIPLY,
  });
  // If the active layer was inside another group, pull the new ink out to the top.
  if (doc.layers[0].id !== group.id) {
    group.move(doc.layers[0], constants.ElementPlacement.PLACEBEFORE);
  }
  group.blendMode = constants.BlendMode.MULTIPLY;
  for (const l of [paper, guard, fill]) l.allLocked = true;

  await selectLayer(draw.id);
  setForegroundBlack();
  return group;
}

function setForegroundBlack() {
  const black = new app.SolidColor();
  black.rgb.red = 0;
  black.rgb.green = 0;
  black.rgb.blue = 0;
  app.foregroundColor = black;
}

// Selects the topmost user layer of an ink (making one if it has none).
async function drawOnInk(groupId) {
  const doc = activeDocument();
  const group = findTopLevel(doc, groupId);
  group.visible = true;
  let target = (group.layers || []).find((l) => !naming.isHelperLayerName(l.name));
  if (!target) {
    const guard = helper(group, "guard") || helper(group, "paper");
    if (guard) await selectLayer(guard.id);
    target = await makePixelLayer(doc, naming.DRAW_LAYER);
    const paper = helper(group, "paper");
    if (paper) target.move(paper, constants.ElementPlacement.PLACEBEFORE);
  }
  await selectLayer(target.id);
  setForegroundBlack();
}

// Shows or hides the ink colour of every ink: hidden = see the raw masters.
function setInkColoursVisible(visible) {
  const doc = activeDocument();
  for (const ink of listInks(doc)) {
    const fill = helper(findTopLevel(doc, ink.id), "ink");
    if (fill) fill.visible = visible;
  }
}

// Reads one ink as a greyscale master (black = full ink). Temporarily hides
// everything else; the caller restores visibility via `snapshotVisibility`.
// targetSize: optional {width, height}; Photoshop downscales while reading.
async function readMaster(doc, groupId, targetSize) {
  const group = findTopLevel(doc, groupId);
  for (const l of doc.layers) l.visible = l.id === groupId;
  const fill = helper(group, "ink");
  if (fill) fill.visible = false;

  const opts = { documentID: doc.id, componentSize: 8 };
  if (targetSize) opts.targetSize = targetSize;
  const result = await imaging.getPixels(opts);
  const img = result.imageData;
  try {
    const data = await img.getData({ chunky: true });
    const gray = toGrayMaster(new Uint8Array(data.buffer || data), img.width, img.height, img.components);
    return { gray, width: img.width, height: img.height };
  } finally {
    img.dispose();
  }
}

function snapshotVisibility(doc) {
  const saved = [];
  const walk = (layers) => {
    for (const l of layers) {
      saved.push([l, l.visible]);
      if (l.layers) walk(l.layers);
    }
  };
  walk(doc.layers);
  return () => {
    for (const [l, v] of saved) {
      try {
        l.visible = v;
      } catch (e) {
        // layer removed meanwhile: nothing to restore
      }
    }
  };
}

// Reads every ink, in print order, as {ink, gray, width, height, dpi,
// fullWidth, fullHeight}. With maxSide, masters are read downscaled to fit.
async function renderMasters(ctx, maxSide) {
  const doc = activeDocument();
  const inks = listInks(doc);
  if (!inks.length) throw new Error("No inks in this document yet. Add one first.");
  const hc = ctx && ctx.hostControl;
  const suspension = hc ? await hc.suspendHistory({ documentID: doc.id, name: "Read riso masters" }) : null;
  const restore = snapshotVisibility(doc);
  const fullWidth = Math.round(Number(doc.width));
  const fullHeight = Math.round(Number(doc.height));
  const targetSize = maxSide ? previewSize(fullWidth, fullHeight, maxSide) : null;
  const out = [];
  try {
    for (const ink of inks) {
      const m = await readMaster(doc, ink.id, targetSize);
      out.push({ ink, gray: m.gray, width: m.width, height: m.height, dpi: doc.resolution, fullWidth, fullHeight });
    }
  } finally {
    restore();
    if (suspension) await hc.resumeHistory(suspension, false);
  }
  return out;
}

// Opens a RisoSim render ({width, height, data: RGBA}) as a new document.
async function openRenderAsDocument(render, name, dpi) {
  const newDoc = await app.createDocument({
    name,
    width: render.width,
    height: render.height,
    resolution: dpi || 300,
    mode: "RGBColorMode",
    fill: "transparent",
  });
  const layer = newDoc.layers[0];
  const imageData = await imaging.createImageDataFromBuffer(render.data, {
    width: render.width,
    height: render.height,
    components: 4,
    colorSpace: "RGB",
    colorProfile: "sRGB IEC61966-2.1",
  });
  try {
    await imaging.putPixels({ documentID: newDoc.id, layerID: layer.id, imageData, replace: true });
  } finally {
    imageData.dispose();
  }
  layer.name = "RisoSim render";
  return newDoc;
}

module.exports = {
  openRenderAsDocument,
  activeDocument,
  modal,
  listInks,
  ensurePaper,
  addInk,
  drawOnInk,
  setInkColoursVisible,
  renderMasters,
};
