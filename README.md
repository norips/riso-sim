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
- Download the full-size render as a PNG.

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

## Photoshop panel

`photoshop-plugin/` holds a Photoshop (UXP) panel that lets you work on each
ink as a layer group, with a live overprint preview, simulates the print with
the same renderer as the static site, and exports the greyscale masters. See [photoshop-plugin/README.md](photoshop-plugin/README.md).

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
