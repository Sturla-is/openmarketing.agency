"""Which passes are still in use.

A pass ends with its command. A program the command left running keeps the pass until it ends too, and only the
container knows about those. So every command carries an ID in its environment, and a thread asks the container which
IDs its processes still have. As long as something runs, the thread also has the broker looked at now and then.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from dataclasses import dataclass

from agent.memory_provider import spawn_context_thread

COMMAND_ENV = "OMA_COMMAND"
_SETTLE_S = 0.3  # commands come in bursts: one look serves them all
_FOREGROUND_S = 1.0  # notices a client that ended without anyone waiting for it
_BACKGROUND_S = 5.0

LIST_IDS = f"grep -azhs '^{COMMAND_ENV}=' /proc/[0-9]*/environ | tr '\\0' '\\n' | sort -u"


def kill_script(command: str) -> str:
    """End every process of one command: ask first, then force. It may not have started yet, so look for two seconds."""
    return (f"find() {{ grep -alzsxF '{COMMAND_ENV}={command}' /proc/[0-9]*/environ | tr -dc '0-9\\n'; }}\n"
            "for try in {1..20}; do p=$(find)\n"
            'if [ -n "$p" ]; then seen=1; if [ $try -gt 10 ]; then kill -KILL $p; else kill -TERM $p; fi\n'
            "elif [ -n \"$seen\" ]; then exit 0; fi; sleep 0.1; done 2>/dev/null")


@dataclass(slots=True)
class _Use:
    pass_id: str | None
    ended: Callable[[], bool]  # whether the client of the command has ended


class Keeper:
    def __init__(self, *, list_ids: Callable[[], frozenset[str] | None], end_pass: Callable[[str], None],
                 look_at_broker: Callable[[], None]) -> None:
        self._list_ids, self._end_pass, self._look_at_broker = list_ids, end_pass, look_at_broker
        self._changed = threading.Condition()
        self._uses: dict[str, _Use] = {}
        self._thread: threading.Thread | None = None
        self._closed = False
        self._due = False

    def add(self, command: str, pass_id: str | None, ended: Callable[[], bool]) -> None:
        with self._changed:
            self._uses[command] = _Use(pass_id, ended)
            if self._thread is None and not self._closed:
                self._thread = spawn_context_thread(self._work, name="oma-session-passes")
                self._thread.start()

    def drop(self, command: str) -> None:
        """The command never started."""
        with self._changed:
            use = self._uses.pop(command, None)
        if use is not None and use.pass_id is not None:
            self._end_pass(use.pass_id)

    def look(self) -> None:
        """A command just ended."""
        with self._changed:
            self._due = True
            self._changed.notify_all()

    def busy(self) -> bool:
        """Whether a command runs, or a program that one left running."""
        with self._changed:
            return bool(self._uses)

    def close(self) -> None:
        """The container is gone or going, and every command with it."""
        with self._changed:
            self._closed = True
            uses = list(self._uses.values())
            self._uses.clear()
            self._changed.notify_all()
        for use in uses:
            if use.pass_id is not None:
                self._end_pass(use.pass_id)

    def _work(self) -> None:
        looked = time.monotonic()
        while True:
            with self._changed:
                if not self._uses:
                    self._thread = None
                    return
                running = any(not use.ended() for use in self._uses.values())
                self._changed.wait_for(lambda: self._due or self._closed, _FOREGROUND_S if running else _BACKGROUND_S)
                if self._closed:
                    return
                self._due = False
            time.sleep(_SETTLE_S)
            self._settle()
            if time.monotonic() - looked >= _BACKGROUND_S:
                self._look_at_broker()
                looked = time.monotonic()

    def _settle(self) -> None:
        with self._changed:
            done = [command for command, use in self._uses.items() if use.ended()]
        if not done:
            return
        alive = self._list_ids()
        if alive is None:  # no answer: look again later rather than cut off a running program
            return
        for command in done:
            if command not in alive:
                self.drop(command)
