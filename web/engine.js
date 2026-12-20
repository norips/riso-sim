/*
 * RisoSim browser renderer: a JavaScript port of src/risosim/engine.py.
 *
 * Each layer is one master (greyscale, 0 = full ink, 255 = no ink) printed in
 * list order. Per layer: misregistration, dot gain, screening (grain / dots /
 * lines / none), ink spread, uneven laydown (blotches, drum banding, speckle),
 * then compositing in linear light where each ink multiplies with the paper
 * and partly covers it according to its opacity.
 *
 * Works in a browser, a Web Worker and Node (for tests). No dependencies.
 */
(function (root) {
  "use strict";

  const DEFAULT_ANGLES = [15, 75, 0, 45, 30, 60];

  const DEFAULT_OPTIONS = {
    paper: "#EEEBDF",
    screen: "grain",
    dpi: 300,
    lpi: 65,
    grain_size: 0.2,
    dot_gain: 1, // strength of the calibrated riso tone curve (0 = linear)
    scatter: 4, // Yule-Nielsen n: light scattering in the paper saturates tints (1 = none)
    ink_spread: 0.6,
    unevenness: 0.02,
    mottle: 0.03, // fine ink-film variation (visible even in solids)
    clumping: 0.05, // soft mid-tone mottle from grain dots clumping
    banding: 0.005,
    speckle: 0,
    paper_texture: 0.04,
    misregistration: 0,
    seed: 1,
    scale: 1,
    canvas: null, // {width, height}; defaults to the first layer's master
  };

  // ------------------------------------------------------------------ colour

  function hexToRgb(value) {
    let v = String(value).trim().replace(/^#/, "");
    if (v.length === 3) v = v.split("").map(c => c + c).join("");
    if (!/^[0-9a-fA-F]{6}$/.test(v)) throw new Error(`invalid hex colour: ${value}`);
    return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
  }

  function srgbToLinear(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function hexToLinear(hex) {
    return hexToRgb(hex).map(v => srgbToLinear(v / 255));
  }

  // linear -> sRGB byte lookup (4096 steps is finer than 8-bit output)
  const TO_SRGB = new Uint8ClampedArray(4097);
  for (let i = 0; i <= 4096; i++) {
    const v = i / 4096;
    const s = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    TO_SRGB[i] = Math.round(s * 255);
  }
  function linearToByte(v) {
    if (!(v > 0)) return 0;
    if (v >= 1) return 255;
    return TO_SRGB[(v * 4096 + 0.5) | 0];
  }

  // ------------------------------------------------------------------ random

  function hashSeed(...parts) {
    let h = 0x811c9dc5;
    for (const p of parts) {
      let x = (p | 0) >>> 0;
      for (let i = 0; i < 4; i++) {
        h ^= x & 0xff;
        h = Math.imul(h, 0x01000193) >>> 0;
        x >>>= 8;
      }
    }
    return h >>> 0;
  }

  // 64k standard-normal samples (inverse CDF on a regular grid, then shuffled)
  const GAUSS = (() => {
    const n = 65536, t = new Float32Array(n);
    const inv = p => { // Acklam's rational approximation of the normal quantile
      const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
      const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
      const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
      const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
      if (p < 0.02425) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
      if (p > 1 - 0.02425) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
      const q = p - 0.5, r = q * q;
      return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
    };
    for (let i = 0; i < n; i++) t[i] = inv((i + 0.5) / n);
    let s = 0x9e3779b9;
    for (let i = n - 1; i > 0; i--) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; const j = s % (i + 1); const x = t[i]; t[i] = t[j]; t[j] = x; }
    return t;
  })();

  function makeRng(seed) {
    let a = seed >>> 0;
    const next = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    // table lookup: much faster than Box-Muller and plenty for textures
    const normal = () => GAUSS[(next() * GAUSS.length) | 0];
    return { random: next, normal };
  }

  // ------------------------------------------------------------- image ops

  function gaussianBlur(src, w, h, sigma) {
    if (sigma <= 0.05) return src;
    const r = Math.max(1, Math.ceil(3 * sigma));
    const k = new Float32Array(2 * r + 1);
    let sum = 0;
    for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); sum += k[i + r]; }
    for (let i = 0; i < k.length; i++) k[i] /= sum;

    const tmp = new Float32Array(w * h);
    const out = new Float32Array(w * h);
    const row = new Float32Array(w + 2 * r);
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w + 2 * r; x++) row[x] = src[o + Math.min(w - 1, Math.max(0, x - r))];
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let i = 0; i < k.length; i++) acc += k[i] * row[x + i];
        tmp[o + x] = acc;
      }
    }
    const col = new Float32Array(h + 2 * r);
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h + 2 * r; y++) col[y] = tmp[Math.min(h - 1, Math.max(0, y - r)) * w + x];
      for (let y = 0; y < h; y++) {
        let acc = 0;
        for (let i = 0; i < k.length; i++) acc += k[i] * col[y + i];
        out[y * w + x] = acc;
      }
    }
    return out;
  }

  function cubicWeights(t) {
    // Catmull-Rom
    const t2 = t * t, t3 = t2 * t;
    return [
      -0.5 * t3 + t2 - 0.5 * t,
      1.5 * t3 - 2.5 * t2 + 1,
      -1.5 * t3 + 2 * t2 + 0.5 * t,
      0.5 * t3 - 0.5 * t2,
    ];
  }

  function upsampleCubic1D(n, from, to) {
    // returns per-output [index0, w0..w3] tables
    const idx = new Int32Array(to * 4);
    const wts = new Float32Array(to * 4);
    for (let i = 0; i < to; i++) {
      const s = (i + 0.5) * from / to - 0.5;
      const f = Math.floor(s);
      const ws = cubicWeights(s - f);
      for (let j = 0; j < 4; j++) {
        idx[i * 4 + j] = Math.min(from - 1, Math.max(0, f - 1 + j));
        wts[i * 4 + j] = ws[j];
      }
    }
    return { idx, wts };
  }

  /**
   * Zero-mean noise with blobs about `feature` pixels wide, unit variance.
   * When the blobs are smaller than a pixel, each pixel averages about
   * 1/feature² of them, so the noise you can see shrinks to std = feature.
   * This keeps fine textures from turning into harsh per-pixel noise in
   * downscaled previews.
   */
  function smoothNoise(rng, h, w, feature) {
    if (feature < 1) {
      const out = new Float32Array(h * w);
      const k = Math.max(feature, 0);
      for (let i = 0; i < out.length; i++) out[i] = rng.normal() * k;
      return out;
    }
    const sh = Math.max(2, Math.floor(h / feature) + 2);
    const sw = Math.max(2, Math.floor(w / feature) + 2);
    const small = new Float32Array(sh * sw);
    for (let i = 0; i < small.length; i++) small[i] = rng.normal();

    const tx = upsampleCubic1D(0, sw, w);
    const ty = upsampleCubic1D(0, sh, h);
    const mid = new Float32Array(sh * w);
    for (let y = 0; y < sh; y++) {
      const o = y * sw;
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let j = 0; j < 4; j++) acc += tx.wts[x * 4 + j] * small[o + tx.idx[x * 4 + j]];
        mid[y * w + x] = acc;
      }
    }
    const out = new Float32Array(h * w);
    for (let y = 0; y < h; y++) {
      for (let j = 0; j < 4; j++) {
        const wy = ty.wts[y * 4 + j];
        const o = ty.idx[y * 4 + j] * w;
        const d = y * w;
        for (let x = 0; x < w; x++) out[d + x] += wy * mid[o + x];
      }
    }
    let mean = 0;
    for (let i = 0; i < out.length; i++) mean += out[i];
    mean /= out.length;
    let v = 0;
    for (let i = 0; i < out.length; i++) { const d = out[i] - mean; v += d * d; }
    const std = Math.sqrt(v / out.length) || 1;
    for (let i = 0; i < out.length; i++) out[i] = (out[i] - mean) / std;
    return out;
  }

  /** Map values to a uniform 0..1 distribution (histogram equalisation). */
  function toUniform(a) {
    const bins = 8192;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < a.length; i++) { if (a[i] < lo) lo = a[i]; if (a[i] > hi) hi = a[i]; }
    const span = hi - lo || 1;
    const hist = new Float64Array(bins + 1);
    for (let i = 0; i < a.length; i++) hist[Math.min(bins - 1, ((a[i] - lo) / span * bins) | 0)]++;
    const cdf = new Float32Array(bins + 1);
    let run = 0;
    for (let b = 0; b < bins; b++) { cdf[b] = run / a.length; run += hist[b]; }
    cdf[bins] = 1;
    const out = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) {
      const p = (a[i] - lo) / span * bins;
      const b = Math.min(bins - 1, p | 0);
      const f = p - b;
      out[i] = cdf[b] + (cdf[b + 1] - cdf[b]) * f;
    }
    return out;
  }

  function quantile(a, q) {
    const bins = 4096;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < a.length; i++) { if (a[i] < lo) lo = a[i]; if (a[i] > hi) hi = a[i]; }
    const span = hi - lo || 1;
    const hist = new Uint32Array(bins);
    for (let i = 0; i < a.length; i++) hist[Math.min(bins - 1, ((a[i] - lo) / span * bins) | 0)]++;
    const target = q * a.length;
    let run = 0;
    for (let b = 0; b < bins; b++) {
      run += hist[b];
      if (run >= target) return lo + (b + 1) / bins * span;
    }
    return hi;
  }

  /**
   * Resample a master onto the canvas with misregistration (shift + rotation
   * about the centre). Returns ink coverage 0..1 as Float32Array.
   */
  function areaWeights(from, to) {
    // For each output index: the input pixels it covers and their weights.
    const scale = from / to;
    const starts = new Int32Array(to), counts = new Int32Array(to), weights = [];
    for (let i = 0; i < to; i++) {
      const a = i * scale, b = (i + 1) * scale;
      const s = Math.floor(a), e = Math.min(from, Math.ceil(b));
      starts[i] = s;
      counts[i] = e - s;
      for (let j = s; j < e; j++) weights.push((Math.min(b, j + 1) - Math.max(a, j)) / scale);
    }
    return { starts, counts, weights: Float32Array.from(weights) };
  }

  /** Shrink a master with area averaging (no aliasing). Enlarging is left to bilinear sampling. */
  function resizeMaster(master, w, h) {
    const sw = master.width, sh = master.height, src = master.data;
    if (w >= sw && h >= sh) return master;
    w = Math.min(w, sw);
    h = Math.min(h, sh);
    const wx = areaWeights(sw, w), wy = areaWeights(sh, h);
    const mid = new Float32Array(sh * w);
    for (let y = 0; y < sh; y++) {
      const row = y * sw;
      for (let x = 0, k = 0; x < w; x++) {
        let acc = 0;
        const s = wx.starts[x];
        for (let j = 0; j < wx.counts[x]; j++, k++) acc += src[row + s + j] * wx.weights[k];
        mid[y * w + x] = acc;
      }
    }
    const out = new Uint8Array(w * h);
    for (let y = 0, k0 = 0; y < h; y++) {
      const s = wy.starts[y], n = wy.counts[y];
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let j = 0; j < n; j++) acc += mid[(s + j) * w + x] * wy.weights[k0 + j];
        out[y * w + x] = Math.round(acc);
      }
      k0 += n;
    }
    return { width: w, height: h, data: out };
  }

  /**
   * Resample a master onto the canvas with misregistration (shift + rotation
   * about the centre). Returns ink coverage 0..1 as Float32Array.
   */
  function transformMaster(master, w, h, dx, dy, rotDeg, invert) {
    // shrink first so the bilinear sampling below doesn't alias
    if (master.width > w * 1.5 || master.height > h * 1.5) master = resizeMaster(master, w, h);
    const src = master.data, sw = master.width, sh = master.height;
    const sx = sw / w, sy = sh / h;
    const get = (x, y) => src[y * sw + x];

    const t = rotDeg * Math.PI / 180;
    const c = Math.cos(t), s = Math.sin(t);
    const cx = w / 2, cy = h / 2;
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // inverse transform: output -> canvas coordinates before misregistration
        const ox = x + 0.5 - cx - dx, oy = y + 0.5 - cy - dy;
        const ux = c * ox + s * oy + cx, uy = -s * ox + c * oy + cy;
        // canvas -> master pixel coordinates
        const mx = ux * sx - 0.5, my = uy * sy - 0.5;
        let v;
        if (mx < -0.5 || my < -0.5 || mx > sw - 0.5 || my > sh - 0.5) {
          v = 255; // outside the master: no ink
        } else {
          const x0 = Math.max(0, Math.min(sw - 1, Math.floor(mx)));
          const y0 = Math.max(0, Math.min(sh - 1, Math.floor(my)));
          const x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
          const fx = Math.min(1, Math.max(0, mx - x0)), fy = Math.min(1, Math.max(0, my - y0));
          const a = get(x0, y0) + (get(x1, y0) - get(x0, y0)) * fx;
          const b = get(x0, y1) + (get(x1, y1) - get(x0, y1)) * fx;
          v = a + (b - a) * fy;
        }
        const g = v / 255;
        out[y * w + x] = invert ? g : 1 - g;
      }
    }
    return out;
  }

  // -------------------------------------------------------------- screening

  function spot(kind, u, v) {
    if (kind === "lines") return 1 - Math.abs(Math.cos(Math.PI * v));
    return 1 - (Math.cos(2 * Math.PI * u) + Math.cos(2 * Math.PI * v) + 2) / 4;
  }

  const SPOT_LUT = {};
  /** Lookup from spot-function value to its rank within a cell (tone linearisation). */
  function spotLut(kind) {
    if (SPOT_LUT[kind]) return SPOT_LUT[kind];
    const n = 256, bins = 4096;
    const hist = new Float64Array(bins);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const s = spot(kind, (i + 0.5) / n, (j + 0.5) / n);
      hist[Math.min(bins - 1, Math.max(0, (s * bins) | 0))]++;
    }
    const lut = new Float32Array(bins + 1);
    let run = 0;
    for (let b = 0; b < bins; b++) { lut[b] = run / (n * n); run += hist[b]; }
    lut[bins] = 1;
    SPOT_LUT[kind] = lut;
    return lut;
  }

  function amThreshold(h, w, cell, angle, kind) {
    const lut = spotLut(kind), bins = lut.length - 1;
    const t = angle * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = (x * c + y * s) / cell, v = (-x * s + y * c) / cell;
        const p = Math.min(1, Math.max(0, spot(kind, u, v))) * bins;
        const b = Math.min(bins - 1, p | 0);
        out[y * w + x] = lut[b] + (lut[b + 1] - lut[b]) * (p - b);
      }
    }
    return out;
  }

  function fmThreshold(rng, h, w, grain) {
    let n = new Float32Array(w * h);
    for (let i = 0; i < n.length; i++) n[i] = rng.random();
    if (grain > 0.6) n = gaussianBlur(n, w, h, 0.45 * grain);
    const low = gaussianBlur(n, w, h, 1.6 * Math.max(grain, 0.6));
    for (let i = 0; i < n.length; i++) n[i] -= low[i];
    return toUniform(n);
  }

  // ------------------------------------------------------------ tone curve

  // Riso tone response, measured on a RISOTTO test print (Medium Blue on
  // Context Natural, RISO "screen 106") against its greyscale file: master
  // coverage -> printed ink area. Light tints hold a minimum dot (10% and 20%
  // print about the same), mid-tones print lighter than nominal, shadows
  // fill in. Fitted with the default press settings below.
  const TONE_KNOTS = [
    [0, 0], [0.05, 0.05], [0.1, 0.077], [0.2, 0.08], [0.3, 0.131], [0.4, 0.207],
    [0.5, 0.34], [0.6, 0.465], [0.7, 0.677], [0.8, 0.836], [0.9, 0.949], [1, 1],
  ];

  /** Monotone cubic (Fritsch-Carlson) interpolation through the knots. */
  function monotoneCurve(knots) {
    const n = knots.length, x = knots.map(k => k[0]), y = knots.map(k => k[1]);
    const d = [], m = new Array(n);
    for (let i = 0; i < n - 1; i++) d.push((y[i + 1] - y[i]) / (x[i + 1] - x[i]));
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
      if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    return v => {
      let i = 0;
      while (i < n - 2 && v > x[i + 1]) i++;
      const hgt = x[i + 1] - x[i], t = (v - x[i]) / hgt, t2 = t * t, t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * y[i] + (t3 - 2 * t2 + t) * hgt * m[i]
        + (-2 * t3 + 3 * t2) * y[i + 1] + (t3 - t2) * hgt * m[i + 1];
    };
  }
  const toneCurve = monotoneCurve(TONE_KNOTS);
  const TONE_CACHE = new Map();
  /** Lookup table for the tone curve at a given strength (0 = linear, 1 = measured). */
  function toneLut(strength, knots) {
    const key = knots ? `${strength}:${JSON.stringify(knots)}` : strength;
    if (TONE_CACHE.has(key)) return TONE_CACHE.get(key);
    const curve = knots ? monotoneCurve(knots) : toneCurve; // custom knots: for calibration
    const lut = new Float32Array(1025);
    for (let i = 0; i <= 1024; i++) {
      const c = i / 1024;
      lut[i] = Math.min(1, Math.max(0, c + strength * (curve(c) - c)));
    }
    if (TONE_CACHE.size > 16) TONE_CACHE.clear();
    TONE_CACHE.set(key, lut);
    return lut;
  }

  // ------------------------------------------------------------------ render

  /**
   * @param layers [{master:{data:Uint8Array|Uint8ClampedArray,width,height}, ink:{hex, opacity},
   *                 density, opacity, offset_x, offset_y, rotation, invert, angle, screen}]
   * @param options see DEFAULT_OPTIONS
   * @returns {{width, height, data: Uint8ClampedArray}} RGBA pixels
   */
  function render(layers, options) {
    const opt = Object.assign({}, DEFAULT_OPTIONS, options || {});
    if (!layers || !layers.length) throw new Error("at least one layer is required");
    const base = opt.canvas || layers[0].master; // canvas size defaults to the first master
    const scale = Math.min(4, Math.max(0.02, Number(opt.scale) || 1));
    const w = Math.max(1, Math.round(base.width * scale));
    const h = Math.max(1, Math.round(base.height * scale));
    const n = w * h;
    const px = scale * opt.dpi / 300;
    const rngPaper = makeRng(hashSeed(opt.seed, 0x5eed));

    const paper = hexToLinear(opt.paper);
    const R = new Float32Array(n).fill(paper[0]);
    const G = new Float32Array(n).fill(paper[1]);
    const B = new Float32Array(n).fill(paper[2]);
    if (opt.paper_texture > 0) {
      const f1 = smoothNoise(rngPaper, h, w, 1.5 * px);
      const f2 = smoothNoise(rngPaper, h, w, 12 * px);
      for (let i = 0; i < n; i++) {
        const k = 1 - opt.paper_texture * 0.5 * Math.tanh(0.6 * f1[i] + 0.4 * f2[i]); // zero mean: keeps the paper colour
        R[i] *= k; G[i] *= k; B[i] *= k;
      }
    }

    layers.forEach((layer, idx) => {
      const rng = makeRng(hashSeed(opt.seed, idx + 1));
      let jx = 0, jy = 0;
      if (opt.misregistration > 0) {
        jx = (rng.random() * 2 - 1) * opt.misregistration;
        jy = (rng.random() * 2 - 1) * opt.misregistration;
      }
      let cov = transformMaster(
        layer.master, w, h,
        ((layer.offset_x || 0) + jx) * scale,
        ((layer.offset_y || 0) + jy) * scale,
        layer.rotation || 0,
        !!layer.invert,
      );

      if (opt.dot_gain) {
        const lut = toneLut(opt.dot_gain, opt.tone_knots);
        for (let i = 0; i < n; i++) {
          const p = Math.min(1, Math.max(0, cov[i])) * 1024, b = Math.min(1023, p | 0);
          cov[i] = lut[b] + (lut[b + 1] - lut[b]) * (p - b);
        }
      }

      const mode = layer.screen || opt.screen;
      const cell = opt.dpi * scale / Math.max(opt.lpi, 1);
      const dot = opt.grain_size * px; // stochastic dot size in output pixels
      let dotScale = 0; // > 0 when the ink is drawn as visible dots (blur radius of one dot)
      if (mode === "grain" && dot >= 1) {
        const thr = fmThreshold(rng, h, w, dot);
        for (let i = 0; i < n; i++) cov[i] = cov[i] > thr[i] ? 1 : 0;
        dotScale = Math.max(1, dot);
      } else if (mode === "grain") {
        // Dots smaller than a pixel: each pixel averages ~1/dot² dots, so
        // show the mean tone plus the residual graininess instead of
        // full-contrast per-pixel noise. The screen is blue-noise-like, so
        // it averages out faster than white noise would (dot^1.5, not dot);
        // this matches a real print photographed at ~50 dpi.
        // The dots also clump a little, which shows as a soft mottle in
        // mid-tones (strongest at 50%, absent in solids and bare paper).
        const z = fmThreshold(rng, h, w, 0.6);
        const clump = smoothNoise(rng, h, w, 2.5 * px);
        const k = Math.pow(dot, 1.5) * 3.4641; // uniform 0..1 -> unit std
        const kc = opt.clumping;
        for (let i = 0; i < n; i++) {
          const c = cov[i], s = Math.sqrt(c * (1 - c));
          cov[i] = Math.min(1, Math.max(0, c + ((z[i] - 0.5) * k + clump[i] * kc) * s));
        }
      } else if ((mode === "dots" || mode === "lines") && cell >= 4) {
        const angle = layer.angle != null ? layer.angle : DEFAULT_ANGLES[idx % DEFAULT_ANGLES.length];
        const thr = amThreshold(h, w, cell, angle, mode);
        const soft = 1 / cell;
        for (let i = 0; i < n; i++) cov[i] = Math.min(1, Math.max(0, (cov[i] - thr[i]) / soft + 0.5));
        dotScale = cell / 2;
      }

      if (opt.ink_spread > 0) cov = gaussianBlur(cov, w, h, opt.ink_spread * px);

      const density = Math.min(1.5, Math.max(0, layer.density == null ? 1 : layer.density));
      const dens = new Float32Array(n).fill(density);
      if (opt.unevenness > 0) {
        const blot = smoothNoise(rng, h, w, 120 * px);
        for (let i = 0; i < n; i++) dens[i] *= 1 + opt.unevenness * 0.5 * blot[i];
      }
      if (opt.mottle > 0) {
        const mot = smoothNoise(rng, h, w, 1.5 * px);
        for (let i = 0; i < n; i++) dens[i] *= 1 + opt.mottle * mot[i];
      }
      if (opt.banding > 0) {
        const bands = smoothNoise(rng, h, 4, 18 * px);
        for (let y = 0; y < h; y++) {
          const k = 1 + opt.banding * 0.5 * bands[y * 4];
          for (let x = 0, o = y * w; x < w; x++) dens[o + x] *= k;
        }
      }
      const holeSize = 1.2 * px;
      if (opt.speckle > 0 && holeSize < 1) {
        // holes too small to see one by one: they just thin the ink a bit
        const k = 1 - 0.75 * opt.speckle;
        for (let i = 0; i < n; i++) dens[i] *= k;
      } else if (opt.speckle > 0) {
        const holes = smoothNoise(rng, h, w, holeSize);
        const cut = quantile(holes, 1 - opt.speckle);
        for (let i = 0; i < n; i++) if (holes[i] > cut) dens[i] *= 0.25;
      }

      const ink = hexToLinear(layer.ink.hex);
      // Yule-Nielsen: light enters the paper next to a dot and leaves under
      // it, so a tint absorbs more than its area alone suggests. With
      // under-colour U and ink transmittance T: U * ((1 - a) + a * T^(1/n))^n.
      const nYN = Math.max(1, Number(opt.scatter) || 1);
      const inkN = ink.map(t => Math.pow(t, 1 / nYN));
      const ynPow = nYN === 4 ? v => { const s = v * v; return s * s; }
        : nYN === 2 ? v => v * v : nYN === 1 ? v => v : v => Math.pow(v, nYN);
      const opacity = layer.opacity == null ? (layer.ink.opacity == null ? 0.06 : layer.ink.opacity)
        : Math.min(1, Math.max(0, layer.opacity));
      const A = new Float32Array(n);
      for (let i = 0; i < n; i++) A[i] = Math.min(1, Math.max(0, cov[i] * dens[i]));
      if (dotScale > 0 && nYN > 1) {
        // Visible dots: scattering happens around each dot, so the dots get
        // the transmittance that makes their neighbourhood average match
        // the Yule-Nielsen tint (same look as a smooth preview, just dotted).
        const Abar = gaussianBlur(A, w, h, dotScale);
        for (let i = 0; i < n; i++) {
          const a = A[i];
          if (a === 0) continue;
          const ab = Math.max(1e-3, Math.min(1, Abar[i]));
          const ao = a * opacity;
          for (let ch = 0; ch < 3; ch++) {
            const C = ch === 0 ? R : ch === 1 ? G : B;
            const tEff = Math.max(0, (Math.pow(1 - ab + ab * inkN[ch], nYN) - (1 - ab)) / ab);
            const m = C[i] * (1 - a + a * tEff);
            C[i] = m + (ink[ch] - m) * ao;
          }
        }
      } else {
        for (let i = 0; i < n; i++) {
          const a = A[i];
          if (a === 0) continue;
          const ao = a * opacity;
          let m = R[i] * ynPow(1 - a + a * inkN[0]); R[i] = m + (ink[0] - m) * ao;
          m = G[i] * ynPow(1 - a + a * inkN[1]); G[i] = m + (ink[1] - m) * ao;
          m = B[i] * ynPow(1 - a + a * inkN[2]); B[i] = m + (ink[2] - m) * ao;
        }
      }
    });

    const data = new Uint8ClampedArray(n * 4);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      data[j] = linearToByte(R[i]);
      data[j + 1] = linearToByte(G[i]);
      data[j + 2] = linearToByte(B[i]);
      data[j + 3] = 255;
    }
    return { width: w, height: h, data };
  }

  /** RGBA pixels -> greyscale master, transparent areas count as white paper. */
  function rgbaToMaster(rgba, width, height) {
    const out = new Uint8Array(width * height);
    for (let i = 0, j = 0; i < out.length; i++, j += 4) {
      const a = rgba[j + 3] / 255;
      const l = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
      out[i] = Math.round(l * a + 255 * (1 - a));
    }
    return { width, height, data: out };
  }

  const api = {
    render, rgbaToMaster, resizeMaster, hexToRgb, DEFAULT_OPTIONS, DEFAULT_ANGLES,
    // building blocks shared with the colour separation (separate.js)
    toneLut, hexToLinear, srgbToLinear, linearToByte,
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RisoEngine = api;
})(typeof self !== "undefined" ? self : this);
