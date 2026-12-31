"""Sleep and lost internet on the owner's own computer (``OMA_DESKTOP=1``).

A Mac sleeps for hours in the middle of a worker's request. The wall clock goes on, so after it every heartbeat and
every run looks old, and the dispatcher would end workers that were about to continue. Here their ages count only the
time the computer was awake, from the moment OMA first saw the value. A clock that jumps changes nothing either. The ages
are kept in ``workers.json``, so a stuck worker also ends when OMA itself starts again often.

The desktop app writes ``power.json`` in ``OMA_DESKTOP_STATE_DIR``. While it says that the computer sleeps or has no
internet, no new work starts. A worker that stops because of that, or because OMA was closed, was stopped from outside:
its card goes on and counts no failure, up to ``BREAK_LIMIT`` times in a row."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
import json
import logging
import math
import os
from pathlib import Path
import sqlite3
import threading
import time

from agent import sleep_clock
from hermes_platform.host import boot_id
from utils.files import atomic_json_write

_LOG = logging.getLogger(__name__)

# A request that broke while the computer slept or had no internet ends its worker a little after that.
_AFTER_BREAK_SECONDS = 300

# A laptop sleeps, goes offline and is closed more often than a server restarts (``kanban_db_dispatch._INTERRUPT_LIMIT``).
BREAK_LIMIT = 10

# What the card says then, by the same rules as ``kanban_db.USAGE_LIMIT_REQUEUE_ERROR``.
COMPUTER_BREAK_REQUEUE_ERROR = (
    "Waiting: the computer slept, lost the internet, or OMA was closed in the middle of this. OMA goes on "
    "with it by itself; this does not count as a failure."
)


@dataclass
class _Memory:
    """What this process saw. Every time is an awake second, a clock that all processes share until the next boot."""

    # A worker's run or its last heartbeat, by board, card and which of the two: the value, and when OMA first saw it.
    seen: dict[tuple[str, str, str], tuple[object, float]] = field(default_factory=dict)
    looked: set[str] = field(default_factory=set)
    """The boards this process dispatched once."""
    stays: bool = False
    """Whether this process dispatches for as long as OMA runs."""
    last_break: float = -math.inf
    woke: tuple[str | None, float] | None = None
    """The last ``resumedAt``, the moment a break ended because the computer woke or the internet came back, and when it
    was new; None before the first look at ``power.json``. So a break between two ticks counts too."""


_memory = _Memory()
# The dispatchers of two boards may tick at the same time.
_ages = threading.RLock()


def desktop() -> bool:
    return os.environ.get("OMA_DESKTOP") == "1"


# The number of each kanban home's folder on its disk, once this process knows it.
_numbers: dict[Path, int] = {}


def computer_name(kanban_home: Callable[[], Path]) -> str:
    """What stands for this computer in a claim, empty on a server: there it is the host name. A Mac takes another host name
    in another network, and OMA would no longer know its own workers. The number of OMA's folder on this disk stays the same,
    and a copy of the folder on another computer has another one. Nobody replaces the folder while OMA runs, and no worker
    outlives OMA, so a new number after that loses nothing. It is read only once: a disk that fails for a moment must not
    make OMA's own claims look like those of another computer."""
    if not desktop():
        return ""
    if (home := kanban_home()) not in _numbers:
        try:
            _numbers[home] = home.stat().st_ino
        except OSError:
            return "this-computer"
    return f"this-computer-{_numbers[home]:x}"


def _read(name: str) -> dict:
    """A file of the state folder; a missing or broken one says nothing, so work goes on."""
    try:
        state = json.loads((Path(os.environ["OMA_DESKTOP_STATE_DIR"]) / name).read_text(encoding="utf-8-sig"))
    except (KeyError, OSError, ValueError):
        return {}
    return state if isinstance(state, dict) else {}


def _part(state: dict, name: str) -> dict:
    value = state.get(name)
    return value if isinstance(value, dict) else {}


# --- Breaks ---

def _wall_age(resumed_at: object) -> float | None:
    if not isinstance(resumed_at, str):
        return None
    try:
        resumed = datetime.fromisoformat(resumed_at)
    except ValueError:
        return None
    return time.time() - (resumed if resumed.tzinfo else resumed.replace(tzinfo=UTC)).timestamp()


def _power() -> dict:
    state, now = _read("power.json"), sleep_clock.awake_seconds()
    value = state.get("resumedAt")
    age = _wall_age(value)
    if age is None:
        value = None
    if _memory.woke is None:
        # Only here does the wall clock count: nobody saw when this value was new.
        _memory.woke = (value, now if age is not None and age < _AFTER_BREAK_SECONDS else -math.inf)
    elif value is not None and value != _memory.woke[0]:
        _memory.woke = (value, now)
    return state


def on_break() -> bool:
    """Whether new work waits now, because the computer sleeps or has no internet. Always False on a server. All of it waits:
    OMA Desktop reaches every model over the internet and has no local ones, so offline a card or a job could only fail.
    ``power.json`` can't stay old: the app writes it at each start and at each change, and OMA ends with the app, also
    after a crash."""
    if not desktop():
        return False
    state = _power()
    if state.get("asleep") is not True and state.get("online") is not False:
        return False
    _memory.last_break = sleep_clock.awake_seconds()
    return True


def stopped_by_break(crash: dict, alive: Callable[[int, str], bool]) -> bool:
    """Whether a worker that ended without a result was probably stopped by the sleep, by the lost internet, or because
    OMA itself was closed. Then the crash, its event payload, says so too. ``alive`` tells whether a process number is
    still the process with that start time."""
    if not desktop():
        return False
    if not on_break() and not _oma_was_closed(crash.get("claimer"), alive):
        woke = _memory.woke[1] if _memory.woke else -math.inf
        if sleep_clock.awake_seconds() - max(woke, _memory.last_break) >= _AFTER_BREAK_SECONDS:
            return False
    crash["computer_break"] = True
    return True


def wait_text(crash: dict) -> str:
    """What the card says about a crash (its event payload) that a break caused; empty for any other crash. The note is what
    the process that ran the worker wrote about its end, for whoever looks for a fault: the Workspace sends only the plain
    words before it, as for ``kanban_db.USAGE_LIMIT_REQUEUE_ERROR``."""
    note = crash.get("attempt_note")
    return (COMPUTER_BREAK_REQUEUE_ERROR + (f" [{note}]" if note else ""))[:500] if crash.get("computer_break") else ""


def why_stopped(stop: Mapping[str, object]) -> str:
    """What stopped a card so often that OMA paused it, for the sentence on the board (``_stopped_summary``)."""
    return ("because the computer slept, lost the internet, or OMA was closed" if stop.get("computer_break")
            else "for example by a restart")


def _oma_was_closed(claim_lock: str | None, alive: Callable[[int, str], bool]) -> bool:
    """Whether the OMA that claimed this card is gone. Only one that stays is in the list: a single command such as
    ``hermes kanban dispatch`` is always gone by now, and its workers' crashes are real ones."""
    pid = (claim_lock or "").rpartition(":")[2]
    born = _part(_read("workers.json"), "dispatchers").get(claim_lock)
    return pid.isdigit() and isinstance(born, str) and not alive(int(pid), born)


# --- Ages of the workers ---

def is_gone(row: sqlite3.Row, host_prefix: str, alive: Callable[[int, str], bool]) -> bool:
    """Whether the worker of this ``tasks`` row ran on this computer and is gone. Then its age says nothing: the crash
    sweep of the same tick reads why it ended. Always False on a server."""
    return (desktop() and bool(row["worker_pid"]) and (row["claim_lock"] or "").startswith(host_prefix)
            and not alive(row["worker_pid"], row["worker_started_at"]))


def _board(conn: sqlite3.Connection) -> str:
    return str(conn.execute("PRAGMA database_list").fetchone()[2])


def _boards(state: dict) -> dict:
    """The saved ages. The awake clock starts again with the computer, so those of an earlier start, or of nobody knows
    which, say nothing."""
    return _part(state, "boards") if boot_id() and state.get("boot") == boot_id() else {}


def _awake_since_seen(conn: sqlite3.Connection, task_id: str, what: str, value: list) -> float:
    key, now = (_board(conn), task_id, what), sleep_clock.awake_seconds()
    with _ages:
        seen = _memory.seen.get(key)
        if seen is None:  # an earlier process may know it
            saved = _part(_part(_boards(_read("workers.json")), key[0]), task_id).get(what)
            if isinstance(saved, list) and len(saved) == 2 and isinstance(saved[1], (int, float)) and saved[1] <= now:
                seen = (saved[0], saved[1])
        if seen is None or seen[0] != value:
            seen = (value, now)
        _memory.seen[key] = seen
    return now - seen[1]


def _run(row: sqlite3.Row) -> list:
    """What one try of a card is known by: a new try starts at zero, also one that has no worker yet."""
    return [row["current_run_id"], row["worker_pid"], row["worker_started_at"]]


def run_seconds(conn: sqlite3.Connection, row: sqlite3.Row, wall: float | None = 0) -> float:
    """How long the worker of this ``tasks`` row has run, in awake seconds. On a server the ``wall`` seconds. None there
    means that nobody can read when it started: then it is 0 everywhere, so no worker ends because of its age."""
    if wall is None:
        return 0
    return _awake_since_seen(conn, row["id"], "run", _run(row)) if desktop() else wall


def quiet_seconds(conn: sqlite3.Connection, row: sqlite3.Row, wall: float = 0) -> float:
    """How long this ``tasks`` row has had the same last heartbeat, in awake seconds. On a server the ``wall`` seconds."""
    return _awake_since_seen(conn, row["id"], "heartbeat", [*_run(row), row["last_heartbeat_at"]]) if desktop() else wall


def start_seconds(conn: sqlite3.Connection, row: sqlite3.Row, started_at: int) -> float:
    """How long ago this ``tasks`` row started, by the wall clock, unless that was set back on the owner's computer."""
    wall = time.time() - started_at
    return run_seconds(conn, row, wall) if wall < 0 else wall


def stays() -> None:
    """The gateway's own dispatcher says this: it runs as long as OMA does, so its first workers count as OMA's too. Any
    other dispatcher is known to stay only at its second look at a board."""
    _memory.stays = True


def watch_workers(conn: sqlite3.Connection, claimer: Callable[[], str], start_of: Callable[[int], str | None]) -> None:
    """Look at every running worker once in each dispatcher tick, so that the ages above are right to a tick, and keep
    them for the next process. ``claimer`` gives what this process writes in its claims, ``start_of`` the start time of a
    process. Does nothing on a server."""
    if not desktop():
        return
    board = _board(conn)
    rows = conn.execute("SELECT id, worker_pid, worker_started_at, current_run_id, last_heartbeat_at FROM tasks "
                        "WHERE status = 'running'").fetchall()
    for row in rows:
        run_seconds(conn, row)
        quiet_seconds(conn, row)
    with _ages:
        _keep(board, {row["id"] for row in rows}, claimer(), start_of(os.getpid()))


def _keep(board: str, running: set[str], me: str, born: str | None) -> None:
    for key in [key for key in _memory.seen if key[0] == board and key[1] not in running]:
        del _memory.seen[key]
    ages: dict[str, dict[str, tuple]] = {}
    for (of, task_id, what), seen in _memory.seen.items():
        if of == board:
            ages.setdefault(task_id, {})[what] = seen
    state = _read("workers.json")
    dispatchers = _part(state, "dispatchers")
    if (_memory.stays or board in _memory.looked) and born:
        dispatchers = dict([*((lock, at) for lock, at in dispatchers.items() if lock != me), (me, born)][-20:])
    _memory.looked.add(board)
    new = {"boot": boot_id(), "dispatchers": dispatchers, "boards": {**_boards(state), board: ages}}
    try:
        if json.loads(json.dumps(new)) != state:
            atomic_json_write(Path(os.environ["OMA_DESKTOP_STATE_DIR"]) / "workers.json", new)
    except (KeyError, OSError):
        _LOG.debug("The ages of the workers can't be kept; this process still knows them.", exc_info=True)
