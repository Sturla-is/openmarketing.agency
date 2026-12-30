"""How far a render is, read from what it prints. The sandbox reads each command's output with it and writes the answer into
the command's file (``plugins/oma_session_sandbox/desktop/limits.py``)."""

from __future__ import annotations

import re

_LINE_END = re.compile(r"[\r\n]")
# Renders that say how far the whole video is: HyperFrames, Cinetic's quarters, a drawn bar, Remotion.
_WHOLE = (
    re.compile(r'^@hf-progress .*"pct":\s*(?P<percent>\d+)'),
    re.compile(r"^\s+(?P<percent>25|50|75|100) %$"),
    re.compile(r"^\s*[█░▓▒]+\s+(?P<percent>\d+)\s*%"),
    re.compile(r"\bRendered (?P<done>\d+)/(?P<all>\d+)\b"),
)
_LENGTH = re.compile(r"^\s*Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)")
_REACHED = re.compile(r"^(?:frame=|size=).*\btime=(\d+):(\d\d):(\d\d(?:\.\d+)?)")
_LONGEST_LINE = 4096


class ProgressReader:
    """Give it the output as it comes. It answers from 0 to 100, or ``None`` while nobody can know."""

    def __init__(self) -> None:
        self.percent: int | None = None
        self._rest = ""
        self._whole = False  # the render itself said it, so ffmpeg's own steps don't count
        self._length = self._reached = 0.0
        self._steps = False  # ffmpeg ran more than once: how many times it will run, nobody says

    def feed(self, text: str) -> int | None:
        *lines, rest = _LINE_END.split(self._rest + text)
        self._rest = rest[-_LONGEST_LINE:]
        for line in lines:
            self._read(line)
        return self.percent

    def _read(self, line: str) -> None:
        for pattern in _WHOLE:
            if found := pattern.search(line):
                share = found.groupdict()
                percent = int(share["percent"]) if "percent" in share else 100 * int(share["done"]) // max(1, int(share["all"]))
                self._whole, self.percent = True, min(percent, 100)
                return
        if not self._whole:
            self._read_ffmpeg(line)

    def _read_ffmpeg(self, line: str) -> None:
        if found := _LENGTH.match(line):
            self._steps = self._steps or self._reached > 0
            self._length = max(self._length, _seconds(found))
        elif found := _REACHED.match(line):
            reached = _seconds(found)
            self._steps = self._steps or reached < self._reached
            self._reached = reached
            self.percent = None if self._steps or not self._length else min(99, int(100 * reached / self._length))


def _seconds(found: re.Match[str]) -> float:
    hours, minutes, seconds = found.groups()
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)
