# RisoSim for Photoshop (UXP panel)

A Photoshop panel that works like Multichannel mode for riso, but keeps
layers. Each riso ink is a layer group: you paint inside it in greyscale
(black = full ink) with as many layers, masks and adjustments as you like,
and Photoshop shows the inks overprinting in colour while you work.

Status: **step 1 test build**. It can set the paper colour, add inks, select
an ink to draw on, toggle the ink colours, and export one greyscale master per
drum. Spot-channel export and the RisoSim render come in the next steps (see
the plan).

## Load it in Photoshop

Requires Photoshop 2024 (v25) or newer; built for Photoshop 2026 on Windows.

1. Install the **UXP Developer Tool** from the Creative Cloud app
   (Apps > All apps > UXP Developer Tools).
2. In Photoshop, enable developer mode: Settings > Plugins > Enable Developer Mode,
   then restart Photoshop.
3. In UXP Developer Tool: **Add Plugin** and pick `photoshop-plugin/manifest.json`
   from this repo, then **Load** (or Load & Watch to reload on file changes).
4. Open the panel from Plugins > RisoSim.

## How an ink is built

```
RISO · Fluorescent Pink #FF48B0   group, blend mode Multiply
├─ [ink colour]                   solid fill #FF48B0, blend mode Screen, locked
├─ [greyscale guard]              Hue/Saturation, saturation -100, locked
├─ Draw here                      your layers: black = full ink
└─ [paper]                        white fill, locked
```

- Screen maps black to the ink colour and white to white; Multiply on the group
  overprints the inks like transparent riso ink. This is a quick preview, the
  RisoSim render is the accurate one.
- The greyscale guard means any colour you paint with only counts by its lightness.
- Group order in the Layers panel is the print order: the bottom ink prints first.
- The ink name and hex live in the group name, so renaming the part before the
  hex renames the ink. Don't remove the hex.
- `RISO · Paper` at the bottom of the document is the paper colour.

## Export masters

**Export masters…** asks for a folder and writes `01-<ink>.png`, `02-<ink>.png`…
(8-bit greyscale at the document resolution, numbered in print order) and a
`job.json` with the ink names and colours. Drop the PNGs into RisoSim in the
same order.

## Development

Plain JavaScript, no build step. Pure logic (naming, PNG encoding, pixel
conversion, ink library sync with `src/risosim/inks.py`) is tested with node:

```sh
cd photoshop-plugin
npm test
```

The Photoshop side (`src/document.js`, `src/panel.js`) can only be tested in
Photoshop.
