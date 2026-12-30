"""The programs of this Mac, as macOS tells them. Inside a sandbox it only tells about the programs in it.

It only reads. ``programs.py`` decides what the answers mean.
"""

from __future__ import annotations

import ctypes
import os

if __package__:
    from .programs import Program
else:  # in the sandbox, where this folder is all there is of OMA
    from programs import Program  # ty: ignore[unresolved-import]

_ALL_OF_USER = 4  # PROC_UID_ONLY
_BSD_INFO, _UNIQUE_INFO = 3, 17  # PROC_PIDTBSDINFO, PROC_PIDUNIQIDENTIFIERINFO
_ENDED = 5  # it only waits for its parent to notice


class _BsdInfo(ctypes.Structure):
    _fields_ = [("flags", ctypes.c_uint32), ("status", ctypes.c_uint32), ("code", ctypes.c_uint32), ("pid", ctypes.c_uint32),
                ("above", ctypes.c_uint32), ("owners", ctypes.c_uint32 * 7), ("names", ctypes.c_char * 48),
                ("numbers", ctypes.c_uint32 * 5), ("nice", ctypes.c_int32), ("seconds", ctypes.c_uint64),
                ("millionths", ctypes.c_uint64)]


class _UniqueInfo(ctypes.Structure):
    _fields_ = [("uuid", ctypes.c_uint8 * 16), ("unique", ctypes.c_uint64), ("parent", ctypes.c_uint64),
                ("other", ctypes.c_uint64 * 3)]


class MacTable:
    def __init__(self) -> None:
        self._library = ctypes.CDLL("/usr/lib/libproc.dylib")
        self._library.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
        self._library.proc_listpids.argtypes = [ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_int]

    def programs(self) -> list[Program]:
        space = 4096
        while True:
            pids = (ctypes.c_int * space)()
            size = self._library.proc_listpids(_ALL_OF_USER, os.getuid(), pids, ctypes.sizeof(pids))  # windows-footgun: ok — macOS only
            if size < ctypes.sizeof(pids):
                break
            space *= 2
        count = max(size, 0) // ctypes.sizeof(ctypes.c_int)
        return [program for pid in pids[:count] if (program := self.ask(pid)) is not None]

    def ask(self, pid: int) -> Program | None:
        if pid <= 0:
            return None
        info, numbers = _BsdInfo(), _UniqueInfo()
        for kind, answer in ((_BSD_INFO, info), (_UNIQUE_INFO, numbers)):
            if self._library.proc_pidinfo(pid, kind, 0, ctypes.byref(answer), ctypes.sizeof(answer)) != ctypes.sizeof(answer):
                return None
        if info.pid != pid or info.status == _ENDED or not numbers.unique or not numbers.parent or not info.seconds:
            return None
        try:
            session = os.getsid(pid)
        except OSError:
            session = 0
        return Program(pid, numbers.unique, numbers.parent, info.seconds * 1_000_000 + info.millionths, info.above, session)

    @staticmethod
    def boot() -> str:
        """Another text after every start of the computer, when it gives the unique numbers anew. Empty when unknown."""
        library, text, size = ctypes.CDLL(None), ctypes.create_string_buffer(64), ctypes.c_size_t(64)
        if library.sysctlbyname(b"kern.bootsessionuuid", text, ctypes.byref(size), None, ctypes.c_size_t(0)) != 0:
            return ""
        return text.value.decode("ascii", "replace")
