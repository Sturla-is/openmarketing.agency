"""How many agents run on the owner's computer. Nothing here may change a server."""

from types import SimpleNamespace

import pytest

from gateway import lifecycle_ledger
from gateway.memory_status import collect_memory_status
from gateway.shutdown_watchdog import _liveness_memory_snapshot, write_loop_heartbeat
from hermes_cli import kanban_db as kb
from hermes_cli import kanban_db_connect as kbc
from hermes_cli import kanban_db_dispatch as kbd
from hermes_cli.oma_desktop import agent_cap, limits
from hermes_cli.oma_desktop.machine import Memory

GIB = 1024 * 1024


@pytest.fixture
def desktop(monkeypatch):
    monkeypatch.setenv("OMA_DESKTOP", "1")


@pytest.fixture
def board(tmp_path, monkeypatch, all_assignees_spawnable):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / ".hermes"))
    (tmp_path / ".hermes").mkdir()
    kb.init_db()
    with kbc.connect() as conn:
        yield conn


def started(conn, sample, monkeypatch, tasks=3, **caps):
    monkeypatch.setattr(kbd, "_system_memory_sample", lambda: sample)
    spawned = []
    for number in range(tasks):
        kb.create_task(conn, title=str(number), assignee="alice")
    kbd.dispatch_once(conn, spawn_fn=lambda task, workspace, board=None: spawned.append(task.id) or 42, **caps)
    return len(spawned)


@pytest.mark.parametrize(("memory", "agents"), [(1, 1), (4, 2), (8, 4), (16, 8), (32, 10), (64, 10)])
def test_one_agent_for_each_two_gigabytes(desktop, memory, agents):
    assert agent_cap(memory * GIB) == agents
    assert kbd.derive_default_max_in_progress({"mem_total_kib": memory * GIB}) == agents


def test_a_server_keeps_its_own_rule():
    assert kbd.derive_default_max_in_progress({"mem_total_kib": 16 * GIB}) == 8
    assert kbd.derive_default_max_in_progress({"mem_total_kib": 1 * GIB}) == 2


@pytest.fixture
def computer(monkeypatch):
    def has(available, pressure):
        machine = SimpleNamespace(memory=lambda: Memory(16 * GIB, available, 2, pressure))
        monkeypatch.setattr(limits, "_machine", lambda: machine)
    return has


def test_a_computer_that_does_not_tell_its_memory_gets_one_agent(desktop, monkeypatch):
    def fails():
        raise OSError("no answer")
    monkeypatch.setattr(limits, "_machine", lambda: SimpleNamespace(memory=fails))
    assert agent_cap() == 1
    assert "system_pressure" not in lifecycle_ledger.sample_memory()


def test_the_ledger_reads_the_computer_only_on_the_desktop(desktop, computer, monkeypatch):
    computer(4, "elevated")
    sample = lifecycle_ledger.sample_memory()
    assert sample.pop("rss_kib") > 1024
    assert sample == {"mem_total_kib": 16 * GIB, "mem_available_kib": 4, "swap_used_kib": 2, "system_pressure": "elevated"}
    monkeypatch.delenv("OMA_DESKTOP")
    assert "system_pressure" not in lifecycle_ledger.sample_memory()


@pytest.mark.parametrize(("available", "says"), [(GIB // 4, "ok"), (8 * GIB, "elevated"), (8 * GIB, "critical")])
def test_everybody_who_reads_the_sample_believes_the_system(desktop, computer, tmp_path, available, says):
    computer(available, says)
    write_loop_heartbeat(home=tmp_path)
    status, fired = collect_memory_status(tmp_path), {}
    _liveness_memory_snapshot(fired)
    assert status["pressure"] == says
    assert status["gateway_rss_mb"] > 1
    assert fired["snapshot"]["host_memory_pressure"] == says
    sample = lifecycle_ledger.sample_memory()
    assert kbd._memory_pressure_level(sample) == says
    assert lifecycle_ledger._suspected_oom(sample) is (says == "critical")


def test_a_system_without_a_module_keeps_the_guard_it_had(desktop, monkeypatch):
    read = {"/proc/self/status": {"rss_kib": 9}, "/proc/meminfo": {"mem_total_kib": 16 * GIB, "mem_available_kib": 9}}
    monkeypatch.setattr(limits, "_machine", lambda: None)
    monkeypatch.setattr(lifecycle_ledger, "_proc_fields", lambda path, wanted: dict(read[path]))
    sample = lifecycle_ledger.sample_memory()
    assert kbd.derive_default_max_in_progress(sample) == 8
    assert kbd._memory_pressure_level(sample) == "critical"


def test_no_agent_starts_when_memory_is_critical(desktop, board, monkeypatch):
    assert started(board, {"mem_total_kib": 16 * GIB, "system_pressure": "critical"}, monkeypatch) == 0


def test_a_busy_computer_runs_one_agent_and_no_second(desktop, board, monkeypatch):
    sample = {"mem_total_kib": 16 * GIB, "mem_available_kib": 6 * GIB, "system_pressure": "elevated"}
    assert started(board, sample, monkeypatch) == 1
    assert started(board, sample, monkeypatch, tasks=0) == 0


def test_the_systems_own_word_counts_more_than_free_memory(desktop, board, monkeypatch):
    sample = {"mem_total_kib": 16 * GIB, "mem_available_kib": GIB // 4, "system_pressure": "ok"}
    assert started(board, sample, monkeypatch) == 3


def test_a_server_under_pressure_still_starts_one_each_time(board, monkeypatch):
    sample = {"mem_total_kib": 16 * GIB, "mem_available_kib": 2 * GIB}
    assert started(board, sample, monkeypatch) == 1
    assert started(board, sample, monkeypatch, tasks=0) == 1
