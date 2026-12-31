"""How much all programs of one session may use together: what ``--memory`` and ``--pids-limit`` are for a container.

macOS has no such limit for a group of programs. So OMA looks itself, and ends the session's commands when it is too much.
"""

from __future__ import annotations

import ctypes
from dataclasses import dataclass

from hermes_platform.host.facts import ram_total_bytes

_GIB = 1 << 30
_MEMORY, _PROGRAMS = 4 * _GIB, 2048  # the container's


@dataclass(frozen=True, slots=True)
class Bounds:
    memory: int  # bytes
    programs: int

    @classmethod
    def of_this_mac(cls) -> Bounds:
        """The container's, but never more than three quarters of the memory, nor than a quarter of the programs that macOS lets
        one user have: the owner's own count there too, and without room they can't start."""
        memory, programs = ram_total_bytes() or 0, _number(b"kern.maxprocperuid")
        return cls(min(_MEMORY, memory * 3 // 4) or _MEMORY, min(_PROGRAMS, programs // 4) or _PROGRAMS)

    def broken(self, memory: int, programs: int) -> str | None:
        """What to tell the agent, or None."""
        if memory > self.memory:
            return (f"OMA ended this command: the programs of this session used more than {self.memory / _GIB:.3g} GB of memory "
                    "together. Work in smaller steps, or run fewer programs at once.")
        if programs > self.programs:
            return (f"OMA ended this command: this session had more than {self.programs} programs running at once. "
                    "Start fewer at a time.")
        return None

    def near(self, memory: int, programs: int) -> bool:
        return memory > self.memory // 2 or programs > self.programs // 4


def _number(name: bytes) -> int:
    """A number that macOS knows by *name*. 0 when it doesn't say."""
    value, size = ctypes.c_uint64(0), ctypes.c_size_t(8)
    if ctypes.CDLL(None).sysctlbyname(name, ctypes.byref(value), ctypes.byref(size), None, ctypes.c_size_t(0)) != 0:
        return 0
    return value.value
