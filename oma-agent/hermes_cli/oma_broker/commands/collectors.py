"""The broker's rules for the commands that save or run a collector's or an activity watcher's code.

They run as today, except that the code itself goes to a container without web, folders or keys. The gateway starts it:
neither the broker nor a command it runs can use Docker (``oma_broker/jobs.py``). A test or a run needs no more rights than
saving does, because the code can only read, through ``oma_broker/connectors.py``.
"""

from __future__ import annotations

from ..protocol import Caller, Rule
from ..table import Args
from .campaigns import ANALYST, LEAD, MODULE, check_campaign, command


def _campaign(caller: Caller, args: Args) -> None:
    check_campaign(caller, args.positionals[0] if args.positionals else None)


def _rule(name: str, allow, help: str, options: str = "", positionals: int = 1) -> Rule:
    return command(MODULE, name, allow, help, options, positionals, check=_campaign)


def rules() -> list[Rule]:
    return [
        _rule("analytics-collector-save", ANALYST, "Save a measure's collector from stdin", positionals=2),
        _rule("analytics-collector-test", ANALYST, "Run a measure's collector and check its rows", positionals=2),
        _rule("analytics-collect", ANALYST, "Run the tested collectors and save their rows"),
        _rule("analytics-refresh", LEAD, "Refresh the campaign's results now"),
        _rule("activity-watcher-save", LEAD, "Save a tool's activity watcher from stdin", "--every=", 2),
        _rule("activity-watcher-test", LEAD, "Test a tool's activity watcher on the last day", positionals=2),
        _rule("activity-check", LEAD, "Run the tested activity watchers now"),
    ]
