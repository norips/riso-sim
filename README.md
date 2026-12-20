# RisoSim

A risograph print simulator that runs entirely in your browser. Photoshop
has no proper way to preview a riso job, so RisoSim takes the files you would
actually send to the duplicator, one **greyscale master per drum**, and shows
you what the print will look like.

- Drop in one master per colour (black = full ink, white = no ink).
- Pick a RISO ink for each master (60 standard and fluorescent inks, or any custom hex).
- Drag the masters into print order. Inks overprint like real soy inks: mostly
  transparent, with a little hiding power, so order matters.
- Choose the paper and the screen: stochastic grain (like RISO's grain touch),
  halftone dots, line screen or continuous tone.
- Tune the press: dot gain, ink spread, uneven ink density, drum banding,
  missing-ink speckle, paper texture and misregistration (per drum, or random
  with "New pull").
- Fast previews: masters are downscaled once per preview size (Fast 800 px,
  Balanced 1200 px or fit screen), with a half-size draft while you drag a
  slider. The 100% view and the PNG export always use full resolution.
- Built-in test charts: a 3-ink and a 2-ink colour mixer (10 × 10 tint grid),
  a 5 × 5 two-ink mix sheet in 25% steps with a picker for the classic ink
  pairs (also on the other two-ink charts), tint steps and overlapping gradients, generated in the browser at 300 dpi.
- Colour image → masters: upload a colour picture, choose a look (Photo,
  Pop art, Screen print poster, Graphic duotone, Vintage grain, Line art +
  flat colour), 1 to 6 inks and an ink set (Auto picks the inks that
  reproduce the image best; Classic, Fluo pop, Vintage, Duotone, Black + red,
  Sunset, Ocean, Forest, Monochrome, or pick each ink), and RisoSim separates
  it into greyscale masters. Looks posterise into flat shapes, snap tones,
  draw outlines or follow the image's tones, and set the press (halftone
  dots, grain, misregistration, paper). It uses
  the preview's own ink model (tone curve, paper scatter, ink opacity, print
  order), so the preview is the closest print of the image those inks allow.
  Inks print lightest first. Code: `web/separate.js`.
- Download the full-size render as a PNG, any master as an 8-bit greyscale PNG
  (⤓ on its row), or everything as one zip: `1-blue.png`, `2-fluorescent-pink.png`…
  (print order + ink) and `preview.png`, all tagged with the print dpi. Use the
  masters to print a chart on a real riso and compare it with the preview.

## Run it

RisoSim is a static site: everything, including rendering, runs in your
browser (a Web Worker running `web/engine.js`). Your masters never leave your
computer, and there is no server-side code.

### Host it

`web/` is the whole app. Put that folder on any static host (GitHub Pages,
Netlify, S3, an nginx folder…). The included `.github/workflows/pages.yml`
publishes it to GitHub Pages on every push to `main`; enable it once under
*Settings > Pages > Source: GitHub Actions*.

### Run it locally with pixi

The dev tooling is managed with [pixi](https://pixi.sh) for **Windows (win-64)
and Linux (linux-64)**; it only installs Node.js.

```sh
# install pixi once: https://pixi.sh/latest/#installation
pixi run start                      # http://127.0.0.1:8000
pixi run start --port 8080 --open   # other port, open the browser
pixi run test                       # renderer tests
```

You can also just open `web/` with any static file server.

## Calibration

The defaults are fitted to an aligned pair: a RISOTTO test print (Medium Blue
on Context Natural, RISO "screen 106") and the greyscale file it was printed
from. With default settings, rendering that file in Medium Blue matches the
photo to within about 5 RGB levels on flat tints, with similar grain strength.

- **Tone curve** (`TONE_KNOTS` in `web/engine.js`): measured master coverage →
  printed ink area. Light tints hold a minimum dot, mid-tones print lighter,
  and shadows fill in. **Dot gain** scales it (0 = linear, 1 = measured).
- **Paper scatter** (Yule–Nielsen n = 4): light scattering in the paper makes
  tints deeper and more saturated than their area alone suggests.
- **Grain**: sub-pixel stochastic dots, plus fine ink mottle and slight
  clumping. No speckle, and almost no banding or blotches.
- **Colours**: the "Natural" paper and Medium Blue are taken from the photo.
  The other inks still use RISO's published screen colours.

Grain, paper texture and speckle are drawn at their physical size from
**Master DPI**, which is read from PNG/JPEG files when they record it.

## How the simulation works

The renderer is `web/engine.js` (no dependencies; it also runs in Node for the
tests). The ink catalogue is `web/inks.json`.

Each master is processed in print order:

1. **Misregistration**: the master is offset and rotated by the per-drum
   offset plus an optional random jitter.
2. **Dot gain**: mid-tones darken as ink soaks into the paper.
3. **Screening**: grain (high-passed noise threshold, like a stochastic FM
   screen), round dots or lines at a per-drum angle (15°, 75°, 0°, 45° by
   default), or none.
4. **Ink spread**: dot edges soften.
5. **Ink laydown**: low-frequency density variation, horizontal drum banding
   and tiny spots where ink did not transfer.
6. **Compositing in linear light**: each ink multiplies with what is already
   on the paper, then its opacity partly covers it. This is why a light ink
   printed last over a dark one still shows a little.

Ink colours are the on-screen values RISO publishes; fluorescent inks are
brighter on paper than any screen can show.
