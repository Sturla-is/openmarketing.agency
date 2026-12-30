"""Which commands make a video. Their headless browser is part of the same command, so it needs no rule of its own."""

from __future__ import annotations

from collections.abc import Iterable
from pathlib import PurePath

_PROGRAMS = frozenset({"ffmpeg", "hyperframes", "remotion"})
_PACKAGES = frozenset({"hyperframes", "remotion", "@hyperframes", "@remotion"})
# OMA's own kits: cinetic, physical-product-video and clip-make.
_SCRIPTS = frozenset({"frames.mjs", "render.mjs", "render.py"})
_RECORDERS = frozenset({"capture.mjs"})  # openscreen-capture; the tutorial kit records with Playwright
_RUNNERS = ("node", "bun", "npx", "npm", "python")


def is_render(arguments: list[str]) -> bool:
    if not arguments:
        return False
    program = _name(arguments[0])
    if program in _PROGRAMS:
        return True
    return program.startswith(_RUNNERS) and any(_names_a_render(word) for word in _leading(arguments[1:]))


def is_recording(arguments: list[str]) -> bool:
    """It films a page as it moves, so time that it stands still would be missing in the film. It never waits for a turn."""
    return bool(arguments) and _name(arguments[0]).startswith(_RUNNERS) and any(
        PurePath(word).name in _RECORDERS or not {"playwright", "@playwright"}.isdisjoint(PurePath(word).parts)
        for word in _leading(arguments[1:]))


def _leading(words: list[str]) -> Iterable[str]:
    """The script or package a runner starts: what comes before is options, what follows belongs to the script."""
    for word in words:
        if not word.startswith("-"):
            yield word
            if word not in ("exec", "run", "x"):
                return


def _names_a_render(word: str) -> bool:
    path = PurePath(word.split("@latest")[0])
    return path.name in _SCRIPTS or _name(word) in _PROGRAMS or not _PACKAGES.isdisjoint(path.parts)


def _name(word: str) -> str:
    return PurePath(word).name.lower().removesuffix(".exe").split("@")[0]
