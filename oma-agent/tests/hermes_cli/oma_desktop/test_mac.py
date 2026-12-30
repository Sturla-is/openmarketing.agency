"""Real processes on a real Mac: what the governor froze runs again, however the governor ends."""

from datetime import UTC, datetime
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
from types import SimpleNamespace

import psutil
import pytest

from hermes_cli.oma_desktop import governor, guard as guard_module, machine as machine_module
from hermes_cli.oma_desktop.guard import Guard
from hermes_cli.oma_desktop.machine import Process, this_machine
from utils.files import atomic_json_write

pytestmark = pytest.mark.platforms("macos")
ROOT = Path(__file__).resolve().parents[3]


def until(true, seconds=8.0):
    end = time.monotonic() + seconds
    while not true() and time.monotonic() < end:
        time.sleep(0.02)
    return true()


@pytest.fixture
def sleeper():
    process = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], start_new_session=True)
    yield Process(process.pid, this_machine().processes()[process.pid].started)
    process.kill()
    process.wait()


def test_counts_time_exactly_and_with_ended_children():
    mac, burn = this_machine(), "import time\nwhile time.process_time() < 0.5: pass"
    before = mac.cpu_seconds(os.getpid())
    subprocess.run([sys.executable, "-c", burn], check=True)
    assert mac.cpu_seconds(os.getpid()) - before == pytest.approx(0.5, abs=0.2)


def test_never_signals_a_program_that_only_has_the_same_number(sleeper):
    mac = this_machine()
    assert not mac.stop(Process(sleeper.pid, sleeper.started - 5))
    assert not mac.processes()[sleeper.pid].stopped


@pytest.mark.parametrize("number", [signal.SIGKILL, signal.SIGTERM])  # windows-footgun: ok — this file runs on macOS only
def test_a_killed_governor_leaves_nothing_frozen(sleeper, number):
    """Started as the ``hermes`` launcher does: a Python without packages, which finds them only through ``sys.path``."""
    mac = this_machine()
    code = (f"import sys, time; sys.path[:0] = {[str(ROOT), *sys.path]!r}; from hermes_cli.oma_desktop.guard import Guard; from hermes_cli.oma_desktop.machine import *;"
            f"p = Process({sleeper.pid}, {sleeper.started!r}); g = Guard(); g.watch([p]) and this_machine().stop(p); time.sleep(60)")
    bare = {name: value for name, value in os.environ.items() if name != "PYTHONPATH"}
    killed = subprocess.Popen([sys._base_executable, "-I", "-c", code], env=bare)
    try:
        assert until(lambda: mac.processes()[sleeper.pid].stopped)
    finally:
        killed.send_signal(number)
        killed.wait()
    assert until(lambda: not mac.processes()[sleeper.pid].stopped)


@pytest.fixture
def sent():
    """No signal leaves these tests. This is what would have been sent, and to whom."""
    sent = []
    with pytest.MonkeyPatch.context() as patch:  # undone before ``sleeper`` ends its process
        patch.setattr(os, "kill", lambda pid, number: sent.append(pid))
        patch.setattr(os, "setpriority", lambda which, pid, priority: sent.append(pid))
        yield sent


def test_refuses_the_system_itself_and_whoever_started_it(sent):
    mac = this_machine()
    seen = mac.processes()
    parents = [parent.pid for parent in psutil.Process().parents()]
    assert os.getppid() in parents
    for pid in (0, 1, -1, -os.getpgrp(), -os.getppid(), os.getpid(), *parents):
        process = Process(pid, seen[pid].started if pid in seen else 0.0)
        assert not mac.stop(process) and not mac.resume(process)
        mac.lower_priority(process)
    assert sent == []


def test_this_macs_own_programs_get_no_signal_though_each_one_looks_like_a_render(sleeper, sent, tmp_path, monkeypatch):
    """Every real program of this account has a command file. Only ours has the time at which it really started."""
    monkeypatch.setattr(governor, "is_render", lambda arguments: True)
    monkeypatch.setattr(governor, "_RENDER_STARTS", 0.0)
    mac = this_machine()
    above = mac.off_limits
    for pid, seen in mac.processes().items():
        exact = pid in above or pid == sleeper.pid
        when = datetime.fromtimestamp(seen.started - (0 if exact else 0.01), UTC).isoformat()
        atomic_json_write(tmp_path / "commands" / f"{pid}.json", {"pid": pid, "pgid": seen.group, "startedAt": when})
    atomic_json_write(tmp_path / "control.json", {"paused": True})
    watcher = SimpleNamespace(pid=None, alive=True, watch=lambda all: True, beat=lambda: True, forget=lambda all: None, close=lambda: None)
    one = governor.Governor(governor.StateFolder(tmp_path), mac, watcher)
    for _ in range(3):
        time.sleep(one.step())
    one.close()
    assert len(list((tmp_path / "commands").iterdir())) > 5
    assert set(sent) == {sleeper.pid}


def test_a_program_is_gone_only_when_the_system_says_so(sleeper, monkeypatch):
    mac, ended = this_machine(), subprocess.Popen(["/usr/bin/true"])
    process = Process(ended.pid, 1.0)
    os.waitid(os.P_PID, ended.pid, os.WEXITED | os.WNOWAIT)
    assert mac.gone(process)  # it only waits for its parent now
    ended.wait()
    assert mac.gone(process) and mac.gone(Process(1, 1.0)) and mac.gone(Process(sleeper.pid, sleeper.started - 5))
    assert not mac.gone(sleeper)
    monkeypatch.setattr(mac, "_system", SimpleNamespace(proc_pidinfo=lambda *_: 0))
    assert not mac.gone(sleeper) and not mac.resume(sleeper)


def test_the_helper_forgets_only_what_is_gone():
    machine = SimpleNamespace(resume=lambda process: process.pid == 10, gone=lambda process: process.pid == 20)
    watched = {Process(10, 1.0), Process(20, 1.0), Process(30, 1.0)}
    guard_module._wake(machine, watched)
    assert watched == {Process(10, 1.0), Process(30, 1.0)}


def test_a_new_helper_knows_what_the_last_one_knew(sleeper):
    mac, guard = this_machine(), Guard()
    assert guard.watch([sleeper]) and mac.stop(sleeper)
    guard._helper.kill()
    guard._helper.wait()
    assert guard.watch([])
    guard.close()
    assert until(lambda: not mac.processes()[sleeper.pid].stopped)


def test_a_slow_helper_is_no_error_and_goes_on_waking(monkeypatch):
    monkeypatch.setattr(guard_module, "_ENDS", 0.2, raising=False)
    guard = Guard()
    guard._helper = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"], stdin=subprocess.PIPE)
    try:
        guard.close()
        assert guard._helper.poll() is None
    finally:
        guard._helper.kill()
        guard._helper.wait()


@pytest.mark.parametrize("program", ["/usr/bin/false", "/no/such/program"])
def test_nothing_may_be_frozen_when_the_helper_cannot_start(sleeper, monkeypatch, program):
    monkeypatch.setattr(sys, "executable", program)
    guard = Guard()
    assert not guard.watch([sleeper])
    monkeypatch.setattr(subprocess, "Popen", lambda *_, **__: pytest.fail("it tries again at once"))
    assert not guard.watch([sleeper]) and not guard.alive
    guard.close()


def test_a_helper_that_never_answers_is_ended(sleeper, monkeypatch, tmp_path):
    program, started, start = tmp_path / "helper", [], subprocess.Popen
    program.write_text("#!/bin/sh\nexec sleep 30\n", encoding="utf-8")
    program.chmod(0o700)
    monkeypatch.setattr(sys, "executable", str(program))
    monkeypatch.setattr(guard_module, "_STARTS", 0.5, raising=False)
    monkeypatch.setattr(subprocess, "Popen", lambda *words, **more: started.append(start(*words, **more)) or started[-1])
    guard, began = Guard(), time.monotonic()
    assert not guard.watch([sleeper])
    assert time.monotonic() - began < 5
    assert [helper.poll() for helper in started] == [-signal.SIGKILL]  # windows-footgun: ok — this file runs on macOS only


def test_there_is_no_module_yet_for_another_system(monkeypatch):
    monkeypatch.setattr(machine_module, "os_family", lambda: "win32")
    assert this_machine() is None


def test_reads_the_memory_of_this_computer():
    memory = this_machine().memory()
    assert 0 < memory.available_kib <= memory.total_kib and memory.pressure in ("ok", "elevated", "critical")
