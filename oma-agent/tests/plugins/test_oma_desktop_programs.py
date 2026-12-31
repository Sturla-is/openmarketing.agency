"""OMA Desktop ends only programs that it can prove are its own. Nothing here asks the real system or sends a real signal."""

from __future__ import annotations

import json
import os
import random
import signal
import sys
import threading
from functools import partial
from pathlib import Path
from types import SimpleNamespace

import pytest

from plugins.oma_session_sandbox.desktop import bounds as bounds_module
from plugins.oma_session_sandbox.desktop import box as box_module
from plugins.oma_session_sandbox.desktop import saved
from plugins.oma_session_sandbox.desktop.bounds import Bounds
from plugins.oma_session_sandbox.desktop.session.programs import LATER_S, SOON_S, NoAnswer, Program, Record, end, send
from plugins.oma_session_sandbox.settings import SandboxError

BEGAN = 1_000_000_000
LAUNCHD, APP, OMA, FIRST = 1, 40, 50, 1000  # unique numbers


class Computer:
    """A computer with a full process list. ``sent`` has every signal; none of them is real."""

    def __init__(self) -> None:
        self.list: dict[int, Program] = {}
        self.sent: list[tuple[int, int]] = []
        self.deaf: set[int] = set()  # programs that go on after being asked to end
        self.held: set[int] = set()
        self.uses: dict[int, int] = {}  # bytes of memory
        self.began: dict[int, set[bytes]] = {}  # their environment
        self.next = FIRST
        self.add(1, LAUNCHD, 0, above=0, started=BEGAN - 900)
        self.add(os.getppid(), APP, LAUNCHD, above=1, started=BEGAN - 800)
        self.add(os.getpid(), OMA, APP, above=os.getppid(), started=BEGAN - 700)
        self.strangers = {1, os.getppid(), os.getpid()}
        for number in range(266):  # what the owner has open: some older than the session, some younger
            pid = 100_000 + number
            self.add(pid, 200 + number if number % 2 else 5_000_000 + number, LAUNCHD if number % 3 else 200,
                     above=1, started=BEGAN - 500 + number * 7)
            self.strangers.add(pid)
        self.first = self.run(OMA, above=os.getpid())
        self.strangers.add(self.first.pid)  # it isn't ended either: it ends itself

    def add(self, pid: int, unique: int, parent: int, *, above: int, started: int, session: int = 1) -> Program:
        self.list[pid] = Program(pid, unique, parent, started, above, session or pid)
        return self.list[pid]

    def run(self, parent: int, above: int = 1, session: int = 1) -> Program:
        """*session* 0 begins a new one."""
        self.next += 1
        return self.add(200_000 + self.next, self.next, parent, above=above, started=BEGAN + self.next, session=session)

    def ended(self, *programs: Program) -> None:
        """They end, and the system's first program becomes the parent of what they started, as on a real Mac."""
        for ended in programs:
            self.list.pop(ended.pid, None)
            for program in list(self.list.values()):
                if program.parent == ended.unique:
                    self.list[program.pid] = program._replace(parent=LAUNCHD, above=1)

    def programs(self) -> list[Program]:
        return list(self.list.values())

    def ask(self, pid: int) -> Program | None:
        return self.list.get(pid)

    def memory(self, pid: int) -> int:
        return self.uses.get(pid, 0)

    def environment(self, pid: int) -> set[bytes] | None:
        return self.began.get(pid)

    def deliver(self, pid: int, number: int) -> None:
        self.sent.append((pid, number))
        if number == signal.SIGCONT:
            self.held.discard(pid)
        elif (number == signal.SIGKILL or pid not in self.deaf | self.held) and pid in self.list:
            self.ended(self.list[pid])

    def end(self, record: Record, command: str | None = None, **options):
        return end(record, command, deliver=self.deliver, pause=lambda _: None, **options)

    def hit(self) -> set[int]:
        return {pid for pid, _ in self.sent}


@pytest.fixture
def computer():
    made = Computer()
    yield made
    assert not made.hit() & made.strangers, "a program of the owner got a signal"


def _command(computer: Computer, record: Record, name: str) -> Program:
    started: list[Program] = []

    def start() -> int:
        started.append(computer.run(computer.first.unique, above=computer.first.pid, session=0))
        return started[0].pid

    assert record.start(name, start) == started[0]
    return started[0]


def test_a_command_is_ended_with_all_it_started_and_nothing_else(computer):
    record = Record(computer, computer.first)
    one, other = _command(computer, record, "one"), _command(computer, record, "other")
    child = computer.run(one.unique, above=one.pid)
    record.look()
    grandchild = computer.run(child.unique, above=child.pid)
    del computer.list[child.pid]  # it has ended, but the system still has it as the parent
    record.look()
    computer.ended(child, one)
    assert computer.list[grandchild.pid].parent == LAUNCHD
    assert record.commands() == {"one", "other"}
    assert computer.end(record, "one") == []
    assert computer.hit() == {grandchild.pid}
    assert record.commands() == {"other"} and other.pid in computer.list


def test_all_of_a_session_is_ended_and_the_deaf_are_forced(computer):
    record = Record(computer, computer.first)
    one, other = _command(computer, record, "one"), _command(computer, record, "other")
    computer.deaf.add(other.pid)
    assert computer.end(record) == []
    assert computer.sent == [(one.pid, signal.SIGCONT), (one.pid, signal.SIGTERM), (other.pid, signal.SIGCONT),
                             (other.pid, signal.SIGTERM), (other.pid, signal.SIGKILL)]
    assert computer.first.pid in computer.list


def test_a_command_that_is_held_goes_on_before_it_is_asked_to_end(computer):
    record = Record(computer, computer.first)
    held = _command(computer, record, "render")
    computer.held.add(held.pid)
    assert computer.end(record, "render") == []
    assert computer.sent == [(held.pid, signal.SIGCONT), (held.pid, signal.SIGTERM)]  # it never had to be forced


def test_a_pid_that_changes_hands_between_two_signals_gets_no_second_one(computer):
    record = Record(computer, computer.first)
    mine = _command(computer, record, "one")

    def deliver(pid: int, number: int) -> None:
        computer.sent.append((pid, number))
        computer.list[pid] = mine._replace(unique=mine.unique + 1000, parent=LAUNCHD)

    assert send(record, [mine], force=False, deliver=deliver) == 0
    assert computer.sent == [(mine.pid, signal.SIGCONT)]


def test_every_program_of_the_owner_looks_like_a_match(computer):
    """What happened on 2026-12-30: a check said yes to programs of the owner. A yes makes nobody ours."""
    record = Record(computer, computer.first)
    mine = _command(computer, record, "one")
    assert computer.end(record, confirm=lambda _: True) == []
    assert computer.hit() == {mine.pid}
    computer.sent.clear()
    assert computer.end(record, confirm=lambda _: True) == [] and computer.sent == []


def test_a_no_leaves_even_our_own_running(computer):
    record = Record(computer, computer.first)
    mine = _command(computer, record, "one")
    assert computer.end(record, confirm=lambda _: False) == [mine]
    assert computer.sent == []


def test_a_program_without_proof_stays(computer):
    record = Record(computer, computer.first)
    one = _command(computer, record, "one")
    between = computer.run(one.unique, session=0)
    lost = computer.run(between.unique, session=between.pid)
    computer.ended(between)  # before anyone looked, so nothing says whose child ``lost`` is, nor whose session that was
    assert computer.end(record) == []
    assert computer.hit() == {one.pid} and lost.pid in computer.list


@pytest.mark.parametrize("change", [
    {"unique": 9_000_000, "parent": LAUNCHD}, {"unique": 9_000_000, "parent": 300, "started": BEGAN + 77_777},
    {"started": BEGAN + 77_777, "parent": LAUNCHD}, {"unique": 300, "parent": LAUNCHD, "started": BEGAN - 5}])
def test_a_pid_that_was_given_to_a_stranger_gets_nothing(computer, change):
    record = Record(computer, computer.first)
    one = _command(computer, record, "one")
    held = record.programs()
    computer.list[one.pid] = one._replace(**change)
    computer.strangers.add(one.pid)
    assert send(record, held, force=True, deliver=computer.deliver) == 0
    assert computer.end(record) == [] and computer.end(record, look=False) == [] and computer.sent == []


@pytest.mark.parametrize("pid", [0, 1, -1, -500, "self", "parent", "first", "above"])
def test_a_record_with_a_pid_that_cannot_be_ours_ends_nobody(computer, pid):
    """The rest of such a record isn't believed either."""
    grandparent = computer.add(77, 41, LAUNCHD, above=1, started=BEGAN - 850)
    computer.strangers.add(77)
    computer.list[os.getppid()] = computer.list[os.getppid()]._replace(above=grandparent.pid)
    known = {"self": os.getpid(), "parent": os.getppid(), "first": computer.first.pid, "above": 77}
    good = computer.run(computer.first.unique)
    bad = Program(known.get(pid, pid), 8_000_000, computer.first.unique, BEGAN + 9_000, 1, 1)
    computer.list[bad.pid] = bad
    computer.strangers.add(bad.pid)
    record = Record(computer, computer.first, [good, bad])
    for force in (False, True):
        assert send(record, record.programs(), force=force, deliver=computer.deliver) == 0
    assert computer.sent == []


@pytest.mark.parametrize("change", [{"started": BEGAN - 1}, {"unique": 900}])
def test_a_record_with_a_program_older_than_the_session_ends_nobody(computer, change):
    good, old = computer.run(computer.first.unique), computer.run(computer.first.unique)._replace(**change)
    computer.list[old.pid] = old
    record = Record(computer, computer.first, [good, old])
    assert send(record, record.programs(), force=True, deliver=computer.deliver) == 0 and computer.sent == []


def test_a_program_outside_the_record_stops_the_whole_round(computer):
    record = Record(computer, computer.first)
    one = _command(computer, record, "one")
    everyone = [one, *(program for program in computer.programs() if program.pid in computer.strangers)]
    assert send(record, everyone, force=True, deliver=computer.deliver) == 0 and computer.sent == []


def test_without_an_answer_nobody_is_ended(computer, monkeypatch):
    record = Record(computer, computer.first)
    _command(computer, record, "one")
    monkeypatch.setattr(computer, "programs", list)
    with pytest.raises(NoAnswer):
        computer.end(record)
    monkeypatch.setattr(computer, "ask", lambda _: None)
    assert send(record, record.programs(), force=True, deliver=computer.deliver) == 0
    assert computer.end(record, look=False) == [] and computer.sent == []


@pytest.mark.parametrize("answer", [{"parent": 0}, {"unique": 0}, {"unique": 0, "parent": 0}, {"started": 0}])
def test_broken_answers_make_nobody_ours(computer, answer, monkeypatch):
    record = Record(computer, computer.first)
    list_ = computer.programs()
    own = computer.list[os.getpid()]
    monkeypatch.setattr(computer, "programs", lambda: [own, *(one._replace(**answer) for one in list_)])
    record.look()
    assert record.programs() == [] and computer.end(record) == []


def test_a_command_that_ended_at_once_or_is_not_our_child_is_not_taken_in(computer):
    record = Record(computer, computer.first)
    assert record.start("gone", lambda: 999_999) is None
    assert record.start("stranger", lambda: 100_005) is None
    assert record.programs() == [] and record.commands() == set()


def test_a_saved_record_takes_in_nobody_new(computer):
    mine = computer.run(computer.first.unique)
    later = computer.run(mine.unique)
    record = Record(computer, computer.first, [mine])
    del computer.list[computer.first.pid]
    assert computer.end(record, look=False) == []
    assert computer.hit() == {mine.pid} and later.pid in computer.list


def _orphan(computer: Computer, one: Program) -> Program:
    """As with ``(server &)``: started by a program that ended at once, and so did the command."""
    between = computer.run(one.unique, session=one.pid)
    left = computer.run(between.unique, session=one.pid)
    computer.ended(between, one)
    return left


def test_a_session_that_a_command_began_is_proof_too(computer):
    record = Record(computer, computer.first)
    one = _command(computer, record, "one")
    left = _orphan(computer, one)
    record.look()
    assert [program.pid for program in record.programs("one")] == [left.pid]
    assert computer.end(record) == [] and computer.hit() == {left.pid}


def test_an_empty_session_proves_nothing_any_more(computer):
    record = Record(computer, computer.first)
    one = _command(computer, record, "one")
    left = _orphan(computer, one)
    record.look()
    computer.ended(left)
    record.look()
    stranger = computer.add(one.pid, 6_000_000, LAUNCHD, above=1, started=BEGAN + 90_000, session=0)
    his = computer.run(stranger.unique, session=one.pid)
    computer.strangers |= {stranger.pid, his.pid}
    for gone in ((), (stranger,)):  # also when the one that began it has ended
        computer.ended(*gone)
        assert computer.end(record) == [] and computer.sent == []


def test_a_session_number_of_a_stranger_is_not_ours(computer):
    """Taken between two looks, and held by its new owner."""
    record = Record(computer, computer.first)
    one = _command(computer, record, "one")
    stranger = computer.add(one.pid, 6_000_000, LAUNCHD, above=1, started=BEGAN + 90_000, session=0)
    old = computer.add(150_000, 700, 699, above=1, started=BEGAN - 9, session=one.pid)
    his = computer.run(stranger.unique, session=one.pid)
    computer.strangers |= {stranger.pid, his.pid, old.pid}
    assert computer.end(record) == [] and computer.sent == []


def test_after_a_time_without_looking_a_session_number_proves_nothing(computer):
    """This process was stopped for minutes, say. In that time the number may have gone to a stranger, who has ended too."""
    at = [0.0]
    record = Record(computer, computer.first, clock=lambda: at[0])
    one = _command(computer, record, "one")
    record.look()
    his = _orphan(computer, one)
    computer.strangers.add(his.pid)
    at[0] = 60.0
    assert computer.end(record) == [] and computer.sent == []


def test_a_program_that_starts_while_the_list_is_made_is_not_lost(computer, monkeypatch):
    record = Record(computer, computer.first)
    one = _command(computer, record, "one")
    real, late = computer.programs, []

    def programs() -> list[Program]:
        if late:
            return real()
        late.append(computer.run(one.unique, session=one.pid))
        computer.ended(one)
        return [program for program in real() if program.pid != late[0].pid]

    monkeypatch.setattr(computer, "programs", programs)
    record.look()
    assert [program.pid for program in record.programs("one")] == [late[0].pid]


@pytest.mark.parametrize("seed", range(120))
def test_any_order_of_starts_and_ends_hits_only_what_we_started(computer, seed):
    """Random programs come, go, lose their parent and get pids that were used before."""
    chance = random.Random(seed)
    record, ours, commands = Record(computer, computer.first), set(), 0
    for _ in range(150):
        what = chance.random()
        mine = [program for program in computer.programs() if program.unique in ours]
        others = [program for program in computer.programs() if program.unique not in ours and program.pid > 100_000]
        if what < 0.2:
            commands += 1
            ours.add(_command(computer, record, f"c{commands % 4}").unique)
        elif what < 0.5 and mine:
            parent = chance.choice(mine)
            ours.add(computer.run(parent.unique, above=parent.pid, session=chance.choice([0, parent.session])).unique)
        elif what < 0.65:
            parent = chance.choice(others)
            if parent.pid != computer.first.pid:
                computer.strangers.add(computer.run(parent.unique, above=parent.pid, session=parent.session).pid)
        elif what < 0.85 and mine:
            gone = chance.choice(mine)
            computer.ended(gone)
            taken = any(program.session == gone.pid for program in computer.programs())  # then the system keeps the number
            if not taken and chance.random() < 0.5:  # a program of the owner gets its pid
                computer.next += 1
                computer.add(gone.pid, computer.next, LAUNCHD, above=1, started=BEGAN + computer.next, session=0)
        elif what < 0.95:
            record.look()
        else:
            before = {program.pid for program in computer.programs() if program.unique in ours}
            computer.sent.clear()
            computer.end(record, chance.choice([None, "c1", "c2"]))
            assert computer.hit() <= before
    before = {program.pid for program in computer.programs() if program.unique in ours}
    computer.sent.clear()
    computer.end(record)
    assert computer.hit() <= before
    computer.strangers -= before  # a pid can have been a stranger's once and ours later


# --- the end of a session, with the parts that OMA's own process has


class FakeSystem:
    """Says of every program of the owner that it is closed in in our session, as the kernel did when a file was missing."""

    def __init__(self, computer: Computer) -> None:
        self.computer, self.yes = computer, True

    def table(self) -> Computer:
        return self.computer

    def boot(self) -> str:
        return "this start"

    def local_ports(self) -> SimpleNamespace:
        return SimpleNamespace(hold=lambda ports: tuple(ports), free=lambda ports: None)

    def holds(self, folder: Path, pid: int) -> bool:
        return self.yes


@pytest.fixture
def builder(computer, monkeypatch, tmp_path):
    settings = SimpleNamespace(session_files=tmp_path, gate_port=1, proxy_port=2)
    made = box_module.Builder(settings, FakeSystem(computer))
    monkeypatch.setattr(box_module, "end", partial(end, deliver=computer.deliver, pause=lambda _: None))
    monkeypatch.setattr(saved, "spawn_context_thread", lambda work, name: SimpleNamespace(start=lambda: None))
    return made


PORTS = saved.Ports((40001, 40002), (20000, 20001))


def _box(computer: Computer, folder: Path, *, ends: bool) -> SimpleNamespace:
    folder.mkdir()
    watch = saved.Watch(computer, computer.first.pid, folder, PORTS, "this start", Bounds(1000, 100), lambda *_: None)
    channel = SimpleNamespace(close=lambda: ends, reap=lambda: None)
    return SimpleNamespace(folder=folder, watch=watch, channel=channel, ports=PORTS, gate=SimpleNamespace(stop=list))


def test_the_end_of_a_session_when_every_program_looks_closed_in(computer, builder, tmp_path):
    computer.strangers.discard(computer.first.pid)
    box = _box(computer, tmp_path / "s", ends=False)
    one = box.watch.start("one", computer.run(computer.first.unique).pid)
    child = computer.run(one.unique)
    assert builder.remove(box) is False  # the strangers "are" closed in and run on, so its folder stays
    assert computer.hit() == {computer.first.pid, one.pid, child.pid} and box.folder.is_dir()


def test_the_end_of_a_session_when_the_system_says_no_to_all(computer, builder, tmp_path):
    box = _box(computer, tmp_path / "s", ends=False)
    box.watch.start("one", computer.run(computer.first.unique).pid)
    builder._system.yes = False
    assert builder.remove(box) is True and computer.sent == []


def test_a_session_of_a_dead_run_is_ended_by_its_record(computer, builder, tmp_path):
    computer.strangers.discard(computer.first.pid)
    box = _box(computer, tmp_path / "s", ends=False)
    one = box.watch.start("one", computer.run(computer.first.unique).pid)
    box.watch._looked()
    later = computer.run(one.unique)  # after the last time it was saved
    held = []
    builder._gates.hold = builder._local.hold = lambda ports: held.append(ports) or ports
    assert builder.remove_left(box.folder) is False
    assert computer.hit() == {computer.first.pid, one.pid} and later.pid in computer.list
    assert held == list(PORTS)  # what still runs may listen there


def _builds(computer: Computer, builder, monkeypatch, tmp_path) -> list[str]:
    """The real ``build`` with a sandbox that isn't real. Returns what happens to it."""
    did: list[str] = []
    channel = SimpleNamespace(pid=computer.first.pid, close=lambda: did.append("close"), reap=lambda: did.append("reap"),
                              wait_ready=lambda: None)
    system, gate = builder._system, SimpleNamespace(ports=PORTS.gate, stop=lambda: did.append("no way out") or [])
    builder._local.take, builder._gates.open = lambda lost: PORTS.local, lambda token: gate
    system.folders, system.closed_in, system.yes = tuple, lambda *_: [], False
    monkeypatch.setattr(builder, "_tools", lambda: ({"python": Path(sys.executable)}, []))
    monkeypatch.setattr(builder, "_commands", lambda *_: None)
    monkeypatch.setattr(builder, "_environment", lambda *_: {})
    monkeypatch.setattr(builder._settings, "ca_file", tmp_path, raising=False)
    monkeypatch.setattr(box_module, "Channel", lambda *_: did.append("start") or channel)
    return did


def test_a_session_that_lost_a_port_while_it_started_does_not_start(computer, builder, monkeypatch, tmp_path):
    did = _builds(computer, builder, monkeypatch, tmp_path)
    builder._local.take = lambda lost: lost() or PORTS.local  # there is no sandbox yet that could be closed
    with pytest.raises(SandboxError, match="network of this Mac changed"):
        builder.build(tmp_path / "s", SimpleNamespace(web_token="t", mounts=()))
    assert did == ["start", "no way out", "close", "reap"] and not (tmp_path / "s").exists()


@pytest.mark.parametrize("part", ["_tools", "_local.take"])
def test_a_session_that_does_not_start_says_the_real_reason(computer, builder, monkeypatch, tmp_path, part):
    _builds(computer, builder, monkeypatch, tmp_path)

    def fail(*_):
        raise OSError(24, "Too many open files")

    owner, _, name = part.rpartition(".")
    setattr(getattr(builder, owner) if owner else builder, name, fail)
    with pytest.raises(SandboxError) as error:
        builder.build(tmp_path / "s", SimpleNamespace(web_token="t", mounts=()))
    assert error.value.reason == "This session could not be started: Too many open files."


@pytest.mark.parametrize("fails", ["Bounds.of_this_mac", "Watch", "Box"])
def test_a_sandbox_that_runs_already_ends_when_its_session_fails(computer, builder, monkeypatch, tmp_path, fails):
    did = _builds(computer, builder, monkeypatch, tmp_path)

    def fail(*_, **__):
        raise RuntimeError("can't start new thread")

    monkeypatch.setattr(f"{box_module.__name__}.{fails}", fail)
    freed = _freed(builder)
    with pytest.raises(RuntimeError, match="new thread"):
        builder.build(tmp_path / "s", SimpleNamespace(web_token="t", mounts=()))
    assert did == ["start", "no way out", "close", "reap"]
    assert freed == [*PORTS.gate, *PORTS.local] and not (tmp_path / "s").exists() and computer.sent == []


def _freed(builder) -> list[int]:
    freed: list[int] = []
    builder._gates.free = builder._local.free = freed.extend
    return freed


def test_a_session_that_is_removed_again_frees_no_port_again(computer, builder, tmp_path):
    """Its renewal failed, so the next command removes it once more. By then its ports can be another session's."""
    box, freed = _box(computer, tmp_path / "s", ends=True), _freed(builder)
    builder._system.yes = False
    assert builder.remove(box) is True and freed == [*PORTS.gate, *PORTS.local]
    assert builder.remove(box) is True and freed == [*PORTS.gate, *PORTS.local]


@pytest.mark.parametrize("again", ["remove", "remove_left"])
def test_the_ports_of_a_session_come_free_when_its_last_program_has_ended(computer, builder, tmp_path, again):
    computer.strangers.discard(computer.first.pid)
    box, freed = _box(computer, tmp_path / "s", ends=False), _freed(builder)
    builder._gates.hold = builder._local.hold = lambda ports: ()  # this process holds them already
    assert builder.remove(box) is False and builder.remove(box) is False and freed == []
    builder._system.yes = False
    assert (builder.remove(box) if again == "remove" else builder.remove_left(box.folder)) is True
    assert freed == [*PORTS.gate, *PORTS.local]


def test_the_ports_of_a_dead_run_that_a_session_has_now_stay_its(computer, builder, tmp_path):
    box, freed = _box(computer, tmp_path / "s", ends=False), _freed(builder)
    builder._system.yes = False
    builder._gates.hold, builder._local.hold = tuple, lambda ports: ports[1:]
    assert builder.remove_left(box.folder) is True and freed == [*PORTS.gate, PORTS.local[1]]


def test_a_program_that_the_system_could_only_half_describe_does_not_spoil_the_record(computer, builder, tmp_path):
    """It ended while the system was asked for it, so its session is 0."""
    computer.strangers.discard(computer.first.pid)
    box = _box(computer, tmp_path / "s", ends=False)
    one = box.watch.start("one", computer.run(computer.first.unique).pid)
    half = computer.run(one.unique)
    computer.list[half.pid] = half._replace(session=0)
    box.watch.record.look()
    box.watch._looked()
    assert half.unique in {row[1] for row in json.loads((box.folder / "programs.json").read_text())["programs"]}
    builder._gates.hold = tuple
    builder.remove_left(box.folder)
    assert {computer.first.pid, one.pid} <= computer.hit()


@pytest.mark.parametrize("damage", [
    None, "", "[]", "{}", '{"boot": "this start"}', '{"boot": "this start", "ports": {"gate": [], "local": []}, "first": [1], "programs": []}',
    '{"boot": "this start", "ports": {"gate": [], "local": []}, "first": [1, 1, 1, 1, 1, 1], "programs": [[0, 0, 0, 0, 0, 0]]}',
    '{"boot": "this start", "ports": {"gate": [], "local": []}, "first": [1, 1, 1, 1, 1, 1], "programs": [[7, 7, 1, 1, 1, -1]]}',
    '{"boot": "this start", "ports": {"gate": [], "local": []}, "first": [1, 1, 1, 1, 1, 1], "programs": [[7, 0, 1, 1, 1, 0]]}',
    '{"boot": "this start", "ports": {"gate": [], "local": []}, "first": [1, 1, 1, 1, 1, 1], "programs": "all"}'])
def test_a_missing_or_broken_record_ends_nobody(computer, builder, tmp_path, damage):
    folder = tmp_path / "s"
    folder.mkdir()
    if damage is not None:
        (folder / "programs.json").write_text(damage)
    builder.remove_left(folder)
    assert computer.sent == []


def test_a_record_from_before_the_computer_started_anew_ends_nobody(computer, builder, tmp_path):
    box = _box(computer, tmp_path / "s", ends=False)
    box.watch.start("one", computer.run(computer.first.unique).pid)
    box.watch._looked()
    builder._gates.hold = tuple
    for boot in ("another start", ""):
        builder._system.boot = lambda boot=boot: boot
        builder.remove_left(box.folder)
    assert computer.sent == []


def test_a_record_that_names_every_program_of_the_owner_ends_nobody(computer, builder, tmp_path):
    folder = tmp_path / "s"
    folder.mkdir()
    everyone = Record(computer, computer.first, computer.programs(), whole=True)
    saved.save(folder, everyone, saved.Ports(), "this start")
    builder.remove_left(folder)
    assert computer.sent == []


@pytest.mark.platforms("macos")
@pytest.mark.parametrize("missing", [("of-this-session",), ("of-nobody",), ("of-this-session", "of-nobody"), ()])
def test_a_missing_mark_file_is_a_no(tmp_path, monkeypatch, missing):
    """The kernel says "refused" to everyone for a file that isn't there. That was taken as a yes on 2026-12-30."""
    from plugins.oma_session_sandbox.desktop import seatbelt

    for name in ("of-this-session", "of-nobody"):
        if name not in missing:
            (tmp_path / name).touch()
    monkeypatch.setattr(seatbelt, "_asked", lambda pid, path: 1 if path is None or path.name == "of-nobody" else 0)
    assert seatbelt.Seatbelt().holds(tmp_path, 4_000) is (not missing)
    assert not seatbelt.Seatbelt().holds(tmp_path, 1) and not seatbelt.Seatbelt().holds(tmp_path, 0)


@pytest.mark.platforms("macos")
def test_no_program_that_runs_now_is_closed_in_in_a_session_of_ours(tmp_path):
    """The real question to the real kernel, about every program of this user. It only reads."""
    from plugins.oma_session_sandbox.desktop import seatbelt

    system = seatbelt.Seatbelt()
    everyone = system.table().programs()
    assert os.getpid() in {program.pid for program in everyone} and system.boot()
    for made in ((), ("of-this-session",), ("of-nobody",), ("of-this-session", "of-nobody")):
        folder = tmp_path / "-".join(("s", *made))
        folder.mkdir()
        for name in made:
            (folder / name).touch()
        assert [program.pid for program in everyone if system.holds(folder, program.pid)] == []


# --- a session that uses too much


def _bounded(computer: Computer, builder, folder: Path) -> SimpleNamespace:
    """As ``Builder.build`` makes it, with room for 1000 bytes and 100 programs."""
    box, said = _box(computer, folder, ends=True), {}
    box.channel.explain = lambda commands, why: said.update(dict.fromkeys(commands, why))
    box.watch._end = lambda commands, why: builder._stop(box, commands, why)
    box.said = said
    return box


def test_a_session_with_too_much_memory_ends_its_own_commands_and_nothing_else(computer, builder, tmp_path):
    box = _bounded(computer, builder, tmp_path / "s")
    one, two = (box.watch.start(name, computer.run(computer.first.unique, session=0).pid) for name in ("one", "two"))
    child = computer.run(one.unique)
    computer.uses = dict.fromkeys(computer.strangers, 10**9) | {one.pid: 200, two.pid: 200, child.pid: 100}  # the owner's count for nothing
    computer.uses[computer.first.pid] = 0
    box.watch.record.look()
    assert box.watch._looked() == saved._NEAR_S  # it uses much more than at the last look
    assert box.watch._looked() == LATER_S and not computer.sent
    computer.uses[child.pid] = 101
    assert box.watch._looked() == saved._NEAR_S and not computer.sent  # more than half: OMA looks more often
    computer.uses[child.pid] = 601
    computer.deaf.add(child.pid)
    assert box.watch._looked() == SOON_S
    assert computer.hit() == {one.pid, two.pid, child.pid} and (child.pid, signal.SIGKILL) in computer.sent
    assert computer.first.pid in computer.list  # the session goes on
    assert set(box.said) == {"one", "two"} and "GB of memory together" in box.said["one"] and "\n" not in box.said["one"]


def test_a_session_with_too_many_programs_ends_them(computer, builder, tmp_path):
    box = _bounded(computer, builder, tmp_path / "s")
    one = box.watch.start("one", computer.run(computer.first.unique, session=0).pid)
    many = {computer.run(one.unique).pid for _ in range(98)}
    box.watch.record.look()
    assert box.watch._looked() == saved._NEAR_S and not computer.sent  # 100 with the first one
    many.add(computer.run(one.unique).pid)
    box.watch.record.look()
    box.watch._looked()
    assert computer.hit() == many | {one.pid} and "more than 100 programs" in box.said["one"]


def test_a_session_that_uses_too_much_without_a_command_is_left(computer, builder, tmp_path):
    box = _bounded(computer, builder, tmp_path / "s")
    computer.uses[computer.first.pid] = 10**9
    box.watch._looked()
    assert not computer.sent and not box.said


def test_when_nobody_answers_a_session_that_uses_too_much_is_left(computer, builder, tmp_path):
    box = _bounded(computer, builder, tmp_path / "s")
    one = box.watch.start("one", computer.run(computer.first.unique).pid)
    computer.uses[one.pid], computer.programs = 1001, list
    box.watch._looked()
    assert not computer.sent


@pytest.mark.platforms("macos")
def test_the_bounds_of_this_mac():
    bounds = Bounds.of_this_mac()
    assert 1 << 30 <= bounds.memory <= 4 << 30 and 100 < bounds.programs <= 2048
    assert bounds.broken(bounds.memory, bounds.programs) is None
    assert "more than 4 GB" in Bounds(4 << 30, 9).broken((4 << 30) + 1, 1) and "1.5 GB" in Bounds(3 << 29, 9).broken(4 << 30, 1)


@pytest.mark.parametrize("memory, most", [(None, 4 << 30), (2 << 30, 3 << 29), (64 << 30, 4 << 30)])
def test_the_bounds_follow_the_memory_of_this_mac(monkeypatch, memory, most):
    monkeypatch.setattr(bounds_module, "ram_total_bytes", lambda: memory)
    monkeypatch.setattr(bounds_module, "_number", lambda name: 0)
    assert Bounds.of_this_mac() == Bounds(most, 2048)


def test_a_command_keeps_its_pass_for_a_program_that_nobody_has_seen_yet(computer, tmp_path):
    watch = _box(computer, tmp_path / "s", ends=True).watch
    one = watch.start("one", computer.run(computer.first.unique).pid)
    browser = computer.run(one.unique)
    watch.record.look()
    late = computer.run(one.unique)  # started right before the command ended
    computer.began = {one.pid: {b"HOME=/a"}, browser.pid: {b"HOME=/a"}, late.pid: {b"OMA_COMMAND=one"}}
    assert not watch.let_go("one")
    computer.list.pop(os.getpid())  # the system doesn't list what runs
    assert not watch.let_go("one")


def test_nothing_is_written_into_the_folder_of_a_session_that_has_ended(computer, monkeypatch, tmp_path):
    """The next session may get the same folder, and its record must be its own."""
    watch = _box(computer, tmp_path / "s", ends=True).watch
    writes, go_on, did = threading.Event(), threading.Event(), []
    monkeypatch.setattr(saved, "save", lambda *_: (writes.set(), go_on.wait(10), did.append("wrote")))
    watch.start("one", computer.run(computer.first.unique).pid)
    look = threading.Thread(target=watch._looked)
    look.start()
    assert writes.wait(10)
    close = threading.Thread(target=lambda: (watch.close(), did.append("closed")))
    close.start()
    close.join(0.2)
    go_on.set()
    for thread in (look, close):
        thread.join(10)
    assert did == ["wrote", "closed"] and watch._looked() == 0


def test_what_a_command_left_without_its_pass_no_longer_counts_as_that_command(computer, tmp_path):
    watch = _box(computer, tmp_path / "s", ends=True).watch
    one = watch.start("one", computer.run(computer.first.unique).pid)
    child = computer.run(one.unique)
    watch.record.look()
    computer.began = {one.pid: {b"OMA_COMMAND=one"}, child.pid: {b"HOME=/a"}}
    assert not watch.let_go("one")
    computer.ended(one)
    watch.record.look()
    assert watch.let_go("one")  # a browser that stays open
    computer.began[child.pid] = {b"OMA_COMMAND=one"}
    assert not watch.let_go("one")
    computer.began = {}  # the system doesn't say
    assert not watch.let_go("one") and not watch.let_go("nothing left")
