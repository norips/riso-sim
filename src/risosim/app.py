"""FastAPI web server for the riso simulator."""

from __future__ import annotations

import io
import threading
import uuid
from collections import OrderedDict
from dataclasses import dataclass
from importlib.resources import files
from typing import Literal

import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field

from . import __version__
from .engine import Layer, RenderOptions, load_master, render
from .inks import INKS, get_ink, hex_to_rgb

STATIC_DIR = files("risosim") / "static"
MAX_MASTERS = 64
MAX_PIXELS = 60_000_000  # per master, guards against decompression bombs
Image.MAX_IMAGE_PIXELS = MAX_PIXELS


@dataclass
class StoredMaster:
    name: str
    pixels: np.ndarray


class MasterStore:
    """Small in-memory LRU of uploaded masters, so previews don't re-upload."""

    def __init__(self, capacity: int = MAX_MASTERS) -> None:
        self._items: OrderedDict[str, StoredMaster] = OrderedDict()
        self._lock = threading.Lock()
        self.capacity = capacity

    def add(self, name: str, pixels: np.ndarray) -> str:
        key = uuid.uuid4().hex
        with self._lock:
            self._items[key] = StoredMaster(name, pixels)
            while len(self._items) > self.capacity:
                self._items.popitem(last=False)
        return key

    def get(self, key: str) -> StoredMaster:
        with self._lock:
            item = self._items.get(key)
            if item is None:
                raise KeyError(key)
            self._items.move_to_end(key)
            return item

    def remove(self, key: str) -> None:
        with self._lock:
            self._items.pop(key, None)


class LayerIn(BaseModel):
    master_id: str
    ink: str = "Black"
    density: float = Field(1.0, ge=0.0, le=1.5)
    opacity: float | None = Field(None, ge=0.0, le=1.0)
    offset_x: float = Field(0.0, ge=-500, le=500)
    offset_y: float = Field(0.0, ge=-500, le=500)
    rotation: float = Field(0.0, ge=-10, le=10)
    invert: bool = False
    angle: float | None = Field(None, ge=-180, le=180)
    screen: Literal["grain", "dots", "lines", "none"] | None = None
    visible: bool = True


class OptionsIn(BaseModel):
    paper: str = "#F6F3EC"
    screen: Literal["grain", "dots", "lines", "none"] = "grain"
    dpi: float = Field(300.0, ge=50, le=1200)
    lpi: float = Field(65.0, ge=10, le=300)
    grain_size: float = Field(1.0, ge=0.3, le=6)
    dot_gain: float = Field(0.12, ge=0, le=0.6)
    ink_spread: float = Field(0.6, ge=0, le=4)
    unevenness: float = Field(0.12, ge=0, le=1)
    banding: float = Field(0.04, ge=0, le=0.5)
    speckle: float = Field(0.015, ge=0, le=0.2)
    paper_texture: float = Field(0.035, ge=0, le=0.3)
    misregistration: float = Field(0.0, ge=0, le=50)
    seed: int = Field(1, ge=0, le=2**31 - 1)


class RenderIn(BaseModel):
    layers: list[LayerIn] = Field(..., min_length=1, max_length=12)
    options: OptionsIn = OptionsIn()
    max_size: int | None = Field(None, ge=16, le=12000, description="Longest side of the result; omit for full size")
    format: Literal["png", "jpeg"] = "png"


def create_app() -> FastAPI:
    app = FastAPI(title="RisoSim", version=__version__)
    store = MasterStore()
    app.state.store = store

    @app.get("/api/health")
    def health() -> dict:
        return {"status": "ok", "version": __version__}

    @app.get("/api/inks")
    def inks() -> list[dict]:
        return [ink.to_dict() for ink in INKS]

    @app.post("/api/masters")
    async def upload_master(file: UploadFile = File(...)) -> dict:
        data = await file.read()
        try:
            pixels = load_master(data)
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
            raise HTTPException(400, f"could not read image: {exc}") from exc
        key = store.add(file.filename or "master", pixels)
        h, w = pixels.shape
        return {"id": key, "name": file.filename, "width": w, "height": h}

    @app.delete("/api/masters/{master_id}")
    def delete_master(master_id: str) -> dict:
        store.remove(master_id)
        return {"ok": True}

    @app.get("/api/masters/{master_id}/thumb")
    def master_thumb(master_id: str, size: int = 160) -> Response:
        try:
            m = store.get(master_id)
        except KeyError:
            raise HTTPException(404, "unknown master") from None
        img = Image.fromarray(m.pixels, mode="L")
        img.thumbnail((size, size))
        buf = io.BytesIO()
        img.save(buf, "PNG")
        return Response(buf.getvalue(), media_type="image/png")

    @app.post("/api/render")
    def render_endpoint(req: RenderIn) -> Response:
        layers: list[Layer] = []
        base_shape = None
        for spec in req.layers:
            try:
                m = store.get(spec.master_id)
            except KeyError:
                raise HTTPException(404, f"unknown master {spec.master_id}; upload it again") from None
            if base_shape is None:
                base_shape = m.pixels.shape
            if not spec.visible:
                continue
            try:
                ink = get_ink(spec.ink)
            except (KeyError, ValueError) as exc:
                raise HTTPException(400, str(exc)) from exc
            layers.append(
                Layer(
                    master=m.pixels,
                    ink=ink,
                    density=spec.density,
                    opacity=spec.opacity,
                    offset_x=spec.offset_x,
                    offset_y=spec.offset_y,
                    rotation=spec.rotation,
                    invert=spec.invert,
                    angle=spec.angle,
                    screen=spec.screen,
                )
            )
        assert base_shape is not None
        h, w = base_shape
        scale = 1.0
        if req.max_size and max(h, w) > req.max_size:
            scale = req.max_size / max(h, w)
        opts = RenderOptions(**req.options.model_dump(), scale=scale)
        try:
            hex_to_rgb(opts.paper)
        except ValueError as exc:
            raise HTTPException(400, f"invalid paper colour: {exc}") from exc
        if layers:
            # all masters are drawn on the first master's canvas
            if layers[0].master.shape != base_shape:
                layers[0] = Layer(**{**layers[0].__dict__, "master": _resize(layers[0].master, base_shape)})
            rgb = render(layers, opts)
        else:
            rgb = render([Layer(np.full(base_shape, 255, np.uint8))], opts)

        buf = io.BytesIO()
        img = Image.fromarray(rgb, mode="RGB")
        dpi = (opts.dpi * scale, opts.dpi * scale)
        if req.format == "jpeg":
            img.save(buf, "JPEG", quality=90, dpi=dpi)
            media = "image/jpeg"
        else:
            img.save(buf, "PNG", dpi=dpi)
            media = "image/png"
        return Response(buf.getvalue(), media_type=media, headers={"Cache-Control": "no-store"})

    # The UI is a static site that renders in the browser; the API above stays
    # available for scripts and plugins that want server-side rendering.
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
    app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="site")
    return app


def _resize(pixels: np.ndarray, shape: tuple[int, int]) -> np.ndarray:
    h, w = shape
    return np.asarray(Image.fromarray(pixels, mode="L").resize((w, h), Image.LANCZOS), dtype=np.uint8)


app = create_app()
