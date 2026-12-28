"""``hermes --run-module hermes_cli.oma_campaigns.records``: OMA's campaign and agent records, for agents whose session
can't open them.

A saved record becomes the settings of an agent's profile on the host. Most settings there decide what runs outside the
session container (``terminal``, ``hooks``, ``plugins``, ``skills.external_dirs``, a model's address), so an agent changes
only the ones in ``SETTINGS``. Anything else in a record stays as the owner left it.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import PurePosixPath
import re

from ..protocol import Caller, Event, FilePart, Refused, Request, Rule
from ..runner import run_command
from ..table import Args, find, roles
from .campaigns import check_campaign, command

MODULE = ("--run-module", "hermes_cli.oma_campaigns.records")
#: What an agent may set in a record. A name covers everything below it.
SETTINGS = frozenset({
    ("id",), ("name",), ("description",), ("campaign_id",), ("version",), ("oma_skills",), ("jobs",), ("timezone",),
    ("agent", "enabled_toolsets"), ("agent", "disabled_toolsets"), ("agent", "max_turns"), ("agent", "reasoning_effort"),
    ("tools", "tool_search"), ("tools", "eager_toolsets"), ("kanban", "auto_decompose"), ("cron", "catch_up_missed"),
    ("skills", "enabled"), ("skills", "disabled"), ("skills", "auto_load"),
    ("model", "default"), ("model", "provider"), ("model", "model"),
})
_AGENT = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")


def _campaign(caller: Caller, args: Args) -> None:
    check_campaign(caller, args.positionals[0] if args.positionals else None)


def _agent(caller: Caller, args: Args) -> None:
    if args.positionals and not _AGENT.fullmatch(args.positionals[0]):
        raise Refused("Give the agent's ID, such as social-media__writer.")


def _save(caller: Caller, request: Request) -> Iterator[Event]:
    if caller.subagent:
        raise Refused("A subagent can't save records. Leave it to the agent that started you.")
    for path in find(request, caller)[1].args.positionals:
        _check_settings(caller, path, request.files.get(path))
    yield from run_command(caller, request)


def _check_settings(caller: Caller, path: str, part: FilePart | None) -> None:
    import hermes_yaml as yaml
    from hermes_cli.oma_campaigns.records import CONFIG, MAX_FILE, changed_settings, with_secrets
    from hermes_cli.oma_campaigns.source import read_mapping
    from hermes_cli.oma_workspace.paths import managed_path

    source = (part.entries or {}).get(CONFIG) if part is not None else None
    if source is None:
        return  # only a persona or notes, or nothing at all: the command says what is missing
    if len(source) > MAX_FILE:
        raise Refused(f"{path}/{CONFIG} is larger than 256 KiB.", 1)
    try:
        record = yaml.safe_load(source.decode("utf-8-sig"))
    except (yaml.YAMLError, ValueError, RecursionError):
        return  # the command says so
    agent = record.get("id") if isinstance(record, dict) else None
    if not isinstance(agent, str) or not _AGENT.fullmatch(agent):
        raise Refused(f"{path}/{CONFIG} needs the agent's ID as `id`, such as social-media__writer.", 1)
    try:
        saved = read_mapping(managed_path(caller.session.home, "oma", "agents", agent, CONFIG))
    except FileNotFoundError:
        saved = {}
    except (OSError, ValueError):
        raise Refused(f"The saved record of {agent} can't be read. Tell the owner.", 1) from None
    changed = [setting for setting in changed_settings(saved, with_secrets(record, saved)) if not _open(setting, record, saved)]
    if changed:
        names = ", ".join(sorted(".".join(setting) for setting in changed)[:8])
        raise Refused(f"Nothing was saved. {PurePosixPath(path).name}: you can't set {names}. The owner decides this in the "
                      "Console. Leave it as it was, or out of a new record.", 1)


def _open(setting: tuple[str, ...], record: dict, saved: dict) -> bool:
    if setting == ("model",):  # the short form, a model's name
        return isinstance(record.get("model"), str) and not isinstance(saved.get("model"), dict)
    return any(setting[:length] in SETTINGS for length in range(1, len(setting) + 1))


def rules() -> list[Rule]:
    default = roles("default")
    return [
        command(MODULE, "campaign", roles("default", "campaign"), "Read a campaign's record", positionals=1, check=_campaign),
        command(MODULE, "agent", default, "Read an agent's record, persona or note", positionals=2, check=_agent),
        command(MODULE, "save-agents", default, "Check and save agent records you prepared", positionals=None,
                files=frozenset({"@0+"}), handler=_save),
    ]
