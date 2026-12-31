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
from cron import dispatch_hold, jobs, scheduler
from cron.scheduler_provider import InProcessCronScheduler
from gateway import kanban_watchers_dispatcher, run_bootstrap
from hermes_cli import desktop_power, kanban_db as kb, kanban_db_dispatch as kbd, kanban_owner_recovery
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_workspace.kanban_projection import progress_task
from plugins.kanban.dashboard.plugin_api import _compact_task_detail

HOUR = 3600
REAL_CLAIMER = kb._claimer_id
PID = 4_100_000  # no Mac or Linux gives out this number


class Computer:
    """The owner's computer: its clocks, its workers, and the state that the desktop app writes."""

    def __init__(self, state: Path):
        self.wall, self.awake, self.state = 1_800_000_000.0, 5_000.0, state
        self.workers: dict[int, str] = {}
        self.dispatcher = 700  # the process number of the OMA that runs now
        self.others: dict[int, str] = {700: "boot|oma"}  # what else runs here
        self.signals: list[tuple[int, int]] = []
        self.started = 0
        self.stubborn = False
        self.boot = "boot 1"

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

    def program(self, pid):
        return self.workers.get(pid) or self.others.get(self.dispatcher if pid == os.getpid() else pid)

    def restarts_oma(self, monkeypatch, *, once=False):
        """Another process dispatches from now on, and it remembers nothing. ``once``: the old one still runs."""
        if not once:
            self.others.pop(self.dispatcher)
        self.dispatcher += 1
        self.others[self.dispatcher] = f"boot|oma{self.dispatcher}"
        monkeypatch.setattr(desktop_power, "_memory", desktop_power._Memory())

    def restarts(self, monkeypatch, *, up):
        """The whole computer restarts, and OMA opens again when it is ``up`` for so many seconds."""
        self.workers.clear()
        self.boot, self.awake = f"{self.boot}+", up
        self.wall += 12 * HOUR
        self.restarts_oma(monkeypatch)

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
    monkeypatch.setattr(desktop_power, "_memory", desktop_power._Memory())
    monkeypatch.setattr(desktop_power, "boot_id", lambda: computer.boot)
    monkeypatch.setattr(kb, "_claimer_id", lambda: f"this-computer:{computer.dispatcher}")
    monkeypatch.setattr(kb, "_pid_alive", lambda pid: pid in computer.workers or pid in computer.others)
    monkeypatch.setattr(kbd, "_process_fingerprint", computer.program)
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


def test_a_dry_run_offline_still_says_what_would_start(computer):
    with connect_closing() as conn:
        task_id = kb.create_task(conn, title="Write the post", assignee="writer")
    computer.power(online=False)
    assert [row[0] for row in computer.tick(dry_run=True).spawned] == [task_id]
    assert computer.tick().spawned == [] and computer.started == 0


def test_a_short_loss_of_the_internet_between_two_looks_uses_up_no_try(computer, task):
    """OMA never sees `online: false`. The app writes `resumedAt` too when the internet is back."""
    computer.power()
    computer.runs(1)
    computer.works(60)
    computer.power(resumedAt=computer.now())
    computer.workers.clear()
    computer.tick()
    assert outcomes(task) == ["crashed", None] and card(task).consecutive_failures == 0


def test_a_start_that_nobody_can_read_never_ends_a_worker(computer, task):
    """Here as on a server: with a time that can't be read, nobody knows how long the worker ran."""
    with connect_closing() as conn, kb.write_txn(conn):
        conn.execute("UPDATE tasks SET started_at = 'not-a-timestamp', max_runtime_seconds = 60, last_heartbeat_at = NULL")
        conn.execute("UPDATE task_runs SET started_at = 'not-a-timestamp'")
    computer.runs(5 * 60)
    assert card(task).status == "running" and computer.signals == [] and computer.started == 1


def test_a_break_is_noticed_also_when_there_is_no_room_for_a_worker(computer, task):
    computer.power(online=False)
    for _ in range(3):
        computer.works(60)
        computer.tick(max_in_progress=1)
    computer.power()
    computer.works(60)
    computer.workers.clear()  # its request broke in the break
    computer.tick(max_in_progress=1)
    assert outcomes(task)[0] == "crashed" and card(task).consecutive_failures == 0


def test_lost_internet_uses_up_no_try(computer, task):
    for _ in range(6):  # more often than a card may fail
        computer.power(online=False)
        computer.workers.clear()  # its request failed
        computer.runs(20)
        assert card(task).status == "ready"
        row = progress_task({"id": task, "status": "ready", "last_failure_error": card(task).last_failure_error})
        assert row["waiting"] and row["failure"] == desktop_power.COMPUTER_BREAK_REQUEUE_ERROR
        computer.power()
        computer.runs(1)
        assert card(task).status == "running"
    assert card(task).consecutive_failures == 0 and computer.started == 7


@pytest.mark.parametrize("note", ("managed worker lost: managed_worker_failed", "owner admission settled failed"))
def test_the_agents_own_note_on_a_try_stays_on_the_card_and_the_person_reads_plain_words(computer, task, monkeypatch, note):
    """"Owner" in it is the process that ran the worker, not the person, so the note is for whoever looks for a fault."""
    monkeypatch.setattr(kanban_owner_recovery, "owner_attempt_note", lambda *_: note)
    computer.power(online=False)
    computer.workers.clear()
    computer.works(60)
    computer.tick()
    failure = card(task).last_failure_error
    assert failure == f"{desktop_power.COMPUTER_BREAK_REQUEUE_ERROR} [{note}]"
    sent = progress_task({"id": task, "last_failure_error": failure})
    assert sent["waiting"] and sent["failure"] == desktop_power.COMPUTER_BREAK_REQUEUE_ERROR


def test_a_card_that_never_gets_through_ends_and_says_why(computer, task, monkeypatch):
    monkeypatch.setattr(kbd, "_worker_final_output", lambda *_args, **_kwargs: "Connection refused by the proxy.")
    computer.power(online=False)
    for _ in range(40):
        computer.workers.clear()
        computer.tick()
        computer.power()
        computer.runs(1)
        computer.power(online=False)
    held = card(task)
    assert held.status == "blocked" and computer.started == desktop_power.BREAK_LIMIT
    assert "Connection refused by the proxy." in held.last_failure_error
    with connect_closing() as conn:
        assert _compact_task_detail(conn, held)["stop_summary"] == (
            "The run was stopped before it finished 10 times in a row, because the computer slept, lost the internet, or "
            "OMA was closed, so OMA paused the task.")
    assert not progress_task({"id": task, "status": "blocked", "last_failure_error": held.last_failure_error})["waiting"]


@pytest.mark.parametrize("first, then", (("break", "signal"), ("signal", "break")))
def test_sleeps_and_other_stops_have_their_own_limits(computer, task, monkeypatch, first, then):
    """A card that went through some sleeps isn't given up at its next ordinary stop, and the other way round."""
    monkeypatch.setattr(kbd, "_classify_worker_exit", lambda _pid: ("signaled", int(signal.SIGTERM)))

    def stops(why):
        computer.works(HOUR)  # long after the last break
        computer.tick()
        if why == "break":
            computer.power(resumedAt=computer.now())
        computer.workers.clear()
        computer.runs(1)

    limits = {"break": desktop_power.BREAK_LIMIT, "signal": kbd._INTERRUPT_LIMIT}
    for why in (first, then):
        for _ in range(limits[why] - 1):
            stops(why)
    assert card(task).status == "running"
    stops(then)
    assert card(task).status == "blocked"


@pytest.mark.parametrize("code, outcome, runs", (
    (kb.KANBAN_TERMINAL_PROVIDER_EXIT_CODE, "crashed", 1),  # a revoked key: every new run meets the same wall
    (0, "crashed", 3),  # it ended without a word about its card
))
@pytest.mark.parametrize("asleep_first", (False, True))
def test_an_exit_that_says_why_keeps_its_meaning_in_a_break(computer, task, monkeypatch, code, outcome, runs, asleep_first):
    monkeypatch.setattr(kbd, "_classify_worker_exit", lambda _pid: kbd._exit_code_kind(code))
    if asleep_first:
        computer.sleeps(8 * HOUR)  # its claim ran out as well
    for _ in range(12):
        computer.power(resumedAt=computer.now())
        computer.workers.clear()
        computer.runs(1)
    assert card(task).status == "blocked" and computer.started == runs
    assert outcomes(task) == [outcome] * runs


def test_closing_oma_uses_up_no_try(computer, task, monkeypatch):
    for start in range(4):  # the computer was switched off, or OMA was closed, in the middle of the work
        computer.workers.clear()
        computer.wall += start * HOUR
        computer.awake = 1.0  # a new boot
        computer.restarts_oma(monkeypatch)
        computer.runs(10)
        assert card(task).status == "running" and card(task).consecutive_failures == 0
    assert computer.started == 5
    computer.workers.clear()  # and this one stopped by itself
    computer.runs(1)
    assert card(task).consecutive_failures == 1


@pytest.mark.parametrize("whole_computer", (True, False))
def test_a_long_time_without_oma_makes_no_worker_stale(computer, task, monkeypatch, whole_computer):
    """The awake clock starts again with the computer, and it goes on while only OMA is closed."""
    if whole_computer:
        computer.restarts(monkeypatch, up=5_000 + 5 * HOUR)
    else:
        computer.workers.clear()
        computer.works(5 * HOUR)
        computer.restarts_oma(monkeypatch)
    computer.runs(1)
    assert outcomes(task) == ["crashed", None] and card(task).consecutive_failures == 0
    with connect_closing() as conn:
        [ended] = conn.execute("SELECT metadata FROM task_runs WHERE task_id = ? AND outcome = 'crashed'", (task,)).fetchall()
    assert json.loads(ended[0])["computer_break"] is True


def test_ages_of_another_boot_never_count(computer, monkeypatch):
    """The card had no worker yet when the computer stopped, so only its age could end this try."""
    with connect_closing() as conn:
        task_id = kb.create_task(conn, title="Write the post", assignee="writer")
        assert kb.claim_task(conn, task_id, ttl_seconds=90 * HOUR)
    computer.runs(2)
    computer.restarts(monkeypatch, up=5_000 + 5 * HOUR)
    computer.runs(2)
    assert outcomes(task_id) == [None]
    computer.restarts_oma(monkeypatch)  # in the same boot they do count
    computer.runs(4 * 60)
    assert outcomes(task_id)[0] == "stale"


def test_no_saved_age_counts_when_the_boot_has_no_name(computer, monkeypatch):
    """The system may not say which boot this is. Then nobody knows whether an age is from this one."""
    computer.boot = ""
    row = {"id": "t_1", "current_run_id": 1, "worker_pid": PID, "worker_started_at": "boot|1", "last_heartbeat_at": None}
    with connect_closing() as conn:
        board = desktop_power._board(conn)
        computer.state.mkdir(exist_ok=True)
        (computer.state / "workers.json").write_text(json.dumps(
            {"boot": "", "boards": {board: {"t_1": {"run": [[1, PID, "boot|1"], 1.0]}}}}), encoding="utf-8")
        assert desktop_power.run_seconds(conn, row) == 0


def test_a_claim_of_an_oma_that_still_runs_is_no_break(computer, task, monkeypatch):
    computer.workers.clear()
    computer.restarts_oma(monkeypatch, once=True)
    computer.runs(1)
    assert card(task).consecutive_failures == 1


def test_a_number_that_another_program_took_is_an_oma_that_is_gone(computer, task, monkeypatch):
    computer.workers.clear()
    computer.restarts_oma(monkeypatch)
    computer.others[700] = "boot|another program"
    computer.runs(1)
    assert card(task).consecutive_failures == 0


def test_an_oma_that_closes_in_its_first_minute_uses_up_no_try(computer, monkeypatch):
    """The gateway's dispatcher starts workers in its first look at a board, so it is OMA from then on."""
    monkeypatch.setattr(kbd, "_default_spawn", computer.spawn)
    with connect_closing() as conn:
        task_id = kb.create_task(conn, title="Write the post", assignee="writer")
    for start in range(1, 6):
        computer.works(60)
        settings = kanban_watchers_dispatcher._resolve_dispatcher_settings({}, kb)
        kanban_watchers_dispatcher._KanbanDispatcher(kb, settings).tick_once_for_board("default")
        assert card(task_id).status == "running" and card(task_id).consecutive_failures == 0 and computer.started == start
        computer.workers.clear()
        computer.restarts_oma(monkeypatch)


def test_single_dispatch_commands_still_count_a_crash(computer, monkeypatch):
    """`hermes kanban dispatch` is gone right after it started a worker, and that is no closed OMA."""
    with connect_closing() as conn:
        task_id = kb.create_task(conn, title="Write the post", assignee="writer")
    for _ in range(3):
        computer.restarts_oma(monkeypatch)
        computer.runs(1)
        computer.workers.clear()
    assert card(task_id).status == "blocked" and computer.started == 2


@pytest.mark.parametrize("every", (1, 20))
def test_a_stuck_worker_ends_although_oma_restarts_all_the_time(computer, task, monkeypatch, every):
    """``1`` is also `hermes kanban dispatch` from a timer."""
    for _ in range(80 // every):
        computer.restarts_oma(monkeypatch)
        computer.runs(every)
        if computer.signals:
            break
    assert computer.signals == [(PID + 1, signal.SIGTERM)]
    assert 60 < (computer.awake - 5_000) / 60 < 65 + every  # an hour without a sign of life


def test_a_restart_in_the_sleep_makes_no_worker_older(computer, task, monkeypatch):
    computer.runs(30)
    computer.sleeps(8 * HOUR)
    computer.restarts_oma(monkeypatch)
    computer.runs(25)
    assert card(task).status == "running" and computer.signals == []


@pytest.mark.parametrize("content", ("", "[]", '{"boards": 1, "dispatchers": 2}', '{"dispatchers": {"this-computer:700": 5}}'))
def test_broken_ages_end_no_worker(computer, task, monkeypatch, content):
    (computer.state / "workers.json").write_text(content, encoding="utf-8")
    computer.restarts_oma(monkeypatch)
    (computer.state / "workers.json").write_text(content, encoding="utf-8")
    computer.runs(30)
    assert card(task).status == "running" and computer.signals == []


def test_a_new_try_without_a_worker_yet_takes_over_no_age(computer, task):
    """The card was given back and claimed again inside one tick, so OMA never saw it wait."""
    with connect_closing() as conn:
        def held():
            return conn.execute("SELECT id, worker_pid, worker_started_at, current_run_id, last_heartbeat_at FROM tasks "
                                "WHERE id = ?", (task,)).fetchone()

        conn.execute("UPDATE tasks SET worker_pid = NULL, worker_started_at = NULL WHERE id = ?", (task,))
        conn.commit()
        desktop_power.run_seconds(conn, held())
        desktop_power.quiet_seconds(conn, held())
        computer.works(3 * HOUR)
        assert desktop_power.run_seconds(conn, held()) == 3 * HOUR
        assert kb.reclaim_task(conn, task, reason="again", signal_fn=lambda *_: None) and kb.claim_task(conn, task)
        assert held()["worker_pid"] is None
        assert desktop_power.run_seconds(conn, held()) == desktop_power.quiet_seconds(conn, held()) == 0


def test_what_another_process_wrote_over_is_back_after_a_tick(computer, task):
    """No lock guards ``workers.json``: each process writes what it knows again in its next tick."""
    computer.runs(2)
    path = computer.state / "workers.json"
    known = json.loads(path.read_text(encoding="utf-8"))
    path.write_text("{}", encoding="utf-8")
    computer.runs(1)
    assert json.loads(path.read_text(encoding="utf-8")) == known


def test_only_running_workers_are_remembered(computer):
    for number in range(5):
        with connect_closing() as conn:
            task_id = kb.create_task(conn, title=f"Card {number}", assignee="writer")
        computer.tick()
        computer.runs(2, beat=task_id)
        with connect_closing() as conn:
            assert kb.complete_task(conn, task_id, summary="Done.", expected_run_id=card(task_id).current_run_id)
    computer.workers.clear()
    computer.runs(1)
    assert not desktop_power._memory.seen
    [board] = json.loads((computer.state / "workers.json").read_text(encoding="utf-8"))["boards"].values()
    assert board == {}


def test_two_boards_are_looked_at_at_the_same_time(computer, task, monkeypatch):
    """Each board has a dispatcher lock of its own, so a second one may tick while the first goes through the ages."""
    others = []

    class Ages(dict):
        def items(self):
            for at, item in enumerate(super().items()):
                if not at and not others:
                    others.append(threading.Thread(target=other_board))
                    others[0].start()
                    others[0].join(0.3)
                yield item

    def other_board():
        with connect_closing(board="other") as conn:
            desktop_power.run_seconds(conn, {"id": "t_2", "current_run_id": 1, "worker_pid": 1, "worker_started_at": None})

    kb.create_board("other")
    monkeypatch.setattr(desktop_power._memory, "seen", Ages())
    computer.runs(1)
    assert others
    others[0].join()
    assert {key[1] for key in desktop_power._memory.seen} == {task, "t_2"}


def test_another_network_changes_nothing_and_another_computer_is_not_this_one(tmp_path, monkeypatch):
    monkeypatch.setenv("OMA_DESKTOP", "1")
    for name in ("this", "copy"):  # a copy of the folder, such as a synced one on another Mac
        (tmp_path / name).mkdir()
    monkeypatch.setenv("HERMES_KANBAN_HOME", str(tmp_path / "this"))
    before = kb._claimer_id()
    monkeypatch.setattr("socket.gethostname", lambda: "another-name.example")
    assert kb._claimer_id() == before and before.endswith(f":{os.getpid()}") and before.startswith(kb._host_prefix())
    monkeypatch.setenv("HERMES_KANBAN_HOME", str(tmp_path / "copy"))
    assert not before.startswith(kb._host_prefix())


def test_oma_knows_its_worker_by_the_real_name_of_this_computer(computer, tmp_path, monkeypatch):
    """The other tests give the computer a made-up name."""
    monkeypatch.setattr(kb, "_claimer_id", REAL_CLAIMER)
    monkeypatch.setenv("HERMES_KANBAN_HOME", str(tmp_path / ".hermes"))
    with connect_closing() as conn:
        task_id = kb.create_task(conn, title="Write the post", assignee="writer")
    assert computer.tick().spawned and card(task_id).claim_lock.startswith("this-computer-")
    monkeypatch.setattr("socket.gethostname", lambda: "another-name.example")
    computer.sleeps(8 * HOUR)
    computer.runs(5, beat=task_id)
    assert card(task_id).status == "running" and computer.signals == [] and computer.started == 1
    computer.workers.clear()  # it stops in the next sleep
    computer.power(resumedAt=computer.now())
    computer.runs(1)
    assert outcomes(task_id)[0] == "crashed" and card(task_id).consecutive_failures == 0 and computer.started == 2
    computer.runs(70)  # and a stuck one ends
    assert computer.signals[0] == (PID + 2, signal.SIGTERM)


def test_a_folder_that_cannot_be_read_for_a_moment_changes_no_name(tmp_path, monkeypatch):
    monkeypatch.setenv("OMA_DESKTOP", "1")
    monkeypatch.setenv("HERMES_KANBAN_HOME", str(tmp_path))
    before, read = kb._claimer_id(), Path.stat

    def fails(path, **options):
        if path == tmp_path:
            raise OSError(5, "Input/output error")
        return read(path, **options)

    with monkeypatch.context() as moment:
        moment.setattr(Path, "stat", fails)
        assert kb._claimer_id() == before and before.startswith(kb._host_prefix())
    assert kb._claimer_id() == before


@pytest.mark.parametrize("after,counts", ((1, 0), (4, 0), (20, 1)))
def test_a_worker_that_fails_soon_after_the_sleep_uses_up_no_try(computer, task, after, counts):
    computer.sleeps(8 * HOUR)
    computer.power(resumedAt=computer.now())
    computer.runs(after - 1, beat=task)
    computer.workers.clear()
    computer.runs(1)
    assert card(task).consecutive_failures == counts


@pytest.mark.parametrize("jump, after, counts", ((-30 * HOUR, 2, 0), (30 * HOUR, 2, 0), (-30 * HOUR, 20, 1)))
def test_the_time_after_a_sleep_is_measured_awake(computer, task, jump, after, counts):
    computer.sleeps(8 * HOUR)
    computer.power(resumedAt=computer.now())
    computer.runs(1, beat=task)
    computer.wall += jump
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
    assert not desktop_power.on_break() and not desktop_power.stopped_by_break({}, kbd._worker_alive)
    with connect_closing() as conn:
        kb.create_task(conn, title="Write the post", assignee="writer")
    assert computer.tick().spawned


def test_no_state_folder_stops_nothing(computer, monkeypatch):
    monkeypatch.delenv("OMA_DESKTOP_STATE_DIR")
    assert not desktop_power.on_break() and not desktop_power.stopped_by_break({}, kbd._worker_alive)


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


class Reminders:
    """One-time jobs in the real job store, and OMA's real cron ticker that looks at them once a minute."""

    def __init__(self, computer, monkeypatch):
        self.computer, self.monkeypatch, self.ran = computer, monkeypatch, []
        real = scheduler.tick
        monkeypatch.setattr(scheduler, "tick", lambda **options: real(**{**options, "sync": True}))
        monkeypatch.setattr(scheduler, "run_one_job", self.run)
        monkeypatch.setattr(scheduler, "_should_yield_tick_to_fresh_gateway", lambda: None)
        for name in ("_maybe_run_worktree_maintenance", "_sweep_mcp_orphans", "_maybe_reap_dead_owners"):
            monkeypatch.setattr(scheduler, name, lambda: None)
        monkeypatch.setattr(jobs, "_hermes_now", lambda: datetime.fromtimestamp(computer.wall, UTC))
        monkeypatch.setattr(dispatch_hold, "_hold_since", {})

    def run(self, job, **_options):
        self.ran.append(job["id"])
        jobs.mark_job_run(job["id"], True)
        return True

    def add(self, minutes, **options):
        at = datetime.fromtimestamp(self.computer.wall + minutes * 60, UTC).isoformat()
        return jobs.create_job(prompt="Remind the owner", schedule=at, deliver="local", **options)["id"]

    def looks(self, minutes=1):
        for _ in range(minutes):
            self.computer.works(60)
            stop = threading.Event()
            InProcessCronScheduler().start(
                stop, interval=1, can_dispatch=lambda stop=stop: stop.set() or not desktop_power.on_break())

    def break_of(self, kind, minutes):
        if kind == "offline":
            self.computer.power(online=False)
            self.looks(minutes)
            self.computer.power(resumedAt=self.computer.now())
        elif kind == "asleep":
            self.computer.power(asleep=True)
            self.computer.sleeps(minutes * 60)
            self.computer.power(resumedAt=self.computer.now())
        else:
            self.computer.sleeps(minutes * 60)
            self.computer.restarts_oma(self.monkeypatch)
            self.monkeypatch.setattr(dispatch_hold, "_hold_since", {})


@pytest.fixture
def reminders(computer, monkeypatch):
    return Reminders(computer, monkeypatch)


@pytest.mark.parametrize("minutes", (20, 180))
@pytest.mark.parametrize("kind", ("offline", "asleep", "closed"))
def test_a_one_time_job_that_came_due_in_a_break_runs_once_after_it(reminders, caplog, kind, minutes):
    caplog.set_level("DEBUG", logger="cron")
    reminders.looks()
    job = reminders.add(5)
    reminders.break_of(kind, minutes)
    assert reminders.ran == []
    reminders.looks()
    assert reminders.ran == [job]
    assert "while the computer slept or had no internet, or OMA was closed; running it once now" in caplog.text
    assert ("paused while the computer sleeps or has no internet" in caplog.text) == (kind == "offline")
    assert "gateway drains" not in caplog.text
    reminders.looks(5)
    reminders.break_of(kind, minutes)
    reminders.looks(2)
    assert reminders.ran == [job]


def test_two_breaks_in_a_row_lose_no_one_time_job(reminders):
    """It woke without internet, so nobody looked between the two."""
    reminders.looks()
    job = reminders.add(5)
    reminders.break_of("asleep", 120)
    reminders.break_of("offline", 90)
    reminders.break_of("closed", 600)
    reminders.looks(3)
    assert reminders.ran == [job]


def test_a_one_time_job_that_comes_due_in_the_middle_of_a_look_isnt_lost(computer, reminders, monkeypatch):
    due_jobs = scheduler.get_due_jobs

    def slow():
        due = due_jobs()
        computer.works(30)
        return due

    job = reminders.add(1.25)  # the next look begins 15 seconds before it, and ends 15 seconds after it
    with monkeypatch.context() as patch:
        patch.setattr(scheduler, "get_due_jobs", slow)
        reminders.looks()
    assert reminders.ran == []
    reminders.break_of("closed", 180)
    reminders.looks(2)
    assert reminders.ran == [job]


@pytest.mark.parametrize("noted", (True, False))
def test_a_one_time_job_that_oma_closed_in_the_middle_of_never_runs_twice(reminders, monkeypatch, noted):
    """Nobody knows how far it came, so it isn't started again, as on a server."""
    reminders.looks()
    job = reminders.add(1)
    with monkeypatch.context() as patch:
        patch.setattr(scheduler, "run_one_job", lambda started, **_: reminders.ran.append(started["id"]) or True)
        reminders.looks()
    assert reminders.ran == [job]
    if not noted:  # OMA stopped before it could note that it looked
        (jobs._current_cron_store().cron_dir / "looked.json").unlink()
    for _ in range(2):
        reminders.break_of("closed", 48 * 60)
        reminders.looks(2)
    assert reminders.ran == [job]


def test_a_new_one_time_job_isnt_lost_before_the_first_look(reminders):
    job = reminders.add(5)
    reminders.break_of("closed", 180)
    reminders.looks(2)
    assert reminders.ran == [job]


def test_a_one_time_job_that_says_never_late_is_skipped(reminders):
    reminders.looks()
    reminders.add(5, catch_up=False)
    reminders.break_of("asleep", 180)
    reminders.looks(2)
    assert reminders.ran == []


@pytest.mark.parametrize("by", ("campaign", "everything"))
def test_a_one_time_job_that_the_owner_paused_is_missed_as_on_a_server(reminders, monkeypatch, by):
    """OMA looked at its time, and the owner had paused it. That is no break of the computer."""
    reminders.looks()
    reminders.add(5)
    with monkeypatch.context() as patch:
        if by == "campaign":
            patch.setattr("hermes_cli.oma_campaigns.admission.campaign_cron_paused", lambda *_: True)
        else:
            patch.setattr("agent.estop.check_paused", lambda *_: True)
        reminders.looks(20)
    reminders.looks(2)
    assert reminders.ran == []


@pytest.mark.parametrize("kind", ("asleep", "closed"))
def test_a_server_still_drops_a_one_time_job_that_is_hours_late(server, reminders, kind):
    reminders.looks()
    reminders.add(5)
    reminders.break_of(kind, 180)
    reminders.looks(2)
    files = {path.name for path in jobs._current_cron_store().cron_dir.iterdir()}
    assert reminders.ran == [] and "jobs.json" in files and "looked.json" not in files


def test_the_apps_other_server_runs_no_cron(monkeypatch):
    """`hermes serve` has a cron ticker without this gate. It starts only for Hermes' own desktop app, never for OMA's."""
    from hermes_cli.process_identity import is_desktop_owned_backend

    monkeypatch.setenv("OMA_DESKTOP", "1")
    monkeypatch.delenv("HERMES_DESKTOP", raising=False)
    monkeypatch.setenv("HERMES_DASHBOARD_SESSION_TOKEN", "file:/a/key")  # how the app starts it
    assert not is_desktop_owned_backend(["serve", "--host", "127.0.0.1", "--port", "9119"])


# --- The server stays as it was ---

def test_a_server_still_counts_by_the_wall_clock(computer, server, task):
    computer.power(online=False, asleep=True)
    computer.sleeps(8 * HOUR)
    result = computer.tick()
    assert computer.signals == [(PID + 1, signal.SIGTERM)] and result.reclaimed == 1
    assert computer.started == 2 and result.spawned  # power.json says nothing to a server


def test_a_server_never_reads_the_power_file(computer, server, task, monkeypatch):
    monkeypatch.setattr(desktop_power, "_power", lambda: pytest.fail("read"))
    monkeypatch.setattr(desktop_power, "_keep", lambda *_: pytest.fail("kept"))
    monkeypatch.setattr(desktop_power, "_awake_since_seen", lambda *_: pytest.fail("counted"))
    computer.workers.clear()
    computer.runs(2)
    assert card(task).consecutive_failures == 1 and outcomes(task)[0] == "crashed"


def test_a_server_claims_with_its_own_host_name(monkeypatch):
    monkeypatch.setattr("socket.gethostname", lambda: "server-1")
    monkeypatch.setenv("OMA_DESKTOP", "0")
    assert kb._claimer_id() == f"server-1:{os.getpid()}"
    monkeypatch.delenv("OMA_DESKTOP")
    assert kb._claimer_id() == f"server-1:{os.getpid()}"


def test_the_fake_signals_are_the_only_ones(computer, task, monkeypatch):
    monkeypatch.setattr(os, "kill", lambda *_: pytest.fail("a real signal"))
    computer.runs(70)
    assert computer.signals == [(PID + 1, signal.SIGTERM)]
