"""Sleep, clock jumps and lost internet on the owner's own computer: live workers stay, and no try is used up.

Two fake clocks: the wall clock, which goes on in sleep and can jump, and the awake clock, which stops in sleep.
The workers are made-up numbers, and every signal goes to a list."""

import asyncio
from datetime import UTC, datetime
import json
import os
from pathlib import Path
import signal
import threading
import time
from types import SimpleNamespace

import pytest

from agent import sleep_clock
from cron.scheduler_provider import InProcessCronScheduler
from gateway import run_bootstrap
from hermes_cli import desktop_power, kanban_db as kb, kanban_db_dispatch as kbd
from hermes_cli.kanban_db_connect import connect_closing

HOUR = 3600
PID = 4_100_000  # no Mac or Linux gives out this number


class Computer:
    """The owner's computer: its clocks, its workers, and the state that the desktop app writes."""

    def __init__(self, state: Path):
        self.wall, self.awake, self.state = 1_800_000_000.0, 5_000.0, state
        self.workers: dict[int, str] = {}
        self.signals: list[tuple[int, int]] = []
        self.started = 0
        self.stubborn = False

    def works(self, seconds):
        self.wall += seconds
        self.awake += seconds

    def sleeps(self, seconds):
        self.wall += seconds

    def power(self, **state):
        self.state.mkdir(exist_ok=True)
        (self.state / "power.json").write_text(json.dumps(
            {"onBattery": False, "asleep": False, "resumedAt": None, "online": True} | state), encoding="utf-8")

    def now(self):
        return datetime.fromtimestamp(self.wall, UTC).isoformat().replace("+00:00", "Z")

    def spawn(self, *_args, **_kwargs):
        self.started += 1
        self.workers[PID + self.started] = f"boot|{self.started}"
        return PID + self.started

    def kill(self, pid, sig):
        self.signals.append((pid, sig))
        if not self.stubborn:
            self.workers.pop(pid, None)

    def tick(self, **options):
        with connect_closing() as conn:
            return kbd.dispatch_once(conn, spawn_fn=self.spawn, stale_timeout_seconds=4 * HOUR, **options)

    def runs(self, minutes, *, beat=None):
        """The dispatcher ticks once a minute; ``beat`` is the card whose worker sends heartbeats."""
        for _ in range(minutes):
            self.works(60)
            if beat:
                with connect_closing() as conn:
                    assert kbd.heartbeat_worker(conn, beat)
            self.tick()


def card(task_id):
    with connect_closing() as conn:
        return kb.get_task(conn, task_id)


def outcomes(task_id):
    with connect_closing() as conn:
        return [row[0] for row in conn.execute("SELECT outcome FROM task_runs WHERE task_id = ? ORDER BY id", (task_id,))]


@pytest.fixture
def computer(tmp_path, monkeypatch, all_assignees_spawnable):
    home = tmp_path / ".hermes"
    home.mkdir()
    computer = Computer(tmp_path / "desktop")
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("OMA_DESKTOP", "1")
    monkeypatch.setenv("OMA_DESKTOP_STATE_DIR", str(computer.state))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(time, "time", lambda: computer.wall)
    monkeypatch.setattr(sleep_clock, "awake_seconds", lambda: computer.awake)
    monkeypatch.setattr(desktop_power, "_seen", {})
    monkeypatch.setattr(desktop_power, "_last_break", None)
    monkeypatch.setattr(kb, "_pid_alive", lambda pid: pid in computer.workers)
    monkeypatch.setattr(kbd, "_process_fingerprint", lambda pid: computer.workers.get(pid))
    monkeypatch.setattr(kbd, "_kill_fn", lambda _signal_fn: computer.kill)
    monkeypatch.setattr(kbd, "_poll_worker_exit", lambda pid, started_at=None: not kbd._worker_alive(pid, started_at))
    monkeypatch.setattr(kbd, "reap_worker_zombies", list)
    monkeypatch.setattr(kbd, "_memory_pressure_level", lambda *_: "normal")
    kb.init_db()
    return computer


@pytest.fixture
def server(computer, monkeypatch):
    """The same machine as a server. Ask for it before ``task``, so the card is claimed there too."""
    monkeypatch.setenv("OMA_DESKTOP", "0")


@pytest.fixture
def task(computer):
    """A card whose worker runs since two minutes and sent a heartbeat."""
    with connect_closing() as conn:
        task_id = kb.create_task(conn, title="Write the post", assignee="writer")
    assert computer.tick().spawned
    computer.runs(2, beat=task_id)
    return task_id


def test_a_running_worker_lives_through_eight_hours_of_sleep(computer, task):
    computer.sleeps(8 * HOUR)
    computer.power(resumedAt=computer.now())
    computer.runs(30)  # its request goes on, and the first heartbeat comes late
    computer.runs(5, beat=task)

    assert card(task).status == "running" and computer.signals == [] and computer.started == 1
    with connect_closing() as conn:
        assert kb.complete_task(conn, task, summary="Written.", expected_run_id=card(task).current_run_id)
    assert outcomes(task) == ["completed"]


def test_short_wakes_in_the_night_add_up_to_nothing(computer, task):
    for _ in range(16):  # the lid stays closed, and the Mac wakes for a minute every half an hour
        computer.power(asleep=True)
        computer.sleeps(HOUR / 2)
        computer.runs(1)
    assert card(task).status == "running" and computer.signals == []


@pytest.mark.parametrize("hours", (30, -30))
def test_a_clock_that_jumps_ends_no_worker(computer, task, hours):
    computer.wall += hours * HOUR
    computer.runs(5)
    computer.wall -= hours * HOUR  # and later the right time comes back
    computer.runs(5)
    assert card(task).status == "running" and computer.signals == [] and computer.started == 1


def test_a_worker_that_dies_after_the_clock_was_set_back_is_replaced(computer, task):
    computer.wall -= 30 * HOUR
    computer.workers.clear()
    computer.runs(2)
    assert computer.started == 2 and outcomes(task) == ["crashed", None]


@pytest.mark.parametrize("limit", (None, 2 * HOUR))
def test_time_limits_count_awake_time_only(computer, limit):
    with connect_closing() as conn:
        task_id = kb.create_task(conn, title="Long work", assignee="writer", max_runtime_seconds=limit)
    computer.tick()
    computer.runs(5, beat=task_id)
    computer.sleeps(8 * HOUR)
    computer.runs(50, beat=task_id)
    assert card(task_id).status == "running" and computer.signals == []
    computer.runs(80, beat=task_id)
    assert (computer.signals != []) == (limit is not None)


def test_a_stuck_worker_still_ends_after_an_hour_awake(computer, task):
    computer.sleeps(8 * HOUR)
    computer.runs(55)
    assert computer.signals == []
    computer.runs(10)
    assert computer.signals == [(PID + 1, signal.SIGTERM)]
    assert outcomes(task)[0] == "reclaimed" and computer.started == 2


@pytest.mark.parametrize("identity", ("another program", None))
def test_a_number_that_belongs_to_another_program_gets_no_signal(computer, task, identity):
    """The worker is gone and its number is taken, or can't be read: whatever its age, nobody is signalled."""
    computer.workers[PID + 1] = identity
    computer.sleeps(8 * HOUR)
    computer.runs(5 * 60)
    computer.wall += 30 * HOUR
    computer.runs(5)
    assert PID + 1 in computer.workers and PID + 1 not in [pid for pid, _signal in computer.signals]


def test_a_worker_without_a_proven_start_time_gets_no_signal(computer, monkeypatch):
    monkeypatch.setattr(kbd, "_process_fingerprint", lambda _pid: None)
    with connect_closing() as conn:
        kb.create_task(conn, title="Work", assignee="writer", max_runtime_seconds=HOUR)
    computer.tick()
    with connect_closing() as conn:
        assert conn.execute("SELECT worker_started_at FROM tasks").fetchone()[0] == kbd.UNVERIFIED_WORKER_FINGERPRINT
    computer.runs(6 * 60)
    assert computer.signals == [] and computer.started == 1


@pytest.mark.parametrize("state", ({"online": False}, {"asleep": True}))
def test_no_worker_starts_until_the_internet_is_back(computer, state):
    with connect_closing() as conn:
        task_id = kb.create_task(conn, title="Write the post", assignee="writer")
    computer.power(**state)
    computer.runs(3 * 60)
    assert computer.started == 0 and card(task_id).status == "ready"
    computer.power()
    computer.runs(1)
    assert computer.started == 1 and card(task_id).consecutive_failures == 0


def test_lost_internet_uses_up_no_try(computer, task):
    for _ in range(6):  # more often than any limit
        computer.power(online=False)
        computer.workers.clear()  # its request failed
        computer.runs(20)
        assert card(task).status == "ready"
        computer.power()
        computer.runs(1)
        assert card(task).status == "running"
    assert card(task).consecutive_failures == 0 and computer.started == 7
    assert outcomes(task) == ["rate_limited"] * 6 + [None]
    assert card(task).last_failure_error == kb.RATE_LIMITED_REQUEUE_ERROR


def test_closing_oma_uses_up_no_try(computer, task, monkeypatch):
    for start in range(4):  # the computer was switched off, or OMA was closed, in the middle of the work
        computer.workers.clear()
        computer.wall += start * HOUR
        computer.awake = 1.0  # a new boot
        monkeypatch.setattr(desktop_power, "_seen", {})
        monkeypatch.setattr(kb, "_claimer_id", lambda start=start: f"this-computer:{700 + start}")
        computer.runs(10)
        assert card(task).status == "running" and card(task).consecutive_failures == 0
    assert computer.started == 5
    computer.workers.clear()  # and this one stopped by itself
    computer.runs(1)
    assert card(task).consecutive_failures == 1


def test_another_network_and_its_host_name_change_nothing(computer, task, monkeypatch):
    monkeypatch.setattr("socket.gethostname", lambda: "another-name.example")
    computer.sleeps(8 * HOUR)
    computer.runs(30)
    assert card(task).status == "running" and computer.started == 1


@pytest.mark.parametrize("after,counts", ((1, 0), (4, 0), (20, 1)))
def test_a_worker_that_fails_soon_after_the_sleep_uses_up_no_try(computer, task, after, counts):
    computer.sleeps(8 * HOUR)
    computer.power(resumedAt=computer.now())
    computer.runs(after - 1, beat=task)
    computer.workers.clear()
    computer.runs(1)
    assert card(task).consecutive_failures == counts


@pytest.mark.parametrize("content", (None, "", "[]", "{", '{"online": null, "asleep": "no", "resumedAt": 7}',
                                     '{"resumedAt": "yesterday"}'))
def test_a_missing_or_broken_power_file_stops_nothing(computer, content):
    if content is not None:
        computer.state.mkdir()
        (computer.state / "power.json").write_text(content, encoding="utf-8")
    assert not desktop_power.on_break() and not desktop_power.stopped_by_break(None)
    with connect_closing() as conn:
        kb.create_task(conn, title="Write the post", assignee="writer")
    assert computer.tick().spawned


def test_no_state_folder_stops_nothing(computer, monkeypatch):
    monkeypatch.delenv("OMA_DESKTOP_STATE_DIR")
    assert not desktop_power.on_break() and not desktop_power.stopped_by_break(None)


def test_the_cron_ticker_waits_on_a_break(computer, monkeypatch):
    """Its own hold keeps a due job for later, so a job isn't used up on a computer without internet."""
    started = {}

    class Ticker(InProcessCronScheduler):
        def start(self, *_args, can_dispatch=None, **_kwargs):
            started["can_dispatch"] = can_dispatch

    async def boot():
        runner = SimpleNamespace(_draining=False, _external_drain_active=False, adapters={}, config=None)
        run_bootstrap._start_cron_ticker(runner, Ticker(), threading.Event(), []).join(10)

    asyncio.run(boot())
    may_run = started["can_dispatch"]
    assert may_run()
    computer.power(online=False)
    assert not may_run()
    monkeypatch.delenv("OMA_DESKTOP")
    assert may_run()


# --- The server stays as it was ---

def test_a_server_still_counts_by_the_wall_clock(computer, server, task):
    computer.power(online=False, asleep=True)
    computer.sleeps(8 * HOUR)
    result = computer.tick()
    assert computer.signals == [(PID + 1, signal.SIGTERM)] and result.reclaimed == 1
    assert computer.started == 2 and result.spawned  # power.json says nothing to a server


def test_a_server_never_reads_the_power_file(computer, server, task, monkeypatch):
    monkeypatch.setattr(desktop_power, "_power", lambda: pytest.fail("read"))
    monkeypatch.setattr(desktop_power, "watch_workers", lambda _conn: pytest.fail("watched"))
    monkeypatch.setattr(desktop_power, "_awake_since_seen", lambda *_: pytest.fail("counted"))
    computer.workers.clear()
    computer.runs(2)
    assert card(task).consecutive_failures == 1 and outcomes(task)[0] == "crashed"


def test_a_server_claims_with_its_own_host_name(computer, server, task, monkeypatch):
    monkeypatch.setattr("socket.gethostname", lambda: "server-1")
    assert kb._claimer_id() == f"server-1:{os.getpid()}"
    monkeypatch.delenv("OMA_DESKTOP")
    assert kb._claimer_id() == f"server-1:{os.getpid()}"


def test_the_fake_signals_are_the_only_ones(computer, task, monkeypatch):
    monkeypatch.setattr(os, "kill", lambda *_: pytest.fail("a real signal"))
    computer.runs(70)
    assert computer.signals == [(PID + 1, signal.SIGTERM)]
