// Tests for the browser renderer. Run with: pixi run test-js
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const E = require(path.join(__dirname, "../web/engine.js"));
const INKS = JSON.parse(fs.readFileSync(path.join(__dirname, "../web/inks.json"), "utf8"));
const ink = name => INKS.find(i => i.name === name);

const CLEAN = { paper_texture: 0, unevenness: 0, banding: 0, speckle: 0, dot_gain: 0, ink_spread: 0, mottle: 0, clumping: 0, scatter: 1, screen: "none" };
const solid = (v, w = 32, h = 32) => ({ width: w, height: h, data: new Uint8Array(w * h).fill(v) });
const px = (img, x = 0, y = 0) => Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
const sum = a => a.reduce((s, v) => s + v, 0);

test("white master leaves paper untouched", () => {
  const out = E.render([{ master: solid(255), ink: ink("Blue") }], { ...CLEAN, paper: "#FFFFFF" });
  assert.ok(out.data.every(v => v === 255));
});

test("full ink on white paper is the ink colour", () => {
  for (const name of ["Blue", "Fluorescent Pink", "Yellow"]) {
    const out = E.render([{ master: solid(0), ink: ink(name) }], { ...CLEAN, paper: "#FFFFFF" });
    const want = E.hexToRgb(ink(name).hex);
    px(out).forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 1, `${name}: ${px(out)} vs ${want}`));
  }
});

test("overprint is darker than either ink and yellow+blue reads green", () => {
  const out = E.render([{ master: solid(0), ink: ink("Yellow") }, { master: solid(0), ink: ink("Blue") }], { ...CLEAN, paper: "#FFFFFF" });
  const p = px(out);
  assert.ok(sum(p) < sum(E.hexToRgb("#FFE800")) && sum(p) < sum(E.hexToRgb("#0078BF")));
  assert.ok(p[1] > p[0]);
});

test("print order matters with opacity, not without", () => {
  const o = { ...CLEAN, paper: "#FFFFFF" };
  const Y = { ...ink("Yellow"), opacity: 0.4 }, Bl = { ...ink("Blue"), opacity: 0.4 };
  const a = E.render([{ master: solid(0), ink: Y }, { master: solid(0), ink: Bl }], o);
  const b = E.render([{ master: solid(0), ink: Bl }, { master: solid(0), ink: Y }], o);
  assert.ok(px(a)[2] > px(b)[2]);
  const t = l => ({ master: solid(0), ink: ink(l), opacity: 0 });
  const c = E.render([t("Yellow"), t("Blue")], o), d = E.render([t("Blue"), t("Yellow")], o);
  px(c).forEach((v, i) => assert.ok(Math.abs(v - px(d)[i]) <= 1));
});

test("invert treats white as ink", () => {
  const out = E.render([{ master: solid(255), ink: ink("Black"), invert: true }], { ...CLEAN, paper: "#FFFFFF" });
  assert.ok(px(out).every(v => v <= 1));
});

for (const screen of ["grain", "dots", "lines"]) {
  test(`${screen} screen keeps a 50% tone near 50%`, () => {
    const out = E.render([{ master: solid(128, 256, 256), ink: ink("Black") }], { ...CLEAN, paper: "#FFFFFF", screen, grain_size: 2 });
    let inked = 0;
    for (let i = 0; i < out.data.length; i += 4) inked += 1 - out.data[i] / 255;
    const frac = inked / (out.data.length / 4);
    assert.ok(frac > 0.3 && frac < 0.7, `coverage ${frac}`);
  });
}

test("offset shifts the master", () => {
  const m = solid(255, 64, 64);
  for (let y = 0; y < 64; y++) for (let x = 30; x < 34; x++) m.data[y * 64 + x] = 0;
  const o = { ...CLEAN, paper: "#FFFFFF" };
  const a = E.render([{ master: m, ink: ink("Black") }], o);
  const b = E.render([{ master: m, ink: ink("Black"), offset_x: 10 }], o);
  assert.ok(px(a, 31, 20)[0] < 50 && px(b, 41, 20)[0] < 50 && px(b, 31, 20)[0] > 200);
});

test("scale sets the output size", () => {
  const out = E.render([{ master: solid(0, 200, 100), ink: ink("Teal") }], { scale: 0.5 });
  assert.equal(out.width, 100);
  assert.equal(out.height, 50);
});

test("same seed is deterministic, new seed differs", () => {
  const m = { width: 64, height: 64, data: Uint8Array.from({ length: 4096 }, (_, i) => i % 256) };
  const r = seed => E.render([{ master: m, ink: ink("Blue") }], { seed }).data;
  assert.deepEqual(r(3), r(3));
  assert.notDeepEqual(r(3), r(4));
});

test("transparent pixels become paper in masters", () => {
  const m = E.rgbaToMaster(new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 255]), 2, 1);
  assert.deepEqual(Array.from(m.data), [255, 0]);
});

test("ink catalogue has unique names", () => {
  assert.equal(new Set(INKS.map(i => i.name)).size, INKS.length);
});

test("resizeMaster area-averages without changing the mean tone", () => {
  const m = { width: 101, height: 77, data: Uint8Array.from({ length: 101 * 77 }, (_, i) => (i * 37) % 256) };
  const s = E.resizeMaster(m, 30, 20);
  assert.equal(s.width, 30);
  assert.equal(s.height, 20);
  const mean = a => a.reduce((t, v) => t + v, 0) / a.length;
  assert.ok(Math.abs(mean(s.data) - mean(m.data)) < 2);
  assert.equal(E.resizeMaster(m, 200, 200), m); // never enlarges
});

test("a pre-shrunk master renders like the full-size one", () => {
  const W = 400, H = 300;
  const m = { width: W, height: H, data: Uint8Array.from({ length: W * H }, (_, i) => (i % W) * 255 / W) };
  const o = { ...CLEAN, paper: "#FFFFFF", scale: 0.25, canvas: { width: W, height: H } };
  const a = E.render([{ master: m, ink: ink("Blue") }], o);
  const b = E.render([{ master: E.resizeMaster(m, 100, 75), ink: ink("Blue") }], o);
  let diff = 0;
  for (let i = 0; i < a.data.length; i++) diff = Math.max(diff, Math.abs(a.data[i] - b.data[i]));
  assert.ok(diff <= 2, `max diff ${diff}`);
});

test("downscaled previews don't exaggerate grain", () => {
  // 50% tone at full size is binary dots; at 1/6 scale pixels average many
  // dots, so the visible noise must be much lower than at full size.
  const m = solid(128, 600, 600);
  const o = { paper: "#FFFFFF", unevenness: 0, banding: 0, speckle: 0, paper_texture: 0, ink_spread: 0, mottle: 0, clumping: 0, grain_size: 2, scatter: 1 };
  const std = img => {
    // compare in linear light, which is what the eye averages over many dots
    const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const v = []; for (let i = 0; i < img.data.length; i += 4) v.push(lin(img.data[i]));
    const mu = v.reduce((a, b) => a + b, 0) / v.length;
    return { mu, sd: Math.sqrt(v.reduce((a, b) => a + (b - mu) ** 2, 0) / v.length) };
  };
  const full = std(E.render([{ master: m, ink: ink("Black") }], o));
  const small = std(E.render([{ master: m, ink: ink("Black") }], { ...o, scale: 1 / 6 }));
  assert.ok(small.sd < full.sd / 4, `preview sd ${small.sd} vs full ${full.sd}`);
  assert.ok(Math.abs(small.mu - full.mu) < 0.03, `mean ${small.mu} vs ${full.mu}`);
});

test("dot gain is stronger in the shadows than in the highlights", () => {
  const o = { ...CLEAN, paper: "#FFFFFF", dot_gain: 1 };
  const cov = v => 255 - px(E.render([{ master: solid(v), ink: ink("Black") }], o))[0];
  const base = v => 255 - px(E.render([{ master: solid(v), ink: ink("Black") }], { ...o, dot_gain: 0 }))[0];
  assert.ok(cov(77) - base(77) > cov(178) - base(178)); // 70% gains more than 30%
});

test("defaults reproduce the measured RISOTTO tint colours", () => {
  // Medium Blue on Context Natural, flat patches, mean RGB measured on the
  // reference photo (average of swatches and gradient). Within 6 levels.
  const want = { 0.3: [203, 205, 218], 0.5: [154, 162, 205], 0.7: [85, 102, 189], 1: [36, 55, 171] };
  for (const [c, rgb] of Object.entries(want)) {
    const m = solid(Math.round(255 * (1 - c)), 160, 160);
    const o = E.render([{ master: m, ink: ink("Medium Blue") }], {});
    const s = [0, 0, 0];
    for (let i = 0; i < o.data.length; i += 4) for (let k = 0; k < 3; k++) s[k] += o.data[i + k];
    s.forEach((v, k) => assert.ok(Math.abs(v / (o.data.length / 4) - rgb[k]) <= 6, `${c}: ${s.map(x => Math.round(x / (o.data.length / 4)))} vs ${rgb}`));
  }
});
