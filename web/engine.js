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
    paper: "#F6F3EC",
    screen: "grain",
    dpi: 300,
    lpi: 65,
    grain_size: 1,
    dot_gain: 0.35,
    ink_spread: 0.6,
    unevenness: 0.02,
    banding: 0.005,
    speckle: 0.01,
    paper_texture: 0.02,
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

  function makeRng(seed) {
    let a = seed >>> 0;
    let spare = null;
    const next = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const normal = () => {
      if (spare !== null) { const s = spare; spare = null; return s; }
      let u = 0;
      while (u === 0) u = next();
      const v = next();
      const r = Math.sqrt(-2 * Math.log(u));
      spare = r * Math.sin(2 * Math.PI * v);
      return r * Math.cos(2 * Math.PI * v);
    };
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
        const k = 1 - opt.paper_texture * 0.5 * (1 + Math.tanh(0.6 * f1[i] + 0.4 * f2[i]));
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
        // Riso shadows fill in much more than highlights: the gain peaks
        // around 65% and is mild below 40% (calibrated on a real print).
        const g = opt.dot_gain * 27 / 8;
        for (let i = 0; i < n; i++) { const c = cov[i]; cov[i] = Math.min(1, Math.max(0, c + g * c * c * (1 - c))); }
      }

      const mode = layer.screen || opt.screen;
      const cell = opt.dpi * scale / Math.max(opt.lpi, 1);
      const dot = opt.grain_size * px; // stochastic dot size in output pixels
      if (mode === "grain" && dot >= 1) {
        const thr = fmThreshold(rng, h, w, dot);
        for (let i = 0; i < n; i++) cov[i] = cov[i] > thr[i] ? 1 : 0;
      } else if (mode === "grain") {
        // Dots smaller than a pixel: each pixel averages ~1/dot² dots, so
        // show the mean tone plus the residual graininess instead of
        // full-contrast per-pixel noise. The screen is blue-noise-like, so
        // it averages out faster than white noise would (dot^1.5, not dot);
        // this matches a real print photographed at ~50 dpi.
        const z = fmThreshold(rng, h, w, 0.6);
        const k = Math.pow(dot, 1.5) * 3.4641; // uniform 0..1 -> unit std
        for (let i = 0; i < n; i++) {
          const c = cov[i];
          cov[i] = Math.min(1, Math.max(0, c + (z[i] - 0.5) * k * Math.sqrt(c * (1 - c))));
        }
      } else if ((mode === "dots" || mode === "lines") && cell >= 4) {
        const angle = layer.angle != null ? layer.angle : DEFAULT_ANGLES[idx % DEFAULT_ANGLES.length];
        const thr = amThreshold(h, w, cell, angle, mode);
        const soft = 1 / cell;
        for (let i = 0; i < n; i++) cov[i] = Math.min(1, Math.max(0, (cov[i] - thr[i]) / soft + 0.5));
      }

      if (opt.ink_spread > 0) cov = gaussianBlur(cov, w, h, opt.ink_spread * px);

      const density = Math.min(1.5, Math.max(0, layer.density == null ? 1 : layer.density));
      const dens = new Float32Array(n).fill(density);
      if (opt.unevenness > 0) {
        const blot = smoothNoise(rng, h, w, 120 * px);
        for (let i = 0; i < n; i++) dens[i] *= 1 + opt.unevenness * 0.5 * blot[i];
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
      const opacity = layer.opacity == null ? (layer.ink.opacity == null ? 0.06 : layer.ink.opacity)
        : Math.min(1, Math.max(0, layer.opacity));
      for (let i = 0; i < n; i++) {
        const a = Math.min(1, Math.max(0, cov[i] * dens[i]));
        if (a === 0) continue;
        const ao = a * opacity;
        let m = R[i] * (1 - a + a * ink[0]); R[i] = m + (ink[0] - m) * ao;
        m = G[i] * (1 - a + a * ink[1]); G[i] = m + (ink[1] - m) * ao;
        m = B[i] * (1 - a + a * ink[2]); B[i] = m + (ink[2] - m) * ao;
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

  const api = { render, rgbaToMaster, resizeMaster, hexToRgb, DEFAULT_OPTIONS, DEFAULT_ANGLES };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RisoEngine = api;
})(typeof self !== "undefined" ? self : this);
