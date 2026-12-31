"""What OMA Desktop's part for heavy work (``hermes_cli.oma_desktop``) needs of a command: how far it is, read from what it
prints, and a limit that moves back while OMA holds it. Without that part, a command has neither."""

from __future__ import annotations

import codecs
import importlib
import os
import time
from collections.abc import Callable
from types import ModuleType
from typing import Protocol

_EVERY_S = 1.0


class Reader(Protocol):
    def feed(self, text: str) -> int | None: ...


def _part() -> ModuleType | None:
    if os.environ.get("OMA_DESKTOP") != "1":
        return None
    try:
        return importlib.import_module("hermes_cli.oma_desktop")
    except ImportError:
        return None


def held_seconds(record: str) -> float:
    """How long OMA has kept the command with that record from running."""
    part = _part()
    return part.held_seconds(record) if part else 0.0


def progress(show: Callable[[int | None], None]) -> Progress | None:
    part = _part()
    return Progress(part.ProgressReader(), show) if part else None


class Progress:
    """Listens to what one command prints. *show* gets each new value, but not more than one a second."""

    def __init__(self, reader: Reader, show: Callable[[int | None], None], clock: Callable[[], float] = time.monotonic) -> None:
        self._reader, self._show, self._clock = reader, show, clock
        self._text = codecs.getincrementaldecoder("utf-8")(errors="replace")
        self._value: int | None = None
        self._shown: int | None = None
        self._next = clock()

    def hear(self, printed: bytes) -> None:
        self._value = self._reader.feed(self._text.decode(printed))

    def due(self) -> float | None:
        if self._value == self._shown:
            return None
        if (wait := self._next - self._clock()) > 0:
            return wait
        self._show(self._value)
        self._shown, self._next = self._value, self._clock() + _EVERY_S
        return None
