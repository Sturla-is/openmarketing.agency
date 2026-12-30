"""macOS, through its own libraries: ``psutil`` leaves out the time of ended children, which a render's many short
helpers make the larger part, and reads one process at a time."""

from __future__ import annotations

import ctypes
import errno
import os
import signal
from functools import cached_property
from typing import TypeVar

import psutil

from hermes_cli.oma_desktop.machine import Memory, Pressure, Process, Seen
from hermes_platform.host.facts import ram_total_bytes

_T = TypeVar("_T")
_ALL_PROCESSES, _BASIC_INFO, _USAGE_V1 = 1, 3, 1
_ALSO_ENDED = ctypes.c_uint64(1)
_STOPPED, _ENDED = 4, 5
# kern.memorystatus_vm_pressure_level. A busy Mac spends hours at 2: it swaps, but works.
_PRESSURE: dict[int, Pressure] = {1: "ok", 2: "elevated", 4: "critical"}


class _BasicInfo(ctypes.Structure):  # struct proc_bsdinfo in <sys/proc_info.h>
    _fields_ = [
        ("flags", ctypes.c_uint32), ("status", ctypes.c_uint32), ("exit_status", ctypes.c_uint32),
        ("pid", ctypes.c_uint32), ("parent", ctypes.c_uint32), ("ids", ctypes.c_uint32 * 6),
        ("reserved", ctypes.c_uint32), ("command", ctypes.c_char * 16), ("name", ctypes.c_char * 32),
        ("files", ctypes.c_uint32), ("group", ctypes.c_uint32), ("job", ctypes.c_uint32),
        ("terminal", ctypes.c_uint32), ("terminal_group", ctypes.c_uint32), ("nice", ctypes.c_int32),
        ("start_seconds", ctypes.c_uint64), ("start_microseconds", ctypes.c_uint64),
    ]


class _Usage(ctypes.Structure):  # struct rusage_info_v1 in <sys/resource.h>
    _fields_ = [
        ("uuid", ctypes.c_uint8 * 16), ("user", ctypes.c_uint64), ("system", ctypes.c_uint64),
        ("other", ctypes.c_uint64 * 8), ("child_user", ctypes.c_uint64), ("child_system", ctypes.c_uint64),
        ("child_other", ctypes.c_uint64 * 4),
    ]


class _Timebase(ctypes.Structure):
    _fields_ = [("numerator", ctypes.c_uint32), ("denominator", ctypes.c_uint32)]


class _Swap(ctypes.Structure):  # struct xsw_usage in <sys/sysctl.h>
    _fields_ = [("total", ctypes.c_uint64), ("available", ctypes.c_uint64), ("used", ctypes.c_uint64),
                ("page", ctypes.c_uint32), ("encrypted", ctypes.c_uint32)]


class Mac:
    def __init__(self) -> None:
        self._system = ctypes.CDLL(None, use_errno=True)
        self.cores = os.cpu_count() or 1

    @cached_property
    def off_limits(self) -> frozenset[int]:
        return frozenset({0, 1, os.getpid(), *(process.pid for process in psutil.Process().parents())})

    @cached_property
    def _seconds_per_tick(self) -> float:
        base = _Timebase()
        self._system.mach_timebase_info(ctypes.byref(base))
        return base.numerator / base.denominator / 1e9

    def _value(self, name: str, value: _T) -> _T:
        size = ctypes.c_size_t(ctypes.sizeof(value))
        if self._system.sysctlbyname(name.encode(), ctypes.byref(value), ctypes.byref(size), None, 0):
            raise OSError(ctypes.get_errno(), f"macOS did not answer {name}")
        return value

    def memory(self) -> Memory:
        total = (ram_total_bytes() or 0) // 1024
        if not total:
            raise OSError("macOS did not say how much memory there is")
        free_percent = self._value("kern.memorystatus_level", ctypes.c_uint32()).value
        level = self._value("kern.memorystatus_vm_pressure_level", ctypes.c_uint32()).value
        return Memory(total, total * min(free_percent, 100) // 100, self._value("vm.swapusage", _Swap()).used // 1024,
                      _PRESSURE.get(level, "ok"))

    def processes(self) -> dict[int, Seen]:
        room = self._system.proc_listpids(_ALL_PROCESSES, 0, None, 0) // 4 + 64
        pids = (ctypes.c_int * room)()
        count = self._system.proc_listpids(_ALL_PROCESSES, 0, pids, ctypes.sizeof(pids)) // 4
        found = {}
        for pid in pids[:count]:
            info = self._basic(pid) if pid else None
            if info is not None:
                found[pid] = Seen(info.parent, info.group, _started(info), info.status == _STOPPED)
        return found

    def gone(self, process: Process) -> bool:
        info = self._answer(process.pid)
        if info is None:
            return ctypes.get_errno() in (errno.ESRCH, errno.EPERM)  # no such process, or its number is another account's
        return info.status == _ENDED or _started(info) != process.started

    def unreaped(self, process: Process) -> bool:
        info = self._answer(process.pid)
        return info is not None and info.status == _ENDED and _started(info) == process.started

    def _answer(self, pid: int) -> _BasicInfo | None:
        info = _BasicInfo()
        size = ctypes.sizeof(info)
        ctypes.set_errno(0)
        return info if self._system.proc_pidinfo(pid, _BASIC_INFO, _ALSO_ENDED, ctypes.byref(info), size) == size else None

    def _basic(self, pid: int) -> _BasicInfo | None:
        info = self._answer(pid)
        if info is None:
            return None
        mine = info.ids[0] == os.getuid()  # windows-footgun: ok — only macOS loads this module
        return info if mine and info.status != _ENDED else None

    def cpu_seconds(self, pid: int, *, children: bool = True) -> float:
        usage = _Usage()
        if self._system.proc_pid_rusage(pid, _USAGE_V1, ctypes.byref(usage)):
            return 0.0
        ended = usage.child_user + usage.child_system if children else 0
        return (usage.user + usage.system + ended) * self._seconds_per_tick

    def arguments(self, pid: int) -> list[str]:
        try:
            return psutil.Process(pid).cmdline()
        except (psutil.Error, OSError):
            return []

    def stop(self, process: Process) -> bool:
        return self._signal(process, signal.SIGSTOP)

    def resume(self, process: Process) -> bool:
        return self._signal(process, signal.SIGCONT)

    def lower_priority(self, process: Process) -> None:
        if self._is_proven(process):
            try:
                os.setpriority(os.PRIO_PROCESS, process.pid, 19)
            except OSError:  # it ended just now
                pass

    def _is_proven(self, process: Process) -> bool:
        """The last check before anything is done to a process. 0 and negative numbers mean whole groups to the system."""
        if process.pid <= 1 or process.pid in self.off_limits:
            return False
        info = self._basic(process.pid)
        return info is not None and _started(info) == process.started

    def _signal(self, process: Process, number: signal.Signals) -> bool:
        if not self._is_proven(process):
            return False
        try:
            os.kill(process.pid, number)
        except OSError:
            return False
        return True


def _started(info: _BasicInfo) -> float:
    return info.start_seconds + info.start_microseconds / 1e6
