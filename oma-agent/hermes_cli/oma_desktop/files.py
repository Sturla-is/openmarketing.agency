"""The JSON files in ``OMA_DESKTOP_STATE_DIR``. A missing or broken file means its default.

``commands/<id>.json``  the sandbox, while a command runs (``plugins/oma_session_sandbox/desktop/records.py``)
``control.json``        the Console and the menu bar
``power.json``          the app
``activity.json``       the governor, which the app starts (``oma-desktop/helper/extra-parts.ts``)

The sandbox and the app join these parts. Without them no command is listed here, so the governor leaves all alone.
"""

from __future__ import annotations

import os
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal, NamedTuple, get_args

from utils.files import atomic_json_write, read_json_or_empty

State = Literal["running", "paused", "waiting"]
RENDER_BATTERY_PERCENT = 10  # below this, a render waits until the computer is plugged in
CPU_PERCENT = 50  # of the whole computer, until the owner chooses another number in the settings
Reason = Literal["battery", "queue", "user", "memory"]
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}")
_LONGEST = 1e9  # seconds. NaN and infinity are numbers in Python's JSON, but no time
_LATE = 10.0  # how long a governor that stopped writing still counts as holding a command


@dataclass(frozen=True, slots=True)
class Command:
    """A command an agent runs now."""

    id: str
    pid: int
    group: int
    campaign: str | None
    started: float
    progress: int | None


@dataclass(frozen=True, slots=True)
class Item:
    """One line of the bar at the top of the app."""

    id: str
    title: str
    campaign: str | None
    state: State
    reason: Reason | None
    progress: int | None
    started: float
    held_seconds: float


class Activity(NamedTuple):
    written: float | None  # when
    states: dict[str, State]  # by command: those in the bar
    held: dict[str, float]  # seconds, by command: also of one that isn't in the bar, or that has just ended


class StateFolder:
    def __init__(self, folder: Path) -> None:
        self.path = folder

    @classmethod
    def from_environment(cls) -> StateFolder | None:
        folder = os.environ.get("OMA_DESKTOP_STATE_DIR", "").strip()
        return cls(Path(folder)) if folder else None

    def commands(self) -> list[Command]:
        try:
            files = sorted((self.path / "commands").glob("*.json"))
        except OSError:
            return []
        return [command for file in files if (command := _command(file.stem, read_json_or_empty(file)))]

    def paused(self) -> bool:
        return self._read("control").get("paused") is True

    def start_now(self) -> frozenset[str]:
        ids = self._read("control").get("startNow")
        return frozenset(entry for entry in ids if isinstance(entry, str)) if isinstance(ids, list) else frozenset()

    def cpu_share(self) -> float:
        """How much of the whole computer all of OMA's work together may use, from 0.1 to 1."""
        percent = self._read("control").get("cpuPercent")
        return (percent if type(percent) in (int, float) and 10 <= percent <= 100 else CPU_PERCENT) / 100

    def battery_low(self) -> bool:
        """On battery with too little left for a render. A level that can't be read counts as low."""
        power = self._read("power")
        level = power.get("batteryPercent")
        return power.get("onBattery") is True and not (type(level) in (int, float) and level >= RENDER_BATTERY_PERCENT)

    def write_activity(self, items: Iterable[Item], held: Mapping[str, float]) -> None:
        atomic_json_write(self.path / "activity.json", {"updatedAt": _text(datetime.now(UTC)), "items": [{
            "id": item.id, "title": item.title, "campaign": item.campaign, "state": item.state, "reason": item.reason,
            "progress": item.progress, "startedAt": _text(datetime.fromtimestamp(item.started, UTC)),
            "heldSeconds": round(item.held_seconds, 1),
        } for item in items], "held": {command: round(seconds, 1) for command, seconds in held.items()}}, mode=0o600)

    def activity(self) -> Activity:
        read = self._read("activity")
        items, held = read.get("items"), read.get("held")
        found = [(item.get("id"), item.get("state")) for item in items if isinstance(item, dict)] if isinstance(items, list) else []
        return Activity(_time(read.get("updatedAt")),
                        {command: state for command, state in found if isinstance(command, str) and state in get_args(State)},
                        {command: seconds for command, seconds in held.items() if _is_time(seconds)} if isinstance(held, dict) else {})

    def _read(self, name: str) -> dict:
        return read_json_or_empty(self.path / f"{name}.json")


def _is_time(seconds: object) -> bool:
    return type(seconds) in (int, float) and 0 < seconds < _LONGEST


def held_seconds(command: str) -> float:
    """How long OMA has kept this command from running. That time is not the command's, so its limit is that much longer."""
    folder = StateFolder.from_environment()
    if folder is None:
        return 0.0
    written, states, held = folder.activity()
    seconds = held.get(command, 0.0)
    if written is not None and states.get(command, "running") != "running":  # still held since it was written
        seconds += min(max(0.0, datetime.now(UTC).timestamp() - written), _LATE)
    return seconds


def _command(name: str, read: dict) -> Command | None:
    pid, group, started = read.get("pid"), read.get("pgid"), _time(read.get("startedAt"))
    if not _ID.fullmatch(name) or type(pid) is not int or type(group) is not int or pid <= 1 or started is None:
        return None
    campaign, progress = read.get("campaign"), read.get("progress")
    return Command(name, pid, group, campaign if isinstance(campaign, str) else None, started,
                   int(progress) if type(progress) in (int, float) and 0 <= progress <= 100 else None)


def _time(text: object) -> float | None:
    if not isinstance(text, str):
        return None
    try:
        read = datetime.fromisoformat(text)
    except ValueError:
        return None
    return (read if read.tzinfo else read.replace(tzinfo=UTC)).timestamp()


def _text(when: datetime) -> str:
    return when.isoformat(timespec="milliseconds").replace("+00:00", "Z")
