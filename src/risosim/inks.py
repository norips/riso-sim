"""Risograph ink catalogue.

Hex values follow the colours RISO publishes for its standard and custom
drum inks (the same values used by most riso studios' colour charts).
``opacity`` is the ink's hiding power: 0 means a perfectly transparent ink
that only multiplies with what is under it, higher values let a light ink
partially cover a darker one, which is what makes print order matter.
Fluorescent inks are brighter than sRGB can show, so their hex is the
closest on-screen match.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from importlib.resources import files


@dataclass(frozen=True)
class Ink:
    name: str
    hex: str
    opacity: float = 0.06
    fluorescent: bool = False

    @property
    def rgb(self) -> tuple[int, int, int]:
        return hex_to_rgb(self.hex)

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "hex": self.hex,
            "opacity": self.opacity,
            "fluorescent": self.fluorescent,
        }


def hex_to_rgb(value: str) -> tuple[int, int, int]:
    v = value.strip().lstrip("#")
    if len(v) == 3:
        v = "".join(c * 2 for c in v)
    if len(v) != 6:
        raise ValueError(f"invalid hex colour: {value!r}")
    return int(v[0:2], 16), int(v[2:4], 16), int(v[4:6], 16)


def _load_inks() -> list[Ink]:
    # The catalogue lives in static/inks.json so the browser renderer and the
    # Python server share one list.
    data = json.loads((files("risosim") / "static" / "inks.json").read_text(encoding="utf-8"))
    return [Ink(d["name"], d["hex"], d.get("opacity", 0.06), d.get("fluorescent", False)) for d in data]


INKS: list[Ink] = _load_inks()

_BY_NAME = {ink.name.lower(): ink for ink in INKS}


def get_ink(name_or_hex: str) -> Ink:
    """Look up an ink by name (case-insensitive) or build a custom one from a hex code."""
    key = name_or_hex.strip().lower()
    if key in _BY_NAME:
        return _BY_NAME[key]
    if key.startswith("#"):
        hex_to_rgb(key)  # validate
        return Ink(f"Custom {name_or_hex.upper()}", name_or_hex.upper())
    raise KeyError(f"unknown ink: {name_or_hex!r}")
