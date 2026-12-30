"""Sleep and lost internet on the owner's own computer (``OMA_DESKTOP=1``).

A Mac sleeps for hours in the middle of a worker's request. The wall clock goes on, so after it every heartbeat and
every run looks old, and the dispatcher would end workers that were about to continue. Here their ages count only the
time the computer was awake, from the moment OMA first saw the value. A clock that jumps changes nothing either. The ages
are kept in ``workers.json``, so a stuck worker also ends when OMA itself starts again often.

The desktop app writes ``power.json`` in ``OMA_DESKTOP_STATE_DIR``. While it says that the computer sleeps or has no
internet, no new work starts. A worker that stops because of that, or because OMA was closed, was stopped from outside:
its card goes on and counts no failure, up to ``kanban_db_dispatch._BREAK_LIMIT`` times in a row."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
import json
import logging
import math
import os
from pathlib import Path
import sqlite3
import time

from agent import sleep_clock
from utils.files import atomic_json_write

_LOG = logging.getLogger(__name__)

# A request that broke while the computer slept or had no internet ends its worker a little after that.
_AFTER_BREAK_SECONDS = 300


@dataclass
class _Memory:
    """What this process saw. Every time is an awake second, a clock that all processes share until the next boot."""

    # A worker's run or its last heartbeat, by board, card and which of the two: the value, and when OMA first saw it.
    seen: dict[tuple[str, str, str], tuple[object, float]] = field(default_factory=dict)
    looked: set[str] = field(default_factory=set)
    """The boards this process dispatched once."""
    last_break: float = -math.inf
    woke: tuple[str | None, float] | None = None
    """The last ``resumedAt``, and when it was new; None before the first look at ``power.json``."""


_memory = _Memory()


def desktop() -> bool:
    return os.environ.get("OMA_DESKTOP") == "1"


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
    try:
        resumed = datetime.fromisoformat(resumed_at)  # type: ignore[arg-type]
    except (TypeError, ValueError):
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
    """Whether new work waits now, because the computer sleeps or has no internet. Always False on a server."""
    if not desktop():
        return False
    state = _power()
    if state.get("asleep") is not True and state.get("online") is not False:
        return False
    _memory.last_break = sleep_clock.awake_seconds()
    return True


def stopped_by_break(claim_lock: str | None, alive: Callable[[int, str], bool]) -> bool:
    """Whether a worker that ended without a result was probably stopped by the sleep, by the lost internet, or because
    OMA itself was closed. ``alive`` tells whether a process number is still the process with that start time."""
    if not desktop():
        return False
    if on_break() or _oma_was_closed(claim_lock, alive):
        return True
    woke = _memory.woke[1] if _memory.woke else -math.inf
    return sleep_clock.awake_seconds() - max(woke, _memory.last_break) < _AFTER_BREAK_SECONDS


def _oma_was_closed(claim_lock: str | None, alive: Callable[[int, str], bool]) -> bool:
    """Whether the OMA that claimed this card is gone. Only one that stayed is in the list: a single command such as
    ``hermes kanban dispatch`` is always gone by now, and its workers' crashes are real ones."""
    pid = (claim_lock or "").rpartition(":")[2]
    born = _part(_read("workers.json"), "dispatchers").get(claim_lock)
    return pid.isdigit() and isinstance(born, str) and not alive(int(pid), born)


# --- Ages of the workers ---

def _board(conn: sqlite3.Connection) -> str:
    return str(conn.execute("PRAGMA database_list").fetchone()[2])


def _awake_since_seen(conn: sqlite3.Connection, task_id: str, what: str, value: list) -> float:
    key, now = (_board(conn), task_id, what), sleep_clock.awake_seconds()
    seen = _memory.seen.get(key)
    if seen is None:  # an earlier process may know it
        saved = _part(_part(_part(_read("workers.json"), "boards"), key[0]), task_id).get(what)
        if isinstance(saved, list) and len(saved) == 2 and isinstance(saved[1], (int, float)) and saved[1] <= now:
            seen = (saved[0], saved[1])
    if seen is None or seen[0] != value:
        seen = (value, now)
    _memory.seen[key] = seen
    return now - seen[1]


def _run(row: sqlite3.Row) -> list:
    """What one try of a card is known by: a new try starts at zero, also one that has no worker yet."""
    return [row["current_run_id"], row["worker_pid"], row["worker_started_at"]]


def run_seconds(conn: sqlite3.Connection, row: sqlite3.Row) -> float:
    """How long the worker of this ``tasks`` row has run, in awake seconds."""
    return _awake_since_seen(conn, row["id"], "run", _run(row))


def quiet_seconds(conn: sqlite3.Connection, row: sqlite3.Row) -> float:
    """How long this ``tasks`` row has had the same last heartbeat, in awake seconds."""
    return _awake_since_seen(conn, row["id"], "heartbeat", [*_run(row), row["last_heartbeat_at"]])


def watch_workers(conn: sqlite3.Connection, me: str, born: str | None) -> None:
    """Look at every running worker once in each dispatcher tick, so that the ages above are right to a tick, and keep
    them for the next process. ``me`` is what this process writes in its claims, ``born`` its own start time."""
    board = _board(conn)
    rows = conn.execute("SELECT id, worker_pid, worker_started_at, current_run_id, last_heartbeat_at FROM tasks "
                        "WHERE status = 'running'").fetchall()
    for row in rows:
        run_seconds(conn, row)
        quiet_seconds(conn, row)
    running = {row["id"] for row in rows}
    for key in [key for key in _memory.seen if key[0] == board and key[1] not in running]:
        del _memory.seen[key]
    ages: dict[str, dict[str, tuple]] = {}
    for (of, task_id, what), seen in _memory.seen.items():
        if of == board:
            ages.setdefault(task_id, {})[what] = seen
    state = _read("workers.json")
    dispatchers = _part(state, "dispatchers")
    if board in _memory.looked and born:  # its second look here: it stays
        dispatchers = dict([*((lock, at) for lock, at in dispatchers.items() if lock != me), (me, born)][-20:])
    _memory.looked.add(board)
    new = {"dispatchers": dispatchers, "boards": {**_part(state, "boards"), board: ages}}
    try:
        if json.loads(json.dumps(new)) != state:
            atomic_json_write(Path(os.environ["OMA_DESKTOP_STATE_DIR"]) / "workers.json", new)
    except (KeyError, OSError):
        _LOG.debug("The ages of the workers can't be kept; this process still knows them.", exc_info=True)
