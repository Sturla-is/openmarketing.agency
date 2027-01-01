"""A campaign plan's short flow and the team lead's revisions, as the workspace serves and edits them.

The team lead writes the flow next to the plan (format: the oma-campaigns skill's `references/plan-flow.md`, checked
by the campaign schema); the Console draws it on the Plan tab, with what the team lead learned and the goals and plans
each of its revisions replaced (``oma_campaigns.learning``). The scout's trend list goes with it, for the Assets tab.
"""

from datetime import UTC, datetime
import json
import sqlite3

from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns.learning import CHANGES_FILE, LEARNINGS_FILE
from hermes_cli.oma_campaigns.plan_flow_card import queue_flow_card
from hermes_cli.oma_files import files

from .errors import WorkspaceError
from .paths import read_file

# The scout's list of rising formats (the oma-campaigns skill's `references/trend-scouting.md`).
TRENDS_FILE = "trends.md"


def _text(directory, name: str) -> str | None:
    try:
        return read_file(directory, name)[0].decode("utf-8-sig")
    except (OSError, WorkspaceError, UnicodeDecodeError):
        # Missing, a link, oversized or unreadable: the campaign still shows, without it.
        return None


def _changes(directory) -> list[dict]:
    try:
        changes = json.loads(_text(directory, CHANGES_FILE) or "[]")
    except ValueError:
        return []
    return [{"at": change["at"], "reason": change["reason"], "goals": change["goals"], "plans": change["plans"]}
            for change in changes if isinstance(change, dict) and isinstance(change.get("at"), str)
            and isinstance(change.get("reason"), str) and isinstance(change.get("goals"), list)
            and isinstance(change.get("plans"), list)] if isinstance(changes, list) else []


def _trends(directory) -> dict | None:
    text = _text(directory, TRENDS_FILE)
    if not text or not text.strip():
        return None
    try:
        changed = files.stat(TRENDS_FILE, dir_fd=directory, follow_symlinks=False).st_mtime
    except OSError:
        return None  # replaced or removed while it was read
    return {"text": text, "updatedAt": datetime.fromtimestamp(changed, UTC).isoformat(timespec="seconds")}


def projection(data: dict, directory) -> dict:
    """The saved flow, the team lead's learnings, its plan revisions and the scout's trends for the Console, when present."""
    flow = data.get("flow")
    learnings, trends = _text(directory, LEARNINGS_FILE), _trends(directory)
    return {**({"flow": flow} if isinstance(flow, dict) else {}),
            **({"learnings": learnings} if learnings and learnings.strip() else {}),
            **({"trends": trends} if trends else {}),
            "planChanges": _changes(directory)}


def drop_if_outgrown(document, plan: dict) -> None:
    """Drop the flow once a person rewrites the goals or plans it summarises, and ask the team lead for a new one."""
    if not any(document.get(key) != plan[key] for key in ("goals", "plans")):
        return
    document.pop("flow", None)
    board = document.get("kanban_board")
    if document.get("installation_state") != "installed" or not isinstance(board, str) or not kanban_db.board_exists(board):
        return
    try:
        with connect_closing(board=board) as conn:
            queue_flow_card(conn, {**document, **plan}, board)
    except sqlite3.Error:
        # The plan edit still saves; the campaign's next completed task asks for the flow instead.
        pass
