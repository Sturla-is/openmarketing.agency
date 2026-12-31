"""The rules, on a computer that is made up: its clock moves only when a test says so."""

from datetime import UTC, datetime, timedelta
import json
import os

import pytest

from hermes_cli.oma_desktop import held_seconds
from hermes_cli.oma_desktop.files import StateFolder
from hermes_cli.oma_desktop.governor import Governor
from hermes_cli.oma_desktop.machine import Memory, Process, Seen
from utils.files import atomic_json_write, read_json_or_empty

BORN = datetime(2026, 1, 1, tzinfo=UTC)
FFMPEG, NODE = ["ffmpeg", "-i", "a.mp4", "b.mp4"], ["node", "server.mjs"]
RECORDER = ["node", "node_modules/@playwright/test/cli.js", "test"]
# What Playwright's `recordVideo` starts, as seen on a Mac.
RECORD_VIDEO = ["/Users/me/Library/Caches/ms-playwright/ffmpeg-1013/ffmpeg-mac", "-loglevel", "error", "-f", "matroska"]


class Computer:
    cores = 10
    off_limits = frozenset({0, 1, 5, os.getpid()})  # 5 started the governor

    def __init__(self):
        self.now, self.pressure = 100.0, "ok"
        self.work, self.words, self.used, self.stopped, self.parents, self.groups = {}, {}, {}, set(), {}, {}
        self.touched, self.frozen, self.lowered = set(), set(), set()  # since the test last cleared them
        self.silent, self.hidden = False, set()  # it says nothing, or nothing about these
        self.ended = set()  # their parents haven't taken them over yet
        self.start(3, ["login"], 0.0)  # a computer always runs something

    def start(self, pid, words, cpus, parent=1, group=None):
        self.work[pid], self.words[pid], self.used[pid], self.parents[pid] = cpus, words, 0.0, parent
        self.groups[pid] = pid if group is None else group

    def end(self, pid):
        del self.work[pid]
        self.stopped.discard(pid)

    def end_before_its_parent_looks(self, pid):
        self.work[pid] = 0.0
        self.ended.add(pid)

    def take_over(self, pid):
        self.used[self.parents[pid]] += self.used[pid]
        self.ended.discard(pid)
        self.end(pid)

    def wait(self, seconds):
        for pid, cpus in self.work.items():
            if pid not in self.stopped:
                self.used[pid] += cpus * seconds
        self.now += seconds

    def memory(self):
        if self.silent:
            raise OSError("no answer")
        return Memory(16, 8, 0, self.pressure)

    def processes(self):
        return {} if self.silent else {pid: Seen(self.parents[pid], self.groups[pid], born(pid), pid in self.stopped)
                                       for pid in self.work.keys() - self.hidden - self.ended}

    def cpu_seconds(self, pid, *, children=True):
        return self.used[pid] if pid in self.work else 0.0

    def arguments(self, pid):
        return self.words[pid]

    def stop(self, process):
        self.touched.add(process.pid)
        self.frozen.add(process.pid)
        self.stopped.add(process.pid)
        return True

    def resume(self, process):
        if process.pid not in self.work or process.pid in self.hidden:
            return False
        self.touched.add(process.pid)
        self.stopped.discard(process.pid)
        return True

    def gone(self, process):
        return process.pid not in self.work or process.pid in self.ended

    def unreaped(self, process):
        return process.pid in self.ended

    def lower_priority(self, process):
        self.touched.add(process.pid)
        self.lowered.add(process.pid)


class Watcher:
    pid = None

    def __init__(self, works=True):
        self.works, self.closed, self.known = works, False, set()

    @property
    def alive(self):
        return self.works

    def watch(self, processes):
        self.known |= set(processes)
        return self.works

    def beat(self):
        return self.works

    def forget(self, alive):
        self.known &= alive

    def close(self):
        self.closed = True


def born(pid):
    return (BORN + timedelta(seconds=pid)).timestamp()


class Desk:
    def __init__(self, path):
        self.path, self.computer, self.guard, self.governor = path, Computer(), Watcher(), None

    def run(self, name, pid, words, cpus):
        self.computer.start(pid, words, cpus)
        self.record(name, pid)

    def record(self, name, pid, /, late=0.0, **other):
        when = datetime.fromtimestamp(born(pid) + late, UTC).isoformat()
        atomic_json_write(self.path / "commands" / f"{name}.json", {"id": name, "pid": pid, "pgid": pid, "startedAt": when} | other)

    def finish(self, name, pid):
        self.computer.end(pid)
        (self.path / "commands" / f"{name}.json").unlink()

    def say(self, name, **words):
        atomic_json_write(self.path / f"{name}.json", words)

    def pass_time(self, seconds):
        if self.governor is None:
            self.governor = Governor(StateFolder(self.path), self.computer, self.guard, app=1, clock=lambda: self.computer.now)
        end = self.computer.now + seconds
        while self.computer.now < end:
            self.computer.wait(self.governor.step())
        return self.shown()

    def bar(self):
        return {item["id"]: item for item in read_json_or_empty(self.path / "activity.json").get("items", [])}

    def shown(self):
        return {name: f"{item['state']} {item['reason']}" for name, item in self.bar().items()}


@pytest.fixture
def desk(tmp_path, monkeypatch):
    monkeypatch.setenv("OMA_DESKTOP_STATE_DIR", str(tmp_path))
    (tmp_path / "commands").mkdir()
    return Desk(tmp_path)


def test_one_render_at_a_time_and_the_first_one_first(desk):
    desk.run("second", 20, FFMPEG, 8)
    desk.run("first", 10, FFMPEG, 8)
    assert desk.pass_time(5) == {"first": "running None", "second": "waiting queue"}
    used = desk.computer.used[20]
    desk.pass_time(5)
    assert desk.computer.used[20] == used
    desk.finish("first", 10)
    assert desk.pass_time(2) == {"second": "running None"}


@pytest.mark.parametrize("cpus", [10, 4, 2])
def test_all_work_together_stays_near_half_of_the_computer(desk, cpus):
    desk.run("film", 10, FFMPEG, cpus)
    desk.run("small", 20, NODE, 0.5)
    desk.pass_time(4)
    before = sum(desk.computer.used.values())
    desk.pass_time(60)
    share = (sum(desk.computer.used.values()) - before) / 60 / desk.computer.cores
    assert share == pytest.approx(min(cpus + 0.5, 5) / 10, abs=0.02)


@pytest.mark.parametrize(("percent", "share"), [
    (25, 0.25), (75, 0.75), (100, 1.0), (10, 0.1), (62.5, 0.625),
    (0, 0.5), (9, 0.5), (101, 0.5), ("75", 0.5), (True, 0.5), (None, 0.5), (float("nan"), 0.5), (float("inf"), 0.5),
])
def test_the_owner_chooses_the_share_while_a_film_runs(desk, percent, share):
    desk.run("film", 10, FFMPEG, 10)
    desk.pass_time(4)
    desk.say("control", cpuPercent=percent)
    desk.pass_time(2)
    before = desk.computer.used[10]
    desk.pass_time(30)
    assert (desk.computer.used[10] - before) / 30 / desk.computer.cores == pytest.approx(share, abs=0.02)


def test_the_agents_own_work_is_part_of_the_half(desk):
    desk.computer.start(1, ["agent"], 1.5, parent=0)
    desk.run("film", 10, FFMPEG, 10)
    desk.pass_time(4)
    before = desk.computer.used[10]
    desk.pass_time(60)
    assert (desk.computer.used[10] - before) / 60 == pytest.approx(3.5, abs=0.2)


def test_pause_stops_heavy_work_until_the_owner_goes_on(desk):
    desk.run("film", 10, FFMPEG, 8)
    desk.run("small", 20, NODE, 0.1)
    desk.pass_time(4)
    desk.say("control", paused=True)
    assert desk.pass_time(2) == {"film": "paused user"}
    assert desk.computer.stopped == {10}
    held = held_seconds("film")
    desk.pass_time(30)
    assert held_seconds("film") - held == pytest.approx(30, abs=2)
    desk.say("control", paused=False)
    assert desk.pass_time(2) == {"film": "running None"}


@pytest.mark.parametrize(("power", "waits"), [
    ({"onBattery": True, "batteryPercent": 100}, False),
    ({"onBattery": True, "batteryPercent": 10}, False),
    ({"onBattery": True, "batteryPercent": 9}, True),
    ({"onBattery": True, "batteryPercent": 0}, True),
    ({"onBattery": True, "batteryPercent": None}, True),
    ({"onBattery": True, "batteryPercent": float("nan")}, True),
    ({"onBattery": True}, True),
    ({"onBattery": False, "batteryPercent": 3}, False),
    ({}, False),
])
def test_a_render_waits_only_when_the_battery_is_low(desk, power, waits):
    desk.say("power", **power)
    desk.run("film", 10, FFMPEG, 8)
    assert desk.pass_time(4) == {"film": "waiting battery" if waits else "running None"}


def test_a_render_stops_when_the_battery_gets_low_and_goes_on_with_power(desk):
    desk.say("power", onBattery=True, batteryPercent=12)
    desk.run("film", 10, FFMPEG, 8)
    assert desk.pass_time(4) == {"film": "running None"}
    desk.say("power", onBattery=True, batteryPercent=9)
    assert desk.pass_time(2) == {"film": "waiting battery"}
    desk.say("power", onBattery=False, batteryPercent=9)
    assert desk.pass_time(2) == {"film": "running None"}


def test_with_a_low_battery_renders_wait_but_the_owner_can_start_one(desk):
    desk.say("power", onBattery=True, batteryPercent=5)
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    assert desk.pass_time(4) == {"a": "waiting battery", "b": "waiting battery"}
    desk.say("control", paused=False, startNow=["b"])
    assert desk.pass_time(2) == {"a": "waiting battery", "b": "running None"}
    desk.say("power", onBattery=False)
    assert desk.pass_time(2) == {"a": "waiting queue", "b": "running None"}


def test_a_render_that_has_not_begun_waits_for_memory(desk):
    desk.run("a", 10, FFMPEG, 8)
    desk.pass_time(3)
    desk.computer.pressure = "critical"
    desk.run("b", 20, FFMPEG, 8)
    assert desk.pass_time(3) == {"a": "running None", "b": "waiting memory"}


def test_a_short_look_at_a_video_never_waits(desk):
    desk.run("film", 10, FFMPEG, 8)
    desk.pass_time(3)
    desk.run("length", 20, FFMPEG, 0.1)
    assert desk.pass_time(3) == {"film": "running None"}


def test_steady_work_is_heavy_until_it_is_idle(desk):
    desk.run("build", 10, NODE, 2)
    assert desk.pass_time(15) == {}
    assert desk.pass_time(10) == {"build": "running None"}
    desk.computer.work[10] = 0.0
    assert desk.pass_time(45) == {}


def test_a_live_recording_never_waits_for_a_turn(desk):
    desk.run("take", 10, ["node", "node_modules/playwright/cli.js", "test"], 1.5)
    desk.pass_time(30)
    desk.run("film", 20, FFMPEG, 8)
    assert desk.pass_time(5) == {"film": "running None"}
    before = desk.computer.used[10]
    desk.pass_time(20)
    assert (desk.computer.used[10] - before) / 20 == pytest.approx(1.5, abs=0.05)


def test_a_live_recording_is_never_frozen_and_the_rest_still_moves(desk):
    """One command that makes a clip, films a page live, and cuts the film, while another one renders."""
    desk.run("other", 10, FFMPEG, 8)
    desk.run("take", 20, ["node", "make.mjs"], 0)
    desk.computer.start(21, FFMPEG, 8, parent=20)
    assert desk.pass_time(5) == {"other": "running None", "take": "waiting queue"}
    assert desk.computer.lowered == {10, 21}
    desk.computer.end(21)
    desk.computer.start(22, RECORDER, 6, parent=20)
    desk.pass_time(1)
    desk.computer.frozen.clear()
    filmed, rendered = desk.computer.used[22], desk.computer.used[10]
    assert desk.pass_time(20) == {"other": "running None"}
    assert desk.computer.used[22] - filmed == pytest.approx(6 * 20, abs=3)
    assert desk.computer.used[10] - rendered > 5
    desk.say("control", paused=True)
    desk.pass_time(5)
    assert desk.computer.frozen == {10}
    desk.computer.end(22)
    desk.computer.start(23, FFMPEG, 8, parent=20)
    assert desk.pass_time(3) == {"other": "paused user", "take": "paused user"}


def test_a_recording_that_oma_does_not_know_by_name_is_not_slowed_down(desk):
    """`node record-demo.mjs` says nothing, but only a recording runs Playwright's own ffmpeg."""
    desk.run("film", 10, FFMPEG, 8)
    desk.run("take", 20, ["node", "record-demo.mjs"], 0.1)
    desk.computer.start(21, ["chrome-headless-shell", "--headless"], 6, parent=20)
    desk.computer.start(22, RECORD_VIDEO, 1, parent=20)
    desk.pass_time(3)
    desk.computer.frozen.clear()
    before = desk.computer.used[21]
    assert desk.pass_time(30) == {"film": "running None"}
    assert desk.computer.used[21] - before == pytest.approx(6 * 30, abs=3)
    assert desk.computer.frozen == {10}


def test_no_stranger_is_ever_touched_though_each_one_looks_like_a_render(desk):
    """Every program of the owner is a busy ffmpeg here, and a command file names it, but one fact is always wrong."""
    wrong = [{"late": 3600}, {"late": -3600}, {"late": 0.01}, {"late": -0.01}, {"startedAt": None}, {"startedAt": "today"},
             {"pgid": 0}, {"pgid": 1}, {"pgid": 5}, {"pgid": None}, {"pgid": -1}, {"pid": None}, {"pid": "50"}]
    for pid, fact in enumerate(wrong, 50):
        desk.computer.start(pid, FFMPEG, 8)
        desk.record(f"stranger-{pid}", pid, **fact)
    desk.computer.start(80, FFMPEG, 8, group=50)  # it doesn't lead its group
    desk.record("in-a-group-of-others", 80)
    desk.record("says-the-others-group", 80, pgid=50)
    for pid in (0, 1, -1, -50, 5, os.getpid(), 999):
        desk.record(f"special{pid}", pid)
    for pid in (5, os.getpid()):
        desk.computer.start(pid, FFMPEG, 8, parent=4)
    desk.computer.start(4, FFMPEG, 8)  # it started what started the governor, so all of OMA is below it
    desk.record("above-oma", 4)
    desk.run("ours", 90, FFMPEG, 8)
    desk.computer.start(91, FFMPEG, 8, parent=90)
    desk.say("control", paused=True)
    assert desk.pass_time(10) == {"ours": "paused user"}
    desk.governor.run(lambda: True)
    assert desk.computer.touched == {90, 91}


@pytest.mark.parametrize("late", [-0.0005, 0.0005])
def test_the_files_time_may_be_rounded_also_over_the_edge_of_a_second(desk, late):
    desk.computer.start(90, FFMPEG, 8)
    desk.record("film", 90, late=late)
    assert desk.pass_time(5) == {"film": "running None"}


def test_a_number_that_now_belongs_to_another_program_is_left_alone(desk):
    desk.run("film", 90, FFMPEG, 8)
    desk.computer.start(91, FFMPEG, 8, parent=90)
    desk.computer.start(40, FFMPEG, 8, parent=90)  # older than 90, so 90 didn't start it: its real parent had this number
    desk.pass_time(5)
    assert desk.computer.touched == {90, 91}


def test_nothing_is_frozen_without_the_helper(desk):
    desk.guard = Watcher(works=False)
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    desk.pass_time(5)
    assert desk.computer.stopped == set()


def test_nothing_is_frozen_while_a_new_helper_starts(desk, monkeypatch):
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    desk.pass_time(5)
    assert 20 in desk.computer.stopped
    frozen = []

    def starts(processes):
        frozen.append(set(desk.computer.stopped))
        monkeypatch.setattr(Watcher, "alive", True)
        return True
    monkeypatch.setattr(Watcher, "alive", False)
    monkeypatch.setattr(desk.guard, "watch", starts, raising=False)
    desk.pass_time(2)
    assert frozen[0] == set() and 20 in desk.computer.stopped


def test_all_runs_again_without_the_helper_also_when_the_computer_gives_no_answer(desk):
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    desk.pass_time(5)
    desk.computer.silent, desk.guard.works = True, False
    desk.pass_time(1)
    assert desk.computer.stopped == set()


def test_all_runs_again_when_no_new_helper_starts(desk):
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    desk.pass_time(5)
    desk.computer.start(21, FFMPEG, 8, parent=20)  # so a part of it runs and a part is frozen
    desk.guard.works = False
    desk.pass_time(1)
    assert desk.computer.stopped == set()
    desk.computer.touched.clear()
    desk.pass_time(10)
    assert desk.computer.touched <= desk.computer.lowered  # and nobody is woken again and again


def test_a_film_that_starts_programs_while_it_is_slowed_goes_on(desk):
    """Each one starts just before a freeze, so the freeze misses it."""
    desk.run("film", 10, FFMPEG, 8)
    desk.pass_time(4)
    for pid in range(100, 140):
        while 10 not in desk.computer.stopped:
            desk.pass_time(0.01)
        desk.computer.start(pid, NODE, 0.01, parent=10)
        used = desk.computer.used[10]
        desk.pass_time(3)
        assert desk.computer.used[10] - used > 10


@pytest.mark.parametrize("missed", [{20}, {21}, {20, 21}])
@pytest.mark.parametrize("until_its_turn", [False, True])
def test_a_held_program_that_a_look_misses_goes_on_later(desk, missed, until_its_turn):
    desk.run("first", 10, FFMPEG, 8)
    desk.run("second", 20, ["node", "render.mjs"], 1)
    desk.computer.start(21, FFMPEG, 8, parent=20)
    desk.pass_time(5)
    assert {20, 21} <= desk.computer.stopped
    desk.computer.hidden = missed
    if until_its_turn:
        desk.finish("first", 10)
    desk.pass_time(2)
    desk.computer.hidden = set()
    if not until_its_turn:
        desk.pass_time(2)
        assert {20, 21} <= desk.computer.stopped
        desk.finish("first", 10)
    desk.pass_time(3)
    before = desk.computer.used[20], desk.computer.used[21]
    desk.pass_time(3)
    assert desk.computer.used[20] > before[0] + 1 and desk.computer.used[21] > before[1] + 8


@pytest.mark.parametrize("answers", [True, False])
def test_a_new_governor_wakes_what_it_finds_stopped(desk, answers):
    """The one before it and the helper were both killed, and nobody else would ever wake it."""
    desk.run("small", 10, NODE, 0.1)
    desk.computer.stopped = {10}
    desk.computer.silent = not answers
    desk.pass_time(1)
    desk.computer.silent = False
    desk.pass_time(1)
    assert not desk.computer.stopped


def test_a_command_that_somebody_stopped_before_oma_saw_it_stays_stopped(desk):
    desk.pass_time(2)
    desk.run("small", 10, NODE, 0.1)
    desk.computer.stopped = {10}
    desk.pass_time(5)
    assert desk.computer.stopped == {10} and 10 not in desk.computer.touched


def test_a_film_that_somebody_stopped_stays_stopped_after_a_pause(desk):
    desk.say("control", cpuPercent=100)
    desk.run("film", 10, FFMPEG, 4)
    desk.computer.start(11, NODE, 0.5, parent=10)
    desk.pass_time(5)
    desk.computer.stopped = {10}
    desk.pass_time(1)
    desk.say("control", paused=True)
    desk.pass_time(3)
    assert desk.computer.stopped == {10, 11}
    desk.say("control", cpuPercent=100)
    desk.pass_time(3)
    assert desk.computer.stopped == {10}
    desk.computer.stopped = set()
    desk.say("control", paused=True)
    desk.pass_time(3)
    assert desk.computer.stopped == {10, 11}
    desk.say("control", cpuPercent=100)
    desk.pass_time(3)
    assert not desk.computer.stopped


@pytest.mark.parametrize("held", [0.1, 5])  # before and after the governor has looked at it again
def test_a_held_command_that_is_being_ended_may_clean_up(desk, held):
    """Who ends it wakes it first, or it wouldn't hear that it shall end."""
    desk.run("first", 10, FFMPEG, 8)
    desk.run("second", 20, ["node", "render.mjs"], 0.5)
    desk.computer.start(21, FFMPEG, 8, parent=20)
    while not {20, 21} <= desk.computer.stopped:
        desk.pass_time(0.01)
    desk.pass_time(held)
    desk.computer.stopped -= {20, 21}
    desk.computer.frozen.clear()
    desk.pass_time(3)
    assert not {20, 21} & desk.computer.frozen
    desk.pass_time(4)  # it didn't end
    assert {20, 21} <= desk.computer.stopped


def test_what_the_helper_woke_after_a_hang_is_held_again_at_once(desk):
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    desk.pass_time(5)
    desk.computer.stopped.clear()
    desk.computer.wait(12)
    desk.pass_time(0.1)
    assert 20 in desk.computer.stopped


def test_what_somebody_woke_during_a_shorter_hang_may_clean_up(desk):
    """The helper wakes nothing before ten seconds."""
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    desk.pass_time(5)
    desk.computer.stopped.clear()
    desk.computer.wait(8)
    desk.pass_time(3)
    assert 20 not in desk.computer.stopped


def test_all_runs_again_when_a_look_fails(desk, monkeypatch):
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    desk.pass_time(5)
    monkeypatch.setattr(desk.computer, "cpu_seconds", lambda *_, **__: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        desk.governor.run(lambda: False)
    assert desk.computer.stopped == set() and desk.guard.closed


def test_the_helper_knows_a_process_before_its_first_freeze(desk):
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    desk.pass_time(5)
    assert Process(20, born(20)) in desk.guard.known


@pytest.mark.parametrize("slowed_before", [True, False])
def test_the_helper_does_not_know_what_somebody_else_stopped(desk, monkeypatch, slowed_before):
    """It would wake that too, when the governor ends or hangs."""
    film, stop = Process(10, born(10)), desk.computer.stop

    def only_what_the_helper_knows(process):
        assert process in desk.guard.known
        return stop(process)
    monkeypatch.setattr(desk.computer, "stop", only_what_the_helper_knows)
    desk.say("control", cpuPercent=50 if slowed_before else 100)
    desk.run("film", 10, FFMPEG, 8)
    desk.computer.start(11, NODE, 0.5, parent=10)
    desk.pass_time(5)
    assert (film in desk.guard.known) is slowed_before
    desk.say("control", cpuPercent=100)
    desk.pass_time(3)
    desk.computer.stopped = {10}
    desk.pass_time(1)
    desk.say("control", paused=True)
    desk.pass_time(3)
    assert desk.computer.stopped == {10, 11} and desk.guard.known == {Process(11, born(11))}
    desk.computer.stopped = {11}
    desk.pass_time(3)
    assert desk.computer.stopped == {10, 11} and film in desk.guard.known


def test_goes_on_when_the_computer_gives_no_answer(desk):
    desk.computer.pressure = "critical"
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    assert desk.pass_time(4) == {"a": "waiting memory", "b": "waiting memory"}
    desk.computer.silent = True
    assert desk.pass_time(4) == {"a": "waiting memory", "b": "waiting memory"}
    desk.computer.silent, desk.computer.pressure = False, "ok"
    assert desk.pass_time(2) == {"a": "running None", "b": "waiting queue"}


def test_starts_when_the_computer_does_not_tell_its_memory(desk, monkeypatch):
    def fails():
        raise OSError("no answer")
    monkeypatch.setattr(desk.computer, "memory", fails)
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    assert desk.pass_time(4) == {"a": "running None", "b": "waiting queue"}


def test_goes_on_when_the_disk_is_full(desk, monkeypatch):
    def fails(self, items, held):
        raise OSError("no space left")
    desk.say("activity", items=[{"id": "old", "state": "running", "reason": None}])
    with monkeypatch.context() as full:
        full.setattr(StateFolder, "write_activity", fails)
        desk.run("a", 10, FFMPEG, 8)
        desk.run("b", 20, FFMPEG, 8)
        desk.pass_time(5)
        assert 20 in desk.computer.stopped
        desk.finish("a", 10)
        desk.finish("b", 20)
        assert desk.pass_time(5) == {"old": "running None"}
    assert desk.pass_time(2) == {}
    desk.governor.close()
    assert desk.computer.stopped == set()


def test_the_bar_is_empty_before_the_helper_has_ended(desk):
    desk.run("a", 10, FFMPEG, 8)
    desk.pass_time(5)
    shown = []
    desk.guard.close = lambda: shown.append(desk.shown())
    desk.governor.close()
    assert shown == [{}]


def test_all_runs_again_when_the_governor_ends(desk):
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    desk.pass_time(5)
    desk.governor.run(lambda: True)
    assert desk.computer.stopped == set() and desk.guard.closed and desk.shown() == {}


def test_the_next_governor_goes_on_where_the_last_one_was_killed(desk):
    desk.say("power", onBattery=True)
    desk.say("control", startNow=["b"])
    desk.run("a", 10, FFMPEG, 8)
    desk.run("b", 20, FFMPEG, 8)
    desk.pass_time(10)
    held = held_seconds("a")
    desk.say("power", onBattery=False)
    desk.say("control", startNow=[])
    desk.governor = None
    assert desk.pass_time(3) == {"a": "waiting queue", "b": "running None"}
    assert held_seconds("a") > held > 5


def test_what_an_ended_program_used_counts_only_once(desk):
    """Its parent takes over its CPU time when it asks for its end, perhaps seconds later."""
    desk.run("film", 10, NODE, 0.1)
    desk.computer.start(11, FFMPEG, 4, parent=10)
    desk.pass_time(20)
    desk.computer.end_before_its_parent_looks(11)
    desk.pass_time(2)
    desk.computer.take_over(11)
    desk.computer.work[10] = 4
    desk.computer.frozen.clear()
    desk.pass_time(3)
    assert desk.computer.used[10] > 80 and not desk.computer.frozen


def test_what_a_film_used_before_this_governor_slows_nobody_down(desk):
    desk.run("film", 10, FFMPEG, 4)
    desk.run("small", 20, NODE, 0.1)
    desk.pass_time(150)
    desk.governor.close()
    desk.governor = None
    desk.computer.frozen.clear()
    desk.pass_time(5)
    assert desk.computer.frozen == set()


def test_a_film_that_a_governor_finds_is_on_hold_at_once(desk):
    held_for(desk, 10)
    desk.governor.close()
    desk.governor = None
    used = desk.computer.used[10]
    assert desk.pass_time(0.1) == {"film": "paused user"}
    assert desk.computer.used[10] - used < 1


def test_a_film_made_by_many_short_programs_stays_below_half_too(desk):
    """What a new program used before OMA saw it is OMA's use as well."""
    desk.run("film", 10, ["node", "render.mjs"], 0.1)
    desk.pass_time(5)
    began, before = desk.computer.now, desk.computer.used[10]
    for pid in range(100, 160):
        desk.computer.start(pid, FFMPEG, 10, parent=10)
        while desk.computer.used[pid] < 4:
            desk.pass_time(0.04)
        desk.computer.end(pid)
        desk.computer.used[10] += desk.computer.used[pid]  # as the system does when its parent has waited for it
    share = (desk.computer.used[10] - before) / (desk.computer.now - began) / desk.computer.cores
    assert 0.4 < share < 0.52


def test_shows_the_renders_progress(desk):
    desk.run("film", 10, FFMPEG, 8)
    file = desk.path / "commands" / "film.json"
    atomic_json_write(file, json.loads(file.read_text(encoding="utf-8-sig")) | {"progress": 42, "campaign": "coffee"})
    desk.pass_time(4)
    shown = desk.bar()["film"]
    assert (shown["progress"], shown["campaign"], shown["title"]) == (42, "coffee", "Making a video")


@pytest.mark.parametrize("progress", [float("nan"), float("inf"), float("-inf"), 10 ** 400, -5, 250, "42", True, []])
def test_a_wrong_progress_is_no_progress(desk, progress):
    desk.run("film", 10, FFMPEG, 8)
    desk.record("film", 10, progress=progress)
    assert desk.pass_time(4) == {"film": "running None"}
    assert desk.bar()["film"]["progress"] is None


@pytest.mark.parametrize("held", [float("nan"), float("inf"), -5, "9", None])
def test_a_wrong_held_time_never_moves_a_limit(desk, held):
    desk.say("activity", items=[{"id": "film", "state": "running"}], held={"film": held})
    assert held_seconds("film") == 0.0
    desk.say("activity", items=[], held=held)
    assert held_seconds("film") == 0.0


def held_for(desk, seconds):
    """A film that had its turn, and that the owner then held on Pause."""
    desk.run("film", 10, FFMPEG, 4)
    desk.pass_time(4)
    desk.say("control", paused=True)
    desk.pass_time(seconds)
    assert held_seconds("film") > seconds - 2


@pytest.mark.parametrize(("late", "stood_still"), [(3, 3), (9, 9), (60, 10)])  # after 10 the helper has woken it
def test_held_time_is_the_real_time_when_the_looks_come_late(desk, late, stood_still):
    held_for(desk, 5)
    before = StateFolder(desk.path).activity().held["film"]
    for _ in range(5):
        desk.computer.wait(late)
        desk.governor.step()
    assert StateFolder(desk.path).activity().held["film"] - before == pytest.approx(5 * stood_still, abs=1.1)


@pytest.mark.parametrize("why", ["it does not stop", "no helper", "somebody else stopped it"])
def test_the_bar_does_not_say_paused_when_oma_holds_nothing(desk, monkeypatch, why):
    desk.run("film", 10, FFMPEG, 4)
    desk.pass_time(4)
    if why == "it does not stop":
        monkeypatch.setattr(desk.computer, "stop", lambda process: False)
    elif why == "no helper":
        desk.guard.works = False
    else:
        desk.computer.stopped = {10}
        desk.pass_time(1)
    desk.say("control", paused=True)
    assert desk.pass_time(30) == {"film": "running None"}
    assert StateFolder(desk.path).activity().held == {} and held_seconds("film") == 0.0


def test_the_bar_says_paused_only_while_the_film_stands_still(desk, monkeypatch):
    shown, write = [], StateFolder.write_activity

    def note(folder, items, held):
        shown.extend(item.state for item in items if not shown or item.state != shown[-1])
        write(folder, items, held)
    monkeypatch.setattr(StateFolder, "write_activity", note)
    desk.run("film", 10, FFMPEG, 8)
    desk.pass_time(4)
    desk.say("control", paused=True)
    desk.pass_time(10)
    assert shown == ["running", "paused"]
    desk.computer.stopped.clear()  # somebody ends it
    desk.pass_time(2)
    assert shown == ["running", "paused", "running"] and held_seconds("film") == desk.bar()["film"]["heldSeconds"]
    desk.pass_time(10)  # it didn't end
    desk.say("control", paused=False)
    desk.pass_time(4)
    assert shown == ["running", "paused"] * 2 + ["running"]


@pytest.mark.parametrize("item", ["film", {"id": 5, "state": "paused"}, {"id": "film"}, {"id": "film", "state": "flying"},
                                  {"id": "film", "state": ["paused"]}])
def test_a_line_of_the_bar_with_an_unknown_state_holds_nobody(desk, item):
    desk.say("activity", updatedAt=datetime.now(UTC).isoformat(), items=[item])
    assert StateFolder(desk.path).activity().states == {} and held_seconds("film") == 0.0


def test_held_time_stays_when_the_command_then_only_waits(desk):
    held_for(desk, 1200)
    desk.say("control", paused=False)
    desk.computer.work[10] = 0.0  # it sends the film away now
    assert desk.pass_time(45) == {}
    assert held_seconds("film") > 1198


def test_held_time_stays_when_the_command_then_films_a_page(desk):
    desk.run("other", 10, FFMPEG, 8)
    desk.run("take", 20, ["node", "make.mjs"], 0)
    desk.computer.start(21, FFMPEG, 8, parent=20)
    desk.pass_time(900)
    held = held_seconds("take")
    desk.computer.end(21)
    desk.computer.start(22, RECORDER, 1, parent=20)
    assert desk.pass_time(5) == {"other": "running None"}
    assert held_seconds("take") >= held - 1 > 890


@pytest.mark.parametrize("killed", [False, True])
def test_held_time_stays_when_the_governor_ends(desk, killed):
    held_for(desk, 600)
    if not killed:
        desk.governor.close()
        assert held_seconds("film") > 598
    desk.governor = None
    desk.pass_time(0.1)
    assert held_seconds("film") > 598
    desk.pass_time(20)
    assert held_seconds("film") > 617


@pytest.mark.parametrize("restart", [False, True])
def test_held_time_stays_until_a_while_after_the_command_has_ended(desk, restart):
    """Its caller still asks: it reads the last output, and cleans up."""
    held_for(desk, 600)
    desk.finish("film", 10)
    if restart:
        desk.governor.close()
        desk.governor = None
    assert desk.pass_time(20) == {}
    assert held_seconds("film") > 598
    desk.pass_time(120)
    assert held_seconds("film") == 0.0 and StateFolder(desk.path).activity().held == {}


def test_held_time_of_a_small_command_counts_too(desk):
    """It is slowed down when a film alone can't bring OMA back to its share. It is never in the bar."""
    desk.run("film", 10, FFMPEG, 8)
    desk.run("small", 20, NODE, 9)
    desk.pass_time(10)
    assert desk.computer.used[20] == pytest.approx((10 - held_seconds("small")) * 9, abs=9)
    assert held_seconds("small") > 1


def test_a_film_of_a_governor_that_was_killed_leaves_the_bar(desk):
    desk.say("activity", items=[{"id": "film", "title": "Making a video", "state": "running", "reason": None}])
    assert desk.pass_time(0.1) == {}


def test_nothing_is_written_while_nothing_changes(desk, monkeypatch):
    held_for(desk, 30)
    desk.say("control", paused=False)
    desk.computer.work[10] = 0.0
    desk.pass_time(45)
    writes = []
    monkeypatch.setattr(StateFolder, "write_activity", lambda *_: writes.append(True))
    desk.pass_time(60)
    assert writes == [] and held_seconds("film") > 28
