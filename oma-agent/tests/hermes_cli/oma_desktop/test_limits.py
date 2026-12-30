"""How many agents run on the owner's computer. Nothing here may change a server."""

import pytest

from gateway import lifecycle_ledger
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


def test_the_ledger_reads_the_computer_only_on_the_desktop(desktop, monkeypatch):
    monkeypatch.setattr(limits, "_machine", lambda: type("M", (), {"memory": lambda self: Memory(16, 4, 2, "elevated")})())
    assert lifecycle_ledger.sample_memory() == {
        "mem_total_kib": 16, "mem_available_kib": 4, "swap_used_kib": 2, "system_pressure": "elevated"}
    monkeypatch.delenv("OMA_DESKTOP")
    assert "system_pressure" not in lifecycle_ledger.sample_memory()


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
