"""Lets every held command run again when the governor dies.

A frozen process stays frozen until somebody wakes it, and a governor that was killed can't. So this small helper knows
each process the governor may freeze. It wakes them all when its input ends, which happens however the governor ends,
and when the governor says nothing for a while. Waking a process that runs changes nothing.
"""

from __future__ import annotations

import os
import subprocess
import sys
import time
from collections.abc import Iterable
from queue import Empty, Queue
from threading import Thread

from hermes_cli.oma_desktop.machine import Process, this_machine

_SILENT = 10.0
_RETRY = 5.0
_ENDS = 5.0


class Guard:
    """The governor's end. ``watch`` before the first freeze of a process."""

    def __init__(self) -> None:
        self._helper: subprocess.Popen[str] | None = None
        self._watched: set[Process] = set()
        self._next_start = 0.0

    @property
    def pid(self) -> int | None:
        return self._helper.pid if self._helper else None

    def watch(self, processes: Iterable[Process]) -> bool:
        """False when no helper listens. Nothing may be frozen then."""
        if not self._listens():
            return False
        new = set(processes) - self._watched
        self._watched |= new
        return self._tell(new)

    def beat(self) -> bool:
        """At least every few seconds. False when the helper had ended: everything it watched must be woken."""
        if self._helper is None:
            return True
        return self._helper.poll() is None and self._say("\n")

    def forget(self, alive: set[Process]) -> None:
        self._watched &= alive

    def close(self) -> None:
        """Wakes everything it watched."""
        if self._helper:
            try:
                self._helper.stdin.close()
            except OSError:
                pass
            try:
                self._helper.wait(timeout=_ENDS)
            except subprocess.TimeoutExpired:
                pass  # its input has ended, so it still wakes everything and then ends by itself

    def _tell(self, processes: Iterable[Process]) -> bool:
        return self._say("".join(f"{process.pid} {process.started!r}\n" for process in processes))

    def _say(self, text: str) -> bool:
        try:
            self._helper.stdin.write(text)
            self._helper.stdin.flush()
        except OSError:
            return False
        return True

    def _listens(self) -> bool:
        if self._helper and self._helper.poll() is None:
            return True
        if time.monotonic() < self._next_start:
            return False
        # The launcher finds OMA's packages at its start, through `sys.path` alone.
        paths = os.pathsep.join(path for path in sys.path if path)
        self._helper = subprocess.Popen(
            [sys.executable, "-m", __name__], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
            env=os.environ | {"PYTHONPATH": paths},
            start_new_session=True)  # detached-spawn: ok — must outlive a killed governor, and ends when its input ends
        if self._helper.stdout.readline():
            return self._tell(self._watched)  # some may be frozen now, and the last helper took its list with it
        self._helper.wait()
        self._next_start = time.monotonic() + _RETRY  # it can't start here: don't try twice a second
        return False


def main() -> None:
    machine, watched, lines = this_machine(), set(), Queue()

    def read() -> None:
        for line in sys.stdin:
            lines.put(line)
        lines.put(None)

    Thread(target=read, daemon=True).start()
    _ = machine.off_limits  # read while all who started this helper still run
    print("ready", flush=True)
    while True:
        try:
            line = lines.get(timeout=_SILENT)
        except Empty:
            line = ""
            _wake(machine, watched)
        if line is None:
            _wake(machine, watched)
            return
        if words := line.split():
            watched.add(Process(int(words[0]), float(words[1])))


def _wake(machine, watched: set[Process]) -> None:
    for process in list(watched):
        if not machine.resume(process):
            watched.discard(process)


if __name__ == "__main__":
    main()
