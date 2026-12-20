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

from dataclasses import dataclass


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


INKS: list[Ink] = [
    Ink("Black", "#000000", 0.10),
    Ink("Burgundy", "#914E72"),
    Ink("Blue", "#0078BF"),
    Ink("Green", "#00A95C"),
    Ink("Medium Blue", "#3255A4"),
    Ink("Bright Red", "#F15060"),
    Ink("Risofederal Blue", "#3D5588"),
    Ink("Purple", "#765BA7"),
    Ink("Teal", "#00838A"),
    Ink("Flat Gold", "#BB8B41", 0.12),
    Ink("Hunter Green", "#407060"),
    Ink("Red", "#FF665E"),
    Ink("Brown", "#925F52"),
    Ink("Yellow", "#FFE800", 0.03),
    Ink("Marine Red", "#D2515E"),
    Ink("Orange", "#FF6C2F"),
    Ink("Fluorescent Pink", "#FF48B0", 0.08, True),
    Ink("Fluorescent Orange", "#FF7477", 0.08, True),
    Ink("Fluorescent Yellow", "#FFE916", 0.05, True),
    Ink("Fluorescent Green", "#44D62C", 0.08, True),
    Ink("Light Gray", "#88898A"),
    Ink("Metallic Gold", "#AC936E", 0.18),
    Ink("Crimson", "#E45D50"),
    Ink("Cornflower", "#62A8E5"),
    Ink("Sky Blue", "#4982CF"),
    Ink("Sea Blue", "#0074A2"),
    Ink("Lake", "#235BA8"),
    Ink("Indigo", "#484D7A"),
    Ink("Midnight", "#435060"),
    Ink("Mist", "#D5E4C0", 0.04),
    Ink("Granite", "#A5AAA8"),
    Ink("Charcoal", "#70747C"),
    Ink("Smoky Teal", "#5F8289"),
    Ink("Steel", "#375E77"),
    Ink("Slate", "#5E695E"),
    Ink("Turquoise", "#00AA93"),
    Ink("Emerald", "#19975D"),
    Ink("Grass", "#397E58"),
    Ink("Forest", "#516E5A"),
    Ink("Kelly Green", "#67B346"),
    Ink("Sea Foam", "#62C2B1"),
    Ink("Aqua", "#5EC8E5"),
    Ink("Mint", "#82D8D5"),
    Ink("Violet", "#9D7AD2"),
    Ink("Orchid", "#AA60BF"),
    Ink("Plum", "#845991"),
    Ink("Grape", "#6C5D80"),
    Ink("Scarlet", "#F65058"),
    Ink("Cranberry", "#D1517A"),
    Ink("Brick", "#A75154"),
    Ink("Coral", "#FF8E91"),
    Ink("Bubble Gum", "#F984CA"),
    Ink("Light Lime", "#E3ED55", 0.03),
    Ink("Sunflower", "#FFB511", 0.04),
    Ink("Melon", "#FFAE3B", 0.04),
    Ink("Apricot", "#F6A04D"),
    Ink("Pumpkin", "#FF6F4C"),
    Ink("Copper", "#BD6439"),
    Ink("Mahogany", "#8E595A"),
    Ink("White", "#FFFFFF", 0.35),
]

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
