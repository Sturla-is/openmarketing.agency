"""On the owner's own computer, a delivery's record says that it may go out before anything can send it.

The computer can sleep, lose the internet or be switched off at any moment, also between a send and its receipt. So with
``OMA_DESKTOP=1`` every tool call of a card that holds a publication's claim passes ``refusal`` last, right before it runs
(``hermes_cli.plugins._dispatch_pre_tool_call_hooks``), and its answer passes ``answered``
(``tools.calls._emit_post_tool_call_hook``):

- The first call that could send something is noted on the claim before it runs. A run that stops without that note sent
  nothing, and OMA goes on by itself; after it, OMA first looks on the account (``desktop_delivery``).
- When the platform took one, an error at the end no longer means that nothing went out: OMA asks the owner then.
- When such a call loses its answer, the post may be out. Then this run may only look for it, and so may a run that takes
  over the claim of one that stopped.

A call counts as one that could send unless its name says that it only reads, so an unknown tool costs a look, never a
second post. Other cards, chats and servers pass through untouched.
"""

from collections.abc import Iterator
import json
import logging
import os
import re
import sqlite3

from hermes_cli.oma_campaigns import desktop_delivery
from hermes_cli.oma_campaigns.tool_accounts import CARRIERS, parsed

_LOG = logging.getLogger(__name__)

ONLY_LOOK = ("Refused: this publication may be out already, so nothing may be sent for it now. Look for it on the account with "
             "reading tools. Then run finish: with its receipt when it is there, else with `error` and where you looked. "
             "OMA asks the owner then. Do not look for another way to send it.")
NOT_YOURS = "Refused: another run delivers this publication now, so this one may not send anything. End this run."
NOT_NOTED = "Refused: OMA could not note that this publication goes out now. Nothing was sent. Try the same call again."

# Tools of this computer that change nothing outside it.
_LOCAL = re.compile(r"kanban_|todo|memory|skill|read_file|write_file|search_files|patch$|web_search|web_extract|vision_|"
                    r"clarify|session_search|tool_search|tool_describe|"
                    r"browser_(?:navigate|snapshot|scroll|back|vision|get_images)$", re.IGNORECASE)
_READS = {"GET", "LIST", "SEARCH", "FIND", "FETCH", "READ", "RETRIEVE", "LOOKUP", "QUERY", "DESCRIBE", "SHOW", "VIEW",
          "COUNT", "TIMELINE", "INSIGHTS", "STATS", "CHECK", "DOWNLOAD"}
_WRITES = {"CREATE", "PUBLISH", "SEND", "REPLY", "UPDATE", "DELETE", "ADD", "UPLOAD", "SUBMIT", "EDIT", "REMOVE", "SET",
           "PUT", "PATCH", "INSERT", "POST", "SHARE", "FORWARD", "WRITE", "EXECUTE", "RUN", "SCHEDULE", "COMMENT"}
# Getting a file ready for the platform shows nothing to anyone, so a lost answer to it leaves nothing open.
_PREPARES = re.compile(r"CONTAINER|REGISTER|INITIALI[SZ]E|_INIT\b|PRESIGN|UPLOAD_(?:MEDIA|IMAGE|DOCUMENT|FILE)|"
                       r"(?:MEDIA|IMAGE|DOCUMENT|FILE)_UPLOAD", re.IGNORECASE)
_TERMINAL = re.compile(r"^(?:terminal|bash|shell)$", re.IGNORECASE)
_OMA = "hermes_cli.oma_campaigns"
_QUOTED = re.compile(r"'[^']*'|\"(?:\\.|[^\"\\])*\"|<<-?\s*['\"]?(\w+)['\"]?.*?^\s*\1\s*$", re.DOTALL | re.MULTILINE)
# Programs in a command that could reach a platform, or hide one that does.
_NETWORK = re.compile(r"\b(?:curl|wget|https?ie|xh|ncat|nc|ssh|scp|telnet|python[\d.]*|node|deno|bun|perl|ruby|php|composio|"
                      r"gh|git|sendmail|mail|eval|xargs|bash|zsh|sh|osascript|open)\b", re.IGNORECASE)


def _does(slug: str) -> str:
    """The first word in a tool's name that says what it does, such as CREATE or LIST; empty when none does."""
    words = slug.upper().split("_")
    if "LOOKUP" in words:  # in POST_LOOKUP, POST is the thing it looks up
        return "LOOKUP"
    return next((word for word in words if word in _READS or word in _WRITES), "")


def _sends(name: str, value, *, carries: bool = False) -> Iterator[str]:
    """The name of every call in this one that could send something, also inside wrappers that carry other calls."""
    if carries:
        value = parsed(value)
    if isinstance(value, (list, tuple)):
        for item in value:
            yield from _sends(name, item, carries=carries)
        return
    slug = str(name).rsplit("__", 1)[-1].replace("-", "_")
    arguments = value if isinstance(value, dict) else {}
    inner = next((arguments[key] for key in ("tool_slug", "tool_name", "name", "slug") if isinstance(arguments.get(key), str)), None)
    held = [key for key in CARRIERS if isinstance(parsed(arguments.get(key)), (list, tuple))]
    if held:
        for key in held:
            yield from _sends("", arguments[key], carries=True)
    elif inner and (carries or slug.lower() == "tool_call"):
        yield from _sends(inner, parsed(next((arguments[key] for key in ("arguments", "args", "input", "params")
                                              if key in arguments), {})))
    elif _TERMINAL.match(slug):
        command = str(arguments.get("command") or "")
        # OMA's own commands take their JSON as quoted text, which may name anything.
        if _NETWORK.search(_QUOTED.sub(" ", command) if _OMA in command else command):
            yield slug
    elif str(arguments.get("method") or "").upper() in ("GET", "HEAD"):
        return
    elif not (_LOCAL.match(slug) or _does(slug) in _READS):
        yield slug


def _card() -> tuple:
    """The campaign, the card and the run this worker owns; empty for any other work."""
    from agent.delegation_context import is_delegated_child_process_context, owned_kanban_task
    from hermes_cli.oma_campaigns.publications import PublicationError, _agent_campaign

    task_id = owned_kanban_task()
    if not task_id and is_delegated_child_process_context():
        # A helper that the worker started works for the same card.
        task_id = (os.environ.get("HERMES_KANBAN_TASK") or "").strip()
    if not task_id:
        return ()
    try:
        home, campaign_id, _agent_id = _agent_campaign()
    except PublicationError:
        return ()
    run = (os.environ.get("HERMES_KANBAN_RUN_ID") or "").strip()
    return home, campaign_id, task_id, int(run) if run.isdigit() else 0


def refusal(tool_name: str, args) -> str | None:
    """Why this call may not run now, or None. A record that can't be read or written refuses: a post can't be taken
    back, and a call that didn't run can be tried again."""
    if not desktop_delivery.desktop():
        return None
    try:
        if not any(True for _ in _sends(tool_name, args)) or not (card := _card()):
            return None
        *scope, run_id = card
        if (claim := desktop_delivery.open_send(*scope)) is None:
            return NOT_YOURS if desktop_delivery.run_is_over(*card) else None
        state, owner = claim
        if state in (desktop_delivery.UNSURE, desktop_delivery.LOOKING, desktop_delivery.ASKED):
            return ONLY_LOOK
        if owner != run_id or not desktop_delivery.mark_send(*scope, run_id, desktop_delivery.SENDING):
            return NOT_YOURS
        return None
    except (OSError, ValueError, RecursionError, sqlite3.Error):
        _LOG.warning("Could not note on its claim that a publication goes out; refusing %s.", tool_name, exc_info=True)
        return NOT_NOTED


def _error(result, *, inner: bool = False) -> str:
    """What a tool's answer says went wrong, also inside a wrapper's answer; empty when it worked."""
    value = parsed(result)
    if isinstance(value, str):
        return value if not inner and value.lstrip()[:5].lower() == "error" else ""
    if isinstance(value, (list, tuple)):
        return " ".join(filter(None, (_error(item, inner=True) for item in value)))
    if not isinstance(value, dict):
        return ""
    if value.get("outcome_uncertain"):
        return "outcome uncertain"
    failed = value.get("error") or value.get("successful") is False or value.get("success") is False
    own = json.dumps([value.get("error"), value.get("message")], ensure_ascii=False) if failed else ""
    return " ".join(filter(None, [own, *(_error(item, inner=True) for item in value.values())]))


def answered(tool_name: str, args, result) -> None:
    """Note a sending call that the platform took, and one whose answer got lost, so nothing goes out a second time."""
    if not desktop_delivery.desktop():
        return
    try:
        sends = [slug for slug in _sends(tool_name, args) if not _PREPARES.search(slug)]
        error = _error(result)
        if desktop_delivery.lost_answer(error):
            state = desktop_delivery.UNSURE
        elif not error and any(_does(slug) in _WRITES - {"EXECUTE", "RUN"} for slug in sends):
            state = desktop_delivery.SENT
        else:
            return
        if sends and (card := _card()) and desktop_delivery.open_send(*card[:3]):
            desktop_delivery.mark_send(*card, state)
    except (OSError, ValueError, RecursionError, sqlite3.Error):
        # The claim still says that it may be out, so a later run looks first.
        _LOG.warning("Could not note how %s ended.", tool_name, exc_info=True)
