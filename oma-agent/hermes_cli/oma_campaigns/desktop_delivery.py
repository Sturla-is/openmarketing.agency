"""Deliveries on the owner's own computer (OMA Desktop), which sleeps, goes offline and is closed in the middle of work.

Two rules hold here, and only with ``OMA_DESKTOP=1``; a server keeps its own behaviour.

**Late posts go out one by one.** Posts whose time passed while the computer was off don't all go out when it wakes:
each account gets one about every 30 minutes, oldest first, across every campaign that posts on it. Their new times are
stored, so the calendar shows them. A post that is on time goes out on time and late ones keep away from it, and a post
the owner sends now goes out at once. Replies don't wait in this line: someone waits for the answer, it is worth less
every minute, and it doesn't land in the followers' feed the way a row of posts does.

**Nothing goes out twice.** Each claim has a record of what its run did. ``send_guard`` notes each tool call that could
send before it runs, and settles the note only when the platform clearly refused that call, or when it never ran. So when
a run ends without a receipt, a claim without an open note sent nothing and goes on by itself. Any other claim may be
out already: the card's next run may only look for it on the account, and records it when it is there. When it can't
tell, the owner answers one question. Only their "No" sends it again.
"""

from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timedelta
import json
import logging
import os
from pathlib import Path
import re
import sqlite3
from typing import NamedTuple
from uuid import uuid4

from agent.runtime_scope import bind_profile_scope
from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import connect_closing, write_txn
from hermes_cli.oma_campaigns import (
    launch_film, mail_guard, platform_rules, product_analytics, publications as pubs, website_changes,
)
from hermes_cli.oma_campaigns.install import _campaigns_dir
from hermes_cli.oma_campaigns.launch_catalog import SUBMISSION_KINDS
from hermes_cli.oma_campaigns.storage import campaign_data_exists, connect_campaign_data

_LOG = logging.getLogger(__name__)

# Late posts on one account are this far apart. A slot that is off by less than SLACK stays, so times don't creep.
GAP, SLACK = timedelta(minutes=30), timedelta(minutes=5)
# Kept as the row's ``retry_reason``: this time is OMA's own choice, so OMA may move it again.
MOVED = "The computer was off at its time. OMA sends late posts about 30 minutes apart."

# What the claim's run did so far. ``claimed``: nothing that could send, or the platform clearly refused each try.
# ``sending``: a call that could send was let through, and nothing says yet how it ended. ``sent``: the platform took one.
# ``unsure``: one failed without a clear refusal. ``looking``: a run that may only look. ``asked``: the owner decides.
CLAIMED, SENDING, SENT, UNSURE, LOOKING, ASKED = "claimed", "sending", "sent", "unsure", "looking", "asked"
# How one of its calls ended, besides ``sent`` and ``unsure``. ``worked``: nobody can tell what it did, such as a click.
# ``ready``: it only got something ready. ``refused``: the platform's clear no. ``never ran``: OMA stopped it before.
WORKED, READY, REFUSED, NEVER_RAN = "worked", "ready", "refused", "never ran"
# Two new tables, made on the first claim here, so a server's campaign data never changes. ``outcome`` is empty while a call
# has no answer.
_SENDS = """CREATE TABLE IF NOT EXISTS delivery_sends (
    publication_id TEXT PRIMARY KEY, token TEXT NOT NULL, run_id INTEGER NOT NULL, state TEXT NOT NULL,
    comment INTEGER NOT NULL DEFAULT 0)"""
_CALLS = """CREATE TABLE IF NOT EXISTS delivery_calls (
    id INTEGER PRIMARY KEY, publication_id TEXT NOT NULL, call_id TEXT NOT NULL, tool TEXT NOT NULL, outcome TEXT)"""
YES, NO = "Yes, it is there", "No, send it now"
_PULL_REQUEST = re.compile(r"https://github\.com/[^\s/]+/[^\s/]+/pull/(\d+)")
LOOK = ("OMA stopped while it sent this, so it may be out already. Only look now: OMA refuses every call that could send, "
        "post, reply or change something. With the connector's reading tools, open what this account sent last (its newest "
        "posts, the comments under a reply's target, the mailbox's sent mail, the repository's pull requests) and look for "
        "this exact text. The owner may have written its link on this card. When it is there, finish with its receipt. "
        "When it isn't, or you can't tell, finish with `error` and one short sentence that says where you looked. Finish then "
        "answers `block_card`: block this card with exactly that, so OMA asks the owner.")
# An error counts as "not sent" only when it is the platform's clear no: a status that says so, or a whole phrase about what
# is sent, the account or its limits. Every other error may hide a post that is out, so the owner is asked about it.
# These leave it open whatever else the error says: no answer in time, a lost line, a server that broke, a doubt, and a
# sign that something went out already.
_OPEN = re.compile(
    r"tim(?:e|ed|es|ing)[ _-]?out|deadline|time[ _-]?limit|(?:execution|run|running)[ _-]?time|\bt(?:ake|akes|aking|aken|ook) too long|"
    r"\bawait|\bwaiting for|(?<!no active )\bconnection|\bconnect(?:error| error)|\bto connect\b|\bnetwork\b|\bsocket|\bdns\b|\binternet\b|"
    r"\boffline\b|unreachable|\bE(?:CONN\w+|TIMEDOUT|HOST\w+|NET\w+|PIPE|AI_\w+|NOTFOUND|ACCES|PERM|MFILE|NOENT|NOSPC|PROTO)\b|\berrno\b|"
    r"broken pipe|h[ua]ng up|disconnected|closed by|(?:server|peer|remote end) closed|\bgoaway\b|\brst\b|\btransport\b|\beof\b|"
    r"incomplete ?read|\bstream (?:error|closed|reset|id|was)|fetch failed|\bund_err|\bredirects?\b|"
    r"interrupt|\babort|cancell?ed|internal (?:server )?error|server error|unavailable|overloaded|gateway|upstream|retries|"
    r"\b(?:https?(?:/[\d.]+)?|status(?:[ _-]?code)?|code|error)\W{0,4}5\d\d\b|"
    r"\b5\d\d\W{1,3}(?:error|internal|server|service|origin|web server|ssl|a timeout|unknown)|"
    r"uncertain|unconfirmed|unclear|unsure|not (?:sure|clear|certain)|can(?:'t|not) tell|could(?:n't| not) (?:confirm|verify|tell)|"
    r"no (?:answer|response)|(?:may|might|could) (?:already |still )?(?:be|have (?:been|gone)) (?:out|live|up|posted|published|sent|through)|"
    r"\bduplicate|already (?:been )?(?:posted|published|sent|submitted|shared|tweeted|exists?)|went out|\bpartial|\b\d+ (?:out )?of \d+\b|"
    r"\b(?:post|tweet|comment|reply|message|e?mail|video|thread|article|submission|listing|pin)s? (?:(?:was|were|is|are|has been|have been) )?"
    r"(?:successfully )?(?:created|published|posted|sent|submitted|shared|live)\b|"
    r"\b(?:created|published|posted|sent|submitted|succeeded|success(?:ful(?:ly)?)?)\W+but\b|\b(?:created|published|new) (?:post|tweet|comment|reply)\b|"
    r"\bafter (?:it |the )?(?:was |post(?:ing)? |tweet )?(?:creat|post|publish|sen[dt]|submi|upload)|permalink", re.IGNORECASE)
# Only the statuses that mean "not processed", and only where the number is a status.
_CODE = r"4(?:0[0-7]|1[0-7]|2[269]|31|51)\b"
_STATUS = re.compile(
    rf"\bhttps?(?:/[\d.]+)?[ :=]{{1,3}}{_CODE}|\b(?:status(?:[ _-]?code)?|(?:error[ _-]?)?code)\W{{0,4}}{_CODE}|\berror\W{{0,4}}{_CODE}(?!\s*[a-z])|"
    rf"(?<![\w.-]){_CODE}\W{{1,3}}(?:client error|bad request|unauthori[sz]ed|payment required|forbidden|not found|not allowed|"
    r"method not|gone|content too|payload too|unprocessable|unsupported|too many)", re.IGNORECASE)
_WORDS = r"(?:text|title|caption|body|message|post|tweet|comment|reply|description|headline|subject|bio|commentary|name|tag|hashtag)s?"
_FILES = r"(?:image|picture|photo|video|media|file|attachment|thumbnail|gif)s?"
_REFUSED = re.compile(
    # What is sent: its length, its size, or a part that the platform wants.
    rf"\b(?:this|{_WORDS}|{_FILES})\W{{1,3}}(?:(?:text|length|size|file|duration) )?(?:(?:is|are|was|were) )?(?:\w+ )?too (?:long|short)\b|"
    rf"\b{_FILES}\W{{1,3}}(?:(?:size|file) )?(?:(?:is|are|was|were) )?(?:\w+ )?too (?:large|small|big)\b|"
    rf"\b{_WORDS}\b[^.]{{0,30}}\bexceed(?:s|ed)?\b[^.]{{0,30}}\b(?:characters|chars|words)\b|\bat most \d[\d,]* (?:characters|chars|words|hashtags)\b|"
    rf"\bneeds? to be (?:a bit )?shorter\b|\b{_FILES} (?:(?:file|size|duration) )*exceed(?:s|ed)?\b[^.]{{0,30}}\b(?:\d+ ?[kmg]i?b|seconds|minutes)\b|"
    rf"\b(?:{_WORDS}|{_FILES}|flair|subreddit|topic)\W{{1,3}}(?:is|are) (?:required|invalid|not (?:valid|allowed|permitted|supported))\b|"
    r"\btoo many (?:requests|characters|hashtags|tags|links|images|posts|tweets)\b|"
    rf"\b(?:rejected|refused|declined) (?:the|this|your) (?:{_WORDS}|{_FILES}|link|request)\b|"
    # The account, its rights and its limits.
    r"\bunauthori[sz]ed\b|\bforbidden\b|\b(?:permission|access) (?:is |was )?denied\b|(?:\bnot|n't) (?:authori[sz]ed|permitted|allowed)\b|"
    r"\bbad request\b|\binvalid form body\b|\b(?:missing|insufficient) (?:\w+ )?(?:permissions?|scopes?|access)\b|"
    r"\b(?:invalid|expired|revoked|incorrect) (?:or expired )?(?:(?:access|api|auth|bearer|refresh|oauth) ?)?(?:token|key|credentials?|login|password)\b|"
    r"\b(?:token|api key|credentials?|login|password)\b[^.]{0,30}\b(?:expired|invalid|revoked)\b|"
    r"\baccount\b[^.]{0,30}\b(?:suspended|locked|disabled|restricted|banned|not connected)\b|"
    r"\brate[ _-]?limit(?:ed)?(?![a-z]|[_-](?:re|li|us|po))|\b(?:daily|hourly|weekly|monthly) (?:\w+ ){0,3}limit\b|"
    r"\b(?:post|posting|tweet|usage|character) limit\b|\brequest limit (?:reached|exceeded)\b|"
    r"\bquota (?:is |was |has been )?(?:reached|exceeded|used up)\b|\bexceeded (?:your |the )(?:\w+ )?quota\b|"
    # OMA's connector never handed it to the platform.
    r"\bno (?:active |connected )+(?:account|connection)\b|\btool\W{1,3}[a-z\d]+_\w+\W{1,3}(?:was |is )?not found\b|\bunknown tool\b",
    re.IGNORECASE)
# The tool itself broke, or it couldn't read the answer. The words of that aren't the platform's; a status in it is.
_RAISED = re.compile(r"\berror executing\b|\bcall failed\b|\bvalidation errors?\b|\bstructured content\b|\btraceback\b|\b(?:output|response|schema)s?\b|"
                     r"json|unexpected|\bpars(?:e|er|ing)\b|decod|unmarshal|well-formed|\bline \d", re.IGNORECASE)


def desktop() -> bool:
    return os.environ.get("OMA_DESKTOP") == "1"


def keeps_record(row: sqlite3.Row) -> bool:
    """Whether this publication's claim has a record: on the owner's computer only. Not for a listing or a launch: its run
    first looks for the product on the site, here as on a server, and a form is many clicks."""
    return desktop() and pubs._view(row).get("kind") not in SUBMISSION_KINDS


def refused(error: str) -> bool:
    """Whether an error is the platform's clear no, so that this surely didn't go out. Anything else may be out."""
    error = re.sub(r"\\+[nrt\"]|\s+", " ", error)  # it may be JSON text
    if _OPEN.search(error):
        return False
    return bool(_STATUS.search(error)) or bool(_REFUSED.search(error) and not _RAISED.search(error))


# --- Late posts: one line for each account ---

@dataclass
class _Post:
    campaign: str
    id: str
    account: str
    at: datetime
    moved: bool
    version: int


def _names(campaign: str, view: dict) -> list[str]:
    """What this post calls its account. Posts on one account may use its id, its handle or both."""
    account = view.get("account") or {}
    names = {str(account.get(key) or "").strip().removeprefix("@").lower() for key in ("id", "handle")} - {""}
    # Without an account it goes out from the one that its campaign is connected to.
    return [f"{view.get('platform')}:{name}" for name in sorted(names) or [f"({campaign})"]]


def _in_line(draft: dict) -> bool:
    return draft.get("kind") == "post" and pubs.has_release_time(draft)


def _behind(row: sqlite3.Row, now: datetime) -> bool:
    """Whether this approved post missed its time, or OMA already gave it a new one for that reason."""
    at = datetime.fromisoformat(row["scheduled_at"])
    approved = datetime.fromisoformat(row["approved_at"])
    # Approved at its time, or a little after: the owner's yes was just now, so it is not late.
    fresh = approved >= now - pubs._SCHEDULE_GRACE and at >= approved - pubs._SCHEDULE_GRACE
    return pubs._column(row, "retry_reason") == MOVED or (at < now - pubs._SCHEDULE_GRACE and not fresh)


class _Accounts:
    """What every campaign has on each account now: its late posts, the ones on time, and when it last posted."""

    def __init__(self, home: Path, now: datetime) -> None:
        self.now = now
        self.late: list[_Post] = []
        self.on_time: list[tuple[str, datetime]] = []
        self.posted: list[tuple[str, datetime]] = []
        self._same: dict[str, str] = {}
        try:
            directories = sorted(_campaigns_dir(home).iterdir())
        except FileNotFoundError:
            return
        for directory in directories:
            try:
                if not directory.is_symlink() and directory.is_dir() and campaign_data_exists(directory):
                    self._add(home, directory)
            except (OSError, ValueError, sqlite3.Error):
                # One broken campaign must not stop the posts of the others.
                _LOG.warning("Late posts leave out campaign %s: its data can't be read now.", directory.name)

    def line(self, name: str) -> str:
        """The one name that stands for every name of this account."""
        while name in self._same:
            name = self._same[name]
        return name

    def _learn(self, names: list[str]) -> str:
        """These names are one account's; returns its line."""
        first = self.line(names[0])
        for other in names[1:]:
            if (other := self.line(other)) != first:
                self._same[other] = first
        return first

    def _add(self, home: Path, directory: Path) -> None:
        _directory, config = pubs._campaign(home, directory.name)
        with connect_campaign_data(directory) as conn:
            if conn is None:
                return
            rows = conn.execute(
                pubs._SELECT + " WHERE p.approved_at IS NOT NULL AND (p.status IN ('approved', 'publishing') OR ("
                "p.status = 'published' AND COALESCE(json_extract(p.result, '$.published_at'), p.updated_at) >= ?)) "
                "ORDER BY p.seq", ((self.now - GAP).isoformat(),)).fetchall()
            # Every draft may tell which handle belongs to which id.
            for platform, *names in conn.execute(
                    "SELECT DISTINCT json_extract(draft, '$.platform'), json_extract(draft, '$.account.id'), "
                    "json_extract(draft, '$.account.handle') FROM publication_revisions "
                    "WHERE json_extract(draft, '$.account.handle') IS NOT NULL").fetchall() if rows else ():
                self._learn(_names(directory.name, {"platform": platform, "account": dict(zip(("id", "handle"), names, strict=True))}))
        rows = [(row, view) for row in rows if _in_line(view := pubs._view(row))]
        board, tasks = config.get("kanban_board"), [row["task_id"] for row, _ in rows if row["task_id"]]
        cards = pubs._publication_task_states(home, board, tasks) if board and tasks else None
        active = (config.get("installation_state") == "installed"
                  and config.get("lifecycle_state", "resumed") == "resumed")
        for row, view in rows:
            account = self._learn(_names(directory.name, view))
            card = cards.get(row["task_id"], ("missing",))[0] if cards is not None and row["task_id"] else None
            if row["status"] == "published":
                self.posted.append((account, datetime.fromisoformat((view["result"] or {}).get("published_at") or row["updated_at"])))
            elif card == "running":
                self.posted.append((account, self.now))
            elif row["status"] == "publishing":
                self.posted.append((account, datetime.fromisoformat(row["updated_at"])))
            elif (not active or row["result"] or card in ("blocked", "done", "archived", "missing")
                    or view.get("account_choice") == "choose"  # the owner hasn't picked its account yet
                    or pubs.person_sends(config, view) or pubs.needs_connection(config, view)
                    or not (row["approved_by"] or pubs.automatic_approval(config, view))):
                continue  # it can't go out now, so nothing waits for it
            elif pubs._schedule(row) is None:
                self.on_time.append((account, self.now))  # the owner sends it now
            elif _behind(row, self.now):
                self.late.append(_Post(
                    directory.name, row["id"], account, datetime.fromisoformat(row["scheduled_at"]),
                    pubs._column(row, "retry_reason") == MOVED, pubs._schedule_version(row)))
            else:
                self.on_time.append((account, datetime.fromisoformat(row["scheduled_at"])))

    def _of(self, line: str, times: list[tuple[str, datetime]]) -> list[datetime]:
        return sorted(at for account, at in times if self.line(account) == line)

    def times(self, line: str) -> Iterator[tuple[_Post, datetime]]:
        """When each late post of the account goes out, oldest first."""
        # A clock set back leaves times in the future; they must not hold the line until then.
        before = max((min(at, self.now) for at in self._of(line, self.posted)), default=None)
        planned_times = self._of(line, self.on_time)
        for post in sorted((post for post in self.late if self.line(post.account) == line),
                           key=lambda post: (post.at, post.campaign, post.id)):
            at = self.now if before is None else max(self.now, before + GAP)
            for planned in planned_times:
                if planned - GAP + SLACK < at < planned + GAP - SLACK:
                    at = planned + GAP
            if post.moved and abs(post.at - at) <= SLACK:
                at = max(post.at, self.now)
            yield post, at
            before = at


def _now() -> datetime:
    return datetime.fromisoformat(pubs._now())


# The look that one pass over a board shares, once its first late post asked for it.
_look: ContextVar[dict[Path, _Accounts] | None] = ContextVar("late_posts_look", default=None)


@contextmanager
def one_look() -> Iterator[None]:
    """After a sleep one pass asks for many late posts, under the board's lock: one look answers for all of them."""
    token = _look.set({})
    try:
        yield
    finally:
        _look.reset(token)


def may_run(directory: Path, task_id: str, *, control: bool) -> bool:
    """Whether this linked delivery card may run now on the owner's computer. In control mode a claimed one may too when its
    claim has a record, because its next run can't send it again: it only looks if it went out. A settled one may not."""
    try:
        with connect_campaign_data(directory) as conn:
            row = conn.execute(pubs._SELECT + " WHERE p.task_id = ?", (task_id,)).fetchone() if conn else None
        looks = row is not None and row["status"] == "publishing" and keeps_record(row)
        return row is not None and (not control or row["status"] == "approved" or looks) and may_start(directory, row)
    except (OSError, ValueError, sqlite3.Error):
        return False


def may_start(directory: Path, row: sqlite3.Row) -> bool:
    """Whether this approved, due delivery may start now. Only a late post can be told to wait."""
    now, view = _now(), pubs._view(row)
    if row["status"] != "approved" or not pubs._schedule(row) or not _in_line(view) or not _behind(row, now):
        return True
    home, shared = directory.parent.parent.parent, _look.get()
    accounts = shared.get(home) if shared is not None else None
    if accounts is None:
        accounts = _Accounts(home, now)
        if shared is not None:
            shared[home] = accounts
    line = accounts.line(_names(directory.name, view)[0])
    return next((at <= accounts.now for post, at in accounts.times(line) if post.id == row["id"]), True)


def space_late_posts(home: Path) -> list[str]:
    """Store the new times of the late posts that must wait, so the calendar shows when each goes out. When a post drops
    out of the line, those behind it move up again."""
    accounts, moved = _Accounts(home, _now()), []
    for line in dict.fromkeys(accounts.line(post.account) for post in accounts.late):
        for post, at in list(accounts.times(line)):
            # Whole minutes, never earlier than the line allows.
            slot = at if at == at.replace(second=0, microsecond=0) else (
                at.replace(second=0, microsecond=0) + timedelta(minutes=1))
            if slot == post.at or max(at, post.at) <= accounts.now:
                continue
            try:
                stored = _move(home, post, slot)
            except (OSError, ValueError, sqlite3.Error):
                stored = False
            if not stored:
                # The next ones count on this time, so they wait for the next pass too.
                _LOG.debug("The new time of publication %s is stored later.", post.id)
                break
            moved.append(post.id)
    return moved


def _move(home: Path, post: _Post, at: datetime) -> bool:
    directory, config = pubs._campaign(home, post.campaign)
    # The campaign lock, then the board lock through the campaign commit, as in publications._edit_schedule.
    with connect_campaign_data(directory, write=True) as conn:
        row = pubs._row(conn, post.id)
        if row["status"] != "approved" or row["result"] or row["schedule_version"] != post.version:
            return False
        if row["task_id"]:
            _publisher, board = pubs._publisher(home, config)
            with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as cards, write_txn(cards):
                if not _hold(cards, row["task_id"], reason=f"{MOVED} New time: {at.isoformat()}."):
                    return False
                _store(conn, post, at)
        else:
            _store(conn, post, at)
    return True


def _hold(cards: sqlite3.Connection, task_id: str, *, reason: str) -> bool:
    """Put a publication card that waits for its publisher back behind its publication hold. False when a run has it, or
    when it isn't waiting anymore."""
    task = cards.execute("SELECT status FROM tasks WHERE id = ? AND created_by = 'oma-publications' AND claim_lock IS NULL "
                         "AND status IN ('scheduled', 'todo', 'ready')", (task_id,)).fetchone()
    if task is None:
        return False
    if task["status"] != "scheduled":
        cards.execute("UPDATE tasks SET status = 'scheduled', publication_hold = 1, scheduled_until = NULL WHERE id = ?",
                      (task_id,))
        kanban_db._append_event(cards, task_id, "publication_retry_scheduled", {"reason": reason})
    return True


def _store(conn: sqlite3.Connection, post: _Post, at: datetime) -> None:
    pubs._store_schedule(conn, post.id, at.isoformat())
    conn.execute("UPDATE publications SET retry_reason = ? WHERE id = ?", (MOVED, post.id))


def forget_move(conn: sqlite3.Connection, publication_id: str) -> None:
    """The time is the owner's or the platform's again, so the post no longer waits in the line."""
    if desktop():
        conn.execute("UPDATE publications SET retry_reason = NULL WHERE id = ? AND retry_reason = ?",
                     (publication_id, MOVED))


# --- What a claim's run did ---

def note_claim(conn: sqlite3.Connection, publication_id: str, token: str, run_id: int, state: str = CLAIMED) -> None:
    conn.execute(_SENDS)
    conn.execute(_CALLS)
    conn.execute("DELETE FROM delivery_calls WHERE publication_id = ?", (publication_id,))
    conn.execute("INSERT OR REPLACE INTO delivery_sends (publication_id, token, run_id, state) VALUES (?, ?, ?, ?)",
                 (publication_id, token, run_id, state))


def _record(conn: sqlite3.Connection, row: sqlite3.Row) -> sqlite3.Row | None:
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'delivery_sends'").fetchone():
        return None
    return conn.execute("SELECT * FROM delivery_sends WHERE publication_id = ? AND token = ?",
                        (row["id"], row["claim_token"])).fetchone()


def send_state(conn: sqlite3.Connection, row: sqlite3.Row) -> str:
    """What the run of this open claim did. A claim without a record, such as one made before this existed, may have
    sent something."""
    record = _record(conn, row)
    return record["state"] if record else SENDING


def _set_state(conn: sqlite3.Connection, row: sqlite3.Row, state: str, comment: int = 0) -> None:
    if _record(conn, row) is None:
        note_claim(conn, row["id"], row["claim_token"], 0)
    conn.execute("UPDATE delivery_sends SET state = ?, comment = ? WHERE publication_id = ?", (state, comment, row["id"]))


class Claim(NamedTuple):
    """An open claim of a card: what its run did, which run holds it, and the publication's kind."""

    state: str
    run_id: int
    kind: str


def open_send(home: Path, campaign_id: str, task_id: str) -> Claim | None:
    """The claim this card holds, or None when it holds none, or one without a record (``keeps_record``)."""
    with connect_campaign_data(pubs._campaign(home, campaign_id)[0]) as conn:
        if conn is None or (row := _claimed_by(conn, task_id)) is None or not keeps_record(row):
            return None
        record, kind = _record(conn, row), str(pubs._view(row).get("kind"))
        return Claim(record["state"], record["run_id"], kind) if record else Claim(SENDING, 0, kind)


def _outcomes(conn: sqlite3.Connection, publication_id: str) -> list[str | None]:
    """How each call of the claim's run ended, in the order in which they went out."""
    return [row["outcome"] for row in conn.execute(
        "SELECT outcome FROM delivery_calls WHERE publication_id = ? ORDER BY id", (publication_id,))]


def _state(conn: sqlite3.Connection, publication_id: str) -> str:
    """What the calls of the claim's run say together. Every doubt means that it may be out."""
    outcomes = _outcomes(conn, publication_id)
    if clear := next((state for state in (UNSURE, SENT) if state in outcomes), None):
        return clear
    # Something that only got ready is settled by the platform's no to a later call.
    return SENDING if {None, WORKED} & set(outcomes) or outcomes[-1:] == [READY] else CLAIMED


def _with_claim(home: Path, campaign_id: str, task_id: str, run_id: int, change) -> bool:
    """Run ``change(conn, publication_id)`` on the calls of the claim that this run of the card holds. False when it no
    longer does, or may only look."""
    with connect_campaign_data(pubs._campaign(home, campaign_id)[0], write=True) as conn:
        if (row := _claimed_by(conn, task_id)) is None:
            return False
        record = _record(conn, row)
        if record is None or record["run_id"] != run_id or record["state"] not in (CLAIMED, SENDING, SENT):
            return False
        change(conn, row["id"])
        conn.execute("UPDATE delivery_sends SET state = ? WHERE publication_id = ?", (_state(conn, row["id"]), row["id"]))
        return True


def note_send(home: Path, campaign_id: str, task_id: str, run_id: int, call: tuple[str, str]) -> bool:
    """Note that this ``call``, its id and its tool, could send and goes out now. False when this run may not send."""
    return _with_claim(home, campaign_id, task_id, run_id, lambda conn, publication_id: conn.execute(
        "INSERT INTO delivery_calls (publication_id, call_id, tool) VALUES (?, ?, ?)", (publication_id, *call)))


def note_answer(home: Path, campaign_id: str, task_id: str, run_id: int, call: tuple[str, str], outcome: str) -> bool:
    """Note how such a call ended. Only the first answer to a call counts, because the agent may report one twice."""
    def change(conn: sqlite3.Connection, publication_id: str) -> None:
        rows = conn.execute("SELECT id, outcome FROM delivery_calls WHERE publication_id = ? AND call_id = ? AND tool = ? "
                            "ORDER BY id DESC", (publication_id, *call)).fetchall()
        waiting, may_be_out = [row["id"] for row in rows if row["outcome"] is None], outcome in (SENT, UNSURE)
        if waiting and (may_be_out or len(waiting) == 1):
            if outcome == NEVER_RAN:
                conn.execute("DELETE FROM delivery_calls WHERE id = ?", (waiting[0],))
            else:
                conn.execute("UPDATE delivery_calls SET outcome = ? WHERE id = ?", (outcome, waiting[0]))
        elif may_be_out and not waiting and not (rows and call[0]):
            # Nobody noted this one, but it went out.
            conn.execute("INSERT INTO delivery_calls (publication_id, call_id, tool, outcome) VALUES (?, ?, ?, ?)",
                         (publication_id, *call, outcome))
        # Else it was answered already, or it stands for one of several calls without an id: those stay open.

    return _with_claim(home, campaign_id, task_id, run_id, change)


def run_is_over(home: Path, campaign_id: str, task_id: str, run_id: int) -> bool:
    """Whether this card delivers a publication and no longer belongs to this run, which OMA took for dead. A board that
    can't be read says no for one that keeps no record: it must not stop the many clicks of its form."""
    directory, config = pubs._campaign(home, campaign_id)
    try:
        with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=config.get("kanban_board")) as cards:
            card = cards.execute("SELECT status, current_run_id FROM tasks WHERE id = ? AND created_by = 'oma-publications'",
                                 (task_id,)).fetchone()
    except sqlite3.Error:
        with connect_campaign_data(directory) as conn:
            row = conn.execute(pubs._SELECT + " WHERE p.task_id = ?", (task_id,)).fetchone() if conn else None
        if row is None or keeps_record(row):
            raise
        return False
    return card is not None and (card["status"] != "running" or card["current_run_id"] != run_id)


def _claimed_by(conn: sqlite3.Connection, task_id: str) -> sqlite3.Row | None:
    return conn.execute(pubs._SELECT + " WHERE p.task_id = ? AND p.status = 'publishing'", (task_id,)).fetchone()


def _surely_not_out(conn: sqlite3.Connection, row: sqlite3.Row, error: str) -> bool:
    """Whether this claim's run sent nothing: its record says so, or ``error`` is the platform's clear no to its only call,
    which has no answer yet. Beside any other call nobody knows which one the error is about."""
    if send_state(conn, row) == CLAIMED:
        return True
    return refused(error) and _record(conn, row) is not None and _outcomes(conn, row["id"]) == [None]


def check_may_wait(conn: sqlite3.Connection, row: sqlite3.Row, reason: str) -> None:
    """A delivery that may be out already is never queued again for a later time."""
    if keeps_record(row) and not _surely_not_out(conn, row, reason):
        raise pubs.PublicationError(409, "This one may be out already, so it can't wait and go out again. Look for it on "
                                         "the account, then run finish with its receipt or with `error`.")


def claim(conn: sqlite3.Connection, home: Path, campaign_id: str, config: dict, row: sqlite3.Row, unlocked: ExitStack) -> dict:
    """``publications.claim_publication`` for a delivery that keeps a record. ``unlocked`` runs after the campaign lock."""
    publisher, board = pubs._publisher(home, config)
    if row["status"] not in ("approved", "publishing"):
        raise pubs.PublicationError(409, "This revision is not available to publish.")
    run_id = pubs._active_publisher_task(home, board, publisher, row)
    step = "send" if row["status"] == "approved" else take_over(conn, home, board, row)
    if step is None:
        out = pubs._view(pubs._row(conn, row["id"]))
        follow_up_later(unlocked, home, campaign_id, config, out)
        return {**out, "do": "It is out: the owner said so. Complete this card."}
    if step == "look":
        token = uuid4().hex
        conn.execute("UPDATE publications SET claim_token = ? WHERE id = ?", (token, row["id"]))
        note_claim(conn, row["id"], token, run_id, LOOKING)
        return {**pubs._with_delivery(config, pubs._view(row)), "claim_token": token, "only_look": True, "do": LOOK}
    token = pubs._claim(conn, row)
    note_claim(conn, row["id"], token, run_id)
    return {**pubs._for_delivery(pubs._with_delivery(config, pubs._view(pubs._row(conn, row["id"])))), "claim_token": token}


def ask_if_unsure(conn: sqlite3.Connection, home: Path, board: str, row: sqlite3.Row, result: dict) -> dict | None:
    """An error never settles a delivery that may be out already: it keeps its claim, and the publisher blocks its card with
    one question for the owner, and its own ones after it. None when the result settles it."""
    if ("error" not in result or result.get("dropped") or not row["task_id"] or not keeps_record(row)
            or _surely_not_out(conn, row, result["error"])):
        return None
    with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as cards:
        block = ask_owner(conn, cards, row)
    if own := result.get("questions"):
        block["reason"] += f" If it did not go out, OMA needs to know this too: {' '.join(own)}"
    return {**pubs._view(row), "block_card": {"tool": "kanban_block", "task_id": row["task_id"], **block}}


# --- A delivery whose run stopped without a receipt ---

# The owner closed the card instead of answering.
UNKNOWN = "OMA doesn't know if this one went out. Its card was closed before anybody said so."


def _needs_link(view: dict) -> bool:
    """Whether something waits for this one's link: the card that asks to merge a pull request, or the launch page that
    shows the film. "Yes" alone has no link, so OMA asks for it."""
    return view.get("kind") == pubs.PULL_REQUEST_KIND or launch_film.film_item(view) is not None


def question(view: dict) -> str:
    platform = str(view.get("platform") or "the platform")
    name = platform_rules.rules().get(platform, {}).get("name") or platform.replace("-", " ").title().replace("Github", "GitHub")
    if mail_guard.address(view):
        return f"Did this email go out? OMA stopped while it sent it. Look in your sent mail for {view['target']['id']}."
    what = {"reply": "reply", "pull-request": "change", "profile-update": "profile change"}.get(str(view.get("kind")), "post")
    link = " If it is there, write its link here." if _needs_link(view) else ""
    return f"Did this {what} go out? OMA stopped while it sent it. Open {name} and look for it.{link}"


def _newest_comment(cards: sqlite3.Connection, task_id: str) -> sqlite3.Row | None:
    return cards.execute(f"SELECT id, body FROM task_comments WHERE task_id = ? AND {pubs.FROM_A_PERSON} "
                         "ORDER BY id DESC LIMIT 1", (task_id,)).fetchone()


def _answer(conn: sqlite3.Connection, cards: sqlite3.Connection, row: sqlite3.Row) -> str | None:
    """What the owner wrote after OMA asked whether it went out; None while they said nothing new."""
    if (newest := _newest_comment(cards, row["task_id"])) is None:
        return None
    # The board is saved before the campaign. When that failed, the claim doesn't know that OMA asked, or that it is out.
    # Nothing goes out after a "Yes", so it is never an old answer. An old "No" may be one.
    record = _record(conn, row)
    if _picked(newest["body"], YES) or (record and record["state"] == ASKED and newest["id"] > record["comment"]):
        return str(newest["body"])
    return None


def _picked(answer: str | None, option: str) -> bool:
    return answer == f'Chose: "{option}"'


def ask_owner(conn: sqlite3.Connection, cards: sqlite3.Connection, row: sqlite3.Row) -> dict:
    """Nobody can tell whether it went out, so only the owner may decide: what the card's block asks them."""
    newest = _newest_comment(cards, row["task_id"]) if row["task_id"] else None
    _set_state(conn, row, ASKED, newest["id"] if newest else 0)
    view = pubs._view(row)
    return {"kind": "needs_input", "reason": question(view), "options": [NO] if _needs_link(view) else [YES, NO]}


def _seen(row: sqlite3.Row, answer: str | None) -> dict | None:
    """The receipt that the owner's answer is: their "Yes", or the link that OMA asked for. A run can't take that link
    from the card: the dispatcher holds back a card with a pull request link in a comment."""
    if _picked(answer, YES):
        return {"provider_id": "seen-by-owner"}
    view = pubs._view(row)
    if answer and view.get("kind") == pubs.PULL_REQUEST_KIND and (found := _PULL_REQUEST.search(answer)):
        return {"provider_id": found[1], "url": found[0]}
    if answer and launch_film.film_item(view) and (link := launch_film.watch_link({"url": answer})):
        return {"provider_id": "seen-by-owner", "url": link}
    return None


def follow_up(home: Path, campaign_id: str, config: dict, view: dict) -> None:
    """What a receipt starts (``publications.finish_publication``), for one that is out by the owner's word. Call it
    without the campaign lock."""
    website_changes.ask_to_merge(home, config, view)
    launch_film.finish_page(home, campaign_id, view)
    product_analytics.publication_finished(home, view)


def follow_up_later(unlocked: ExitStack, home: Path, campaign_id: str, config: dict, view: dict) -> None:
    """``follow_up`` once the campaign lock is free, and only when the receipt was really saved. ``ExitStack`` gives an
    error to the ones after it, so one that breaks keeps it to itself."""
    def run(failed, *_) -> None:
        try:
            if not failed:
                follow_up(home, campaign_id, config, view)
        except Exception:  # health: allow BLE001 -- it is out and saved; whatever broke must not stop the next one's
            _LOG.warning("Could not do all that follows on publication %s.", view["id"], exc_info=True)

    unlocked.push(run)


def found_from(conn: sqlite3.Connection, row: sqlite3.Row) -> str | None:
    """When a post that this run only looked for went out: while the run that sent it held the claim. None for one that this
    run sent itself."""
    return row["updated_at"] if send_state(conn, row) in (LOOKING, ASKED) else None


def _published_by_owners_word(conn: sqlite3.Connection, row: sqlite3.Row, seen: dict) -> None:
    # It went out while its run held the claim, and not when the owner said so.
    result = {**seen, "note": "You said that this one is out.", "published_at": row["updated_at"]}
    conn.execute("UPDATE publications SET status = 'published', claim_token = NULL, result = ?, updated_at = ? "
                 "WHERE id = ?", (json.dumps(result), pubs._now(), row["id"]))
    pubs._clear_person_step(conn, row["id"])


def _leave_line(conn: sqlite3.Connection, row: sqlite3.Row) -> None:
    """The owner said "send it now", so it leaves the line of late posts."""
    if pubs._schedule(row):
        pubs._store_schedule(conn, row["id"], None)


def take_over(conn: sqlite3.Connection, home: Path, board: str, row: sqlite3.Row) -> str | None:
    """What a new run may do with a claim that an earlier run left: ``send`` when nothing went out, or when the owner
    said so; ``look`` when it may be out. None once the owner said that it is out: it is recorded then."""
    if send_state(conn, row) == CLAIMED:
        return "send"
    with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as cards:
        answer = _answer(conn, cards, row)
    if seen := _seen(row, answer):
        _published_by_owners_word(conn, row, seen)
        return None
    if _picked(answer, NO):
        _leave_line(conn, row)
        return "send"
    return "look"


def settle_stopped(conn: sqlite3.Connection, home: Path, config: dict, row: sqlite3.Row, card: str) -> str | None:
    """Move on a claim whose run is gone (``card`` is its card's status); the caller holds the campaign lock. Returns
    ``failed`` for one that surely sent nothing and whose card is closed, ``unknown`` when the owner closed the card or no
    agent is left to look, ``released`` for one that goes on by itself, and ``published``, ``asked`` or ``looking`` for one
    that may be out. None when nothing changed."""
    if card == "running":
        return None
    closed = card in ("done", "archived", "missing")
    if closed and send_state(conn, row) == CLAIMED:
        return "failed"
    with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=config["kanban_board"]) as cards:
        if closed:
            return _settle_closed(conn, cards, row, home, config, archived=card == "archived")
        return _settle_open(conn, cards, row, home, config)


def _who_looks(home: Path, config: dict) -> str | None:
    """The publisher that takes a new card. None while the campaign isn't whole, such as in an update: then only this claim
    can't go on, the others still settle, and the next pass tries again."""
    try:
        return pubs._publisher(home, config)[0]
    except pubs.PublicationError:
        return None


def _publisher_is_gone(home: Path, config: dict) -> bool:
    """Whether the campaign is installed and has no publisher any more, so nobody will ever look."""
    with bind_profile_scope(home, hydrate_secrets=False):
        roles = pubs._status(home, config["id"], config)["required_roles"]
    return config.get("installation_state") == "installed" and roles["publisher"]["state"] != "ready"


def _settle_closed(conn: sqlite3.Connection, cards: sqlite3.Connection, row: sqlite3.Row, home: Path, config: dict,
                   *, archived: bool) -> str | None:
    state, answer = send_state(conn, row), _answer(conn, cards, row)
    if seen := _seen(row, answer):
        _published_by_owners_word(conn, row, seen)
        return "published"
    if archived and _put_away_by_a_person(cards, row["task_id"]):
        return "unknown"
    if state == ASKED and answer is None:
        event = kanban_db.latest_block_event(cards, row["task_id"])
        if event and question(pubs._view(row)) in (event["payload"] or ""):
            return "unknown"
    if (publisher := _who_looks(home, config)) is None:
        return "unknown" if _publisher_is_gone(home, config) else None
    return _new_card(conn, cards, row, publisher, config, ask=state in (LOOKING, ASKED))


def _put_away_by_a_person(cards: sqlite3.Connection, task_id: str) -> bool:
    """OMA writes a reason when it archives a delivery card itself (``archive_idle_publication_task``)."""
    event = cards.execute("SELECT payload FROM task_events WHERE task_id = ? AND kind = 'archived' ORDER BY id DESC LIMIT 1",
                          (task_id,)).fetchone()
    return event is None or '"reason"' not in (event["payload"] or "")


def _settle_open(conn: sqlite3.Connection, cards: sqlite3.Connection, row: sqlite3.Row, home: Path,
                 config: dict) -> str | None:
    task, state = kanban_db.get_task(cards, row["task_id"]), send_state(conn, row)
    # The failure breaker blocks a card without a kind; an agent that asks the owner something names one.
    paused = task is not None and task.status == "blocked" and task.block_kind is None
    if task is None or (task.status not in ("ready", "todo", "scheduled") and not paused):
        return None
    answer = _answer(conn, cards, row)
    if state == CLAIMED or _picked(answer, NO):
        conn.execute("UPDATE publications SET status = 'approved', claim_token = NULL, updated_at = ? WHERE id = ?",
                     (pubs._now(), row["id"]))
        pubs._clear_person_step(conn, row["id"])
        if state != CLAIMED:
            _leave_line(conn, row)
        return "released"
    if seen := _seen(row, answer):
        # A card that waits (held, or for another card) can't be completed, so it is put away.
        if not (kanban_db.complete_task(cards, row["task_id"], result="The owner says that this one is out.")
                or kanban_db.archive_idle_publication_task(cards, row["task_id"], reason="the owner says it is out")):
            return None
        _published_by_owners_word(conn, row, seen)
        return "published"
    unanswered = state == ASKED and answer is None
    if task.status in ("todo", "scheduled"):
        # Such a card is never blocked, and a held one is only released for a publication that nobody claimed. Without a
        # publisher it stays, and the next pass tries again.
        if (publisher := _who_looks(home, config)) is None or not kanban_db.archive_idle_publication_task(
                cards, row["task_id"], reason="a new card checks if it went out"):
            return None
        return _new_card(conn, cards, row, publisher, config, ask=state == LOOKING or unanswered)
    if paused or unanswered:
        block = ask_owner(conn, cards, row)
        return "asked" if kanban_db.block_task(cards, row["task_id"], **block) else None
    return None  # the card's next run looks for it


def _new_card(conn: sqlite3.Connection, cards: sqlite3.Connection, row: sqlite3.Row, publisher: str, config: dict,
              *, ask: bool) -> str:
    """The card closed while nobody knew whether it went out. A new card looks for it, or asks the owner when one
    looked already. It has the words of the first one too, because after the owner's "No" it sends."""
    if row["task_id"]:
        kanban_db.free_publication_key(cards, row["task_id"])
    task_id = kanban_db.create_task(
        cards, board=config["kanban_board"], assignee=publisher, created_by="oma-publications",
        title=f"Check publication {row['id']}",
        body=("OMA stopped while it sent this one, so it may be out already. Claim it first. When the claim has a `do`, do only "
              f"that, and then finish. When it has none, send it as told here. {pubs.card_body(config, pubs._view(row))}"),
        user_summary="Look if this one went out. OMA stopped while it sent it.",
        idempotency_key=f"oma-publication:{row['id']}:{row['revision']}",
        initial_status="blocked" if ask else "running")
    conn.execute("UPDATE publications SET task_id = ? WHERE id = ?", (task_id, row["id"]))
    row = pubs._row(conn, row["id"])
    if ask:
        kanban_db.block_task(cards, task_id, **ask_owner(conn, cards, row))
        return "asked"
    # One more look at most: when this card closes without an answer too, the owner is asked.
    _set_state(conn, row, LOOKING)
    return "looking"
