"""How much OMA may do at the same time on the owner's own computer."""

from __future__ import annotations

import os
from functools import lru_cache

from hermes_cli.oma_desktop.machine import Machine, Memory, this_machine

_KIB_PER_AGENT = 2 * 1024 * 1024
_MOST_AGENTS = 10


def on_desktop() -> bool:
    return os.environ.get("OMA_DESKTOP") == "1"


@lru_cache(maxsize=1)
def _machine() -> Machine | None:
    return this_machine()


def system_memory() -> Memory | None:
    """``None`` off the desktop, and on a system OMA can't read yet."""
    machine = _machine() if on_desktop() else None
    return machine.memory() if machine else None


def agent_cap(total_kib: int | None = None) -> int:
    """``kanban.max_in_progress`` for this computer: one agent for each 2 GB of memory, from 1 to 10."""
    if total_kib is None:
        memory = system_memory()
        total_kib = memory.total_kib if memory else 0
    return max(1, min(total_kib // _KIB_PER_AGENT, _MOST_AGENTS))
