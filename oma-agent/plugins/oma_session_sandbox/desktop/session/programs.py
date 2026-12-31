"""Which programs a session started, and the only place that ends them.

A program is OMA's own when OMA started it, or when one of these started it. The record begins with one that OMA started and
takes in others only on such proof, while it watches:

* its parent is in the record. The system names the parent by a number that is never used again
* or it is in a session (as in ``setsid``) that a program of the record began. A program gets into a session only by being
  started in it, and nobody else can get the session's number while anyone is left in it

Nothing else makes a program ours: not its name, not its folder, not what the system says about its sandbox. One that has
left its session and lost its parent before anyone looked isn't in the record, and it is left running. It is still closed
in, and ending a stranger is far worse.
"""

from __future__ import annotations

import logging
import os
import signal
import threading
import time
from collections.abc import Callable, Iterable
from contextlib import suppress
from typing import NamedTuple, Protocol

logger = logging.getLogger(__name__)

# A program that is held hears nothing until it goes on. Windows holds none, and loads this file only to refuse each command (system.py).
_ASK = tuple(getattr(signal, name) for name in ('SIGCONT', 'SIGTERM') if hasattr(signal, name))
_ASK_S = 1.0  # between asking a program to end and forcing it
_PAUSE_S = 0.05
_ROUNDS = 20  # one may start another between the look and the end
SOON_S, LATER_S = 0.02, 1.0  # between two looks: a new command starts more programs than an old one
_GAP_S = 5.0  # far less than the time in which the system could give out all numbers and begin anew


class Program(NamedTuple):
    pid: int
    unique: int  # never used again until the computer starts anew
    parent: int  # the ``unique`` of the program that started it. When that one has ended, it becomes the system's first
    started: int  # in millionths of a second
    above: int  # the pid of the program it belongs to now
    session: int  # the pid of the program that began its session


class Table(Protocol):
    """What the system says about programs."""

    def programs(self) -> list[Program]:
        """All it tells this process about, with this process itself."""
        ...

    def ask(self, pid: int) -> Program | None:
        """None when there is no such program or the system doesn't tell."""
        ...

    def environment(self, pid: int) -> set[bytes] | None:
        """What *pid* began with, as in ``{b"HOME=/a"}``. None when the system doesn't say."""
        ...

    def memory(self, pid: int) -> int:
        """How many bytes *pid* takes from the computer. 0 when the system doesn't say."""
        ...


class NoAnswer(Exception):
    """The system didn't say which programs run, so nothing is known, and nothing is ended."""


class Record:
    def __init__(self, table: Table, first: Program, known: Iterable[Program] = (), *, whole: bool = False,
                 clock: Callable[[], float] = time.monotonic) -> None:
        """*first* is the program that starts all the others, and OMA started it itself. Only a *whole* record can end it
        too: the one that the process has which started it."""
        self.table, self.first, self.whole = table, first, whole
        self.lock = threading.RLock()
        self._commands: dict[int, str | None] = {first.unique: None}  # of every program there ever was, by ``unique``
        self._alive: dict[int, Program] = {first.unique: first} if whole else {}
        self._sessions: dict[int, Program] = {}  # by its number, the program of ours that began it
        self._clock, self._looked = clock, clock()
        for program in known:
            self._commands[program.unique] = None
            self._alive[program.unique] = program

    def start(self, command: str, start: Callable[[], int]) -> Program | None:
        """*start* starts a program and returns its pid. None when the system doesn't say that the first one started it."""
        with self.lock:
            program = self.table.ask(start())
            if program is None or not self._fits(program) or program.parent != self.first.unique:
                return None
            self._take(program, command)
            return program

    def look(self) -> None:
        """Take in what the programs of this record have started, and forget those that ended."""
        with self.lock:
            at = self._clock()
            now = self._take_in(at - self._looked <= _GAP_S)
            if self._sessions.keys() - self._used(now):  # one may have been started in it while the list was made
                now = self._take_in(True)
            used = self._used(now)
            # When nobody is left in a session, its number can become a stranger's.
            self._sessions = {number: leader for number, leader in self._sessions.items() if number in used}
            self._looked = at

    def _used(self, now: dict[int, Program]) -> set[int]:
        return {now[unique].session for unique in self._alive}

    def _take_in(self, no_gap: bool) -> dict[int, Program]:
        now = {program.unique: program for program in self.table.programs()}
        if not any(program.pid == os.getpid() for program in now.values()):
            raise NoAnswer
        self._alive = {unique: program for unique, program in self._alive.items() if unique in now and _same(now[unique], program)}
        numbers = {program.pid: program for program in now.values()}
        for number, leader in list(self._sessions.items()):
            holder = numbers.get(number)
            if (holder is not None and not _same(holder, leader)) or (holder is None and not no_gap):
                del self._sessions[number]  # it is, or it could be, another session by now
        for unique in sorted(now):  # what starts a program is always older
            program = now[unique]
            if unique not in self._commands and self._fits(program):
                if program.parent in self._commands:
                    self._take(program, self._commands[program.parent])
                elif (leader := self._sessions.get(program.session)) is not None and program.unique > leader.unique:
                    self._take(program, self._commands[leader.unique])
        for unique in self._alive:
            if now[unique].session == now[unique].pid:  # also one that began its own later
                self._sessions.setdefault(now[unique].pid, now[unique])
        return now

    def _take(self, program: Program, command: str | None) -> None:
        self._commands[program.unique] = command
        self._alive[program.unique] = program
        if program.session == program.pid:
            self._sessions[program.pid] = program

    def _fits(self, program: Program) -> bool:
        return program.pid > 1 and program.unique > self.first.unique and program.started >= self.first.started

    def programs(self, command: str | None = None) -> list[Program]:
        """What ran at the last look, of *command* or of all."""
        with self.lock:
            return [program for unique, program in self._alive.items() if command in (None, self._commands[unique])]

    def commands(self) -> set[str]:
        with self.lock:
            return {command for unique in self._alive if (command := self._commands[unique]) is not None}


def _same(one: Program, other: Program) -> bool:
    return (one.pid, one.unique, one.started) == (other.pid, other.unique, other.started)


def send(record: Record, programs: Iterable[Program], *, force: bool, confirm: Callable[[int], bool] | None = None,
         deliver: Callable[[int, int], None] | None = None) -> int:
    """The only function of OMA Desktop's sandbox that sends a signal. Returns to how many programs.

    Each has to be in *record* and to be the same program still. One that can't be ours by its number or its age means that
    the record is wrong, and then nobody gets a signal. *confirm* can only leave a program out, never add one."""
    held = {program.unique: program for program in record.programs()}
    line = _own_line(record.table)
    targets: dict[int, Program] = {}
    for program in programs:
        if held.get(program.unique) != program:
            return _refuse("a program that is not in the record")
        first = record.whole and program == record.first
        if program.pid <= 1 or program.pid in line or (program.pid == record.first.pid and not first):
            return _refuse("OMA itself or the system")
        if program.started < record.first.started or (program.unique <= record.first.unique and not first):
            return _refuse("a program older than the session")
        now = record.table.ask(program.pid)
        if now is not None and _same(now, program):  # else it ended, and its pid may be a stranger's by now
            targets[program.pid] = program
    if not line or len(targets) > len(held):
        return _refuse("more programs than the record has")
    sent = 0
    for pid, program in targets.items():
        if confirm is not None and not confirm(pid):
            logger.warning("Left running: the system doesn't confirm that program %d is closed in here", pid)
            continue
        try:
            for number in (signal.SIGKILL,) if force else _ASK:  # windows-footgun: ok — only Seatbelt has a table
                if (now := record.table.ask(pid)) is None or not _same(now, program):
                    break  # it has ended meanwhile
                (deliver or os.kill)(pid, number)
            else:
                sent += 1
        except ProcessLookupError:
            pass
        except PermissionError:
            logger.warning("The system refused to end program %d", pid)
    return sent


def _refuse(what: str) -> int:
    logger.error("Nothing was ended: the list of this session's programs had %s", what)
    return 0


def _own_line(table: Table) -> set[int]:
    """This process and all above it. Empty when the system doesn't even tell about this one."""
    program = table.ask(os.getpid())
    if program is None:
        return set()
    line = {os.getpid(), os.getppid()}
    for _ in range(100):  # no line is that long, but an answer may lead back to where it began
        if program is None or program.above <= 0:
            break
        line.add(program.above)
        program = table.ask(program.above)
    return line


def end(record: Record, command: str | None = None, *, look: bool = True, confirm: Callable[[int], bool] | None = None,
        deliver: Callable[[int, int], None] | None = None, pause: Callable[[float], None] = time.sleep) -> list[Program]:
    """End *command*, or all of the record: ask first, then force. Returns those that still run.

    Without *look* the record takes in nobody new: for one that an earlier OMA saved."""
    def left() -> list[Program]:
        if look:
            record.look()
            return record.programs(command)
        return [program for program in record.programs(command)
                if (now := record.table.ask(program.pid)) is not None and _same(now, program)]

    def signal_all(force: bool) -> int:
        with record.lock:  # the record stays as it is between the look and the signals
            return send(record, left(), force=force, confirm=confirm, deliver=deliver)

    if not signal_all(False):
        return left()
    for _ in range(round(_ASK_S / _PAUSE_S)):
        pause(_PAUSE_S)
        if not left():
            return []
    for _ in range(_ROUNDS):
        if not signal_all(True):
            break
        pause(_PAUSE_S)
    return left()


def follow(record: Record, changed: threading.Event, busy: Callable[[], bool], looked: Callable[[], float]) -> None:
    """Keep *record* up to date. *looked* is called after each look and says how long the next one may wait at most, or 0 to
    stop. What a program starts is only ours while nothing is missing in between, so this looks often, but not at all while
    nothing runs."""
    pause = SOON_S
    while True:
        if changed.wait(pause if busy() else None):
            changed.clear()
            pause = SOON_S
        with suppress(NoAnswer):
            record.look()
        if not (longest := looked()):
            return
        pause = min(pause * 1.2, longest)
