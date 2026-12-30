"""What OMA's own process knows about the programs of a session, also after a crash.

It asks the system itself, beginning with the program it started, and writes the answer into a folder that no session can
write to. What a session says never gets here: it could name a program of the owner.
"""

from __future__ import annotations

import json
import logging
import os
import threading
from pathlib import Path
from secrets import token_hex

from agent.memory_provider import spawn_context_thread
from plugins.oma_session_sandbox.desktop.session.programs import Program, Record, Table, follow

logger = logging.getLogger(__name__)

_NAME = "programs.json"


class Watch:
    """Keeps the record of a session up to date, in memory and on disk, from its first program on."""

    def __init__(self, table: Table, pid: int, folder: Path, ports: tuple[int, int], boot: str) -> None:
        """*pid* is a child of this process that hasn't been waited for, so the number is still its own."""
        first = table.ask(pid)
        self.record = Record(table, first, whole=True) if first is not None else None
        self._folder, self._ports, self._boot = folder, ports, boot
        self._changed, self._closed = threading.Event(), False
        self._saved: list[Program] = []
        if self.record is not None:
            self._looked()
            spawn_context_thread(lambda record=self.record: follow(
                record, self._changed, lambda: len(record.programs()) > 1, self._looked), name="oma-session-programs").start()

    def start(self, command: str, pid: int) -> Program | None:
        """The session says that it started *pid*, which waits. None when the system says something else."""
        program = self.record.start(command, lambda: pid) if self.record is not None else None
        self._changed.set()
        return program

    def close(self) -> None:
        self._closed = True
        self._changed.set()

    def _looked(self) -> bool:
        if self._closed or self.record is None:
            return False
        if (programs := self.record.programs()) != self._saved:
            self._saved = programs
            save(self._folder, self.record, self._ports, self._boot)
        return True


def save(folder: Path, record: Record, ports: tuple[int, ...], boot: str) -> None:
    if not boot:  # without it, nobody could tell later whether the numbers still mean the same programs
        return
    new = folder / f".{_NAME}.{token_hex(4)}"
    try:
        with open(os.open(new, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as file:
            json.dump({"boot": boot, "ports": ports, "first": record.first, "programs": record.programs()}, file)
        new.replace(folder / _NAME)
    except FileNotFoundError:
        pass  # the session has just ended, and its folder with it
    except OSError as error:
        logger.warning("The programs of a session could not be saved: %s", error)


def load(folder: Path, table: Table, boot: str) -> tuple[Record | None, tuple[int, ...]]:
    """The record and the ports of an earlier run. Anything odd means that none of it is ours."""
    try:
        with open(os.open(folder / _NAME, os.O_RDONLY | os.O_NOFOLLOW), encoding="utf-8") as file:
            saved = json.load(file)
        if not boot or saved["boot"] != boot:
            return None, ()
        ports = tuple(port for port in saved["ports"] if type(port) is int and 1024 <= port < 65536)
        first, *known = [_program(row) for row in (saved["first"], *saved["programs"])]
    except (OSError, ValueError, KeyError, TypeError):
        return None, ()
    return Record(table, first, [program for program in known if program != first], whole=True), ports


def _program(row: object) -> Program:
    if not isinstance(row, list) or len(row) != len(Program._fields) or any(type(part) is not int or part <= 0 for part in row):
        raise ValueError("not a program")
    return Program(*row)
