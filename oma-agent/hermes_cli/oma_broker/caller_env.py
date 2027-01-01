"""The environment of a command the broker runs: built from nothing, with what the pass says about the caller."""

from __future__ import annotations

from collections.abc import Mapping
from contextlib import closing
from dataclasses import dataclass
import logging
import os
from pathlib import Path
import sqlite3

from .protocol import (DESKTOP_ENV, ENV_GATE_PORT, ENV_IMAGE, ENV_INSTALL, ENV_MEMORY, ENV_PROXY_PORT, ENV_REQUIRED,
                       ENV_RUN_DIR, SYSTEM_ENV, Caller, Refused)
from .table import own_profile

logger = logging.getLogger(__name__)

# The only names a command takes from the broker's own environment: the host, the release and where OMA's parts are.
# No key belongs here. The real command reads what it needs from its own home, as it does today.
_FROM_BROKER = (
    "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TZ", "TMPDIR",
    "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
    "XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "PYTHONPYCACHEPREFIX",
    "HERMES_INSTALL_ROOT", "HERMES_RUNTIME_DIR", "HERMES_MANAGED_DIR", "HERMES_KANBAN_HOME", "HERMES_SCRATCH_DIR",
    "HERMES_DISABLE_LAZY_INSTALLS", "HERMES_DASHBOARD_PORT",
    "OMA_GATEWAY_PORT", "OMA_WORKSPACE_PORT", "OMA_CONSOLE_URL", "OMA_STATIC_DIR", "OMA_MAINTENANCE_QUEUE",
    "OMA_EXTERNAL_MCP_ENDPOINTS_FILE", "OMA_CAPTCHA_BIN", "OMA_FIRST_POST_MAX_DAYS",
    # On the owner's own computer, the claims of cards and publications are kept in another way.
    "OMA_DESKTOP", "OMA_DESKTOP_STATE_DIR",
    # So a command that would start agent code knows it must use a session container.
    ENV_REQUIRED, ENV_RUN_DIR, ENV_IMAGE, ENV_INSTALL, ENV_MEMORY, ENV_GATE_PORT, ENV_PROXY_PORT, *DESKTOP_ENV, *SYSTEM_ENV,
)


def environment(caller: Caller, extra: Mapping[str, str] | None) -> dict[str, str]:
    """Nothing but the broker's plain host names and what the pass says about the caller."""
    env = {name: os.environ[name] for name in _FROM_BROKER if name in os.environ}
    env.update((name, value) for name, value in os.environ.items() if name.startswith("LC_"))
    env.setdefault("PATH", os.defpath)
    session = caller.session
    env |= {"HERMES_HOME": str(session.home), "PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1",
            "GIT_PAGER": "cat", "PAGER": "cat", "AI_AGENT": "hermes-agent", "HERMES_AGENT": "true",
            "HERMES_TURN_LINEAGE": "1", "HERMES_SESSION_ID": session.chat_session_id,
            "HERMES_SESSION_PROFILE": session.profile}
    env |= _who_asks(caller)
    env |= _chat(caller)
    env |= _card(caller)
    return env | dict(extra or {})


def _who_asks(caller: Caller) -> dict[str, str]:
    """The names today's guards read: ``owner_chat_actor``, the preferences and the chat desk."""
    env = {}
    if caller.turn != "owner" or caller.subagent:
        env["HERMES_SESSION_AUTOMATIC"] = "1"
    if caller.turn == "schedule":
        env["HERMES_CRON_SESSION"] = "1"
    if caller.actor:
        name, _, channel = caller.actor.removesuffix(")").rpartition(" (")
        env["HERMES_SESSION_ACTOR_NAME"] = name or caller.actor
        if name and channel:
            env["HERMES_SESSION_PLATFORM"] = channel
    return env


def _chat(caller: Caller) -> dict[str, str]:
    """The chat this session belongs to, from the agent's own session records: a card the owner asks for goes there."""
    session = caller.session
    if caller.turn not in ("owner", "oma") or session.role != "default" or not session.chat_session_id:
        return {}
    from persistence_assembly import open_persistence_reader, profile_scope, store_exists

    try:
        if not store_exists(profile_scope(home=session.home)):
            return {}
        with open_persistence_reader(session.home, patience_s=2.0, record_init_error=False) as store:
            saved = store.sessions.get(session.chat_session_id)
    except Exception:  # the command still works: it links to the Console instead of using the chat
        logger.warning("Could not read which chat a session belongs to", exc_info=True)
        return {}
    if saved is None or not saved.chat_id:
        return {}
    env = {"HERMES_SESSION_PLATFORM": str(saved.source), "HERMES_SESSION_CHAT_ID": str(saved.chat_id)}
    return env | ({"HERMES_SESSION_THREAD_ID": str(saved.thread_id)} if saved.thread_id else {})


@dataclass(frozen=True, slots=True)
class _Card:
    board: str
    database: Path
    workspaces: Path
    workspace: str | None
    branch: str | None
    tenant: str | None


def _card(caller: Caller) -> dict[str, str]:
    """A card's worker and a subagent stay fenced from every board, as their terminals are today, and a worker keeps
    seeing only the board of its own card."""
    from agent.delegation_context import DELEGATED_CHILD_ENV_MARKER

    if not caller.task_id and not caller.subagent:
        return {}
    root = _kanban_root(caller)
    env = {DELEGATED_CHILD_ENV_MARKER: str(root)}
    if not caller.task_id:
        return env
    card = _find_card(root, caller)
    if card is None:
        raise Refused("The card this command works for is no longer on its board.", 1)
    env |= {"HERMES_KANBAN_TASK": caller.task_id, "HERMES_KANBAN_BOARD": card.board, "HERMES_PROFILE": own_profile(caller),
            "HERMES_KANBAN_DB": str(card.database), "HERMES_KANBAN_WORKSPACES_ROOT": str(card.workspaces)}
    for name, value in (("WORKSPACE", card.workspace), ("BRANCH", card.branch)):
        if value:
            env[f"HERMES_KANBAN_{name}"] = value
    return env | ({"HERMES_TENANT": card.tenant} if card.tenant else {})


def _kanban_root(caller: Caller) -> Path:
    from hermes_constants import get_default_hermes_root

    return Path(os.environ.get("HERMES_KANBAN_HOME") or get_default_hermes_root(home=caller.session.home)).resolve()


def _find_card(root: Path, caller: Caller) -> _Card | None:
    boards = [(path.parent.name, path, path.parent / "workspaces")
              for path in sorted((root / "kanban" / "boards").glob("*/kanban.db"))]
    boards.append(("default", root / "kanban.db", root / "kanban" / "workspaces"))
    own = caller.session.campaign_id or caller.session.role
    boards.sort(key=lambda board: board[0] != own)
    for board, database, workspaces in boards:
        if database.is_symlink() or not database.is_file():
            continue
        with closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True, timeout=10)) as conn:
            row = conn.execute("SELECT workspace_path, branch_name, tenant FROM tasks WHERE id = ? AND assignee = ?",
                               (caller.task_id, own_profile(caller))).fetchone()
        if row:
            return _Card(board, database, workspaces, *row)
    return None
