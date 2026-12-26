"""``oma commands`` and ``oma approval show``: what an agent may run, and what the owner answered."""

from __future__ import annotations

from collections.abc import Iterator

from ..protocol import Caller, Event, Exit, Output, Refused, Request, Rule
from ..table import everyone, find, name_of, rules_for

# What an agent types after ``oma commands``, and the words its commands contain.
_AREAS = {
    "campaigns": "hermes_cli.oma_campaigns",
    "publications": "hermes_cli.oma_campaigns.publications",
    "workspace": "hermes_cli.oma_workspace",
    "kanban": "kanban",
    "schedules": "cron",
    "settings": "config",
}


def rules() -> list[Rule]:
    return [
        Rule("oma", ("commands",), _commands, everyone, positionals=1, help="List the commands you can run"),
        Rule("oma", ("approval", "show"), _approval, everyone, positionals=1, help="See what the owner answered"),
    ]


def _commands(caller: Caller, request: Request) -> Iterator[Event]:
    _, parsed = find(request, caller)
    area = parsed.args.positionals[0].casefold() if parsed.args.positionals else ""
    wanted = _AREAS.get(area, area)
    lines = {name_of(rule): _notes(rule) for rule in rules_for(caller)
             if not wanted or any(word == wanted or word.startswith(f"{wanted}.") for word in (rule.program, *rule.words))}
    if not lines:
        raise Refused(f"You have no commands for {area!r}. Try one of: {', '.join(_AREAS)}, or `oma commands` for all.")
    text = "\n".join(f"{name}{notes}" for name, notes in sorted(lines.items()))
    yield Output("stdout", f"{text}\n\nAdd --help to a command for its options.\n".encode())
    yield Exit(0)


def _notes(rule: Rule) -> str:
    notes = [rule.help] if rule.help else []
    if rule.approval:
        notes.append("the owner has to say yes in the Console")
    elif rule.owner_turn:
        notes.append("only when the owner asks for it in chat")
    return f"  - {'; '.join(notes)}" if notes else ""


def _approval(caller: Caller, request: Request) -> Iterator[Event]:
    """``approvals.show(caller, id)`` yields the state and the saved result, and refuses an ID the caller didn't ask for."""
    from .. import approvals

    _, parsed = find(request, caller)
    if len(parsed.args.positionals) != 1:
        raise Refused("Name the approval: oma approval show <id>")
    yield from approvals.show(caller, parsed.args.positionals[0])
