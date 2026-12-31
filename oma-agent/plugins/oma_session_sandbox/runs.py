"""Lock files that the operating system releases when a process ends, however it ends."""

from __future__ import annotations

import fcntl  # windows-footgun: ok — OMA runs on Linux and macOS
import os
import time
from collections.abc import Callable
from pathlib import Path
from secrets import token_hex

from plugins.oma_session_sandbox.settings import SandboxError


_CARD = "card"


class Lock:
    """An exclusive lock on one file, held until ``release`` or the end of the process."""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._fd: int | None = None

    def take(self) -> bool:
        while True:
            fd = os.open(self._path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                os.close(fd)
                return False
            if self._still_there(fd):
                self._fd = fd
                return True
            os.close(fd)  # someone cleaned the file up between the open and the lock

    def note(self, text: str) -> None:
        """Say in the held file who holds it."""
        if self._fd is not None:
            os.ftruncate(self._fd, 0)
            os.pwrite(self._fd, text.encode(), 0)

    def _still_there(self, fd: int) -> bool:
        try:
            return os.path.samestat(os.fstat(fd), os.stat(self._path))
        except FileNotFoundError:
            return False

    def release(self, *, remove: bool = False) -> None:
        if self._fd is None:
            return
        if remove:
            self._path.unlink(missing_ok=True)
        os.close(self._fd)
        self._fd = None


class Runs:
    """This process's run ID, and which other runs are still alive."""

    def __init__(self, folder: Path, *, id_bytes: int = 8) -> None:
        self._runs, self._slots = folder / "runs", folder / "slots"
        try:
            for path in (folder, self._runs, self._slots):
                path.mkdir(mode=0o700, parents=True, exist_ok=True)
            self.id = token_hex(id_bytes)
            self._lock = Lock(self._file(self.id))
            self._lock.take()
        except OSError as error:
            raise SandboxError(f"OMA can't write to its sandbox folder {folder}: {error.strerror}. "
                               "Restart OMA.") from error

    def _file(self, run: str) -> Path:
        return self._runs / f"{run}.lock"

    def alive(self, run: str) -> bool:
        if run == self.id:
            return True
        if not run.isalnum() or not self._file(run).exists():
            return False
        lock = Lock(self._file(run))
        if not lock.take():
            return True
        lock.release(remove=True)
        return False

    def slot(self, limit: int, wait: float, *, card: bool = False, make_room: Callable[[], None] | None = None) -> Lock:
        """A place for one more session on this install. Waits for one, asking *make_room* meanwhile, then says why there
        is none. Cards fill the places from the first one and never get the last; all others start there."""
        give_up = time.monotonic() + wait
        numbers = range(limit - 1) if card else range(limit - 1, -1, -1)
        while True:
            for number in numbers:
                lock = Lock(self._slots / f"{number}.lock")
                if lock.take():
                    lock.note(_CARD if card else "")
                    return lock
            if time.monotonic() >= give_up:
                raise SandboxError(f"{limit} sessions already have a container, which is the most this computer runs at "
                                   "once. This one waited and got none. Try again when another chat or task has ended.")
            if make_room is not None:
                make_room()
            time.sleep(0.25)

    def others(self, first: int) -> int:
        """How many of the *first* places sessions have that work on no card."""
        count = 0
        for number in range(first):
            path = self._slots / f"{number}.lock"
            lock = Lock(path)
            if lock.take():
                lock.release()
            elif path.read_text(encoding="utf-8") != _CARD:
                count += 1
        return count
