"""One small file for each running command, for the app's own view and for the limits on heavy work."""

from __future__ import annotations

import json
import logging
import os
import threading
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from secrets import token_hex
from typing import TYPE_CHECKING

from hermes_cli.oma_broker.protocol import ENV_RUN

if TYPE_CHECKING:
    from plugins.oma_session_sandbox.desktop.session.programs import Program
    from terminal_backends.session_origin import Origin

logger = logging.getLogger(__name__)

_SHOWN = 200


class Records:
    def __init__(self, state_dir: Path, run: str) -> None:
        self._folder, self._run = state_dir / "commands", run
        self._lock = threading.Lock()
        self._listed: dict[str, dict[str, object]] = {}

    def name(self, command: str) -> str:
        """Its ``id`` in the file, and the name of the file."""
        return f"{self._run}-{command}"

    def write(self, command: str, program: Program, text: str, origin: Origin, campaign: str | None) -> None:
        """A command has started. It also runs when this can't be written.

        ``startedAt`` is the start of *program*, as the system has it: who reads this can tell whether the pid is still its.
        ``run`` is the app's mark for this start of OMA. After a crash, the app ends only commands with the mark of that start."""
        started = datetime.fromtimestamp(program.started / 1_000_000, UTC)
        record: dict[str, object] = {"id": self.name(command), "pid": program.pid, "pgid": program.pid, "profile": origin.profile, "campaign": campaign,
                  "card": origin.task_id, "command": text.strip()[:_SHOWN],
                  "startedAt": started.isoformat(timespec="microseconds").replace("+00:00", "Z"), "progress": None}
        if mark := os.environ.get(ENV_RUN):
            record["run"] = mark
        with self._lock:
            self._listed[command] = record
            self._save(record)

    def progress(self, command: str, percent: int | None) -> None:
        with self._lock:
            if (record := self._listed.get(command)) is not None:  # else it is off the list, and stays off
                record["progress"] = percent
                self._save(record)

    def _save(self, record: dict[str, object]) -> None:
        new = self._folder / f".{record['id']}.{token_hex(4)}"
        try:
            self._folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            with open(os.open(new, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as file:  # windows-footgun: ok — a write
                json.dump(record, file)
            new.replace(self._folder / f"{record['id']}.json")
        except OSError as error:
            logger.warning("A running command is missing from the list: %s", error)

    def remove(self, command: str) -> None:
        with self._lock:
            self._listed.pop(command, None)
            self._unlink(self._folder / f"{self.name(command)}.json")

    def clean_up(self, alive: Callable[[str], bool]) -> None:
        """Remove what runs that are dead left behind."""
        try:
            left = [path for path in self._folder.iterdir() if not alive(path.name.lstrip(".").partition("-")[0])]
        except FileNotFoundError:
            return
        for path in left:
            self._unlink(path)

    @staticmethod
    def _unlink(path: Path) -> None:
        try:
            path.unlink(missing_ok=True)
        except OSError as error:
            logger.warning("An ended command is still on the list: %s", error)
