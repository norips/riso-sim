import io

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from risosim.app import create_app


def png(arr, mode="L"):
    buf = io.BytesIO()
    Image.fromarray(arr, mode=mode).save(buf, "PNG")
    return buf.getvalue()


def client():
    return TestClient(create_app())


def upload(c, arr, name="m.png", mode="L"):
    r = c.post("/api/masters", files={"file": (name, png(arr, mode), "image/png")})
    assert r.status_code == 200, r.text
    return r.json()


def test_index_and_static():
    c = client()
    assert "RisoSim" in c.get("/").text
    assert c.get("/static/app.js").status_code == 200
    for f in ("app.js", "engine.js", "worker.js", "inks.json", "style.css"):
        assert c.get(f"/{f}").status_code == 200, f
    assert c.get("/api/health").json()["status"] == "ok"


def test_inks():
    inks = client().get("/api/inks").json()
    assert any(i["name"] == "Fluorescent Pink" for i in inks)


def test_upload_and_render():
    c = client()
    a = upload(c, np.full((40, 60), 0, np.uint8))
    b = upload(c, np.tile(np.linspace(0, 255, 60, dtype=np.uint8), (40, 1)))
    assert a["width"] == 60 and a["height"] == 40
    body = {
        "layers": [{"master_id": a["id"], "ink": "Yellow"}, {"master_id": b["id"], "ink": "Blue", "offset_x": 2}],
        "options": {"screen": "dots", "seed": 5},
    }
    r = c.post("/api/render", json=body)
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    img = Image.open(io.BytesIO(r.content))
    assert img.size == (60, 40) and img.mode == "RGB"

    r = c.post("/api/render", json={**body, "max_size": 30, "format": "jpeg"})
    assert r.headers["content-type"] == "image/jpeg"
    assert Image.open(io.BytesIO(r.content)).size == (30, 20)


def test_rgba_and_colour_uploads_become_greyscale():
    c = client()
    rgba = np.zeros((10, 10, 4), np.uint8)
    rgba[..., 3] = 0  # fully transparent -> white paper, no ink
    info = upload(c, rgba, mode="RGBA")
    body = {"layers": [{"master_id": info["id"], "ink": "Black"}],
            "options": {"paper": "#FFFFFF", "screen": "none", "paper_texture": 0, "unevenness": 0,
                        "banding": 0, "speckle": 0}}
    out = np.asarray(Image.open(io.BytesIO(c.post("/api/render", json=body).content)))
    assert out.min() >= 250


def test_hidden_layers_and_errors():
    c = client()
    info = upload(c, np.zeros((8, 8), np.uint8))
    r = c.post("/api/render", json={"layers": [{"master_id": info["id"], "visible": False}]})
    assert r.status_code == 200
    assert c.post("/api/render", json={"layers": [{"master_id": "nope"}]}).status_code == 404
    assert c.post("/api/render", json={"layers": [{"master_id": info["id"], "ink": "Nope"}]}).status_code == 400
    assert c.post("/api/render", json={"layers": []}).status_code == 422
    bad = c.post("/api/masters", files={"file": ("x.png", b"not an image", "image/png")})
    assert bad.status_code == 400


def test_mismatched_master_sizes_use_first_canvas():
    c = client()
    a = upload(c, np.zeros((20, 30), np.uint8))
    b = upload(c, np.zeros((50, 50), np.uint8))
    r = c.post("/api/render", json={"layers": [{"master_id": a["id"]}, {"master_id": b["id"], "ink": "Blue"}]})
    assert Image.open(io.BytesIO(r.content)).size == (30, 20)
