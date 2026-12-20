"""Risograph print simulation.

Each layer is one *master*: a greyscale image where black means full ink and
white means no ink, exactly what you would send to the duplicator for one drum.
Layers are printed in list order, so ``layers[0]`` hits the paper first and the
last layer ends up on top.

The model, per layer:

1. Misregistration: the master is shifted/rotated slightly, as the paper never
   goes through the machine at exactly the same spot twice.
2. Dot gain: mid-tones darken as ink spreads into paper fibres.
3. Screening: the master is turned into dots. ``grain`` mimics RISO's
   stochastic "grain touch" screen, ``dots`` and ``lines`` are classic AM
   screens at a per-layer angle, ``none`` keeps continuous tone.
4. Ink spread: the dot edges soften.
5. Ink density: drum ink coverage is never perfectly even, so a slow,
   low-frequency variation, a little horizontal banding from the drum, and
   tiny speckles where ink did not transfer are added.
6. Compositing in linear light. Riso inks are mostly transparent, so each
   ink multiplies with what is already on the paper; ``opacity`` lets an ink
   partly hide what is underneath, which is why print order changes the
   result.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal, Sequence

import numpy as np
from PIL import Image

from .inks import Ink, get_ink, hex_to_rgb

Screen = Literal["grain", "dots", "lines", "none"]

DEFAULT_ANGLES = (15.0, 75.0, 0.0, 45.0, 30.0, 60.0)


@dataclass
class Layer:
    """One master/drum pass."""

    master: np.ndarray  # 2-D uint8, 0 = full ink, 255 = no ink
    ink: Ink | str = "Black"
    density: float = 1.0  # 0..1.5, how much ink the drum lays down
    opacity: float | None = None  # None = ink's own hiding power
    offset_x: float = 0.0  # misregistration in output pixels at scale 1
    offset_y: float = 0.0
    rotation: float = 0.0  # degrees
    invert: bool = False  # treat white as ink instead of black
    angle: float | None = None  # screen angle; None = auto per layer
    screen: Screen | None = None  # override the global screen for this layer

    def resolved_ink(self) -> Ink:
        return self.ink if isinstance(self.ink, Ink) else get_ink(self.ink)


@dataclass
class RenderOptions:
    paper: str = "#F6F3EC"
    screen: Screen = "grain"
    dpi: float = 300.0  # resolution of the masters
    lpi: float = 65.0  # screen frequency for dots/lines
    grain_size: float = 1.0  # stochastic dot size, in printer dots
    dot_gain: float = 0.12
    ink_spread: float = 0.6  # blur of dot edges, in pixels at 300 dpi
    unevenness: float = 0.12  # low-frequency density variation
    banding: float = 0.04  # horizontal drum banding
    speckle: float = 0.015  # fraction of tiny spots with missing ink
    paper_texture: float = 0.035
    misregistration: float = 0.0  # random extra offset, pixels at scale 1
    seed: int = 1
    scale: float = 1.0  # render size relative to the masters (previews < 1)


# --------------------------------------------------------------------------- #
# colour helpers


def srgb_to_linear(v: np.ndarray) -> np.ndarray:
    v = np.asarray(v, dtype=np.float32)
    return np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4).astype(np.float32)


def linear_to_srgb(v: np.ndarray) -> np.ndarray:
    v = np.clip(v, 0.0, 1.0)
    return np.where(v <= 0.0031308, v * 12.92, 1.055 * np.power(v, 1 / 2.4) - 0.055)


def hex_to_linear(value: str) -> np.ndarray:
    return srgb_to_linear(np.array(hex_to_rgb(value), dtype=np.float32) / 255.0)


# --------------------------------------------------------------------------- #
# image helpers


def gaussian_blur(a: np.ndarray, sigma: float) -> np.ndarray:
    """Separable gaussian blur with edge padding, for small sigmas."""
    if sigma <= 0.05:
        return a
    r = max(1, int(math.ceil(3 * sigma)))
    x = np.arange(-r, r + 1, dtype=np.float32)
    k = np.exp(-(x**2) / (2 * sigma * sigma))
    k /= k.sum()
    out = a
    for axis in (0, 1):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (r, r)
        p = np.pad(out, pad, mode="edge")
        acc = np.zeros_like(out, dtype=np.float32)
        n = out.shape[axis]
        for i, w in enumerate(k):
            sl = [slice(None), slice(None)]
            sl[axis] = slice(i, i + n)
            acc += w * p[tuple(sl)]
        out = acc
    return out


def smooth_noise(rng: np.random.Generator, h: int, w: int, feature: float) -> np.ndarray:
    """Zero-mean, unit-ish noise with blobs about ``feature`` pixels wide."""
    feature = max(feature, 1.0)
    sh, sw = max(2, int(h / feature) + 2), max(2, int(w / feature) + 2)
    small = rng.standard_normal((sh, sw)).astype(np.float32)
    img = Image.fromarray(small, mode="F").resize((w, h), Image.BICUBIC)
    n = np.asarray(img, dtype=np.float32)
    std = float(n.std()) or 1.0
    return (n - n.mean()) / std


def to_uniform(a: np.ndarray) -> np.ndarray:
    """Rank-normalise values to a uniform 0..1 distribution."""
    flat = a.ravel()
    order = np.argsort(flat, kind="stable")
    ranks = np.empty_like(order, dtype=np.float32)
    ranks[order] = (np.arange(flat.size, dtype=np.float32) + 0.5) / flat.size
    return ranks.reshape(a.shape)


def transform_master(master: np.ndarray, size: tuple[int, int], dx: float, dy: float, rot: float) -> np.ndarray:
    """Resize a master to the canvas and apply misregistration. Returns uint8."""
    w, h = size
    img = Image.fromarray(master, mode="L")
    if img.size != (w, h):
        img = img.resize((w, h), Image.LANCZOS)
    if dx or dy or rot:
        # inverse affine: output (x, y) samples input at R^-1 (x - c - d) + c
        cx, cy = w / 2.0, h / 2.0
        t = math.radians(rot)
        c, s = math.cos(t), math.sin(t)
        a, b = c, s
        d, e = -s, c
        tx, ty = cx + dx, cy + dy
        coeffs = (a, b, cx - a * tx - b * ty, d, e, cy - d * tx - e * ty)
        img = img.transform((w, h), Image.AFFINE, coeffs, resample=Image.BILINEAR, fillcolor=255)
    return np.asarray(img, dtype=np.uint8)


# --------------------------------------------------------------------------- #
# screening

_SPOT_CACHE: dict[str, np.ndarray] = {}


def _spot_cdf(kind: str) -> np.ndarray:
    """Sorted spot-function samples over one cell, used to make tone linear."""
    if kind not in _SPOT_CACHE:
        n = 256
        g = (np.arange(n, dtype=np.float32) + 0.5) / n
        u, v = np.meshgrid(g, g)
        _SPOT_CACHE[kind] = np.sort(_spot(kind, u, v).ravel())
    return _SPOT_CACHE[kind]


def _spot(kind: str, u: np.ndarray, v: np.ndarray) -> np.ndarray:
    if kind == "lines":
        return 1.0 - np.abs(np.cos(np.pi * v))  # 0 at line centre
    # round dot that merges into a checkerboard at 50%
    return 1.0 - (np.cos(2 * np.pi * u) + np.cos(2 * np.pi * v) + 2.0) / 4.0


def am_threshold(h: int, w: int, cell: float, angle: float, kind: str) -> np.ndarray:
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    t = math.radians(angle)
    c, s = math.cos(t), math.sin(t)
    u = (x * c + y * s) / cell
    v = (-x * s + y * c) / cell
    spot = _spot(kind, u, v)
    cdf = _spot_cdf(kind)
    return np.interp(spot, cdf, np.linspace(0, 1, cdf.size, dtype=np.float32)).astype(np.float32)


def fm_threshold(rng: np.random.Generator, h: int, w: int, grain: float) -> np.ndarray:
    """Blue-ish noise threshold map: high-passed white noise, rank-normalised."""
    n = rng.random((h, w), dtype=np.float32)
    if grain > 0.6:
        n = gaussian_blur(n, 0.45 * grain)
    n = n - gaussian_blur(n, 1.6 * max(grain, 0.6))
    return to_uniform(n)


def screen_layer(cov: np.ndarray, thr: np.ndarray, softness: float) -> np.ndarray:
    if softness <= 0:
        return (cov > thr).astype(np.float32)
    return np.clip((cov - thr) / softness + 0.5, 0.0, 1.0)


# --------------------------------------------------------------------------- #
# main entry point


def render(layers: Sequence[Layer], options: RenderOptions | None = None) -> np.ndarray:
    """Render the print. Returns an ``(H, W, 3)`` uint8 sRGB image."""
    opt = options or RenderOptions()
    if not layers:
        raise ValueError("at least one layer is required")
    for layer in layers:
        if layer.master.ndim != 2:
            raise ValueError("masters must be 2-D greyscale arrays")

    base_h, base_w = layers[0].master.shape
    scale = float(np.clip(opt.scale, 0.02, 4.0))
    w, h = max(1, round(base_w * scale)), max(1, round(base_h * scale))
    px = scale * opt.dpi / 300.0  # output pixels per 300-dpi pixel
    rng_master = np.random.default_rng(opt.seed)

    # paper
    paper = np.empty((h, w, 3), dtype=np.float32)
    paper[:] = hex_to_linear(opt.paper)
    if opt.paper_texture > 0:
        fibres = 0.6 * smooth_noise(rng_master, h, w, 1.5 * px) + 0.4 * smooth_noise(rng_master, h, w, 12 * px)
        paper *= (1.0 - opt.paper_texture * 0.5 * (1.0 + np.tanh(fibres)))[..., None]
    out = paper

    for idx, layer in enumerate(layers):
        ink = layer.resolved_ink()
        rng = np.random.default_rng([opt.seed, idx])
        jx = jy = 0.0
        if opt.misregistration > 0:
            jx, jy = rng.uniform(-1, 1, 2) * opt.misregistration
        m = transform_master(
            layer.master,
            (w, h),
            (layer.offset_x + jx) * scale,
            (layer.offset_y + jy) * scale,
            layer.rotation,
        )
        cov = m.astype(np.float32) / 255.0
        if not layer.invert:
            cov = 1.0 - cov

        # dot gain: strongest in the mid-tones
        if opt.dot_gain:
            cov = np.clip(cov + opt.dot_gain * 4.0 * cov * (1.0 - cov) * 0.5, 0.0, 1.0)

        mode = layer.screen or opt.screen
        if mode == "grain":
            thr = fm_threshold(rng, h, w, opt.grain_size * px)
            cov = screen_layer(cov, thr, 0.0)
        elif mode in ("dots", "lines"):
            cell = max(2.0, opt.dpi * scale / max(opt.lpi, 1.0))
            angle = layer.angle if layer.angle is not None else DEFAULT_ANGLES[idx % len(DEFAULT_ANGLES)]
            thr = am_threshold(h, w, cell, angle, mode)
            cov = screen_layer(cov, thr, 1.0 / cell)

        if opt.ink_spread > 0:
            cov = gaussian_blur(cov, opt.ink_spread * px)

        # ink laydown
        dens = np.full((h, w), float(np.clip(layer.density, 0.0, 1.5)), dtype=np.float32)
        if opt.unevenness > 0:
            dens *= 1.0 + opt.unevenness * 0.5 * smooth_noise(rng, h, w, 120 * px)
        if opt.banding > 0:
            bands = smooth_noise(rng, h, 4, 18 * px)[:, :1]
            dens *= 1.0 + opt.banding * 0.5 * bands
        if opt.speckle > 0:
            holes = smooth_noise(rng, h, w, 1.2 * px)
            cut = np.quantile(holes, 1.0 - opt.speckle)
            dens *= np.where(holes > cut, 0.25, 1.0).astype(np.float32)
        a = np.clip(cov * dens, 0.0, 1.0)[..., None]

        ink_lin = hex_to_linear(ink.hex)
        opacity = ink.opacity if layer.opacity is None else float(np.clip(layer.opacity, 0.0, 1.0))
        multiplied = out * (1.0 - a + a * ink_lin)
        out = multiplied + (ink_lin - multiplied) * (a * opacity)

    rgb = linear_to_srgb(out)
    return (rgb * 255.0 + 0.5).astype(np.uint8)


def load_master(data: bytes | str, *, flatten_alpha: bool = True) -> np.ndarray:
    """Load any image file as a greyscale master (uint8, black = ink)."""
    import io

    img = Image.open(io.BytesIO(data) if isinstance(data, (bytes, bytearray)) else data)
    img.load()
    if flatten_alpha and (img.mode in ("RGBA", "LA", "PA") or (img.mode == "P" and "transparency" in img.info)):
        img = img.convert("RGBA")
        bg = Image.new("RGBA", img.size, (255, 255, 255, 255))
        img = Image.alpha_composite(bg, img)
    return np.asarray(img.convert("L"), dtype=np.uint8)
