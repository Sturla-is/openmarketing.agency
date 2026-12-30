"""Time that OMA held a command is not the command's own time."""

import time

import pytest

from agent.deadline import run_bounded_sync
from terminal_backends.environment import _held_seconds


class Handle:
    def held_seconds(self):
        return 30.0


def test_only_the_desktop_asks_for_it(monkeypatch):
    monkeypatch.delenv("OMA_DESKTOP", raising=False)
    assert _held_seconds(Handle()) == 0.0
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert _held_seconds(Handle()) == 30.0
    assert _held_seconds(object()) == 0.0


@pytest.mark.parametrize(("held", "timed_out"), [(None, True), (lambda: 5.0, False)])
def test_the_hard_limit_moves_back_too(held, timed_out):
    assert run_bounded_sync(lambda: time.sleep(0.6), 0.2, held=held).timed_out is timed_out
