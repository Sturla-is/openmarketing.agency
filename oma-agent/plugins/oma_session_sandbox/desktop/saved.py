"""What OMA's own process knows about the programs of a session, also after a crash.

It asks the system itself, beginning with the program it started, and writes the answer into a folder that no session can
write to. What a session says never gets here: it could name a program of the owner.
"""

from __future__ import annotations

import json
import logging
import os
import threading
from collections.abc import Callable
from pathlib import Path
from secrets import token_hex
from typing import NamedTuple

from agent.memory_provider import spawn_context_thread
from plugins.oma_session_sandbox.desktop.bounds import Bounds
from plugins.oma_session_sandbox.desktop.session.programs import LATER_S, SOON_S, NoAnswer, Program, Record, Table, follow
from plugins.oma_session_sandbox.passes import COMMAND_ENV

logger = logging.getLogger(__name__)

_NAME = "programs.json"
_NEAR_S = 0.1  # between two looks at a session that already uses much, or suddenly more
_MANY = 50  # programs at once


class Ports(NamedTuple):
    gate: tuple[int, ...] = ()  # its way out
    local: tuple[int, ...] = ()  # for its own servers


class Watch:
    """Keeps the record of a session up to date, in memory and on disk, from its first program on. And sees how much they use."""

    def __init__(self, table: Table, pid: int, folder: Path, ports: Ports, boot: str, bounds: Bounds,
                 end: Callable[[set[str], str], None]) -> None:
        """*pid* is a child of this process that hasn't been waited for, so the number is still its own. *end* gets the commands
        that must end, as all of them use more than *bounds*, and what to tell the agent."""
        first = table.ask(pid)
        self.record = Record(table, first, whole=True) if first is not None else None
        self._table, self._folder, self._ports, self._boot = table, folder, ports, boot
        self._changed, self._closed, self._looking = threading.Event(), False, threading.Lock()
        self._saved: list[Program] = []
        self._bounds, self._end, self._used = bounds, end, 0
        if self.record is not None:
            self._looked()
            spawn_context_thread(lambda record=self.record: follow(
                record, self._changed, lambda: len(record.programs()) > 1, self._looked), name="oma-session-programs").start()

    def start(self, command: str, pid: int) -> Program | None:
        """The session says that it started *pid*, which waits. None when the system says something else."""
        program = self.record.start(command, lambda: pid) if self.record is not None else None
        self._changed.set()
        return program

    def let_go(self, command: str) -> bool:
        """Whether nothing that is left of *command* has its pass: a browser that stays open for later ones, for example. When
        the system doesn't say, it may have it."""
        if self.record is None:
            return False
        try:
            self.record.look()  # the command may have started another one since the last time, and that one has its pass
        except NoAnswer:
            return False
        left = self.record.programs(command)
        mark = f"{COMMAND_ENV}={command}".encode()
        return bool(left) and all((words := self._table.environment(program.pid)) is not None and mark not in words for program in left)

    def close(self) -> None:
        self._closed = True
        self._changed.set()
        with self._looking:  # a look that goes on could still write into the folder, and the next session may get that one
            pass

    def _looked(self) -> float:
        with self._looking:
            return self._look() if not self._closed and self.record is not None else 0

    def _look(self) -> float:
        assert self.record is not None
        programs, before = self.record.programs(), len(self._saved)
        if programs != self._saved:
            self._saved = programs
            save(self._folder, self.record, self._ports, self._boot)
        used, last = sum(self._table.memory(program.pid) for program in programs), self._used
        self._used = used
        if (why := self._bounds.broken(used, len(programs))) and (commands := self.record.commands()):
            logger.warning("A session used %d MB with %d programs, so its commands end", used >> 20, len(programs))
            self._end(commands, why)
            return SOON_S
        more = used - last > self._bounds.memory // 8 or len(programs) - before > _MANY
        return _NEAR_S if more or self._bounds.near(used, len(programs)) else LATER_S


def save(folder: Path, record: Record, ports: Ports, boot: str) -> None:
    if not boot:  # without it, nobody could tell later whether the numbers still mean the same programs
        return
    new = folder / f".{_NAME}.{token_hex(4)}"
    try:
        with open(os.open(new, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as file:  # windows-footgun: ok — a write
            json.dump({"boot": boot, "ports": ports._asdict(), "first": record.first, "programs": record.programs()}, file)
        new.replace(folder / _NAME)
    except FileNotFoundError:
        pass  # the session has just ended, and its folder with it
    except OSError as error:
        logger.warning("The programs of a session could not be saved: %s", error)


def load(folder: Path, table: Table, boot: str) -> tuple[Record | None, Ports]:
    """The record and the ports of an earlier run. Anything odd means that none of it is ours."""
    try:
        with open(os.open(folder / _NAME, os.O_RDONLY | os.O_NOFOLLOW), encoding="utf-8-sig") as file:
            saved = json.load(file)
        if not boot or saved["boot"] != boot:
            return None, Ports()
        ports = Ports(*(tuple(port for port in saved["ports"][name] if type(port) is int and 1024 <= port < 65536)
                        for name in Ports._fields))
        first, *known = [_program(row) for row in (saved["first"], *saved["programs"])]
    except (OSError, ValueError, KeyError, TypeError):
        return None, Ports()
    return Record(table, first, [program for program in known if program != first], whole=True), ports


def _program(row: object) -> Program:
    if not isinstance(row, list) or len(row) != len(Program._fields) or any(type(part) is not int or part < 0 for part in row):
        raise ValueError("not a program")
    program = Program(*row)
    if 0 in program._replace(session=1):  # only the session may be unknown: a program can end while the system is asked for it
        raise ValueError("not a program")
    return program
