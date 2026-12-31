"""Passes on what a command prints, unchanged, and lets a listener hear it on the way."""

from __future__ import annotations

import logging
import os
import selectors
from collections.abc import Callable
from typing import Protocol

from agent.memory_provider import spawn_context_thread

logger = logging.getLogger(__name__)

_PIPE = 65536  # the most that a pipe holds


class Listener(Protocol):
    def hear(self, printed: bytes) -> None: ...

    def due(self) -> float | None:
        """Do what is due. Returns in how many seconds to ask again, or None when only new output can change something."""
        ...


class Relay:
    """Whoever reads ``output`` sees what they would see on *source*: every byte, its end, and the end of the command only
    after all that it printed. A listener that fails is left out."""

    def __init__(self, source: int, listener: Listener) -> None:
        self._source = source
        self._listener: Listener | None = listener
        self.output, self._sink = os.pipe()
        self._bell, ring = os.pipe()
        self._ring = os.fdopen(ring, "wb", buffering=0)
        self._then: Callable[[], None] = lambda: None
        spawn_context_thread(self._run, name="oma-session-output").start()

    def ended(self, then: Callable[[], None]) -> None:
        """The command has ended. *then* is called when all that it printed is passed on. Safe to repeat."""
        self._then = then
        self._ring.close()

    def _run(self) -> None:
        with selectors.DefaultSelector() as waiting:
            for file in (self._source, self._bell):
                waiting.register(file, selectors.EVENT_READ)
            left = _PIPE  # what it started can go on printing, so only this much can still be the command's own
            while waiting.get_map():
                ready = {key.fd for key, _ in waiting.select(self._ask(lambda listener: listener.due()))}
                if self._source in ready:
                    passed = self._pass_on()
                    left -= passed if self._bell in ready else 0
                    if not passed:
                        waiting.unregister(self._source)
                        os.close(self._source)
                        os.close(self._sink)
                if self._bell in ready and (self._source not in ready or left <= 0):
                    waiting.unregister(self._bell)
                    os.close(self._bell)
                    self._then()

    def _pass_on(self) -> int:
        """0 when nothing comes any more, or nobody wants it."""
        printed = os.read(self._source, _PIPE)
        rest = memoryview(printed)
        try:
            while rest:
                rest = rest[os.write(self._sink, rest):]
        except BrokenPipeError:
            return 0
        self._ask(lambda listener: listener.hear(printed))
        return len(printed)

    def _ask(self, question: Callable[[Listener], float | None]) -> float | None:
        if self._listener is None:
            return None
        try:
            return question(self._listener)
        except Exception:
            logger.warning("How far a command is can't be read any more", exc_info=True)
            self._listener = None
            return None
