"""Deliveries on the owner's own computer (OMA Desktop), which sleeps, goes offline and is closed in the middle of work.

Two rules hold here, and only with ``OMA_DESKTOP=1``; a server keeps its own behaviour.

**Late posts go out one by one.** Posts whose time passed while the computer was off don't all go out when it wakes:
each account gets one about every 30 minutes, oldest first, across every campaign that posts on it. Their new times are
stored, so the calendar shows them. A post that is on time goes out on time and late ones keep away from it, and a post
the owner sends now goes out at once. Replies don't wait in this line: someone waits for the answer, it is worth less
every minute, and it doesn't land in the followers' feed the way a row of posts does.

**Nothing goes out twice.** Each claim has a record of what its run did. ``send_guard`` writes ``sending`` before each
tool call that could send, and takes it back only when the platform clearly refused that call. So when a run ends without
a receipt, a claim without that note sent nothing and goes on by itself. Any other claim may be out already: the card's
next run may only look for it on the account, and records it when it is there. When it can't tell, the owner answers one
question. Only their "No" sends it again.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timedelta
import json
import logging
import os
from pathlib import Path
import re
import sqlite3

from agent.runtime_scope import bind_profile_scope
from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import connect_closing, write_txn
from hermes_cli.oma_campaigns import mail_guard, platform_rules, publications as pubs
from hermes_cli.oma_campaigns.install import _campaigns_dir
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
# One new table, made on the first claim here, so a server's campaign data never changes.
_SENDS = """CREATE TABLE IF NOT EXISTS delivery_sends (
    publication_id TEXT PRIMARY KEY, token TEXT NOT NULL, run_id INTEGER NOT NULL, state TEXT NOT NULL,
    comment INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0)"""
YES, NO = "Yes, it is there", "No, send it now"
LOOK = ("OMA stopped while it sent this, so it may be out already. Only look now: OMA refuses every call that could send, "
        "post, reply or change something. With the connector's reading tools, open what this account sent last (its newest "
        "posts, the comments under a reply's target, the mailbox's sent mail, the repository's pull requests) and look for "
        "this exact text. When it is there, finish with its receipt. When it isn't, or you can't tell, finish with `error` "
        "and one short sentence that says where you looked: OMA then asks the owner.")
# Words that leave open whether it went out, whatever else the error says: no answer, a server that broke, a doubt, or
# the platform's word that it has this one already.
_OPEN = re.compile(
    r"tim(?:ed?|ing)[ _-]?out|connection\W+(?:was\W+|has been\W+)?(?:lost|reset|closed|aborted|dropped)|disconnected|"
    r"lost (?:the |its )?connection|broken pipe|econnreset|incomplete read|network error|server closed|remote end closed|"
    r"(?:http|status|code|error)\W{0,4}5\d\d\b|\b5\d\d\W{1,3}(?:internal|server|bad gateway|service|gateway)|"
    r"gateway time|bad gateway|service unavailable|internal server|interrupted|cancell?ed|uncertain|unconfirmed|unclear|"
    r"unsure|not (?:sure|clear|certain)|can(?:'t|not) tell|could(?:n't| not) (?:confirm|verify|tell)|no (?:answer|response)|"
    r"(?:may|might|could) (?:already |still )?(?:be|have (?:been|gone)) (?:out|live|up|posted|published|sent|through)|"
    r"duplicate|already (?:been )?(?:posted|published|sent|submitted|shared|tweeted|exists?)", re.IGNORECASE)
# The platform's own no, by its status or in its words.
_STATUS = re.compile(
    r"\b(?:https?(?:/[\d.]+)?|status(?:[ _-]?code)?|code)\W{0,4}4(?!0[89]|99)\d\d\b|\berror\W{0,4}4(?!0[89]|99)\d\d\b(?!\s*[a-z])|"
    r"(?<![\w.-])4(?!0[89]|99)\d\d\W{1,3}(?:client error|bad request|unauthori[sz]ed|payment required|forbidden|not found|"
    r"not allowed|method not|gone|content too|payload too|unprocessable|unsupported|too many)", re.IGNORECASE)
_REFUSED = re.compile(
    r"\btoo (?:long|short|large|small|big|many)\b|\bexceed(?:s|ed)?\b|\bat most\b|\binvalid\b(?! (?:response|answer|json))|"
    r"\bmalformed\b|\brequired\b|\bunsupported\b|\bnot (?:allowed|permitted|supported|authori[sz]ed|connected)\b|"
    r"\b(?:unauthori[sz]ed|forbidden|denied|refused|rejected|declined|suspended)\b|"
    r"\b(?:token|session|login|key|credentials?)\b[^.]{0,30}\bexpired\b|\bno (?:active |connected )+(?:account|connection)\b|"
    r"\btool\b[^.]{0,80}\bnot found\b|"
    r"\b(?:rate|daily|hourly|character|size|length|post(?:ing)?|usage)[ _-]?limit|\blimit (?:reached|exceeded)|\bquota\b",
    re.IGNORECASE)
# The tool itself broke. Whatever word it broke on isn't the platform's.
_RAISED = re.compile(r"\berror executing\b", re.IGNORECASE)


def desktop() -> bool:
    return os.environ.get("OMA_DESKTOP") == "1"


def refused(error: str) -> bool:
    """Whether an error is the platform's clear no, so that this surely didn't go out. Anything else may be out."""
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


def _account(view: dict) -> str:
    account = view.get("account") or {}
    return f"{view.get('platform')}:{account.get('id') or account.get('handle') or ''}".lower()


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
        self.late: dict[str, list[_Post]] = {}
        self.on_time: dict[str, list[datetime]] = {}
        self.last: dict[str, datetime] = {}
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

    def _posted(self, account: str, at: datetime) -> None:
        # A clock set back leaves times in the future; they must not hold the line until then.
        at = min(at, self.now)
        self.last[account] = max(at, self.last.get(account, at))

    def _add(self, home: Path, directory: Path) -> None:
        _directory, config = pubs._campaign(home, directory.name)
        with connect_campaign_data(directory) as conn:
            rows = conn.execute(
                pubs._SELECT + " WHERE p.approved_at IS NOT NULL AND (p.status IN ('approved', 'publishing') OR ("
                "p.status = 'published' AND COALESCE(json_extract(p.result, '$.published_at'), p.updated_at) >= ?)) "
                "ORDER BY p.seq", ((self.now - GAP).isoformat(),)).fetchall() if conn else []
        rows = [(row, view) for row in rows if _in_line(view := pubs._view(row))]
        board, tasks = config.get("kanban_board"), [row["task_id"] for row, _ in rows if row["task_id"]]
        cards = pubs._publication_task_states(home, board, tasks) if board and tasks else None
        active = (config.get("installation_state") == "installed"
                  and config.get("lifecycle_state", "resumed") == "resumed")
        for row, view in rows:
            account = _account(view)
            card = cards.get(row["task_id"], ("missing",))[0] if cards is not None and row["task_id"] else None
            if row["status"] == "published":
                self._posted(account, datetime.fromisoformat((view["result"] or {}).get("published_at") or row["updated_at"]))
            elif card == "running":
                self._posted(account, self.now)
            elif row["status"] == "publishing":
                self._posted(account, datetime.fromisoformat(row["updated_at"]))
            elif (not active or row["result"] or card in ("blocked", "done", "archived", "missing")
                    or pubs.person_sends(config, view) or pubs.needs_connection(config, view)
                    or not (row["approved_by"] or pubs.automatic_approval(config, view))):
                continue  # it can't go out now, so nothing waits for it
            elif pubs._schedule(row) is None:
                self.on_time.setdefault(account, []).append(self.now)  # the owner sends it now
            elif _behind(row, self.now):
                self.late.setdefault(account, []).append(_Post(
                    directory.name, row["id"], account, datetime.fromisoformat(row["scheduled_at"]),
                    pubs._column(row, "retry_reason") == MOVED, pubs._schedule_version(row)))
            else:
                self.on_time.setdefault(account, []).append(datetime.fromisoformat(row["scheduled_at"]))

    def times(self, account: str) -> Iterator[tuple[_Post, datetime]]:
        """When each late post of the account goes out, oldest first."""
        before = self.last.get(account)
        for post in sorted(self.late.get(account, []), key=lambda post: (post.at, post.campaign, post.id)):
            at = self.now if before is None else max(self.now, before + GAP)
            for planned in sorted(self.on_time.get(account, [])):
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
    return next((at <= accounts.now for post, at in accounts.times(_account(view)) if post.id == row["id"]), True)


def space_late_posts(home: Path) -> list[str]:
    """Store the new times of the late posts that must wait, so the calendar shows when each goes out."""
    accounts, moved = _Accounts(home, _now()), []
    for account in accounts.late:
        for post, at in list(accounts.times(account)):
            # Whole minutes, never earlier than the line allows.
            slot = at if at == at.replace(second=0, microsecond=0) else (
                at.replace(second=0, microsecond=0) + timedelta(minutes=1))
            if at <= accounts.now or slot == post.at:
                continue
            try:
                if _move(home, post, slot):
                    moved.append(post.id)
            except (OSError, ValueError, sqlite3.Error):
                _LOG.debug("The new time of publication %s is stored later.", post.id)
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
                if not kanban_db.hold_waiting_publication(cards, row["task_id"], reason=f"{MOVED} New time: {at.isoformat()}."):
                    return False
                _store(conn, post, at)
        else:
            _store(conn, post, at)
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


def open_send(home: Path, campaign_id: str, task_id: str) -> tuple[str, int] | None:
    """The state and the run of the claim this card holds, or None when it holds none."""
    with connect_campaign_data(pubs._campaign(home, campaign_id)[0]) as conn:
        if conn is None or (row := _claimed_by(conn, task_id)) is None:
            return None
        record = _record(conn, row)
        return (record["state"], record["run_id"]) if record else (SENDING, 0)


def _with_claim(home: Path, campaign_id: str, task_id: str, run_id: int, change) -> bool:
    """Run ``change(conn, row, record)`` on the claim that this run of the card holds. False when it no longer does, or
    may only look."""
    with connect_campaign_data(pubs._campaign(home, campaign_id)[0], write=True) as conn:
        if (row := _claimed_by(conn, task_id)) is None:
            return False
        record = _record(conn, row)
        if record is None or record["run_id"] != run_id or record["state"] not in (CLAIMED, SENDING, SENT):
            return False
        change(conn, row, record)
        return True


def note_send(home: Path, campaign_id: str, task_id: str, run_id: int, *, calls: int = 1) -> bool:
    """Note that calls which could send go out now. False when this run may not send."""
    def change(conn: sqlite3.Connection, row: sqlite3.Row, record: sqlite3.Row) -> None:
        # A next call takes back nothing that went out.
        conn.execute("UPDATE delivery_sends SET state = ?, calls = calls + ? WHERE publication_id = ?",
                     (SENT if record["state"] == SENT else SENDING, calls, row["id"]))

    return _with_claim(home, campaign_id, task_id, run_id, change)


def note_answer(home: Path, campaign_id: str, task_id: str, run_id: int, state: str, *, calls: int = 1) -> bool:
    """Note how such calls ended: ``SENT``, ``UNSURE``, ``SENDING`` when they only got something ready, or ``CLAIMED``
    when the platform clearly refused them. The claim is back at ``claimed`` once no call it let through is open."""
    def change(conn: sqlite3.Connection, row: sqlite3.Row, record: sqlite3.Row) -> None:
        left = record["calls"] - calls
        if state == SENDING or (state == CLAIMED and (left or record["state"] == SENT)):
            new = record["state"]
        else:
            new = state
        conn.execute("UPDATE delivery_sends SET state = ?, calls = ? WHERE publication_id = ?", (new, left, row["id"]))

    return _with_claim(home, campaign_id, task_id, run_id, change)


def run_is_over(home: Path, campaign_id: str, task_id: str, run_id: int) -> bool:
    """Whether this card delivers a publication and no longer belongs to this run, which OMA took for dead."""
    board = pubs._campaign(home, campaign_id)[1].get("kanban_board")
    with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as cards:
        card = cards.execute("SELECT status, current_run_id FROM tasks WHERE id = ? AND created_by = 'oma-publications'",
                             (task_id,)).fetchone()
    return card is not None and (card["status"] != "running" or card["current_run_id"] != run_id)


def _claimed_by(conn: sqlite3.Connection, task_id: str) -> sqlite3.Row | None:
    return conn.execute("SELECT * FROM publications WHERE task_id = ? AND status = 'publishing'", (task_id,)).fetchone()


# --- A delivery whose run stopped without a receipt ---

# The owner closed the question instead of answering it.
UNKNOWN = "OMA doesn't know if this one went out, and you closed the question about it."


def question(view: dict) -> str:
    platform = str(view.get("platform") or "the platform")
    name = platform_rules.rules().get(platform, {}).get("name") or platform.replace("-", " ").title()
    if mail_guard.address(view):
        return f"Did this email go out? OMA stopped while it sent it. Look in your sent mail for {view['target']['id']}."
    what = {"reply": "reply", "pull-request": "change", "profile-update": "profile change"}.get(str(view.get("kind")), "post")
    return f"Did this {what} go out? OMA stopped while it sent it. Open {name} and look for it."


def _newest_comment(cards: sqlite3.Connection, task_id: str) -> sqlite3.Row | None:
    return cards.execute(f"SELECT id, body FROM task_comments WHERE task_id = ? AND {pubs.FROM_A_PERSON} "
                         "ORDER BY id DESC LIMIT 1", (task_id,)).fetchone()


def _answer(conn: sqlite3.Connection, cards: sqlite3.Connection, row: sqlite3.Row) -> str | None:
    """What the owner wrote after OMA asked whether it went out; None while they said nothing new."""
    record, newest = _record(conn, row), _newest_comment(cards, row["task_id"])
    if record is None or record["state"] != ASKED or newest is None or newest["id"] <= record["comment"]:
        return None
    return str(newest["body"])


def _picked(answer: str | None, option: str) -> bool:
    return answer == f'Chose: "{option}"'


def ask_owner(conn: sqlite3.Connection, cards: sqlite3.Connection, row: sqlite3.Row) -> dict:
    """Nobody can tell whether it went out, so only the owner may decide: what the card's block asks them."""
    newest = _newest_comment(cards, row["task_id"]) if row["task_id"] else None
    _set_state(conn, row, ASKED, newest["id"] if newest else 0)
    return {"kind": "needs_input", "reason": question(pubs._view(row)), "options": [YES, NO]}


def _published_by_owners_word(conn: sqlite3.Connection, row: sqlite3.Row) -> None:
    at = pubs._now()
    result = {"provider_id": "seen-by-owner", "note": "You said that this one is out.", "published_at": at}
    conn.execute("UPDATE publications SET status = 'published', claim_token = NULL, result = ?, updated_at = ? "
                 "WHERE id = ?", (json.dumps(result), at, row["id"]))
    pubs._clear_person_step(conn, row["id"])


def take_over(conn: sqlite3.Connection, home: Path, board: str, row: sqlite3.Row) -> str | None:
    """What a new run may do with a claim that an earlier run left: ``send`` when nothing went out, or when the owner
    said so; ``look`` when it may be out. None once the owner said that it is out: it is recorded then."""
    if send_state(conn, row) == CLAIMED:
        return "send"
    with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as cards:
        answer = _answer(conn, cards, row)
    if _picked(answer, YES):
        _published_by_owners_word(conn, row)
        return None
    return "send" if _picked(answer, NO) else "look"


def settle_stopped(conn: sqlite3.Connection, home: Path, config: dict, row: sqlite3.Row, card: str) -> str | None:
    """Move on a claim whose run is gone (``card`` is its card's status); the caller holds the campaign lock. Returns
    ``failed`` for one that surely sent nothing and whose card is closed, ``unknown`` when the owner closed the question,
    ``released`` for one that goes on by itself, and ``published``, ``asked`` or ``looking`` for one that may be out. None
    when nothing changed."""
    state, closed = send_state(conn, row), card in ("done", "archived", "missing")
    if card == "running":
        return None
    if state == CLAIMED and closed:
        return "failed"
    publisher, board = pubs._publisher(home, config)
    with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as cards:
        task = None if closed else kanban_db.get_task(cards, row["task_id"])
        if closed:
            event = kanban_db.latest_block_event(cards, row["task_id"]) if state == ASKED else None
            if state == ASKED and (card == "archived" or (event and question(pubs._view(row)) in (event["payload"] or ""))):
                return "unknown"
            return _new_card(conn, cards, row, publisher, board, ask=state in (LOOKING, ASKED))
        if task is None:
            return None
        # The failure breaker blocks a card without a kind; an agent that asks the owner something names one.
        paused = task.status == "blocked" and task.block_kind is None
        if task.status not in ("ready", "todo", "scheduled") and not paused:
            return None
        answer = _answer(conn, cards, row)
        if state == CLAIMED or _picked(answer, NO):
            conn.execute("UPDATE publications SET status = 'approved', claim_token = NULL, updated_at = ? WHERE id = ?",
                         (pubs._now(), row["id"]))
            pubs._clear_person_step(conn, row["id"])
            return "released"
        if _picked(answer, YES):
            # A card that waits (held, or for another card) can't be completed, so it is put away.
            if not (kanban_db.complete_task(cards, row["task_id"], result="The owner says that this one is out.")
                    or kanban_db.archive_idle_publication_task(cards, row["task_id"], reason="the owner says it is out")):
                return None
            _published_by_owners_word(conn, row)
            return "published"
        if task.status in ("todo", "scheduled"):
            # Such a card is never blocked, and a held one is only released for a publication that nobody claimed.
            if not kanban_db.archive_idle_publication_task(cards, row["task_id"], reason="a new card checks if it went out"):
                return None
            return _new_card(conn, cards, row, publisher, board, ask=state == LOOKING or (state == ASKED and answer is None))
        if paused or (state == ASKED and answer is None):
            block = ask_owner(conn, cards, row)
            return "asked" if kanban_db.block_task(cards, row["task_id"], **block) else None
    return None  # the card's next run looks for it


def _new_card(conn: sqlite3.Connection, cards: sqlite3.Connection, row: sqlite3.Row, publisher: str, board: str,
              *, ask: bool) -> str:
    """The card closed while nobody knew whether it went out. A new card looks for it, or asks the owner when one
    looked already."""
    command, name = "hermes --run-module hermes_cli.oma_campaigns.publications", f"{row['id']} {row['revision']}"
    if row["task_id"]:
        kanban_db.free_publication_key(cards, row["task_id"])
    task_id = kanban_db.create_task(
        cards, board=board, assignee=publisher, created_by="oma-publications",
        title=f"Check publication {row['id']}",
        body=(f"Publication ID: {row['id']}; revision: {row['revision']}. Claim it with `{command} claim {name}` and do "
              f"what the claim's `do` says. Then run `{command} finish {name}` with `claim_token` and `result` as JSON on "
              "stdin: `{provider_id, url}` when you found it, else `error`. When finish answers `block_card`, block this "
              "card with exactly that."),
        user_summary="Look if this one went out. OMA stopped while it sent it.",
        idempotency_key=f"oma-publication:{row['id']}:{row['revision']}",
        **({"initial_status": "blocked"} if ask else {}))
    conn.execute("UPDATE publications SET task_id = ? WHERE id = ?", (task_id, row["id"]))
    row = pubs._row(conn, row["id"])
    if ask:
        kanban_db.block_task(cards, task_id, **ask_owner(conn, cards, row))
        return "asked"
    # One more look at most: when this card closes without an answer too, the owner is asked.
    _set_state(conn, row, LOOKING)
    return "looking"
