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

Rendering happens in the browser (a Web Worker running `static/engine.js`),
so your masters never leave your computer and the app works as a plain
static site.

### As a static site

`src/risosim/static/` is the whole app: host that folder on any static host
(GitHub Pages, Netlify, S3, an nginx folder…). The included
`.github/workflows/pages.yml` publishes it to GitHub Pages on every push to
`main`; enable it once under *Settings > Pages > Source: GitHub Actions*.

### Locally with pixi

RisoSim is managed with [pixi](https://pixi.sh) and supports **Windows (win-64)
and Linux (linux-64)**.

```sh
# install pixi once: https://pixi.sh/latest/#installation
pixi run start     # FastAPI server: the UI plus the render API
pixi run static    # only the static files, exactly like a static host
```

Then open http://127.0.0.1:8000. Use `pixi run dev` for auto-reload while
working on the code, and `pixi run test` to run the Python and JavaScript
tests.

To reach it from other machines on your network:

```sh
pixi run start --host 0.0.0.0 --port 8080
```

Add `--open` to open your browser automatically.

## Photoshop panel

`photoshop-plugin/` holds a Photoshop (UXP) panel that lets you work on each
ink as a layer group, with a live overprint preview, simulates the print with
the same renderer as the static site, and exports the greyscale masters. See [photoshop-plugin/README.md](photoshop-plugin/README.md).

## How the simulation works

The same model is implemented twice: `src/risosim/static/engine.js` for the
browser and `src/risosim/engine.py` for the server API. They give matching
results (same tone and colour, different random grain); keep them in sync
when changing the model. The ink list lives in `static/inks.json` and is
shared by both.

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

## Server API

`pixi run start` also exposes a render API, useful for scripts and plugins
that want to render without a browser. The web UI itself does not use it.

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/inks` | Ink catalogue |
| `POST` | `/api/masters` | Upload a master (multipart `file`), returns its `id` |
| `GET` | `/api/masters/{id}/thumb` | Thumbnail of a master |
| `DELETE` | `/api/masters/{id}` | Forget a master |
| `POST` | `/api/render` | Render; JSON body with `layers`, `options`, `max_size`, `format` |

Interactive docs are at `/docs` while the server runs. Masters are kept in
memory only (last 64 uploads) and are lost when the server stops.

Ink colours are the on-screen values RISO publishes; fluorescent inks are
brighter on paper than any screen can show.
