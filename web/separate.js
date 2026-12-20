/*
 * Colour separation: turns a colour image into one greyscale master per ink.
 *
 * It uses the renderer's own ink model (tone curve, Yule-Nielsen scatter,
 * ink opacity, print order), so the preview of the separated masters is the
 * closest match to the image those inks can print. For every colour of a
 * 21 x 21 x 21 grid it searches the ink amounts whose printed colour is
 * nearest in CIELAB, then each pixel is interpolated from that grid.
 */
(function (root) {
  "use strict";
  const E = typeof RisoEngine !== "undefined" ? RisoEngine : require("./engine.js");

  const GRID = 21;     // colour grid per channel
  const LEVELS = 64;   // ink amounts tried per ink (0 = none .. LEVELS-1 = solid)
  const INK_COST = 2;  // ΔE² added per solid layer of ink: prefer less ink when it looks the same
  const SMOOTH = 60;   // ΔE² cost of jumping from the neighbours' ink amount to the opposite end

  /**
   * One step of the print per ink and ink amount, as the renderer does it on
   * flat areas: C -> C * k + b per linear RGB channel.
   */
  function inkSteps(inks, options, levels = LEVELS) {
    const opt = Object.assign({}, E.DEFAULT_OPTIONS, options || {});
    const tone = opt.dot_gain ? E.toneLut(opt.dot_gain, opt.tone_knots) : null;
    const nYN = Math.max(1, Number(opt.scatter) || 1);
    return inks.map(ink => {
      const lin = E.hexToLinear(ink.hex);
      const op = ink.opacity == null ? 0.06 : ink.opacity;
      const k = new Float64Array(levels * 3), b = new Float64Array(levels * 3), cov = new Float64Array(levels);
      for (let l = 0; l < levels; l++) {
        const c = l / (levels - 1);
        let a = c;
        if (tone) { const p = c * 1024, i = Math.min(1023, p | 0); a = tone[i] + (tone[i + 1] - tone[i]) * (p - i); }
        cov[l] = a;
        for (let ch = 0; ch < 3; ch++) {
          const f = Math.pow(1 - a + a * Math.pow(lin[ch], 1 / nYN), nYN);
          // C' = C f, then C'' = C' + (ink - C') a op
          k[l * 3 + ch] = f * (1 - a * op);
          b[l * 3 + ch] = lin[ch] * a * op;
        }
      }
      return { k, b, cov, levels };
    });
  }

  // linear sRGB (D65) -> CIELAB
  function lab(r, g, b, out) {
    const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
    const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
    const fx = f(x), fy = f(y), fz = f(z);
    out[0] = 116 * fy - 16; out[1] = 500 * (fx - fy); out[2] = 200 * (fy - fz);
    return out;
  }

  /**
   * Ink amounts (level per ink, in print order) whose print is closest to the
   * target Lab colour. Coordinate descent from `start`, which is updated.
   */
  function solve(steps, paper, target, start, sweeps, anchor = null, mu = 0) {
    const n = steps.length, L = steps[0].levels, tmp = [0, 0, 0];
    const cost = lv => {
      let r = paper[0], g = paper[1], bl = paper[2], ink = 0;
      for (let i = 0; i < n; i++) {
        const s = steps[i], o = lv[i] * 3;
        r = r * s.k[o] + s.b[o]; g = g * s.k[o + 1] + s.b[o + 1]; bl = bl * s.k[o + 2] + s.b[o + 2];
        ink += s.cov[lv[i]];
      }
      lab(r, g, bl, tmp);
      const dl = tmp[0] - target[0], da = tmp[1] - target[1], db = tmp[2] - target[2];
      let pull = 0;
      if (anchor) for (let i = 0; i < n; i++) { const d = (lv[i] - anchor[i]) / (L - 1); pull += d * d; }
      return dl * dl + da * da + db * db + INK_COST * ink + mu * pull;
    };
    let best = cost(start);
    for (let s = 0; s < sweeps; s++) {
      let changed = false;
      for (let j = 0; j < n; j++) {
        const keep = start[j];
        let bestL = keep;
        const tryLevel = l => {
          if (l < 0 || l >= L || l === bestL) return;
          start[j] = l;
          const c = cost(start);
          if (c < best) { best = c; bestL = l; }
        };
        // coarse pass over every 4th amount, then the amounts next to the best
        for (let l = 0; l < L; l += 4) tryLevel(l);
        tryLevel(L - 1);
        const mid = bestL;
        for (let d = -3; d <= 3; d++) if (d) tryLevel(mid + d);
        start[j] = bestL;
        if (bestL !== keep) changed = true;
      }
      if (!changed) break;
    }
    return best;
  }

  /** Image colour (sRGB bytes) -> target Lab, with the image's white mapped to the paper. */
  function targetLab(r, g, b, paper, out) {
    return lab(E.srgbToLinear(r / 255) * paper[0], E.srgbToLinear(g / 255) * paper[1], E.srgbToLinear(b / 255) * paper[2], out);
  }

  /** Lightest ink first: the usual riso print order, dark inks on top. */
  function printOrder(inks) {
    const lum = ink => { const [r, g, b] = E.hexToLinear(ink.hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    return inks.slice().sort((a, b) => lum(b) - lum(a));
  }

  /**
   * @param image {width, height, data: RGBA bytes} (transparent = paper)
   * @param inks [{hex, opacity}] in print order
   * @param options renderer options (paper, dot_gain, scatter, tone_knots)
   * @returns [{width, height, data}] one greyscale master per ink (black = full ink)
   */
  function separate(image, inks, options, onProgress) {
    if (!inks.length) throw new Error("choose at least one ink");
    const opt = Object.assign({}, E.DEFAULT_OPTIONS, options || {});
    const paper = E.hexToLinear(opt.paper);
    const steps = inkSteps(inks, opt);
    const n = inks.length, G = GRID, cells = G * G * G;
    const lut = new Float32Array(cells * n); // master value per grid colour and ink
    const t = [0, 0, 0];
    // Each grid colour is solved with a pull towards the answers of its
    // already-solved neighbours, so where several ink mixes print the same
    // colour (a grey from three inks or from one dark ink) the choice stays
    // the same across the grid instead of flipping, which would band.
    const lvl = new Float32Array(cells * n), anchor = new Float64Array(n);
    for (let r = 0; r < G; r++) {
      for (let g = 0; g < G; g++) {
        for (let b = 0; b < G; b++) {
          const cell = (r * G + g) * G + b;
          targetLab(r * 255 / (G - 1), g * 255 / (G - 1), b * 255 / (G - 1), paper, t);
          let k = 0;
          anchor.fill(0);
          for (const nb of [r ? cell - G * G : -1, g ? cell - G : -1, b ? cell - 1 : -1]) {
            if (nb < 0) continue;
            for (let i = 0; i < n; i++) anchor[i] += lvl[nb * n + i];
            k++;
          }
          let best = Infinity, bestLv = null;
          const starts = [new Array(n).fill(0), new Array(n).fill(LEVELS - 1)];
          if (k) { for (let i = 0; i < n; i++) anchor[i] /= k; starts.push(Array.from(anchor, Math.round)); }
          for (const st of starts) {
            const c = solve(steps, paper, t, st, 6, k ? anchor : null, k ? SMOOTH : 0);
            if (c < best - 1e-9) { best = c; bestLv = st; }
          }
          for (let i = 0; i < n; i++) {
            lvl[cell * n + i] = bestLv[i];
            lut[cell * n + i] = 255 * (1 - bestLv[i] / (LEVELS - 1));
          }
        }
        if (onProgress) onProgress(0.5 * (r * G + g + 1) / (G * G));
      }
    }

    smoothLut(lut, G, n);

    const { width, height, data } = image, np = width * height;
    const masters = inks.map(() => new Uint8Array(np));
    const s = (G - 1) / 255, acc = new Float64Array(n);
    for (let p = 0, j = 0; p < np; p++, j += 4) {
      const a = data[j + 3] / 255;
      const fr = (data[j] * a + 255 * (1 - a)) * s, fg = (data[j + 1] * a + 255 * (1 - a)) * s, fb = (data[j + 2] * a + 255 * (1 - a)) * s;
      const r0 = Math.min(G - 2, fr | 0), g0 = Math.min(G - 2, fg | 0), b0 = Math.min(G - 2, fb | 0);
      const dr = fr - r0, dg = fg - g0, db = fb - b0;
      acc.fill(0);
      for (let c = 0; c < 8; c++) {
        const cr = c >> 2, cg = (c >> 1) & 1, cb = c & 1;
        const w = (cr ? dr : 1 - dr) * (cg ? dg : 1 - dg) * (cb ? db : 1 - db);
        if (w === 0) continue;
        const o = (((r0 + cr) * G + g0 + cg) * G + b0 + cb) * n;
        for (let i = 0; i < n; i++) acc[i] += w * lut[o + i];
      }
      for (let i = 0; i < n; i++) masters[i][p] = Math.round(acc[i]);
      if (onProgress && p % 262144 === 0) onProgress(0.5 + 0.5 * p / np);
    }
    return masters.map(m => ({ width, height, data: m }));
  }

  /**
   * Light [1 2 1] blur along each axis of the grid: where two ink mixes print
   * almost the same colour the search can flip between them from one grid
   * colour to the next, which would show as hard edges in the masters.
   */
  function smoothLut(lut, G, n) {
    const tmp = new Float32Array(lut.length);
    const strides = [G * G * n, G * n, n];
    for (const st of strides) {
      tmp.set(lut);
      for (let r = 0; r < G; r++) for (let g = 0; g < G; g++) for (let b = 0; b < G; b++) {
        const o = ((r * G + g) * G + b) * n;
        const pos = st === strides[0] ? r : st === strides[1] ? g : b;
        const lo = pos > 0 ? o - st : o, hi = pos < G - 1 ? o + st : o;
        for (let i = 0; i < n; i++) lut[o + i] = 0.25 * tmp[lo + i] + 0.5 * tmp[o + i] + 0.25 * tmp[hi + i];
      }
    }
  }

  /** A few hundred representative colours of the image, with how much of it each covers. */
  function sampleColours(image, max = 300) {
    const { data } = image, np = image.width * image.height;
    const bins = new Map();
    const stride = Math.max(1, Math.floor(np / 60000));
    for (let p = 0; p < np; p += stride) {
      const j = p * 4, a = data[j + 3] / 255;
      const r = data[j] * a + 255 * (1 - a), g = data[j + 1] * a + 255 * (1 - a), b = data[j + 2] * a + 255 * (1 - a);
      const key = (r >> 4) << 8 | (g >> 4) << 4 | (b >> 4);
      const e = bins.get(key);
      if (e) { e.w++; e.r += r; e.g += g; e.b += b; } else bins.set(key, { w: 1, r, g, b });
    }
    const all = [...bins.values()].sort((x, y) => y.w - x.w).slice(0, max);
    // square root of the area: small but distinct colours (a yellow sun in a
    // big sky) still count when the inks are chosen
    return all.map(e => ({ w: Math.sqrt(e.w), rgb: [e.r / e.w, e.g / e.w, e.b / e.w] }));
  }

  /**
   * Choose `count` inks from `candidates` that reproduce the image best
   * (greedy, then one pass of swaps). `fixed` inks are always kept.
   * @returns the chosen candidates in print order
   */
  function pickInks(image, candidates, count, options, fixed = [], onProgress) {
    const opt = Object.assign({}, E.DEFAULT_OPTIONS, options || {});
    const paper = E.hexToLinear(opt.paper);
    const samples = sampleColours(image).map(s => ({ w: s.w, lab: targetLab(s.rgb[0], s.rgb[1], s.rgb[2], paper, [0, 0, 0]) }));
    const L = 24;
    const stepCache = new Map();
    const stepOf = ink => {
      if (!stepCache.has(ink.hex)) stepCache.set(ink.hex, inkSteps([ink], opt, L)[0]);
      return stepCache.get(ink.hex);
    };
    const score = set => {
      const ordered = printOrder(set), steps = ordered.map(stepOf);
      let total = 0;
      for (const s of samples) total += s.w * solve(steps, paper, s.lab, new Array(steps.length).fill(0), 3);
      return total;
    };
    let chosen = fixed.slice(0, count);
    const pool = () => candidates.filter(c => !chosen.some(x => x.hex === c.hex));
    const total = (count - chosen.length) * candidates.length + count * candidates.length;
    let tried = 0;
    const tick = () => onProgress && onProgress(Math.min(1, ++tried / total));
    while (chosen.length < count) {
      let best = null, bestScore = Infinity;
      for (const c of pool()) {
        const sc = score([...chosen, c]); tick();
        if (sc < bestScore) { bestScore = sc; best = c; }
      }
      chosen.push(best);
    }
    // one pass of swaps fixes most greedy mistakes
    let current = score(chosen);
    for (let i = fixed.length; i < chosen.length; i++) {
      for (const c of pool()) {
        const trial = chosen.slice(); trial[i] = c;
        const sc = score(trial); tick();
        if (sc < current) { current = sc; chosen = trial; }
      }
    }
    return printOrder(chosen);
  }

  const api = { separate, pickInks, printOrder, inkSteps };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RisoSeparate = api;
})(typeof self !== "undefined" ? self : this);
