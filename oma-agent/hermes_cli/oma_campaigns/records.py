"""Read and save OMA's campaign and agent records from an agent's own terminal.

An agent's session may not open these records itself: they lie beside a campaign's database and may hold a key. So
``campaign`` and ``agent`` print a record without its secrets, and ``save-agents`` checks the files the default agent
prepared (in ``oma/staging/agents/<agent ID>/``, for example) and saves them as records. What was left out when a record
was read stays as it is when it is saved again. Outside a session the commands do the same.
"""

from __future__ import annotations

import argparse
from collections.abc import Iterator
from copy import deepcopy
from dataclasses import dataclass, field
import errno
import json
from pathlib import Path
import re
import sys

from hermes_cli.active_sessions import _FileLock
from hermes_cli.config import atomic_config_replace
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_cli.oma_workspace.paths import open_directory, open_relative_file, read_file, replace_file
import hermes_yaml as yaml
from utils.files import atomic_write_text

from .install import _agent_data_dir, _campaign_config_path, _campaigns_dir, _real_path, default_home
from .schema import validate_record
from .source import read_mapping

CONFIG, SOUL, SAVES = "config.yaml", "SOUL.md", "saves"
MAX_FILE = 256 * 1024
MAX_NOTES = 200
_AGENT = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")
_NOTE = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._-]{0,150}\.md")
_OMAS_OWN = frozenset({"default", "maintenance"})
_SECRET = re.compile(r"(?:^|[_-])(?:(?:api)?key|token|secret|password|passwd|credential|cookie|auth|authorization|"
                     r"header|env)s?$", re.IGNORECASE)
_SECRET_URL = re.compile(r"://[^/\s]*@|[?&][^=&]*(?:key|token|secret|sig|auth|pass)[^=&]*=", re.IGNORECASE)
_KEY_NAMES = frozenset({"all-keys", "available-keys"})  # OMA lists there which keys an agent has, never a value
_CONNECTIONS = frozenset({"integration_connections", "composio_router"})


# ----------------------------------------------------------------------------- without secrets

def without_secrets(record: dict) -> tuple[dict, list[tuple[str, ...]]]:
    """*record* as an agent may read it, and where something was left out."""
    left_out: list[tuple[str, ...]] = []

    def clean(value: object, path: tuple[str, ...]) -> object:
        if isinstance(value, dict):
            kept = {}
            for key, item in value.items():
                at = (*path, str(key))
                if _hidden(at, item):
                    left_out.append(at)
                else:
                    kept[key] = clean(item, at)
            return kept
        if isinstance(value, list):
            # A list is shown whole or not at all, so that saving it again can't lose a part of it.
            before = len(left_out)
            items = [clean(item, (*path, str(number))) for number, item in enumerate(value)]
            if len(left_out) > before or any(isinstance(item, str) and _SECRET_URL.search(item) for item in value):
                del left_out[before:]
                left_out.append(path)
                return []
            return items
        return value

    shown = clean(record, ())
    for path in left_out:  # a list that was left out is not there, instead of empty
        holder = shown
        for key in path[:-1]:
            holder = holder.get(key, {}) if isinstance(holder, dict) else {}
        if isinstance(holder, dict):
            holder.pop(path[-1], None)
    return shown, left_out


def _hidden(path: tuple[str, ...], value: object) -> bool:
    name = path[-1]
    if value is None or isinstance(value, (bool, int, float)) or path[0] in _KEY_NAMES:
        return False
    if path[0] in _CONNECTIONS:
        return len(path) == 1
    return bool(_SECRET.search(name)) or (isinstance(value, str) and bool(_SECRET_URL.search(value)))


def with_secrets(record: dict, saved: dict) -> dict:
    """*record* with what :func:`without_secrets` left out of *saved*. A new value in its place counts."""
    merged = deepcopy(record)
    for path in without_secrets(saved)[1]:
        value: object = saved
        for key in path:
            value = value.get(key) if isinstance(value, dict) else None
        holder = merged
        for key in path[:-1]:
            holder = holder.setdefault(key, {}) if isinstance(holder, dict) else None
        if isinstance(holder, dict):
            holder.setdefault(path[-1], value)
    return merged


def changed_settings(saved: dict, new: dict) -> Iterator[tuple[str, ...]]:
    """Where *new* differs from *saved*."""
    for key in dict.fromkeys((*saved, *new)):
        old, now = saved.get(key), new.get(key)
        if (key in saved) == (key in new) and old == now:
            continue
        if isinstance(now, dict) and isinstance(old, dict | None):
            yield from ((str(key), *path) for path in changed_settings(old or {}, now)) if now else [(str(key),)]
        else:
            yield (str(key),)


# ----------------------------------------------------------------------------- reading

def _shown(record: dict, *notes: str) -> str:
    kept, left_out = without_secrets(record)
    if left_out:
        notes = (*notes, "Left out, because it can hold a secret: " + ", ".join(".".join(path) for path in left_out))
    return "".join(f"# {note}\n" for note in notes) + yaml.safe_dump(kept, sort_keys=False, allow_unicode=True)


def campaign_record(campaign_id: str | None) -> str:
    """A campaign's saved record: a campaign agent's own, or for the default agent any campaign's and any draft."""
    from .publications import PublicationError, _agent_campaign
    from .setup_questions import described, saved

    try:
        home, own, _ = _agent_campaign()
    except (PublicationError, ValueError):
        home, own = default_home(), None
    if own is not None and campaign_id not in (None, own):
        raise ValueError(f"You can only read your own campaign, {own}.")
    if not (wanted := own or campaign_id):
        raise ValueError("Give the campaign's ID.")
    path = _campaign_config_path(_campaigns_dir(home), wanted)
    try:
        record = read_mapping(path)
    except FileNotFoundError:
        raise ValueError(f"There is no campaign {wanted!r}, and no draft of it.") from None
    try:
        answers = described(home, record, saved(home, record) or {})
    except (OSError, ValueError, KeyError):
        answers = []  # The record is what the agent needs; it can work without them.
    return _shown(record, *(f"Answered at the setup: {item['question']} {item['answer']}" for item in answers))


def _agent_folder(home: Path, agent_id: str) -> Path:
    if not _AGENT.fullmatch(agent_id):
        raise ValueError("Give the agent's ID, such as social-media__writer.")
    return _real_path(_real_path(_real_path(home / "oma") / "agents") / agent_id)


def _record(folder: Path) -> dict:
    path = _real_path(folder / CONFIG)
    return read_mapping(path) if path.is_file() else {}


def _notes(folder: Path) -> list[str]:
    saves = _real_path(folder / SAVES)
    return sorted(file.name for file in saves.iterdir() if _NOTE.fullmatch(file.name)) if saves.is_dir() else []


def agent_record(agent_id: str, name: str = CONFIG) -> str:
    folder = _agent_folder(default_home(), agent_id)
    if not (folder / CONFIG).is_file():
        raise ValueError(f"There is no agent {agent_id!r}.")
    if name == CONFIG:
        notes = _notes(folder)
        return _shown(_record(folder), *([f"Notes: {', '.join(f'{SAVES}/{note}' for note in notes)}"] if notes else []))
    parts = name.split("/")
    if name != SOUL and not (len(parts) == 2 and parts[0] == SAVES and _NOTE.fullmatch(parts[1])):
        raise ValueError(f"Read {CONFIG}, {SOUL} or {SAVES}/<note>.md.")
    # An agent writes its own notes, so a link there is never followed.
    with open_directory(folder) as top, open_relative_file(top, parts) as (parent, last):
        return read_file(parent, last, max_size=MAX_FILE)[0].decode("utf-8-sig")


# ----------------------------------------------------------------------------- saving

@dataclass(frozen=True)
class Prepared:
    """One agent's files, read and checked but not saved."""

    id: str
    config: dict | None
    soul: str | None
    notes: dict[str, bytes] = field(default_factory=dict)


def _text(file: Path) -> str:
    if file.is_symlink() or not file.is_file():
        raise ValueError(f"{file} isn't a plain file.")
    if file.stat().st_size > MAX_FILE:
        raise ValueError(f"{file} is larger than 256 KiB.")
    return file.read_text(encoding="utf-8-sig")


def prepare(source: Path) -> Prepared:
    if source.is_symlink() or not source.is_dir():
        raise ValueError(f"{source} isn't a folder. Give a folder with the agent's {CONFIG} and {SOUL}.")
    if other := sorted(entry.name for entry in source.iterdir() if entry.name not in (CONFIG, SOUL, SAVES)):
        raise ValueError(f"{source} may hold only {CONFIG}, {SOUL} and {SAVES}/, not {', '.join(other[:5])}.")
    config = None
    if (source / CONFIG).exists() or (source / CONFIG).is_symlink():
        _text(source / CONFIG)
        config = read_mapping(source / CONFIG)
    soul = _text(source / SOUL) if (source / SOUL).exists() or (source / SOUL).is_symlink() else None
    if soul is not None and not soul.strip():
        raise ValueError(f"{source / SOUL} is empty.")
    notes = {}
    if (source / SAVES).is_symlink():
        raise ValueError(f"{source / SAVES} is a link.")
    for file in sorted((source / SAVES).iterdir()) if (source / SAVES).is_dir() else ():
        if not _NOTE.fullmatch(file.name):
            raise ValueError(f"{file}: notes are Markdown files (.md) without folders.")
        notes[file.name] = _text(file).encode()
    if len(notes) > MAX_NOTES:
        raise ValueError(f"{source / SAVES} holds more than {MAX_NOTES} notes.")
    if config is None and soul is None and not notes:
        raise ValueError(f"{source} holds nothing to save.")
    return Prepared(str(source.name if config is None else config.get("id")), config, soul, notes)


def save_agents(home: Path, sources: list[Path]) -> dict:
    """Check every folder, then save them all."""
    found = [prepare(source) for source in sources]
    if len({agent.id for agent in found}) != len(found):
        raise ValueError("Two folders are for the same agent.")
    checked = []
    for agent in found:
        folder = _agent_folder(home, agent.id)
        if agent.id in _OMAS_OWN:
            raise ValueError(f"OMA keeps the record of {agent.id}. The owner changes it in the Console.")
        saved = _record(folder)
        config = None if agent.config is None else with_secrets(agent.config, saved)
        if config is not None:
            validate_record("agent", config, f"{agent.id}/{CONFIG}")
            campaign = config["campaign_id"]
            if campaign is not None and agent.id.partition("__")[0] != campaign:
                raise ValueError(f"{agent.id}: the ID must start with its campaign's, {campaign}__.")
        elif not saved:
            raise ValueError(f"{agent.id} is new, so it needs its {CONFIG}.")
        if agent.soul is None and not _real_path(folder / SOUL).is_file():
            raise ValueError(f"{agent.id} has no {SOUL} yet. Write one beside its {CONFIG}.")
        checked.append((agent, folder, config))
    for agent, folder, config in checked:
        _save(home, agent, folder, config)
    return {"saved": [agent.id for agent in found], "folder": str(home / "oma" / "agents")}


def _save(home: Path, agent: Prepared, folder: Path, config: dict | None) -> None:
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    saves = _agent_data_dir(home, agent.id, SAVES)
    saves.mkdir(mode=0o700, exist_ok=True)
    with _FileLock(_real_path(folder / ".sync.lock"), timeout=10):  # the one OMA takes when it brings a record to its agent
        if config is not None:
            atomic_config_replace(folder / CONFIG, config)
        if agent.soul is not None:
            atomic_write_text(folder / SOUL, agent.soul)
    if agent.notes:
        with open_directory(saves) as notes:  # the agent itself writes there, so nothing goes through a link
            for name, content in agent.notes.items():
                replace_file(notes, name, 0o600, content, lambda: True)


# ----------------------------------------------------------------------------- the command

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Read and save OMA's campaign and agent records.")
    commands = parser.add_subparsers(dest="command", required=True)
    campaign = commands.add_parser("campaign", help="Read a campaign's record, without secrets")
    campaign.add_argument("id", nargs="?", help="A campaign agent leaves it out: it reads its own campaign")
    agent = commands.add_parser("agent", help="Default agent: read an agent's record, persona or a note")
    agent.add_argument("id")
    agent.add_argument("file", nargs="?", default=CONFIG, help=f"{CONFIG} (the default), {SOUL} or {SAVES}/<note>.md")
    save = commands.add_parser("save-agents", help="Default agent: check and save agent records you prepared")
    save.add_argument("folder", nargs="+", type=Path,
                      help=f"A folder named after the agent's ID, with its {CONFIG}, {SOUL} and, if any, {SAVES}/<note>.md")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.command == "campaign":
            text = campaign_record(args.id)
        elif args.command == "agent":
            text = agent_record(args.id, args.file)
        else:
            text = json.dumps(save_agents(default_home(), args.folder), indent=2, ensure_ascii=False) + "\n"
    except OSError as error:
        reason = "it is a link" if error.errno == errno.ELOOP else error.strerror
        print(f"Error: {error.filename or 'the file'}: {reason}", file=sys.stderr)
        return 1
    except (ValueError, WorkspaceError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    sys.stdout.write(text if text.endswith("\n") else f"{text}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
