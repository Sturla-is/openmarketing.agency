"""On the owner's own computer, a delivery's record says that it may go out before anything can send it.

The computer can sleep, lose the internet or be switched off at any moment, also between a send and its receipt. So with
``OMA_DESKTOP=1`` every tool call of a card that holds a publication's claim passes ``refusal`` last, right before it runs
(``hermes_cli.plugins._dispatch_pre_tool_call_hooks``), and its answer passes ``answered``
(``tools.calls._emit_post_tool_call_hook``):

- Each call that could send something is noted on the claim before it runs, by the call's own id. Its note goes away only
  when the platform clearly refused that call, or when a later check stopped it before it ran. A run that stops without an
  open note sent nothing, and OMA goes on by itself; with one, OMA first looks on the account (``desktop_delivery``).
- When the platform took one, an error at the end no longer means that nothing went out: OMA asks the owner then.
- When such a call fails in any other way, or only in part, the post may be out. Then this run may only look for it, and so
  may a run that takes over the claim of one that stopped.
- A call that carries several calls is judged by each of them.

A call counts as one that could send unless its name says that it only reads, so an unknown tool costs a look, never a
second post. Other cards, chats and servers pass through untouched.
"""

from collections.abc import Iterator
import json
import logging
import os
import re

from hermes_cli.oma_campaigns import desktop_delivery
from hermes_cli.oma_campaigns.publications import PULL_REQUEST_KIND
from hermes_cli.oma_campaigns.source import campaign_role_id
from hermes_cli.oma_campaigns.tool_accounts import CARRIERS, parsed

_LOG = logging.getLogger(__name__)

ONLY_LOOK = ("Refused: this publication may be out already, so nothing may be sent for it now. Look for it on the account with "
             "reading tools. Then run finish: with its receipt when it is there, else with `error` and where you looked. "
             "OMA asks the owner then. Do not look for another way to send it.")
NOT_YOURS = "Refused: another run delivers this publication now, so this one may not send anything. End this run."
NOT_NOTED = "Refused: OMA could not note that this publication goes out now. Nothing was sent. Try the same call again."

# Tools of this computer that change nothing outside it.
# Whole names, because a connector may have a TODOIST or a MEMORY tool. Its names are in capitals.
_LOCAL = re.compile(r"(?:kanban_\w+|todo(?:_list)?|memory|skill(?:_view|_manage)?|skills_(?:list|search)|read_file|write_file|"
                    r"search_files|patch|web_search|web_extract|vision_analyze|clarify|session_search|tool_search|"
                    r"tool_describe|browser_(?:navigate|snapshot|scroll|back|vision|get_images))$")
_READS = {"GET", "LIST", "SEARCH", "FIND", "FETCH", "READ", "RETRIEVE", "LOOKUP", "QUERY", "DESCRIBE", "SHOW", "VIEW",
          "COUNT", "TIMELINE", "INSIGHTS", "STATS", "CHECK", "DOWNLOAD"}
_WRITES = {"CREATE", "PUBLISH", "SEND", "REPLY", "UPDATE", "DELETE", "ADD", "UPLOAD", "SUBMIT", "EDIT", "REMOVE", "SET",
           "PUT", "PATCH", "INSERT", "POST", "SHARE", "FORWARD", "WRITE", "EXECUTE", "RUN", "SCHEDULE", "COMMENT"}
# Getting a file ready for the platform shows nothing to anyone, so a lost answer to it leaves nothing open. In a chat app
# the file is the message, and an uploaded video or photo is often live at once.
_PREPARES = re.compile(r"^(?!.*(?:SLACK|DISCORD|TELEGRAM|WHATSAPP|CHANNEL|CHAT|MESSAGE|PUBLISH|SEND|SHARE|TWEET|REPLY|COMMENT|"
                       r"CREAT\w*POST|AND_POST)).*(?:CONTAINER|REGISTER|INITIALI[SZ]E|_INIT\b|PRESIGN|IG_USER_MEDIA$|"
                       r"UPLOAD_(?:(?:AN?|LARGE|CHUNKED|MULTIPLE)_)?(?:MEDIA|IMAGE|DOCUMENT|FILE)|(?:MEDIA|IMAGE|DOCUMENT|FILE)_UPLOAD)",
                       re.IGNORECASE)
# The branch and the files of a change, before its pull request. OMA can't write to a main branch (``merge_guard``).
_BRANCH = {"REFERENCE", "REF", "BRANCH", "FORK", "BLOB", "TREE", "COMMIT", "FILE", "FILES"}
_NOT_BRANCH = {"PULL", "MERGE", "COMMENT", "ISSUE", "RELEASE", "GIST", "DEPLOYMENT", "DISPATCH"}
_TERMINAL = re.compile(r"^(?:terminal|bash|shell)$", re.IGNORECASE)
# A command of OMA itself takes its JSON as text, which may name any program: only then the quoted text doesn't count.
_OMA = "hermes_cli.oma_campaigns"
_STARTS = re.compile(r"\bapp-login\b(?!\s+(?:list|checked)\b)")  # its ``run`` starts any program
# Programs that only handle text and files of this computer. Not sed and sort: they can start any other program.
_LOCAL_PROGRAMS = {"echo", "printf", "cat", "jq", "head", "tail", "grep", "cd", "ls", "pwd", "date", "test", "true",
                   "sleep", "export", "set", "mkdir", "cp", "mv", "rm", "touch", "wc", "uniq", "cut", "tr", "diff",
                   "stat", "file", "du", "basename", "dirname", "realpath", "which"}
# What a shell takes as text and not as a program, from left to right: an escaped sign, a comment, quotes, a heredoc.
_TEXT = re.compile(r"\\.|(?<![^\s;|&(])#[^\n]*|(?<!\$)\$'(?:\\.|[^'\\])*'|'[^']*'|\"(?P<open>(?:\\.|[^\"\\])*)\"|"
                   r"<<-?[ \t]*(?P<quote>['\"]?)(?P<end>\w+)(?P=quote)(?P<rest>[^\n]*)\n(?P<body>.*?)^[ \t]*(?P=end)[ \t]*$",
                   re.DOTALL | re.MULTILINE)
_SUBSTITUTES = re.compile(r"\$\(|`|[<>]\(")
_REDIRECT = re.compile(r"\d*[<>]+&?\s*[^\s;|&]*")
# Names of programs that could reach a platform. Such a name counts anywhere in a command, also in what another one starts.
_NETWORK = re.compile(r"\b(?:curl|wget|https?ie|xh|ncat|nc|ssh|scp|telnet|python[\d.]*|node|deno|bun|perl|ruby|php|composio|"
                      r"gh|git|sendmail|mail|eval|xargs|bash|zsh|sh|osascript|open)\b", re.IGNORECASE)


def _slug(name) -> str:
    return str(name).rsplit("__", 1)[-1].replace("-", "_")


def _does(slug: str) -> str:
    """The first word in a tool's name that says what it does, such as CREATE or LIST; empty when none does."""
    words = slug.upper().split("_")
    if "LOOKUP" in words:  # in POST_LOOKUP, POST is the thing it looks up
        return "LOOKUP"
    return next((word for word in words if word in _READS or word in _WRITES), "")


def _only_local(command: str) -> bool:
    """Whether a command runs nothing but OMA's own commands and programs that work on this computer only. An unknown
    program, a quoted name, a substitution or anything else unusual says no."""
    runs = []

    def text(found: re.Match) -> str:
        # The shell still runs what stands in $() here.
        runs.append(found["open"] or (found["body"] if not found["quote"] else "") or "")
        return f" {found['rest']}" if found["end"] else "" if found[0][0] == "#" else "QUOTED"

    rest = _TEXT.sub(text, command)
    if any(_SUBSTITUTES.search(part) for part in runs) or _SUBSTITUTES.search(rest) or "/dev/" in rest.replace("/dev/null", ""):
        return False
    for part in re.split(r"[;\n|&()]+", _REDIRECT.sub(" ", rest)):
        words = [word for word in part.split() if not re.fullmatch(r"\w+=\S*", word)]
        if words and words[0] not in _LOCAL_PROGRAMS and not (
                words[0].rsplit("/", 1)[-1] == "hermes" and _OMA in part and not _STARTS.search(part)):
            return False
    return True


def _without_quotes(command: str) -> str:
    """The command without the texts that its programs only read, such as the words that ``grep`` looks for. A text that is
    set or exported stays, because a shell may run it later."""
    if re.search(r"\b(?:export|set)\b", command):
        return command
    return _TEXT.sub(lambda found: found[0] if found[0][0] in "\\#" or command[:found.start()].endswith("=")
                     else f"QUOTED {found['rest'] or ''}", command)


def _could_send(slug: str, arguments: dict) -> bool:
    if _TERMINAL.match(slug):
        command = str(arguments.get("command") or "")
        return not _only_local(command) or (_OMA not in command and bool(_NETWORK.search(_without_quotes(command))))
    if str(arguments.get("method") or "").upper() in ("GET", "HEAD"):
        return False
    return not (_LOCAL.match(slug) or _does(slug) in _READS)


def _calls(name: str, value, *, carries: bool = False) -> Iterator[tuple[str, bool]]:
    """Every call in this one, in order and also inside wrappers that carry other calls: its name, and whether it could
    send something."""
    if carries:
        value = parsed(value)
    if isinstance(value, (list, tuple)):
        for item in value:
            yield from _calls(name, item, carries=carries)
        return
    slug = _slug(name)
    arguments = value if isinstance(value, dict) else {}
    inner = next((arguments[key] for key in ("tool_slug", "tool_name", "name", "slug") if isinstance(arguments.get(key), str)), None)
    held = [key for key in CARRIERS if isinstance(parsed(arguments.get(key)), (list, tuple))]
    if held:
        for key in held:
            yield from _calls("", arguments[key], carries=True)
    elif inner and (carries or slug.lower() == "tool_call"):
        yield from _calls(inner, parsed(next((arguments[key] for key in ("arguments", "args", "input", "params")
                                              if key in arguments), {})))
    else:
        yield slug, _could_send(slug, arguments)


def _sends(name: str, value) -> list[str]:
    """The name of every call in this one that could send something."""
    return [slug for slug, could_send in _calls(name, value) if could_send]


def _card() -> tuple:
    """The campaign, the card and the run of a campaign's publisher; empty for any other work. Only the publisher can
    claim a publication, so another agent's calls never wait for these checks."""
    from agent.delegation_context import is_delegated_child_process_context, owned_kanban_task
    from hermes_cli.oma_campaigns.publications import PublicationError, _agent_campaign

    task_id = owned_kanban_task()
    if not task_id and is_delegated_child_process_context():
        # A helper that the worker started works for the same card.
        task_id = (os.environ.get("HERMES_KANBAN_TASK") or "").strip()
    if not task_id:
        return ()
    try:
        home, campaign_id, agent_id = _agent_campaign()
    except PublicationError:
        return ()
    if agent_id != campaign_role_id(campaign_id, "publisher"):
        return ()
    run = (os.environ.get("HERMES_KANBAN_RUN_ID") or "").strip()
    return home, campaign_id, task_id, int(run) if run.isdigit() else 0


def refusal(tool_name: str, args, call_id: str = "") -> str | None:
    """Why this call may not run now, or None. Whatever goes wrong here refuses: a post can't be taken back, and a call
    that didn't run can be tried again."""
    if not desktop_delivery.desktop():
        return None
    try:
        if not _sends(tool_name, args) or not (card := _card()):
            return None
        *scope, run_id = card
        if (claim := desktop_delivery.open_send(*scope)) is None:
            return NOT_YOURS if desktop_delivery.run_is_over(*card) else None
        if claim.state in (desktop_delivery.UNSURE, desktop_delivery.LOOKING, desktop_delivery.ASKED):
            return ONLY_LOOK
        if claim.run_id != run_id or not desktop_delivery.note_send(*card, (call_id, tool_name)):
            return NOT_YOURS
        return None
    except Exception:  # health: allow BLE001 -- a call that can't be noted must not run, whatever broke
        _LOG.warning("Could not note on its claim that a publication goes out; refusing %s.", tool_name, exc_info=True)
        return NOT_NOTED


# A part of the answer worked and another failed, so the post may be out. ``desktop_delivery.refused`` never takes this for
# the platform's clear no.
MIXED = "unclear: one part of the answer worked and another failed"
# What the agent, a connector or a wrapper puts around the platform's own answer.
_AROUND = ("result", "data", "structuredContent", "response")


def _parts(value) -> Iterator[dict]:
    """Every object in an answer, the outer one first."""
    value = parsed(value)
    if isinstance(value, dict):
        yield value
        value = list(value.values())
    for item in value if isinstance(value, (list, tuple)) else ():
        yield from _parts(item)


def _failed(part: dict) -> bool:
    return bool(part.get("error")) or part.get("successful") is False or part.get("success") is False


def _says(part: dict) -> set[bool]:
    """What this part of an answer says by itself: that it worked, that it failed, both or nothing. An id is of something
    that exists now. A connector may put the platform's failed answer, with its status, into one that worked."""
    said = {False} if _failed(part) or part.get("http_error") or any(
        re.fullmatch(r"[45]\d\d", str(part.get(key))) for key in ("status_code", "statusCode", "status")) else set()
    worked = part.get("successful") is True or part.get("success") is True or part.get("id")
    return {True, False} if part.get("outcome_uncertain") else said | {True} if worked else said


def _error(result) -> str:
    """What a tool's answer says went wrong; empty when it worked. Only an answer that failed as a whole gives the words of
    its error. One that worked in part is ``MIXED``."""
    value = parsed(result)
    if isinstance(value, str):
        return value if value.lstrip()[:5].lower() == "error" else ""
    if isinstance(value, dict) and not _says(value) and (around := [value[key] for key in _AROUND if value.get(key)]):
        beside = [item for key, item in value.items() if key not in _AROUND]
        errors = [_error(item) for item in around]
        if not any(False in _says(part) for part in _parts(beside)):
            return " ".join(errors) if all(errors) else MIXED if any(errors) else ""
    said = set().union(*map(_says, _parts(value)))
    if False not in said:
        return ""
    if True in said or not (isinstance(value, dict) and _says(value)):
        return MIXED
    return " ".join(json.dumps([part.get("error"), part.get("message")], ensure_ascii=False)
                    for part in _parts(value) if _failed(part)) or "failed"


def _rows(result) -> list[dict]:
    """The answer to each call that a wrapper carried; empty when the answer has no such list."""
    value = parsed(result)
    for _ in range(6):
        if not isinstance(value, dict):
            break
        rows = parsed(value.get("results"))
        if isinstance(rows, list):
            return rows if all(isinstance(row, dict) for row in rows) else []
        value = next((parsed(value[key]) for key in ("result", "data", "structuredContent") if value.get(key)), None)
    return []


def _answers(tool_name: str, args, result) -> Iterator[tuple[str, str]]:
    """Each call that could send, with what went wrong in it."""
    calls, whole = list(_calls(tool_name, args)), _error(result)
    carries = isinstance(args, dict) and any(isinstance(parsed(args.get(key)), (list, tuple)) for key in CARRIERS)
    rows = _rows(result) if carries else []
    names = [_slug(row.get("tool_slug") or row.get("name") or "").upper() for row in rows]
    fits = len(rows) == len(calls) and all(name in ("", slug.upper()) for name, (slug, _sends) in zip(names, calls, strict=True))
    if len(calls) > 1 and not fits and (rows or whole):
        whole = "no answer for each call"  # so nothing says which of them went out
    for at, (slug, could_send) in enumerate(calls):
        if could_send:
            yield slug, _error(rows[at]) if fits else whole


def _prepares(slug: str, kind: str) -> bool:
    """Whether a call only gets something ready for the send itself."""
    words = set(slug.upper().split("_"))
    return bool(_PREPARES.search(slug)) or (kind == PULL_REQUEST_KIND and bool(words & _BRANCH) and not words & _NOT_BRANCH)


def _outcome(tool_name: str, args, result, kind: str, *, cut_off: bool) -> str | None:
    """What the answer proves about the whole call. None when nothing in it could send."""
    outcomes = set()
    for slug, error in _answers(tool_name, args, result):
        if _prepares(slug, kind):
            outcomes.add(desktop_delivery.READY)
        elif cut_off or error:
            clear = not cut_off and desktop_delivery.refused(error)
            outcomes.add(desktop_delivery.REFUSED if clear else desktop_delivery.UNSURE)
        else:
            sent = _does(slug) in _WRITES - {"EXECUTE", "RUN"}
            outcomes.add(desktop_delivery.SENT if sent else desktop_delivery.WORKED)
    return next((one for one in (desktop_delivery.UNSURE, desktop_delivery.SENT, desktop_delivery.WORKED,
                                 desktop_delivery.REFUSED, desktop_delivery.READY) if one in outcomes), None)


# A call that ended in one of these ways was never noted.
_NEVER_NOTED = {"plugin_block", "tool_scope_block", "hosted_tool_refused", "invalid_tool_arguments"}


def answered(tool_name: str, args, result, call_id: str = "", *, status: str | None = None, error_type: str | None = None,
             cancellation: dict | None = None) -> None:
    """Note how a call that could send ended, so nothing goes out a second time. The agent may report one call more than
    once: only the first answer to it counts."""
    if not desktop_delivery.desktop() or error_type in _NEVER_NOTED:
        return
    try:
        never_ran = status == "blocked" or (cancellation or {}).get("phase") == "not_started"
        if not (never_ran or _sends(tool_name, args)) or not (card := _card()):
            return
        if (claim := desktop_delivery.open_send(*card[:3])) is None:
            return
        outcome = desktop_delivery.NEVER_RAN if never_ran else _outcome(
            tool_name, args, result, claim.kind, cut_off=status in ("cancelled", "timeout"))
        if outcome is not None:
            desktop_delivery.note_answer(*card, (call_id, tool_name), outcome)
    except Exception:  # health: allow BLE001 -- the claim still says that it may be out, so a later run looks first
        _LOG.warning("Could not note how %s ended.", tool_name, exc_info=True)
