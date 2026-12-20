/*
 * Built-in test charts. Each preset returns one greyscale master per ink
 * (black = 100% ink), drawn on a canvas at 300 dpi so the labels print in
 * the ink they describe, like a real riso colour-mixing chart.
 */
(function (root) {
  "use strict";

  const STEPS = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10];
  const grey = pct => `rgb(${Math.round(255 * (1 - pct / 100))},${Math.round(255 * (1 - pct / 100))},${Math.round(255 * (1 - pct / 100))})`;

  function sheet(width, height, draw) {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.textBaseline = "middle";
    draw(ctx);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const data = new Uint8Array(width * height);
    for (let i = 0, j = 0; i < data.length; i++, j += 4) data[i] = rgba[j]; // all drawing is grey
    return { width, height, data };
  }

  function label(ctx, text, x, y, size, align = "center") {
    ctx.fillStyle = "#000";
    ctx.font = `bold ${size}px system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
  }

  // Layout of the 10 x 10 mixing grid.
  const G = { x: 260, y: 170, cell: 110, w: 1600, h: 1400 };
  const gx = i => G.x + i * G.cell, gy = j => G.y + j * G.cell, gEnd = n => n * G.cell;

  // Classic riso two-colour pairs; offered by every two-ink chart.
  const PAIRS = [
    ["Aqua", "Yellow"], ["Blue", "Yellow"], ["Aqua", "Fluorescent Pink"], ["Blue", "Fluorescent Pink"],
    ["Aqua", "Bright Red"], ["Blue", "Bright Red"], ["Fluorescent Pink", "Yellow"], ["Bright Red", "Yellow"],
    ["Medium Blue", "Fluorescent Pink"], ["Medium Blue", "Yellow"],
  ];

  const PRESETS = [
    {
      id: "mix3",
      name: "Colour mixer: 3 inks",
      description: "10 × 10 grid. Ink 1 steps across the columns, ink 2 fades down the rows and ink 3 builds up the rows, so every cell is a different three-ink mix.",
      inks: ["Blue", "Yellow", "Fluorescent Pink"],
      pairs: [
        ["Medium Blue", "Yellow", "Fluorescent Pink"], ["Aqua", "Fluorescent Yellow", "Fluorescent Pink"],
        ["Blue", "Yellow", "Bright Red"], ["Teal", "Sunflower", "Bright Red"], ["Blue", "Fluorescent Orange", "Yellow"],
      ],
      masters: () => [
        ["Columns 100→10%", sheet(G.w, G.h, ctx => {
          STEPS.forEach((p, i) => {
            ctx.fillStyle = grey(p);
            ctx.fillRect(gx(i), G.y, G.cell, gEnd(10));
            label(ctx, `${p}%`, gx(i) + G.cell / 2, G.y - 50, 34);
          });
        })],
        ["Rows 100→10%", sheet(G.w, G.h, ctx => {
          STEPS.forEach((p, j) => {
            ctx.fillStyle = grey(p);
            ctx.fillRect(G.x, gy(j), gEnd(10), G.cell);
            label(ctx, `${p}%`, G.x - 30, gy(j) + G.cell / 2, 34, "right");
          });
        })],
        ["Rows 10→100%", sheet(G.w, G.h, ctx => {
          STEPS.slice().reverse().forEach((p, j) => {
            ctx.fillStyle = grey(p);
            ctx.fillRect(G.x, gy(j), gEnd(10), G.cell);
            label(ctx, `${p}%`, gx(10) + 30, gy(j) + G.cell / 2, 34, "left");
          });
        })],
      ],
    },
    {
      id: "mix2",
      name: "Colour mixer: 2 inks",
      description: "10 × 10 grid: ink 1 steps across the columns, ink 2 down the rows.",
      inks: ["Medium Blue", "Fluorescent Pink"],
      pairs: PAIRS,
      masters: () => [
        ["Columns 100→10%", sheet(G.w, G.h, ctx => {
          STEPS.forEach((p, i) => {
            ctx.fillStyle = grey(p);
            ctx.fillRect(gx(i), G.y, G.cell, gEnd(10));
            label(ctx, `${p}%`, gx(i) + G.cell / 2, G.y - 50, 34);
          });
        })],
        ["Rows 100→10%", sheet(G.w, G.h, ctx => {
          STEPS.forEach((p, j) => {
            ctx.fillStyle = grey(p);
            ctx.fillRect(G.x, gy(j), gEnd(10), G.cell);
            label(ctx, `${p}%`, G.x - 30, gy(j) + G.cell / 2, 34, "right");
          });
        })],
      ],
    },
    {
      id: "mix5",
      name: "Mix sheet 5 × 5: 2 inks",
      description: "Two-ink mixing sheet in 25% steps: ink 1 builds down the rows, ink 2 across the columns, from 0% to 100%, so every cell is one overprint.",
      inks: ["Aqua", "Yellow"],
      pairs: PAIRS,
      masters: () => {
        const S = [0, 25, 50, 75, 100], x0 = 230, y0 = 170, cell = 220, gap = 14, pitch = cell + gap;
        const w = x0 + 5 * pitch + 60, h = y0 + 5 * pitch + 60;
        return [
          ["Rows 0→100%", sheet(w, h, ctx => {
            S.forEach((p, r) => {
              ctx.fillStyle = grey(p);
              for (let c = 0; c < 5; c++) ctx.fillRect(x0 + c * pitch, y0 + r * pitch, cell, cell);
              label(ctx, `${p}%`, x0 - 30, y0 + r * pitch + cell / 2, 40, "right");
            });
          })],
          ["Columns 0→100%", sheet(w, h, ctx => {
            S.forEach((p, c) => {
              ctx.fillStyle = grey(p);
              for (let r = 0; r < 5; r++) ctx.fillRect(x0 + c * pitch, y0 + r * pitch, cell, cell);
              label(ctx, `${p}%`, x0 + c * pitch + cell / 2, y0 - 55, 40);
            });
          })],
        ];
      },
    },
    {
      id: "tints",
      name: "Tint steps",
      description: "One ink in ten flat swatches from 100% to 10%, plus a smooth gradient underneath.",
      inks: ["Medium Blue"],
      masters: () => [
        ["Tint steps + gradient", sheet(1600, 700, ctx => {
          const x0 = 100, w = 140, y0 = 120, h = 260;
          STEPS.forEach((p, i) => {
            ctx.fillStyle = grey(p);
            ctx.fillRect(x0 + i * w, y0, w, h);
            label(ctx, `${p}%`, x0 + i * w + w / 2, y0 - 50, 38);
          });
          const g = ctx.createLinearGradient(x0, 0, x0 + 10 * w, 0);
          g.addColorStop(0, "#000");
          g.addColorStop(1, "#fff");
          ctx.fillStyle = g;
          ctx.fillRect(x0, 470, 10 * w, 140);
          label(ctx, "100%", x0, 650, 30, "left");
          label(ctx, "0%", x0 + 10 * w, 650, 30, "right");
        })],
      ],
    },
    {
      id: "gradients2",
      name: "Overlapping gradients",
      description: "Two inks in opposite smooth gradients over the same area, to see every blend between them.",
      inks: ["Yellow", "Fluorescent Pink"],
      pairs: PAIRS,
      masters: () => {
        const grad = (fromBlack) => sheet(1600, 900, ctx => {
          const g = ctx.createLinearGradient(100, 0, 1500, 0);
          g.addColorStop(0, fromBlack ? "#000" : "#fff");
          g.addColorStop(1, fromBlack ? "#fff" : "#000");
          ctx.fillStyle = g;
          ctx.fillRect(100, 100, 1400, 700);
        });
        return [["Gradient 100→0%", grad(true)], ["Gradient 0→100%", grad(false)]];
      },
    },
  ];

  root.RisoPresets = PRESETS;
})(typeof self !== "undefined" ? self : this);
