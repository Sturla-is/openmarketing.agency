"""Time that OMA held a command is not the command's own time."""

import subprocess
import sys
from threading import Event

import pytest

from agent.deadline import run_bounded_sync
from terminal_backends.environment import _held_seconds
from terminal_backends.local import LocalEnvironment


class Handle:
    def held_seconds(self):
        return 30.0


def test_only_the_desktop_asks_for_it(monkeypatch):
    monkeypatch.delenv("OMA_DESKTOP", raising=False)
    assert _held_seconds(Handle()) == 0.0
    monkeypatch.setenv("OMA_DESKTOP", "1")
    assert _held_seconds(Handle()) == 30.0
    assert _held_seconds(object()) == 0.0


@pytest.mark.parametrize("held", [True, False])
def test_the_hard_limit_moves_back_too(held):
    asked = Event()  # not before the limit has passed

    def seconds():
        asked.set()
        return 30.0
    result = run_bounded_sync(lambda: asked.wait(60), 2, held=seconds if held else None)
    asked.set()
    assert result.timed_out is not held


def fails():
    raise RuntimeError("no answer")


def test_the_hard_limit_stays_when_nobody_can_say_how_long_it_was_held():
    ended, over = [], Event()
    result = run_bounded_sync(lambda: over.wait(60), 2, held=fails, on_timeout=lambda: ended.append(True))
    over.set()
    assert result.timed_out and ended == [True]


def test_a_handle_that_fails_was_not_held(monkeypatch):
    monkeypatch.setenv("OMA_DESKTOP", "1")
    handle = Handle()
    handle.held_seconds = fails
    assert _held_seconds(handle) == 0.0


class HeldCommand(subprocess.Popen):
    """It runs until somebody asks how long it was held, so always longer than its limit."""

    def __init__(self):
        super().__init__([sys.executable, "-c", "import sys; sys.stdin.read(); print('done')"], text=True, stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)

    def held_seconds(self):
        self.stdin.close()
        return 30.0


@pytest.mark.parametrize(("desktop", "code"), [("1", 0), ("0", 124)])
def test_a_command_that_was_held_gets_that_time_back(monkeypatch, desktop, code):
    monkeypatch.setenv("OMA_DESKTOP", desktop)
    with HeldCommand() as command:
        result = LocalEnvironment()._wait_for_process(command, timeout=2)
    assert result["returncode"] == code
    assert ("done" in result["output"]) is (code == 0)


def test_the_agent_reads_that_the_command_was_held(monkeypatch):
    monkeypatch.setenv("OMA_DESKTOP", "1")
    monkeypatch.setattr(HeldCommand, "held_seconds", lambda self: 1.4)
    with HeldCommand() as command:
        output = LocalEnvironment()._wait_for_process(command, timeout=2)["output"]
    assert output == "[OMA held this command for 1s. That time doesn't count.]\n[Command timed out after 2s]"
