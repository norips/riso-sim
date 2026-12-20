// Tests for the colour separation. Run with: pixi run test
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const E = require(path.join(__dirname, "../web/engine.js"));
const S = require(path.join(__dirname, "../web/separate.js"));
const INKS = JSON.parse(fs.readFileSync(path.join(__dirname, "../web/inks.json"), "utf8"));
const ink = name => INKS.find(i => i.name === name);
const FLAT = { screen: "none", paper_texture: 0, unevenness: 0, mottle: 0, banding: 0, speckle: 0, ink_spread: 0, clumping: 0 };

const solid = (v, w = 8, h = 8) => ({ width: w, height: h, data: new Uint8Array(w * h).fill(v) });
/** An image of horizontal stripes, one per colour (RGBA). */
function stripes(colours, w = 8, h = 8) {
  const data = new Uint8ClampedArray(w * h * colours.length * 4);
  colours.forEach((c, k) => {
    for (let i = 0; i < w * h; i++) data.set([c[0], c[1], c[2], 255], (k * w * h + i) * 4);
  });
  return { width: w, height: h * colours.length, data };
}
const lab = ([r, g, b]) => {
  const L = v => E.srgbToLinear(v / 255), R = L(r), G = L(g), B = L(b);
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};
const dE = (a, b) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));

test("printable colours separate back to the same print", () => {
  const inks = [ink("Yellow"), ink("Fluorescent Pink"), ink("Blue")];
  // colours these inks really print, on white paper so the image white is the paper
  const opts = { ...FLAT, paper: "#FFFFFF" };
  const mixes = [[0, 255, 255], [128, 255, 60], [255, 90, 160], [40, 40, 40], [200, 160, 255]];
  const colours = mixes.map(m => {
    const out = E.render(inks.map((k, i) => ({ master: solid(m[i]), ink: k })), opts);
    return Array.from(out.data.slice(0, 3));
  });
  const masters = S.separate(stripes(colours), inks, opts);
  const out = E.render(masters.map((m, i) => ({ master: m, ink: inks[i] })), opts);
  colours.forEach((c, k) => {
    const o = (k * 64 + 27) * 4, got = Array.from(out.data.slice(o, o + 3));
    assert.ok(dE(c, got) < 4, `stripe ${k}: wanted ${c}, got ${got} (ΔE ${dE(c, got).toFixed(1)})`);
  });
});

test("white maps to no ink and the masters are greyscale images of the right size", () => {
  const masters = S.separate(stripes([[255, 255, 255]], 5, 3), [ink("Blue"), ink("Black")], FLAT);
  assert.equal(masters.length, 2);
  for (const m of masters) {
    assert.equal(m.width, 5); assert.equal(m.height, 3);
    assert.ok(m.data.every(v => v >= 250), `white should stay paper: ${m.data}`);
  }
});

test("auto-pick finds the inks an image was printed with", () => {
  const inks = [ink("Yellow"), ink("Medium Blue")];
  const opts = { ...FLAT, paper: "#FFFFFF" };
  const colours = [];
  for (const a of [0, 120, 255]) for (const b of [0, 120, 255]) {
    const out = E.render([{ master: solid(a), ink: inks[0] }, { master: solid(b), ink: inks[1] }], opts);
    colours.push(Array.from(out.data.slice(0, 3)));
  }
  const picked = S.pickInks(stripes(colours), INKS.filter(i => i.name !== "White"), 2, opts);
  assert.deepEqual(picked.map(i => i.name), ["Yellow", "Medium Blue"]);
});

test("print order puts the lightest ink first", () => {
  assert.deepEqual(S.printOrder([ink("Black"), ink("Yellow"), ink("Blue")]).map(i => i.name), ["Yellow", "Blue", "Black"]);
});
