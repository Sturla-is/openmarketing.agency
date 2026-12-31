"""Sessions and passes, and what each agent's session may see.

The launcher opens a session per container and asks for a pass per command, both on the control socket. This module
decides from OMA's own records who the profile is and which host folders its container gets. The caller names only
the profile; its role, campaign, web access and folders are never taken from the request.

What each agent gets, all at the same path as on the host (``w``: can write)::

    every agent       w  oma/agents/<id>/{tmp,saves}, the workspace of the card this session works on
                         its skills, skills.external_dirs, oma-bundle/skills, oma/plays, oma/brand, oma/playbook,
                         files the owner gave OMA to keep, its own cache/media folders and CAPTCHA pictures, its other
                         running cards
    default           w  oma/brand, oma/playbook, oma/staging, oma/plays, cache/oma-brand; reads chat uploads
    campaign agents   w  oma/campaigns/<id>/learnings.md, and the notes and folders its play keeps there (``_PLAYS``)
                         the campaign's skipped drafts, teammates' {tmp,saves}, the campaign's previews, card workspaces and attachments
    collector            nothing, and no web

The first folder is the agent's work folder. Passes and web tokens are kept as hashes, in memory only.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from hashlib import sha256
import hmac
import logging
import os
from pathlib import Path
import re
from secrets import token_hex
import sqlite3
import stat
from threading import RLock
from typing import TypeVar, get_args

from hermes_cli.oma_broker.protocol import Caller, Kind, Role, Session, Turn
from hermes_cli.oma_campaigns.learning import LEARNINGS_FILE
from hermes_cli.oma_campaigns.skips import SKIPS
from hermes_cli.oma_campaigns.source import campaign_fields, checked_id, read_mapping
from hermes_cli.oma_files import files
from hermes_constants import (
    CONNECTOR_DOWNLOADS_SUBDIR, PROFILE_ID_RE, get_default_hermes_root, get_hermes_dir, get_real_home,
    named_profile_is_live,
)

logger = logging.getLogger(__name__)

_Held = TypeVar("_Held")
MAX_SESSIONS = 200
MAX_PASSES = 128  # per session: its running commands, background ones included
_TOKEN = re.compile(r"[0-9a-f]{64}")
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
# What a play's rules have the team keep beside the campaign's own records: single files, then folders.
_PLAYS: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    "founder-posts": (("voice.md",), ()),
    "product-social": (("product-facts.md", "post-log.md", "reply-log.md", "trends.md", "brand-voice.md", "take-ledger.md"),
                       ("generated", "look")),
    "ugc": (("product-facts.md", "post-log.md", "reply-log.md", "trends.md", "brand-voice.md", "take-ledger.md"), ("generated", "look")),
    "buying-intent-listening": ((), ("listening",)),
    "technical-seo-sweep": ((), ("site-health",)),
}
# Plays that post video: they hand recordings over and book each video's day on the brand's shelf (``media-shelf``).
_SHELF_PLAYS = frozenset({"clips", "product-social", "tutorials", "ugc"})
_PRIVATE_NAMES = frozenset({".env", "config.yaml", "state.db", "auth.json"})
_WEB = {"default": "public", "campaign": "public", "maintenance": "public+apps"}


class SessionError(Exception):
    """A refusal on the control socket, with its HTTP status."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


class MountRefused(ValueError):
    """A folder that must not be given to a container."""


@dataclass(frozen=True, slots=True)
class Who:
    """An agent, as OMA's records describe it."""

    profile: str
    home: Path
    role: Role
    campaign_id: str | None = None
    agent_role: str | None = None
    team: tuple[str, ...] = ()  # every agent of the campaign


@dataclass(frozen=True, slots=True)
class Mount:
    path: Path
    write: bool = False


@dataclass(frozen=True, slots=True)
class Opened:
    session: Session
    web_token: str = field(repr=False)
    mounts: tuple[Mount, ...] = ()


# ---------------------------------------------------------------------------- who is asking

def identify(root: Path, profile: object) -> Who:
    """The agent behind *profile*, or ``SessionError`` 403. *root* is the default agent's resolved home."""
    unknown = SessionError(403, "OMA doesn't know this agent, so it gets no session.")
    if not isinstance(profile, str) or not PROFILE_ID_RE.fullmatch(profile):
        raise unknown
    if profile == "default":
        return Who(profile, root, "default")
    home = root / "profiles" / profile
    if home.parent.is_symlink() or home.is_symlink() or not named_profile_is_live(home):
        raise unknown
    if profile == "maintenance":
        return Who(profile, home, "maintenance")
    campaign_id, _, agent_role = profile.partition("__")
    try:
        path = _inside(root, "oma", "campaigns", checked_id(campaign_id), "config.yaml")
        config = read_mapping(path)
        team = tuple(campaign_fields(config, campaign_id)["agents"])
        record = read_mapping(_inside(root, "oma", "agents", profile, "config.yaml"))
    except (OSError, ValueError):
        raise unknown from None
    installed = config.get("installation_state") is not None or "kanban_board" in config
    if (not agent_role or not installed or profile not in team or record.get("id") != profile
            or record.get("campaign_id") != campaign_id):
        raise unknown
    return Who(profile, home, "campaign", campaign_id, agent_role, team)


def is_publisher(home: Path) -> bool:
    """Whether the agent whose Hermes home is *home* is a campaign's publisher: the broker's own answer for the
    commands only a publisher may run, for code that runs in the agent's process instead of behind a pass. Anything
    unclear is a no."""
    from hermes_cli.oma_broker.table import agent_roles

    try:
        home = home.resolve()
        if home.parent.name != "profiles":
            return False
        who = identify(home.parent.parent, home.name)
        session = Session(id="", profile=who.profile, home=who.home, role=who.role, campaign_id=who.campaign_id,
                          agent_role=who.agent_role, chat_session_id="")
        return agent_roles("publisher")(Caller(session=session, turn="oma", pass_id=""))
    except (Exception, SystemExit) as error:  # an unreadable config ends in SystemExit
        if not isinstance(error, SessionError):
            logger.warning("Could not tell which agent this is: %s", type(error).__name__)
        return False


# ---------------------------------------------------------------------------- what it may see

def _inside(root: Path, *parts: str) -> Path:
    """A path below *root* with no link in any part."""
    path = root
    for part in parts:
        if part in ("", ".", "..") or "/" in part:
            raise MountRefused(f"{part!r} can't be part of a path")
        path = path / part
        if path.is_symlink():
            raise MountRefused(f"{path} is a link")
    return path


def _private(root: Path) -> tuple[Path, ...]:
    """What no source may be or contain: every Hermes home, ``.oma`` folder and user home."""
    homes = [root, root / ".oma", root / "profiles", *(path for path in root.parents if path.name == ".oma")]
    try:
        homes += [entry for entry in (root / "profiles").iterdir() if entry.is_dir()]
    except OSError:
        pass
    homes += [get_default_hermes_root(), Path.home(), Path(get_real_home())]
    return tuple(dict.fromkeys(home.resolve() for home in homes))


def check_source(root: Path, source: Path, private: Iterable[Path] | None = None) -> Path:
    """*source* when a container may have it, else ``MountRefused``."""
    if source.resolve() != source or not source.is_relative_to(root):
        raise MountRefused(f"{source} is or goes through a link")
    for home in _private(root) if private is None else private:
        if home == source or home.is_relative_to(source):
            raise MountRefused(f"{source} is or contains {home}")
    # These folders hold agents' settings, campaign databases and boards side by side with their work.
    records = {root / "profiles", root / "oma" / "agents", root / "oma" / "campaigns", root / "kanban" / "boards"}
    if source in records or source.parent in records or source in {root / "oma", root / "kanban"}:
        raise MountRefused(f"{source} holds records")
    if ".oma" in source.relative_to(root).parts or source.name in _PRIVATE_NAMES:
        raise MountRefused(f"{source} is private")
    info = source.lstat()
    if not (stat.S_ISDIR(info.st_mode) or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1)):
        raise MountRefused(f"{source} isn't a plain file or folder")
    return source


def check_skills(source: Path, private: Iterable[Path]) -> Path:
    """A folder of ``skills.external_dirs`` when a container may read it. A profile's config names it, and it is mostly
    outside OMA, so it must also look like skills: a name such as ``~/.ssh`` or a whole project is left out."""
    if source.resolve() != source or not source.is_dir():
        raise MountRefused(f"{source} isn't a plain folder")
    around = []
    for home in private:
        if home == source or home.is_relative_to(source):
            raise MountRefused(f"{source} is or contains {home}")
        if source.is_relative_to(home) and home not in (Path.home().resolve(), Path(get_real_home()).resolve()):
            around.append(home)
    if around:  # inside a Hermes home or ``.oma``: only its skills
        inside = source.relative_to(max(around, key=lambda home: len(home.parts))).parts
        if inside[:1] != ("skills",) and inside[:2] != ("oma-bundle", "skills"):
            raise MountRefused(f"{source} is private")
    elif ".oma" in source.parts:
        raise MountRefused(f"{source} is private")
    if held := sorted(name for name in _PRIVATE_NAMES if (source / name).exists()):
        raise MountRefused(f"{source} holds {held[0]}")
    if not any(True for depth in ("", "*/", "*/*/") for _ in source.glob(f"{depth}SKILL.md")):
        raise MountRefused(f"{source} holds no skills")
    return source


def _external_skills(who: Who) -> list[Path]:
    from agent.runtime_scope import bind_profile_scope
    from agent.skill_utils import get_external_skills_dirs

    try:
        with bind_profile_scope(who.home, hydrate_secrets=False):
            return get_external_skills_dirs()
    except (Exception, SystemExit) as error:  # an unreadable config ends in SystemExit
        logger.warning("Could not read the external skill folders of %s: %s", who.profile, error)
        return []


def _folder(root: Path, *parts: str) -> Path:
    """A folder below *root*, made when it is missing: a folder that appears later isn't seen by the container."""
    path = root
    for number in range(len(parts)):
        path = _inside(root, *parts[:number + 1])
        try:
            path.mkdir(mode=0o700)
        except FileExistsError:
            pass
    return path


def _note(root: Path, *parts: str) -> Path:
    path = _inside(root, *parts)
    try:
        os.close(files.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | files.O_NOFOLLOW, 0o600))
    except FileExistsError:
        pass
    return path


def _running_cards(root: Path, who: Who) -> Iterator[tuple[tuple[str, ...], str]]:
    """The board folder and ID of each card *who* works on now."""
    from hermes_cli.kanban_db import list_tasks
    from hermes_cli.kanban_db_connect import connect_closing

    boards = root / "kanban" / "boards"
    if who.campaign_id is not None:
        found = [("kanban", "boards", f"campaign-{who.campaign_id}")]
    else:
        names = sorted(entry.name for entry in boards.iterdir() if entry.is_dir()) if boards.is_dir() else []
        found = [("kanban",), *(("kanban", "boards", name) for name in names)]
    for parts in found:
        database = ("kanban.db",) if parts == ("kanban",) else (*parts, "kanban.db")
        try:
            path = _inside(root, *database)
            if not path.is_file():
                continue
            with connect_closing(path) as conn:
                cards = list_tasks(conn, assignee=who.profile, status="running")
        except (OSError, ValueError, sqlite3.Error) as error:
            logger.warning("Could not read the board %s: %s", "/".join(parts), error)
            continue
        # A card may name any folder on this host as its workspace. Only OMA's own folder for the card is given.
        yield from ((parts, card.id) for card in cards if _ID.fullmatch(card.id))


def _campaign_plays(root: Path, campaign_id: str) -> set[str | None]:
    """The campaign's play, and ours when a play of the owner's own was made from it."""
    from hermes_cli.oma_campaigns.kickoff import _play, campaign_play

    try:
        config = read_mapping(_inside(root, "oma", "campaigns", campaign_id, "config.yaml"))
        based_on = str(_play(root, config).get("based_on") or "").partition("@")[0]
        return {campaign_play(root, config), based_on}
    except (OSError, ValueError):
        return set()


def _play_files(root: Path, campaign_id: str, plays: set[str | None]) -> tuple[list[str], list[str]]:
    """The notes and folders the campaign's plays keep."""
    here = root / "oma" / "campaigns" / campaign_id
    files, folders = [], []
    for play, (notes, places) in _PLAYS.items():
        files += [name for name in notes if play in plays or (here / name).exists()]
        folders += [name for name in places if play in plays or (here / name).exists()]
    return files, folders


def _wanted(root: Path, who: Who, task_id: str | None) -> Iterator[tuple[Callable[[], Path], bool]]:
    from terminal_backends.credential_files import _CACHE_DIRS

    default = who.role == "default"

    def folder(*parts: str, write: bool = False):
        return (lambda: _folder(root, *parts)), write

    for name in ("tmp", "saves"):
        yield folder("oma", "agents", who.profile, name, write=True)
    home = who.home.relative_to(root).parts
    yield folder(*home, "skills")
    yield folder("oma-bundle", "skills")
    for name in ("brand", "playbook", "plays"):
        yield folder("oma", name, write=default)
    yield folder("oma", "uploads", "onboarding")
    for new, old in _CACHE_DIRS:
        yield folder(*get_hermes_dir(new, old, home=who.home).relative_to(root).parts)
    yield folder(*home, *CONNECTOR_DOWNLOADS_SUBDIR.parts)
    yield folder(*home, "cache", "captcha")  # the pictures the CAPTCHA solver names in its answers
    if default:
        yield folder("oma", "staging", write=True)
        yield folder("cache", "oma-brand", write=True)
        yield folder("oma", "uploads", "chat")
    if who.campaign_id is not None:
        def note(name: str, write: bool):
            return (lambda: _note(root, "oma", "campaigns", who.campaign_id, name)), write

        yield note(LEARNINGS_FILE, True)
        yield note(SKIPS, False)
        plays = _campaign_plays(root, who.campaign_id)
        if plays & _SHELF_PLAYS:
            yield folder("oma", "brand", "media", write=True)
        files, folders = _play_files(root, who.campaign_id, plays)
        for name in files:
            yield note(name, True)
        for name in folders:
            yield folder("oma", "campaigns", who.campaign_id, name, write=True)
        yield folder("oma", "previews", who.campaign_id)
        for mate in who.team:
            if mate != who.profile:
                yield folder("oma", "agents", mate, "tmp")
                yield folder("oma", "agents", mate, "saves")
        for name in ("workspaces", "attachments"):
            yield folder("kanban", "boards", f"campaign-{who.campaign_id}", name)
    for board, card in _running_cards(root, who):
        yield folder(*board, "workspaces", card, write=card == task_id)
        yield folder(*board, "attachments", card)


def mounts_for(root: Path, who: Who, task_id: str | None = None) -> tuple[Mount, ...]:
    """The host folders for *who*'s container: its work folder first, then the rest, each folder before those inside it.
    *task_id* is the card this session works on: only that card's workspace can be written, and only while it runs."""
    private, found = _private(root), {}
    for make, write in _wanted(root, who, task_id):
        try:
            source = check_source(root, make(), private)
        except (OSError, ValueError) as error:
            logger.warning("Left out of %s's session: %s", who.profile, error)
            continue
        found[source] = found.get(source, False) or write
    for shared in _external_skills(who):
        try:
            found.setdefault(check_skills(shared, private), False)
        except (OSError, ValueError) as error:
            logger.warning("External skills left out of %s's session, so its commands can't read them: %s", who.profile, error)
    work = root / "oma" / "agents" / who.profile / "tmp"
    if work not in found:
        raise SessionError(503, f"OMA can't use the work folder of {who.profile}.")
    return tuple(Mount(path, found[path]) for path in sorted(found, key=lambda path: (path != work, path.parts)))


# ---------------------------------------------------------------------------- sessions and passes

def _digest(token: str) -> bytes:
    return sha256(token.encode()).digest()


def _alive(pid: int) -> bool:
    if os.name == "nt":
        from hermes_cli._subprocess_compat import win32_pid_exists

        return win32_pid_exists(pid)
    try:
        os.kill(pid, 0)  # windows-footgun: ok — Windows returned above
    except ProcessLookupError:
        return False
    except OSError:
        pass
    return True


@dataclass(slots=True)
class _Open:
    session: Session
    kind: Kind
    web: bytes = field(repr=False)
    pid: int | None = None  # the agent process that opened it
    passes: dict[str, tuple[bytes, Caller]] = field(default_factory=dict, repr=False)


class SessionStore:
    """Open sessions and their passes. *ended* is told the IDs of passes that stop working."""

    def __init__(self, root: Path | None = None, *, ended: Callable[[frozenset[str]], None] = lambda ids: None) -> None:
        self.root = (root or get_default_hermes_root()).resolve()
        self._ended, self._lock = ended, RLock()
        self._sessions: dict[str, _Open] = {}

    def open(self, profile: object, chat_session_id: object, kind: object = "agent", *, task_id: object = None,
             pid: int | None = None) -> Opened:
        """*task_id* is the card a card's worker works on. Two workers of one profile get only their own card's folder."""
        if kind not in get_args(Kind):
            raise SessionError(400, "A session is of kind agent, schedule or collector.")
        if not _text(chat_session_id, 200):
            raise SessionError(400, "A session needs the ID of its chat session.")
        task_id = _checked_task(task_id)
        who = identify(self.root, profile)
        mounts = () if kind == "collector" else mounts_for(self.root, who, task_id)
        token = token_hex(32)
        session = Session(
            id=f"s{token_hex(8)}", profile=who.profile, home=who.home, role=who.role, campaign_id=who.campaign_id,
            agent_role=who.agent_role, chat_session_id=chat_session_id, web="none" if kind == "collector" else _WEB[who.role], kind=kind)
        with self._lock:
            if len(self._sessions) >= MAX_SESSIONS:
                raise SessionError(429, "Too many sessions are open. Try again when one has ended.")
            self._sessions[session.id] = _Open(session, kind, _digest(token), pid)
        return Opened(session, token, mounts)

    def close(self, session_id: str) -> bool:
        with self._lock:
            gone = self._sessions.pop(session_id, None)
        if gone is None:
            return False
        self._ended(frozenset(gone.passes))
        return True

    def close_all(self) -> None:
        for session_id in self.ids():
            self.close(session_id)

    def sweep(self) -> list[str]:
        """End the sessions of agent processes that are gone, for example after a crash."""
        with self._lock:
            dead = [key for key, entry in self._sessions.items() if entry.pid is not None and not _alive(entry.pid)]
        return [key for key in dead if self.close(key)]

    def ids(self) -> list[str]:
        with self._lock:
            return list(self._sessions)

    def add_pass(self, session_id: object, turn: object, *, task_id: object = None, subagent: object = False,
                 actor: object = None) -> tuple[str, str]:
        """A new pass and its ID. The pass itself is returned once and never kept."""
        if turn not in get_args(Turn) or not isinstance(subagent, bool):
            raise SessionError(400, "A pass needs a turn (owner, oma, schedule or task) and whether it is for a subagent.")
        task_id = _checked_task(task_id)
        if actor is not None and not _text(actor, 200):
            raise SessionError(400, "The actor isn't valid.")
        token, pass_id = token_hex(32), f"p{token_hex(8)}"
        with self._lock:
            entry = self._sessions.get(session_id) if isinstance(session_id, str) else None
            if entry is None:
                raise SessionError(404, "This session has ended. Open it again.")
            if turn == "owner" and entry.kind != "agent":
                raise SessionError(400, "Only a chat can have an owner turn.")
            if len(entry.passes) >= MAX_PASSES:
                raise SessionError(429, "Too many commands are running in this session. Wait for one to end.")
            entry.passes[pass_id] = _digest(token), Caller(
                session=entry.session, turn=turn, pass_id=pass_id, task_id=task_id, subagent=subagent,
                actor=actor if turn == "owner" else None)
        return token, pass_id

    def end_pass(self, pass_id: str) -> bool:
        with self._lock:
            found = any(entry.passes.pop(pass_id, None) for entry in self._sessions.values())
        if found:
            self._ended(frozenset({pass_id}))
        return found

    def caller(self, token: object) -> Caller | None:
        """Who holds this pass now, or None."""
        with self._lock:
            return _holder(token, (held for entry in self._sessions.values() for held in entry.passes.values()))

    def session_for_web_token(self, token: object) -> Session | None:
        with self._lock:
            return _holder(token, ((entry.web, entry.session) for entry in self._sessions.values()))


def _holder(token: object, held: Iterable[tuple[bytes, _Held]]) -> _Held | None:
    """Compares with every hash, so the time it takes says nothing about a near miss."""
    if not isinstance(token, str) or not _TOKEN.fullmatch(token):
        return None
    digest, found = _digest(token), None
    for known, holder in held:
        if hmac.compare_digest(known, digest):
            found = holder
    return found


def _checked_task(task_id: object) -> str | None:
    if task_id is None or (isinstance(task_id, str) and _ID.fullmatch(task_id)):
        return task_id
    raise SessionError(400, "The task ID isn't valid.")


def _text(value: object, limit: int) -> bool:
    return isinstance(value, str) and 0 < len(value) <= limit and value.isprintable()
