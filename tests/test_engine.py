import numpy as np
import pytest

from risosim.engine import Layer, RenderOptions, render, srgb_to_linear, linear_to_srgb
from risosim.inks import INKS, get_ink, hex_to_rgb

CLEAN = dict(paper_texture=0, unevenness=0, banding=0, speckle=0, dot_gain=0, ink_spread=0, screen="none")


def solid(v, shape=(32, 32)):
    return np.full(shape, v, dtype=np.uint8)


def test_white_master_leaves_paper_untouched():
    out = render([Layer(solid(255), "Blue")], RenderOptions(paper="#FFFFFF", **CLEAN))
    assert (out == 255).all()


def test_full_ink_on_white_gives_ink_colour():
    for name in ("Blue", "Fluorescent Pink", "Yellow"):
        out = render([Layer(solid(0), name)], RenderOptions(paper="#FFFFFF", **CLEAN))
        assert np.abs(out[0, 0].astype(int) - np.array(get_ink(name).rgb)).max() <= 1


def test_overprint_is_darker_than_either_ink():
    out = render([Layer(solid(0), "Yellow"), Layer(solid(0), "Blue")], RenderOptions(paper="#FFFFFF", **CLEAN))
    px = out[0, 0].astype(int)
    assert px.sum() < sum(hex_to_rgb("#FFE800")) and px.sum() < sum(hex_to_rgb("#0078BF"))
    assert px[1] > px[0]  # yellow + blue reads green-ish


def test_print_order_matters_with_opacity():
    opts = RenderOptions(paper="#FFFFFF", **CLEAN)
    a = render([Layer(solid(0), "Yellow", opacity=0.4), Layer(solid(0), "Blue", opacity=0.4)], opts)
    b = render([Layer(solid(0), "Blue", opacity=0.4), Layer(solid(0), "Yellow", opacity=0.4)], opts)
    assert not np.array_equal(a, b)
    # last ink on top dominates
    assert a[0, 0, 2] > b[0, 0, 2]


def test_transparent_inks_commute():
    opts = RenderOptions(paper="#FFFFFF", **CLEAN)
    a = render([Layer(solid(0), "Yellow", opacity=0), Layer(solid(0), "Blue", opacity=0)], opts)
    b = render([Layer(solid(0), "Blue", opacity=0), Layer(solid(0), "Yellow", opacity=0)], opts)
    assert np.abs(a.astype(int) - b.astype(int)).max() <= 1


def test_invert():
    out = render([Layer(solid(255), "Black", invert=True)], RenderOptions(paper="#FFFFFF", **CLEAN))
    assert out.max() <= 1


@pytest.mark.parametrize("screen", ["grain", "dots", "lines"])
def test_screens_preserve_tone(screen):
    opts = RenderOptions(paper="#FFFFFF", **{**CLEAN, "screen": screen})
    out = render([Layer(solid(128, (256, 256)), "Black")], opts)
    covered = 1 - linear_to_srgb(srgb_to_linear(out[..., 0] / 255.0)).mean()
    assert 0.35 < covered < 0.65
    assert len(np.unique(out)) <= 256


def test_misregistration_shifts_content():
    m = solid(255, (64, 64))
    m[:, 30:34] = 0
    a = render([Layer(m, "Black")], RenderOptions(paper="#FFFFFF", **CLEAN))
    b = render([Layer(m, "Black", offset_x=10)], RenderOptions(paper="#FFFFFF", **CLEAN))
    assert a[:, 31].mean() < 50 and b[:, 41].mean() < 50 and b[:, 31].mean() > 200


def test_scale_and_size():
    out = render([Layer(solid(0, (100, 200)), "Teal")], RenderOptions(scale=0.5))
    assert out.shape == (50, 100, 3)


def test_deterministic_seed():
    m = (np.arange(64 * 64) % 256).reshape(64, 64).astype(np.uint8)
    a = render([Layer(m, "Blue")], RenderOptions(seed=3))
    b = render([Layer(m, "Blue")], RenderOptions(seed=3))
    c = render([Layer(m, "Blue")], RenderOptions(seed=4))
    assert np.array_equal(a, b) and not np.array_equal(a, c)


def test_ink_catalogue():
    names = [i.name for i in INKS]
    assert len(names) == len(set(names))
    assert get_ink("fluorescent pink").fluorescent
    assert get_ink("#123456").hex == "#123456"
    with pytest.raises(KeyError):
        get_ink("not an ink")
