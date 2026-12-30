"""Sleep and lost internet on the owner's own computer (``OMA_DESKTOP=1``).

A Mac sleeps for hours in the middle of a worker's request. The wall clock goes on, so after it every heartbeat and
every run looks old, and the dispatcher would end workers that were about to continue. Here their ages count only the
time the computer was awake, from the moment this process first saw the value. No wall time is compared, so a clock
that jumps changes nothing either. After a restart the count starts again: a stuck worker then lives a little longer,
and a live one is never ended for it.

The desktop app writes ``power.json`` in ``OMA_DESKTOP_STATE_DIR``. While it says that the computer sleeps or has no
internet, no new work starts. A worker that stops because of that, or because OMA was closed, costs its card no try."""

from __future__ import annotations

from datetime import UTC, datetime
import json
import os
from pathlib import Path
import sqlite3
import time

from agent import sleep_clock

# A request that broke while the computer slept or had no internet ends its worker a little after that.
_AFTER_BREAK_SECONDS = 300

# What this process saw, and on which awake second it saw it first: a worker's run, and its last heartbeat.
_seen: dict[tuple[str, str], tuple[object, float]] = {}
_last_break: float | None = None


def desktop() -> bool:
    return os.environ.get("OMA_DESKTOP") == "1"


def _power() -> dict:
    """``power.json``; a missing or broken file says nothing, so work goes on."""
    try:
        state = json.loads((Path(os.environ["OMA_DESKTOP_STATE_DIR"]) / "power.json").read_text(encoding="utf-8-sig"))
    except (KeyError, OSError, ValueError):
        return {}
    return state if isinstance(state, dict) else {}


def on_break() -> bool:
    """Whether new work waits now, because the computer sleeps or has no internet. Always False on a server."""
    global _last_break
    if not desktop():
        return False
    state = _power()
    if state.get("asleep") is not True and state.get("online") is not False:
        return False
    _last_break = sleep_clock.awake_seconds()
    return True


def stopped_by_break(claim_lock: str | None) -> bool:
    """Whether a worker that ended without a result was probably stopped by the sleep, by the lost internet, or because
    OMA itself was closed: then another process than this one claimed its card."""
    if not desktop():
        return False
    from hermes_cli.kanban_db import _claimer_id
    if claim_lock and claim_lock != _claimer_id():
        return True
    if on_break() or (_last_break is not None and sleep_clock.awake_seconds() - _last_break < _AFTER_BREAK_SECONDS):
        return True
    try:
        resumed = datetime.fromisoformat(_power().get("resumedAt") or "")
    except (TypeError, ValueError):
        return False
    if resumed.tzinfo is None:
        resumed = resumed.replace(tzinfo=UTC)
    return 0 <= time.time() - resumed.timestamp() < _AFTER_BREAK_SECONDS


def _awake_since_seen(what: str, task_id: str, value: object) -> float:
    now = sleep_clock.awake_seconds()
    seen = _seen.get((what, task_id))
    if seen is None or seen[0] != value:
        seen = _seen[what, task_id] = (value, now)
    return now - seen[1]


def run_seconds(row: sqlite3.Row) -> float:
    """How long the worker of this ``tasks`` row has run, in awake seconds."""
    return _awake_since_seen("run", row["id"], (row["worker_pid"], row["worker_started_at"]))


def quiet_seconds(row: sqlite3.Row) -> float:
    """How long this ``tasks`` row has had the same last heartbeat, in awake seconds."""
    return _awake_since_seen("heartbeat", row["id"],
                             (row["worker_pid"], row["worker_started_at"], row["last_heartbeat_at"]))


def watch_workers(conn: sqlite3.Connection) -> None:
    """Look at every running worker once in each dispatcher tick, so that the ages above are right to a tick."""
    for row in conn.execute("SELECT id, worker_pid, worker_started_at, last_heartbeat_at FROM tasks "
                            "WHERE status = 'running'").fetchall():
        run_seconds(row)
        quiet_seconds(row)
