"""Actions that wait for the owner: the exact command an agent asked for, kept until they answer in the Console.

For the command table and ``oma approval show``::

    ask(caller, rule, request, summary) -> Approval    save the request; asking again returns the same open approval
    show(caller, id) -> Iterator[Event]                the answer and the result, for the agent that asked
    get(id, caller) -> Approval                        the same as an object; ``Refused`` for anyone else's

For the control socket, which only the owner's Console reaches (``oma_workspace/sandbox_approvals.py``)::

    pending() -> list[dict]                            what waits or runs, and what was answered in the last day
    decide(id, approved) -> dict                       ``LookupError``: no such approval; ``Refused``: answered already

Each dict is ``Approval.view()``. A state is ``pending``, ``running``, ``done``, ``failed``, ``refused``, ``expired`` or
``unknown``. On yes the saved request is taken out of the store before it runs, so nothing can run it a second time. If the
broker stops in between, the approval ends as ``unknown`` and someone has to look. ``decide`` waits a while for the result
and otherwise answers ``running``.

Everything is in ``approvals.sqlite3`` in ``OMA_BROKER_DIR``, which only the broker's process opens.
"""

from __future__ import annotations

from base64 import b64decode, b64encode
from collections.abc import Generator, Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from hashlib import sha256
import json
import logging
import os
from pathlib import Path
import re
from secrets import token_hex
import sqlite3
from threading import Event as Flag, RLock, Thread
import time

from hermes_cli.oma_files import files

from . import audit
from .protocol import ENV_RUN_DIR, Caller, Event, Exec, Exit, FilePart, Need, Output, Refused, Request, Rule, Session, WriteFile

logger = logging.getLogger(__name__)

FILE = "approvals.sqlite3"
_DAY = 24 * 3600.0
EXPIRES = _DAY
RECENT = _DAY  # how long the Console still lists an answered one
KEEP = 30 * _DAY
MAX_OPEN = 5  # per agent
MAX_A_DAY = 20  # per agent
MAX_SAVED = 8 * 1024 * 1024
MAX_SHOWN = 4000  # characters of a command: the owner has to be able to read all of it
MAX_RESULT = 64 * 1024  # of each stream
DECIDE_WAIT = 45.0  # the Console gives up after 70 seconds
WAITING = 75

_CAMPAIGNS = ("--run-module", "hermes_cli.oma_campaigns")
# What the owner can set back afterwards. Anything else counts as final, so a new rule gets the careful question.
_CAN_UNDO = {(*_CAMPAIGNS, name) for name in ("mode", "replies", "directory-browser")}
_SECRET_NAME = re.compile(r"KEY|TOKEN|SECRET|PASS|AUTH|CREDENTIAL|COOKIE", re.IGNORECASE)
_SCHEMA = """
CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY,
    digest TEXT NOT NULL,
    agent TEXT NOT NULL,
    campaign_id TEXT,
    target TEXT,
    caller TEXT NOT NULL,
    action TEXT NOT NULL,
    summary TEXT NOT NULL,
    details TEXT NOT NULL,
    irreversible INTEGER NOT NULL,
    secret_output INTEGER NOT NULL,
    request BLOB,
    state TEXT NOT NULL,
    created_at REAL NOT NULL,
    expires_at REAL NOT NULL,
    settled_at REAL,
    exit_code INTEGER,
    stdout TEXT NOT NULL DEFAULT '',
    stderr TEXT NOT NULL DEFAULT ''
)
"""
_ANSWERED = {
    "running": "This was approved and runs now.",
    "done": "This was approved and has run.",
    "failed": "This was approved, but it didn't work.",
    "refused": "This was refused.",
    "expired": "This is too old to answer. The agent has to ask again.",
    "unknown": "This was approved, but OMA stopped while it ran. Check whether it was done.",
}
_TOLD = {
    "pending": ("The owner hasn't answered yet. Don't ask again.", WAITING),
    "running": ("The owner said yes. It is running now.", WAITING),
    "done": ("The owner said yes, and it was done.", 0),
    "failed": ("The owner said yes, but it didn't work.", 1),
    "refused": ("The owner said no. Don't ask again unless they bring it up.", 1),
    "expired": ("The owner didn't answer in time. Ask again only if it is still needed.", 1),
    "unknown": ("The owner said yes, but OMA stopped while it ran, so nobody knows if it was done. Check that before you "
                "ask again.", 1),
}

_lock = RLock()  # around every use of the store
_active: set[str] = set()  # approvals this process runs now


@dataclass(frozen=True, slots=True)
class Approval:
    id: str
    agent: str
    campaign_id: str | None  # the asking agent's own
    target: str | None  # the campaign it happens to
    action: str
    summary: str
    details: tuple[str, ...]
    irreversible: bool
    created_at: float
    expires_at: float
    state: str
    exit_code: int | None = None
    stdout: str = field(default="", repr=False)
    stderr: str = field(default="", repr=False)

    def view(self) -> dict:
        """What the Console shows. ``result`` is None until there is an answer."""
        printed = "\n".join(text.strip() for text in (self.stdout, self.stderr) if text.strip())
        return {"id": self.id, "agent": self.agent, "campaign_id": self.campaign_id, "target": self.target,
                "action": self.action,
                "summary": self.summary, "details": list(self.details), "irreversible": self.irreversible,
                "created_at": _iso(self.created_at), "expires_at": _iso(self.expires_at), "state": self.state,
                "result": None if self.state == "pending" else printed[:MAX_SHOWN] or _ANSWERED[self.state]}


# ---------------------------------------------------------------------------- the agent's side

def ask(caller: Caller, rule: Rule, request: Request, summary: str) -> Approval:
    """Save *request* for the owner's answer. ``Refused`` when the agent asks too much or for too much."""
    from .table import command_text

    session, command = caller.session, command_text(request)
    try:
        command.encode()
    except UnicodeEncodeError:
        raise Refused("This command has characters the owner can't be shown.") from None
    command = _plain(command)
    if len(command) > MAX_SHOWN or len(summary) > MAX_SHOWN:
        raise Refused("This command is too long for the owner to read. Make it shorter.")
    saved = _pack(request)
    if len(saved) > MAX_SAVED:
        raise Refused(f"A command that waits for the owner can hold up to {MAX_SAVED // 1024 // 1024} MB.")
    digest, now = _digest(session.profile, saved), time.time()
    with _store() as conn:
        row = conn.execute("SELECT * FROM approvals WHERE digest = ? AND agent = ? AND state IN ('pending', 'running')",
                           (digest, session.profile)).fetchone()
        if row is not None:
            return _approval(row)
        waiting, today = conn.execute(
            "SELECT count(*) FILTER (WHERE state = 'pending'), count(*) FILTER (WHERE created_at > ?) FROM approvals "
            "WHERE agent = ?", (now - _DAY, session.profile)).fetchone()
        if waiting >= MAX_OPEN:
            raise Refused(f"{waiting} of your requests already wait for the owner. Wait for their answers first.")
        if today >= MAX_A_DAY:
            raise Refused("You asked the owner for too many approvals today. Try again tomorrow.")
        who = {"session": session.id, "profile": session.profile, "role": session.role, "campaign_id": session.campaign_id,
               "agent_role": session.agent_role, "chat_session_id": session.chat_session_id, "kind": session.kind,
               "turn": caller.turn, "task_id": caller.task_id, "subagent": caller.subagent, "actor": caller.actor}
        row = {"id": f"a{token_hex(8)}", "digest": digest, "agent": session.profile, "campaign_id": session.campaign_id,
               "target": _target(caller, rule, request), "caller": json.dumps(who), "action": _action(rule), "summary": _plain(summary),
               "details": json.dumps(_details(caller, request, command)), "irreversible": rule.words not in _CAN_UNDO,
               "secret_output": rule.secret_output, "request": saved, "state": "pending", "created_at": now,
               "expires_at": now + EXPIRES}
        conn.execute(f"INSERT INTO approvals ({', '.join(row)}) VALUES ({', '.join(f':{name}' for name in row)})", row)
        return _approval(_row(conn, row["id"]))


def get(approval_id: str, caller: Caller) -> Approval:
    """An approval this agent asked for, in this session or an earlier one."""
    with _store() as conn:
        row = conn.execute("SELECT * FROM approvals WHERE id = ? AND agent = ?",
                           (_plain(approval_id), caller.session.profile)).fetchone()
    if row is None:
        raise Refused("You have no approval with this ID. Answers are kept for 30 days.")
    return _approval(row)


def show(caller: Caller, approval_id: str) -> Iterator[Event]:
    """The owner's answer on stderr, then what the command printed. The exit code is the command's own once it ran."""
    approval = get(approval_id, caller)
    text, code = _TOLD[approval.state]
    yield Output("stderr", f"{approval.summary}\n{text}\n".encode())
    for stream, printed in (("stdout", approval.stdout), ("stderr", approval.stderr)):
        if printed:
            yield Output(stream, printed.encode("utf-8", "replace"))
    yield Exit(approval.exit_code if approval.exit_code is not None else code)


# ---------------------------------------------------------------------------- the owner's side

def pending() -> list[dict]:
    with _store() as conn:
        rows = conn.execute("SELECT * FROM approvals WHERE settled_at IS NULL OR settled_at > ? "
                            "ORDER BY settled_at IS NOT NULL, created_at DESC", (time.time() - RECENT,)).fetchall()
    return [_approval(row).view() for row in rows]


def decide(approval_id: str, approved: bool) -> dict:
    """The owner's answer, which counts once."""
    if approved is not True:
        with _store() as conn:
            row = _open_row(conn, approval_id)
            conn.execute("UPDATE approvals SET state = 'refused', request = NULL, settled_at = ? WHERE id = ?",
                         (time.time(), approval_id))
        audit.event("approval refused", id=approval_id, agent=row["agent"], action=row["action"])
        return _load(approval_id).view()
    row, request = _claim(approval_id)
    audit.event("approval given", id=approval_id, agent=row["agent"], action=row["action"])
    finished = Flag()
    # Not a daemon: a broker that stops lets the command end, for as long as its supervisor allows.
    thread = Thread(target=_run, args=(row, request, finished), name="oma-broker-approved")
    try:
        thread.start()
    except RuntimeError:  # no more threads, so nothing ran
        _finish(approval_id, 70, "", "OMA was too busy to run this. Ask again.\n")
        raise Refused("OMA is too busy to run this now. The agent has to ask again.") from None
    finished.wait(DECIDE_WAIT)
    return _load(approval_id).view()


def _claim(approval_id: str) -> tuple[sqlite3.Row, Request]:
    """Take the saved request out of the store. Whoever gets it is the only one who can ever run it."""
    with _lock:
        if approval_id in _active:
            raise Refused(_ANSWERED["running"])
        _active.add(approval_id)
        try:
            with _store() as conn:
                row = _open_row(conn, approval_id)
                if _digest(row["agent"], row["request"]) != row["digest"]:
                    raise Refused("The saved request was changed, so OMA won't run it. Refuse it, and let the agent ask again.")
                request = _unpack(row["request"])
                conn.execute("UPDATE approvals SET state = 'running', request = NULL WHERE id = ?", (approval_id,))
        except BaseException:
            _active.discard(approval_id)
            raise
    return row, request


# ---------------------------------------------------------------------------- running it

def _run(row: sqlite3.Row, request: Request, finished: Flag) -> None:
    from .table import run_approved

    kept, code = None, None
    try:
        caller = _caller_now(row)
        kept = _Kept(caller, secret=bool(row["secret_output"]))
        for event in run_approved(caller, request):
            code = kept.add(event)
            if code is not None:
                break
    except Refused as refused:
        code, note = refused.code, f"{refused}\n"
    except (Exception, SystemExit):
        logger.exception("An approved command failed")
        code, note = None, ""
    else:
        note = ""
    try:
        stdout, stderr = kept.texts() if kept else ("", "")
    except Exception:
        logger.exception("Could not clean the output of an approved command")
        stdout, stderr = "", "OMA couldn't remove keys from the output, so it wasn't kept.\n"
    try:
        _finish(row["id"], code, stdout, stderr + note)
    except (sqlite3.Error, OSError):  # it stays "running" on disk, which the next look turns into "unknown"
        logger.exception("Could not save the result of an approved command")
        with _lock:
            _active.discard(row["id"])
    finally:
        finished.set()


def _caller_now(row: sqlite3.Row) -> Caller:
    """The agent that asked, as OMA's records describe it now: its role and campaign must still be the same."""
    from hermes_constants import get_default_hermes_root

    from .sessions import SessionError, identify

    saved = json.loads(row["caller"])
    try:
        who = identify(get_default_hermes_root().resolve(), saved["profile"])
    except SessionError:
        raise Refused("The agent that asked for this isn't part of OMA any more, so it wasn't run.", 1) from None
    if (who.role, who.campaign_id, who.agent_role) != (saved["role"], saved["campaign_id"], saved["agent_role"]):
        raise Refused("The agent that asked for this has another role now, so it wasn't run.", 1)
    session = Session(id=saved["session"], profile=who.profile, home=who.home, role=who.role, campaign_id=who.campaign_id,
                      agent_role=who.agent_role, chat_session_id=saved["chat_session_id"], web="none", kind=saved["kind"])
    return Caller(session, saved["turn"], row["id"], task_id=saved["task_id"], subagent=saved["subagent"], actor=saved["actor"])


class _Kept:
    """What an approved command printed, without keys and cut to a size worth keeping."""

    def __init__(self, caller: Caller, *, secret: bool) -> None:
        secrets = [] if secret else _secrets(caller.session.home)
        self._secret = secret
        self._streams = {name: (audit.Redactor(secrets), bytearray()) for name in ("stdout", "stderr")}
        self._notes: list[str] = []

    def add(self, event: Event) -> int | None:
        """The exit code, when *event* ends the command."""
        if isinstance(event, Exit):
            return event.code
        if isinstance(event, Output):
            redactor, data = self._streams[event.stream]
            if not self._secret and len(data) <= MAX_RESULT:
                data += redactor.feed(event.data)
        elif isinstance(event, WriteFile):
            self._notes.append(f"It also wrote {_plain(event.path)}, which OMA didn't keep.")
        elif isinstance(event, Need):
            self._notes.append("It needs files that weren't sent with the request. Nothing was run.")
            return 1
        elif isinstance(event, Exec):
            self._notes.append("This can only run inside the agent's session. Nothing was run.")
            return 1
        return None

    def texts(self) -> tuple[str, str]:
        from agent.redact import redact_sensitive_text

        found = []
        for redactor, data in self._streams.values():
            whole = len(data) <= MAX_RESULT
            if whole and not self._secret:
                data += redactor.finish()
            text = bytes(data[:MAX_RESULT]).decode("utf-8", "replace")
            found.append(redact_sensitive_text(text, force=True) + ("" if whole else "\n(The rest was too long to keep.)\n"))
        if self._secret:
            self._notes.append("Its output holds a secret, so OMA didn't keep it.")
        return found[0], found[1] + "".join(f"{note}\n" for note in self._notes)


def _secrets(home: Path) -> list[str]:
    from agent.secret_scope import load_env_file
    from hermes_constants import get_default_hermes_root

    return [value for folder in {home, get_default_hermes_root(home=home)}
            for name, value in load_env_file(folder / ".env").items() if len(value) >= 8 and _SECRET_NAME.search(name)]


def _finish(approval_id: str, code: int | None, stdout: str, stderr: str) -> None:
    state = "unknown" if code is None else "failed" if code else "done"
    stdout, stderr = (text.encode("utf-8", "replace").decode() for text in (stdout, stderr))
    with _lock, _store() as conn:
        conn.execute("UPDATE approvals SET state = ?, exit_code = ?, stdout = ?, stderr = ?, settled_at = ? "
                     "WHERE id = ? AND state IN ('running', 'unknown')",
                     (state, code, stdout, stderr, time.time(), approval_id))
        _active.discard(approval_id)


# ---------------------------------------------------------------------------- the store

@contextmanager
def _store() -> Generator[sqlite3.Connection]:
    """One transaction, saved for good when the block ends."""
    directory = os.environ.get(ENV_RUN_DIR)
    if not directory:
        raise RuntimeError(f"{ENV_RUN_DIR} is not set")
    path = Path(directory) / FILE
    with _lock:
        os.close(files.open(path, os.O_RDWR | os.O_CREAT | files.O_NOFOLLOW | files.O_CLOEXEC, 0o600))
        with closing(sqlite3.connect(path, timeout=10, isolation_level=None)) as conn:
            conn.row_factory = sqlite3.Row
            for pragma in ("synchronous = FULL", "fullfsync = ON", "secure_delete = ON"):
                conn.execute(f"PRAGMA {pragma}")
            conn.execute("BEGIN IMMEDIATE")
            try:
                conn.execute(_SCHEMA)
                _tidy(conn, time.time())
                yield conn
                conn.execute("COMMIT")
            except BaseException:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise


def _tidy(conn: sqlite3.Connection, now: float) -> None:
    conn.execute("UPDATE approvals SET state = 'expired', request = NULL, settled_at = ? "
                 "WHERE state = 'pending' AND expires_at <= ?", (now, now))
    for (running,) in conn.execute("SELECT id FROM approvals WHERE state = 'running'").fetchall():
        if running not in _active:  # the broker that ran it is gone
            conn.execute("UPDATE approvals SET state = 'unknown', settled_at = ? WHERE id = ?", (now, running))
    conn.execute("DELETE FROM approvals WHERE settled_at < ?", (now - KEEP,))


def _row(conn: sqlite3.Connection, approval_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
    if row is None:
        raise LookupError(approval_id)
    return row


def _open_row(conn: sqlite3.Connection, approval_id: str) -> sqlite3.Row:
    row = _row(conn, approval_id)
    if row["state"] != "pending":
        raise Refused(_ANSWERED[row["state"]])
    return row


def _load(approval_id: str) -> Approval:
    with _store() as conn:
        return _approval(_row(conn, approval_id))


def _approval(row: sqlite3.Row) -> Approval:
    return Approval(**{name: row[name] for name in ("id", "agent", "campaign_id", "target", "action", "summary", "created_at",
                                                    "expires_at", "state", "exit_code", "stdout", "stderr")},
                    details=tuple(json.loads(row["details"])), irreversible=bool(row["irreversible"]))


# ---------------------------------------------------------------------------- the saved request

def _pack(request: Request) -> bytes:
    def part(file: FilePart) -> dict:
        if file.missing:
            return {"missing": True}
        if file.entries is not None:
            return {"entries": {name: b64encode(data).decode() for name, data in file.entries.items()}}
        return {"data": b64encode(file.data or b"").decode()}

    return json.dumps({"program": request.program, "argv": request.argv, "cwd": request.cwd,
                       "stdin": b64encode(request.stdin).decode(),
                       "files": {path: part(file) for path, file in request.files.items()}}, sort_keys=True).encode()


def _unpack(saved: bytes) -> Request:
    def part(value: dict) -> FilePart:
        if "entries" in value:
            return FilePart(entries={name: b64decode(data) for name, data in value["entries"].items()})
        return FilePart(missing=True) if value.get("missing") else FilePart(data=b64decode(value["data"]))

    value = json.loads(saved)
    return Request(value["program"], tuple(value["argv"]), value["cwd"], b64decode(value["stdin"]),
                   {path: part(file) for path, file in value["files"].items()})


def _digest(agent: str, saved: bytes) -> str:
    return sha256(agent.encode() + b"\0" + saved).hexdigest()


# ---------------------------------------------------------------------------- what the owner reads

def _action(rule: Rule) -> str:
    words = rule.words[2:] if rule.words[:1] == ("--run-module",) else rule.words
    return " ".join(words) or rule.words[-1]


def _target(caller: Caller, rule: Rule, request: Request) -> str | None:
    """Every campaign action that waits names its campaign first. The owner types it for what can't be undone."""
    from .table import find

    if rule.words[:2] != _CAMPAIGNS:
        return None
    named = find(request, caller)[1].args.positionals
    return _plain(named[0]) if named else None


def _details(caller: Caller, request: Request, command: str) -> list[str]:
    agent = "the default agent" if caller.session.role == "default" else caller.session.profile
    when = {"owner": f" in a chat with {caller.actor}" if caller.actor else " in a chat", "schedule": " during scheduled work",
            "task": " while it worked on a card"}.get(caller.turn, "")
    lines = [f"Asked by {agent}{when}.", f"Command: {command}"]
    if request.stdin:
        lines.append(f"Sent with {len(request.stdin)} bytes of input.")
    for path, file in request.files.items():
        size = sum(map(len, (file.entries or {}).values())) + len(file.data or b"")
        lines.append(f"Sent with {path}: {'missing' if file.missing else f'{size} bytes'}.")
    return [_plain(line) for line in lines]


def _plain(text: str) -> str:
    """*text* on one line, with every character that could hide or reorder words written out."""
    return "".join(char if char.isprintable() else f"\\u{ord(char):04x}" for char in text)


def _iso(at: float) -> str:
    return datetime.fromtimestamp(at, UTC).isoformat(timespec="seconds")
