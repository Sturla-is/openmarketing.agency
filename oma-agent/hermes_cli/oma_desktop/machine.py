"""What the governor needs from the operating system. A new system gets a module of its own beside ``mac``."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, NamedTuple, Protocol

from hermes_platform.host.facts import os_family

Pressure = Literal["ok", "elevated", "critical"]


class Process(NamedTuple):
    """One process for good: a process ID alone can later belong to another program."""

    pid: int
    started: float  # seconds since 1970


@dataclass(frozen=True, slots=True)
class Seen:
    parent: int
    group: int
    started: float
    stopped: bool


@dataclass(frozen=True, slots=True)
class Memory:
    total_kib: int
    available_kib: int
    swap_used_kib: int
    pressure: Pressure  # the system's own verdict


class Machine(Protocol):
    """``stop``, ``resume`` and ``lower_priority`` do nothing to a process that isn't exactly the one named, by number and
    start time, nor to one in ``off_limits``."""

    cores: int

    @property
    def off_limits(self) -> frozenset[int]:
        """The system's first processes, this process, and every one that started it."""

    def memory(self) -> Memory: ...

    def processes(self) -> dict[int, Seen]:
        """This account's processes, without those that ended and only wait for their parent."""

    def cpu_seconds(self, pid: int, *, children: bool = True) -> float:
        """Used so far, with the children it has waited for. 0 when the process is gone."""

    def arguments(self, pid: int) -> list[str]: ...

    def stop(self, process: Process) -> bool:
        """Freeze it where it is. False when it is gone."""

    def resume(self, process: Process) -> bool:
        """False when it is gone, and when the system gives no answer."""

    def gone(self, process: Process) -> bool:
        """True only when the system says that it has ended."""

    def unreaped(self, process: Process) -> bool:
        """It has ended, but its parent hasn't taken over its CPU time yet."""

    def lower_priority(self, process: Process) -> None: ...


def this_machine() -> Machine | None:
    """``None`` on a system that has no module yet: nothing is then held or slowed down."""
    if os_family() == "darwin":
        from hermes_cli.oma_desktop.mac import Mac

        return Mac()
    return None
