"""Lets every held command run again when the governor dies.

A frozen process stays frozen until somebody wakes it, and a governor that was killed can't. So this small helper knows
each process the governor may freeze. It wakes them all when its input ends, which happens however the governor ends,
and when the governor says nothing for a while. Waking a process that runs changes nothing.
"""

from __future__ import annotations

import logging
import os
import subprocess
import sys
import time
from collections.abc import Iterable
from queue import Empty, Queue
from threading import Thread

from hermes_cli.oma_desktop.machine import Process, this_machine

logger = logging.getLogger(__name__)

SILENT = 10.0  # seconds without a word from the governor, after which the helper wakes all
_STARTS = 5.0
_RETRY = 5.0
_ENDS = 5.0
_LAST_TRIES = 50


class Guard:
    """The governor's end. ``watch`` before the first freeze of a process."""

    def __init__(self) -> None:
        self._helper: subprocess.Popen[str] | None = None
        self._watched: set[Process] = set()
        self._next_start = 0.0

    @property
    def pid(self) -> int | None:
        return self._helper.pid if self._helper else None

    @property
    def alive(self) -> bool:
        return self._helper is not None and self._helper.poll() is None

    def watch(self, processes: Iterable[Process]) -> bool:
        """False when no helper listens. Nothing may be frozen then, also not while this starts one, which takes a moment."""
        if not self._listens():
            return False
        new = set(processes) - self._watched
        self._watched |= new
        return self._tell("watch", new)

    def beat(self) -> bool:
        """At least every few seconds. False when there is no helper: whatever is frozen must be woken."""
        return self.alive and self._say("\n")

    def forget(self, all_but: set[Process]) -> None:
        """The helper too, or it would also wake what somebody else has stopped since."""
        others = self._watched - all_but
        self._watched -= others
        if others and self.alive:
            self._tell("forget", others)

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

    def _tell(self, what: str, processes: Iterable[Process]) -> bool:
        return self._say("".join(f"{what} {process.pid} {process.started!r}\n" for process in processes))

    def _say(self, text: str) -> bool:
        try:
            self._helper.stdin.write(text)
            self._helper.stdin.flush()
        except OSError:
            return False
        return True

    def _listens(self) -> bool:
        if self.alive:
            return True
        if time.monotonic() < self._next_start:
            return False
        self._helper = _started()
        if self._helper and self._tell("watch", self._watched):  # the last helper took its list with it
            return True
        logger.warning("The helper that wakes held commands does not start, so OMA holds none.")
        self._next_start = time.monotonic() + _RETRY  # don't try at each look
        return False


def _started() -> subprocess.Popen[str] | None:
    """A helper that has said that it listens."""
    # The launcher finds OMA's packages at its start, through `sys.path` alone.
    paths = os.pathsep.join(path for path in sys.path if path)
    try:
        helper = subprocess.Popen(
            [sys.executable, "-P", "-m", __name__], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
            env=os.environ | {"PYTHONPATH": paths},
            start_new_session=True)  # detached-spawn: ok — must outlive a killed governor, and ends when its input ends
    except OSError:
        logger.debug("The helper could not be started.", exc_info=True)
        return None
    answer: Queue[str] = Queue()
    try:
        Thread(target=lambda: answer.put(helper.stdout.readline()), daemon=True).start()
        if answer.get(timeout=_STARTS):
            return helper
    except (Empty, RuntimeError):  # too slow, or the system has no thread left
        pass
    helper.kill()  # it watches nothing yet
    try:
        helper.wait(timeout=_ENDS)
    except subprocess.TimeoutExpired:
        logger.debug("The helper has not ended yet.")
    return None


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
            line = lines.get(timeout=SILENT)
        except Empty:
            line = ""
            _wake(machine, watched)
        if line is None:
            for _ in range(_LAST_TRIES):
                if not (watched := _wake(machine, watched)):
                    break
                time.sleep(0.1)
            return
        if words := line.split():
            what, pid, started = words
            (watched.add if what == "watch" else watched.discard)(Process(int(pid), float(started)))


def _wake(machine, watched: set[Process]) -> set[Process]:
    """Forgets those that are gone, and returns those about which the system says nothing."""
    left = {process for process in watched if not machine.resume(process)}
    gone = {process for process in left if machine.gone(process)}
    watched -= gone
    return left - gone


if __name__ == "__main__":
    main()
