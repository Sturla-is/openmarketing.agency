"""Runs the agents' commands so that the owner hardly notices them.

One render, or other heavy command, runs at a time, at the lowest priority. All of OMA's work together gets half of the
computer, or what the owner chose in the settings. A process has no setting for that on macOS, so the governor counts the CPU time the commands use and
freezes them for some hundredths of a second when they are ahead. A frozen command loses nothing: it goes on where it was.

``guard`` knows every process before the first freeze, so nothing stays frozen when the governor ends in any way.

Only a process that OMA started is ever touched: the one a command file names by number and start time, which leads a
process group of its own, and what it started. Any doubt means that the process isn't ours: it runs on, and the log says so.
"""

from __future__ import annotations

import logging
import os
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field

from hermes_cli.oma_desktop.files import Command, Item, Reason, State, StateFolder
from hermes_cli.oma_desktop.guard import Guard
from hermes_cli.oma_desktop.machine import Machine, Process, Seen
from hermes_cli.oma_desktop.renders import is_recording, is_render

logger = logging.getLogger(__name__)

_SMALLEST_SHARE = 0.2  # of OMA's share: what commands get when the agents themselves use it all
_FAST, _SLOW = 0.04, 0.5  # seconds between two looks, with and without work to slow down
_SCAN = 0.5  # seconds between two looks at which processes there are
_RENDER_STARTS = 2.0  # CPU seconds: reading a video's length or cutting one sound never waits for a turn
_SLICE = 5.0  # seconds of running over which steady work is judged
_BUSY, _IDLE = 0.7, 0.05  # CPUs
_BUSY_SLICES, _IDLE_SLICES = 4, 6
_SAME_START = 0.002  # seconds: the command file has the system's own time, perhaps rounded
_KEPT = 60.0  # seconds a command's held time stays after its end: its caller still reads its output against the limit


@dataclass(slots=True)
class _Job:
    command: Command
    members: set[Process] = field(default_factory=set)
    used: float = 0.0  # CPU seconds of all members at the last look
    spent: float = 0.0  # since it began, or since it was last idle
    render: bool = False
    recording: bool = False  # now, as a command can film and then cut the film
    heavy: bool = False
    frozen: bool = False
    on_hold: bool = False  # frozen until something changes, not for a moment
    began: bool = False  # it has had its turn
    held: float = 0.0
    renders: set[Process] = field(default_factory=set)  # those of its members that make the video
    lowered: set[Process] = field(default_factory=set)
    slice_used: float = 0.0
    slice_time: float = 0.0
    busy: int = 0
    idle: int = 0

    def add(self, used: float, passed: float) -> None:
        self.spent += used
        if self.frozen:
            self.held += passed
            return
        self.slice_used += used
        self.slice_time += passed
        if self.slice_time >= _SLICE:
            cpus = self.slice_used / self.slice_time
            self.busy = self.busy + 1 if cpus >= _BUSY else 0
            self.idle = self.idle + 1 if cpus < _IDLE else 0
            self.slice_used = self.slice_time = 0.0

    def judge(self) -> None:
        if self.recording:  # what it does before and after may wait for a turn, the recording itself never does
            self.heavy = self.began = False
        elif self.heavy and self.idle >= _IDLE_SLICES:  # a server that was built and now waits: free the turn
            self.heavy = self.began = False
            self.spent = 0.0
        elif not self.heavy and (self.render and self.spent >= _RENDER_STARTS or self.busy >= _BUSY_SLICES):
            self.heavy, self.idle = True, 0


class Budget:
    """CPU seconds the commands may still use. It fills with time and holds a fifth of a second's worth."""

    def __init__(self, cpus: float) -> None:
        self.cpus = cpus
        self.left = 0.0
        self.short = False

    def pass_time(self, passed: float, used: float, taken: float) -> None:
        """``taken``: CPU seconds of the agents and of live recordings, which nothing slows down. The commands get the rest."""
        gain = max(self.cpus * passed - taken, self.cpus * passed * _SMALLEST_SHARE)
        self.left = max(-self.cpus, min(self.left + gain - used, self.cpus / 5))
        self.short = self.left < (self.cpus / 20 if self.short else 0)

    @property
    def far_behind(self) -> bool:
        return self.left < -self.cpus / 2


class Governor:
    def __init__(self, folder: StateFolder, machine: Machine, guard: Guard, *,
                 app: int | None = None, clock: Callable[[], float] = time.monotonic) -> None:
        self._folder, self._machine, self._guard, self._clock = folder, machine, guard, clock
        self._app = os.getppid() if app is None else app  # its other processes count too
        self._jobs: dict[str, _Job] = {}
        self._refused: set[str] = set()
        self._any_frozen = False  # perhaps
        self._turn: str | None = None
        self._budget = Budget(machine.cores * folder.cpu_share())
        self._others, self._others_used = 0.0, dict[Process, float]()
        self._paused, self._battery, self._full = False, False, False
        self._start_now: frozenset[str] = frozenset()
        self._looked = self._scanned = clock()
        _, self._before, self._held = folder.activity()  # a governor that ended left its count and whose turn it was
        self._listed = dict.fromkeys(self._held, self._looked)  # when each command was last seen in the folder
        self._written: float | None = None
        self._shown: list[tuple] = []
        self._saved: dict[str, float] | None = {}  # `None` when the last write failed
        self._scan(self._looked)

    def run(self, stopping: Callable[[], bool]) -> None:
        try:
            while not stopping():
                time.sleep(self.step())
        finally:
            self.close()

    def close(self) -> None:
        for job in self._jobs.values():
            self._let_run(job)
        self._save([])
        self._guard.close()

    def step(self) -> float:
        """One look. The answer is how long to wait for the next one."""
        now = self._clock()
        passed, self._looked = min(now - self._looked, 1.0), now
        if now - self._scanned >= _SCAN:
            self._scan(now)
        used, taken = 0.0, self._others * passed
        for job in self._jobs.values():
            total = sum(self._machine.cpu_seconds(process.pid) for process in job.members)
            now_used, job.used = max(0.0, total - job.used), total
            job.add(now_used, passed)
            job.judge()
            if job.recording:
                taken += now_used
            else:
                used += now_used
        self._budget.pass_time(passed, used, taken)
        holds = self._holds()
        for name, job in self._jobs.items():
            if job.heavy:
                self._lower(job)
            held = holds.get(name) is not None
            self._set(job, not job.recording and (held or self._must_slow(name, job)))
            job.on_hold = job.on_hold or held and job.frozen
        self._write(now, holds)
        return _FAST if self._budget.short or (self._turn and not holds.get(self._turn)) else _SLOW

    # --- who may run
    def _holds(self) -> Mapping[str, tuple[State, Reason] | None]:
        """For each heavy command why it waits, or ``None`` for the one that runs."""
        reasons: dict[str, tuple[State, Reason] | None] = {}
        for name, job in self._jobs.items():
            if job.heavy:
                reasons[name] = self._reason(name, job)
        free = [name for name, reason in reasons.items() if reason is None]
        if self._turn not in free and not (self._paused and self._turn in reasons):
            self._turn = min(free, key=self._order, default=None)
        for name in free:
            if name == self._turn:
                self._jobs[name].began = True
            else:
                reasons[name] = ("waiting", "queue")
        return reasons

    def _reason(self, name: str, job: _Job) -> tuple[State, Reason] | None:
        if self._paused:
            return "paused", "user"
        if self._battery and job.render and name not in self._start_now:
            return "waiting", "battery"
        if self._full and not job.began:
            return "waiting", "memory"
        return None

    def _order(self, name: str) -> tuple[bool, bool, float]:
        before = self._before.get(name, {}).get("state") == "running"
        return not before, name not in self._start_now, self._jobs[name].command.started

    def _must_slow(self, name: str, job: _Job) -> bool:
        """The render gives way first. Small commands do only when that isn't enough."""
        if name == self._turn or self._turn is None:
            return self._budget.short
        return self._budget.short and self._budget.far_behind

    # --- what there is
    def _scan(self, now: float) -> None:
        passed, self._scanned = now - self._scanned, now
        if not self._guard.beat():
            self._let_all_run()
        self._paused, self._battery = self._folder.paused(), self._folder.battery_low()
        self._start_now = self._folder.start_now()
        self._budget.cpus = self._machine.cores * self._folder.cpu_share()
        try:
            self._full = self._machine.memory().pressure == "critical"
        except OSError:
            logger.debug("The system did not tell its memory, so the last answer stays.", exc_info=True)
        seen = self._machine.processes()
        if not seen:  # no answer either: what is known stays, also what is frozen
            return
        children: dict[int, list[int]] = {}
        for pid, process in seen.items():
            children.setdefault(process.parent, []).append(pid)
        commands = self._folder.commands()
        listed = {command.id for command in commands}
        self._listed = {name: when for name, when in (self._listed | dict.fromkeys(listed, now)).items() if now - when <= _KEPT}
        self._refused &= listed
        for command in commands:
            job = self._jobs.get(command.id)
            if job:
                job.command = command
            elif new := self._found(command, seen, children):
                self._jobs[command.id] = new
        for name, job in list(self._jobs.items()):
            self._refresh(job, seen, children)
            if not job.members:  # also when its file is gone: what it left in the background still counts
                del self._jobs[name]
        self._guard.forget({process for job in self._jobs.values() for process in job.members})
        self._count_others(passed, seen, children)

    def _found(self, command: Command, seen: Mapping[int, Seen], children: Mapping[int, list[int]]) -> _Job | None:
        root = seen.get(command.pid)
        if root is None or command.id in self._refused:
            return None
        ours = (abs(command.started - root.started) < _SAME_START  # else the number is somebody else's by now
                and command.pid == command.group == root.group)  # else its group may have others in it
        members = self._members({command.pid}, command.group, seen, children) if ours else None
        if not members:
            logger.warning("Command %s can't be proven to be process %s, so OMA leaves it alone.", command.id, command.pid)
            self._refused.add(command.id)
            return None
        job = _Job(command, members, held=self._held.get(command.id, 0.0))
        if self._written is None:  # it ran before this governor did, so what it has used isn't from now
            job.used = job.spent = sum(self._machine.cpu_seconds(process.pid) for process in members)
        self._let_run(job)  # whatever an earlier governor left frozen
        return job

    def _members(self, roots: set[int], group: int | None, seen: Mapping[int, Seen],
                 children: Mapping[int, list[int]]) -> set[Process] | None:
        """``None`` when they reach OMA itself."""
        found = _tree(roots, group, seen, children)
        if found & self._machine.off_limits or self._guard.pid in found:
            return None
        return {Process(pid, seen[pid].started) for pid in found}

    def _refresh(self, job: _Job, seen: Mapping[int, Seen], children: Mapping[int, list[int]]) -> None:
        alive = {process.pid for process in job.members if (now := seen.get(process.pid)) and now.started == process.started}
        root = job.command.pid
        group = root if root in alive and seen[root].group == root else None
        members = self._members(alive, group, seen, children)
        if members is None:
            logger.warning("Command %s now reaches OMA itself, so OMA leaves it alone.", job.command.id)
            self._let_run(job)
            self._refused.add(job.command.id)
        job.members = members or set()
        started = {process.pid: self._machine.arguments(process.pid) for process in job.members}
        job.recording = any(map(is_recording, started.values()))
        renders = _tree({pid for pid, words in started.items() if is_render(words)}, None, seen, children)
        job.renders = {Process(pid, seen[pid].started) for pid in renders}
        job.render = job.render or bool(renders)
        if job.frozen and not all(seen[process.pid].stopped for process in job.members):
            job.frozen = False  # it had a child just before the freeze, or somebody woke it: `step` freezes all again

    def _count_others(self, passed: float, seen: Mapping[int, Seen], children: Mapping[int, list[int]]) -> None:
        """The agents and the rest of the app, without the commands: the budget is for all of it."""
        commands = {process.pid for job in self._jobs.values() for process in job.members}
        used = {Process(pid, seen[pid].started): self._machine.cpu_seconds(pid, children=False)
                for pid in _tree({self._app}, None, seen, children) - commands}
        if passed > 0:
            more = sum(max(0.0, now - self._others_used.get(process, now)) for process, now in used.items())
            self._others = more / passed
        self._others_used = used

    # --- how it is done
    def _set(self, job: _Job, frozen: bool) -> None:
        if frozen == job.frozen:
            return
        if not frozen:
            self._let_run(job, gap=min(0.1, 1 / max(1, len(job.members))) if job.on_hold else 0.0)
            return
        if not self._guard.alive:  # nothing stays frozen while a new one starts
            self._let_all_run()
        if self._guard.watch(job.members):
            self._any_frozen = job.frozen = True
            for process in job.members:
                self._machine.stop(process)
        else:
            self._let_all_run()

    def _let_all_run(self) -> None:
        """Also a command that is frozen only in part, as one with a new child is."""
        if self._any_frozen:
            for job in self._jobs.values():
                self._let_run(job)
            self._any_frozen = False

    def _let_run(self, job: _Job, *, gap: float = 0.0) -> None:
        """Newest first: a parent that waits for its child's answer must find it there before its own time limit rings."""
        for process in sorted(job.members, key=lambda process: process.started, reverse=True):
            self._machine.resume(process)
            time.sleep(gap)
        job.frozen = job.on_hold = False

    def _lower(self, job: _Job) -> None:
        """Not the shell around the render: what it starts next would inherit this for good, also a live recording."""
        for process in job.renders - job.lowered:
            self._machine.lower_priority(process)
        job.lowered = set(job.renders)

    def _write(self, now: float, holds: Mapping[str, tuple[State, Reason] | None]) -> None:
        """At once when the bar changes, and first of all: a governor that was killed left its last work there."""
        held = self._held | {name: job.held for name, job in self._jobs.items() if job.held}
        self._held = {name: seconds for name, seconds in held.items() if name in self._listed}
        items = [self._item(self._jobs[name], hold) for name, hold in holds.items()]
        shown = [_seen(item) for item in items]
        if (self._written is None or shown != self._shown
                or now - self._written >= 1.0 and (items or self._held != self._saved)):
            self._written, self._shown = now, shown
            self._save(items)

    def _save(self, items: list[Item]) -> None:
        try:
            self._folder.write_activity(items, self._held)
            self._saved = self._held
        except OSError as error:  # a full disk, perhaps: the bar is old then, but the limits still hold
            if self._saved is not None:
                logger.warning("The bar can't show what runs now: %s", error)
            self._saved = None

    @staticmethod
    def _item(job: _Job, hold: tuple[State, Reason] | None) -> Item:
        state, reason = hold or ("running", None)
        return Item(job.command.id, "Making a video" if job.render else "Doing a large task", job.command.campaign,
                    state, reason, job.command.progress, job.command.started, job.held)


def _seen(item: Item) -> tuple:
    return item.id, item.title, item.state, item.reason, item.progress


def _tree(roots: set[int], group: int | None, seen: Mapping[int, Seen], children: Mapping[int, list[int]]) -> set[int]:
    """The processes, everything they started, and the rest of the group that the first one leads."""
    found, left = set(), [pid for pid in roots if pid in seen]
    if group is not None:
        left += [pid for pid, process in seen.items() if process.group == group and process.started >= seen[group].started]
    while left:
        pid = left.pop()
        if pid not in found:
            found.add(pid)
            left += [child for child in children.get(pid, []) if seen[child].started >= seen[pid].started]
    return found
