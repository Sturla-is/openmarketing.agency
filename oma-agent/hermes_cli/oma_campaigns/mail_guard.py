"""A campaign sends an email only after the owner's yes to that email.

Every agent tool call passes ``refusal`` before it runs (``hermes_cli.plugins._dispatch_pre_tool_call_hooks``), so the
rule holds whatever a prompt, a card or a play told the agent. A campaign agent's call that sends, answers or forwards
mail goes out only on the card that delivers an approved message (an ``email`` publication), after that card claimed it,
and only to the address the owner saw on it. It reads mail tools by name (Composio slugs, a mail server's own MCP
tools), the calls inside a wrapper such as COMPOSIO_MULTI_EXECUTE_TOOL, and the text of commands and code.

Reading mail and saving drafts in the mailbox go on. A newsletter goes out through its own platform and approval, a
directory that takes listings by mail through its approved listing (``directory-submit``), and the owner's own chat with
OMA is not a campaign: none of these pass here.
"""

from collections.abc import Iterator
import json
import logging
import re

from hermes_cli.oma_campaigns.storage import connect_campaign_data
from hermes_cli.oma_campaigns.tool_accounts import CARRIERS, parsed

_LOG = logging.getLogger(__name__)

# The platform a one-to-one email is saved under (``content.title`` its subject, ``target`` who gets it).
MAIL_PLATFORM = "email"
HOW = ("Save each message as its own publication on platform `email`, with the subject in `content.title`, the full text "
       "in `content.text` and who gets it in `target` (channels/email.md). It goes to Approvals, and OMA opens the card "
       "that sends it after the owner's yes. Then finish what else this card holds. Do not look for another way.")
UNAPPROVED = f"Refused: OMA sends an email only after the owner approved it. {HOW}"
HIDDEN = ("Refused: a command or code can hide who gets the mail. On the card that delivers an approved email, send it "
          "with the mailbox's own send tool, such as GMAIL_SEND_EMAIL. " + UNAPPROVED.removeprefix("Refused: "))

_APPS = r"GMAIL|OUTLOOK|ZOHO_MAIL|AGENT_MAIL|RESEND|SENDGRID|POSTMARK|MAILERSEND|MAILTRAP"
_SENDS = re.compile(rf"^(?:{_APPS})_(?:MCP_|ME_|USERS?_|BATCH_|MESSAGES?_)?(?:SEND|REPLY|FORWARD)(?:_|$)", re.IGNORECASE)
_MAIL_SERVER = re.compile(r"gmail|outlook|e?mail", re.IGNORECASE)
_SEND_TOOL = re.compile(r"^(?:SEND|REPLY|FORWARD)(?:_|$)", re.IGNORECASE)
# Tools that run text as a command, as code or as a raw API request, and how such text sends mail.
_RUNS_TEXT = re.compile(r"terminal|bash|shell|process|execute_code|code_execution|workbench|proxy_execute", re.IGNORECASE)
_SEND_TEXT = re.compile(rf"\b(?:{_APPS})_(?:MCP_|ME_|USERS?_|BATCH_|MESSAGES?_)?(?:SEND|REPLY|FORWARD)(?:_\w+|\b)|/(?:messages|drafts)/send\b|/sendMail\b|"
                        r"\bsmtplib\b|\bsendmail\b", re.IGNORECASE)
_TO = re.compile(r"recipient|^to(?:_|$)|^b?cc", re.IGNORECASE)
_ADDRESS = re.compile(r"[^\s<>\"',;:()\[\]]+@[^\s<>\"',;:()\[\]]+\.[^\s<>\"',;:()\[\]]+")


def address(draft: dict) -> str | None:
    """The one address a message goes to; None for a newsletter, a contact form or any other draft."""
    found = str((draft.get("target") or {}).get("id") or "").strip()
    return found.lower() if is_message(draft) and _ADDRESS.fullmatch(found) else None


def is_message(draft: dict) -> bool:
    """Whether the draft is one message to one person or site, by mail or through its contact form."""
    return draft.get("platform") == MAIL_PLATFORM and draft.get("kind") == "post" and bool(draft.get("target"))


def route(draft: dict) -> str | None:
    """How a one-to-one message goes out: by ``mail`` or through the site's contact ``form``. None for another draft."""
    return ("mail" if address(draft) else "form") if is_message(draft) else None


def problems(draft: dict) -> list[str]:
    """What stops a one-to-one message being saved: the owner must see who gets it and its subject."""
    if not is_message(draft):
        return []
    if address(draft):
        if (draft.get("content") or {}).get("title", "").strip():
            return []
        return ["An email needs its subject in content.title."]
    if str(draft["target"].get("url") or "").startswith("https://"):
        return []
    return ["Say who gets this message: target.id is one email address, or, for a contact form, the site's domain with "
            "the form's page in target.url."]


def _sends(name: str, *, server: str = "") -> bool:
    return bool(_SENDS.match(name) or (_MAIL_SERVER.search(server) and _SEND_TOOL.match(name)))


def _calls(name: str, value, *, runs: bool = False, carries: bool = False) -> Iterator[dict | None]:
    """Every call that sends mail, also inside wrappers that carry other calls: its arguments, or None for text that a
    command or code runs. *carries*: the value is a wrapper's list of calls, which may come as JSON text that OMA reads
    as a list only after this check."""
    if carries and isinstance(value, str):
        if runs and _SEND_TEXT.search(value):
            yield None
        value = parsed(value)
    server, _, tool = str(name).replace("-", "_").rpartition("__")
    if _sends(tool, server=server):
        yield value if isinstance(value, dict) else {}
        return
    runs = runs or bool(_RUNS_TEXT.search(str(name)))
    if isinstance(value, dict):
        inner = next((value[key] for key in ("tool_slug", "tool_name", "name", "slug") if isinstance(value.get(key), str)), None)
        if inner:
            arguments = next((value[key] for key in ("arguments", "args", "input", "params") if key in value), {})
            arguments = parsed(arguments)
            if isinstance(arguments, str):
                arguments = {"text": arguments}
            yield from _calls(inner, arguments, runs=runs)
        # A wrapper with a name of its own still runs the calls it carries.
        for key, item in value.items():
            if not inner or key in ("tools", "calls"):
                yield from _calls("", item, runs=runs, carries=key in CARRIERS)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from _calls("", item, runs=runs, carries=carries)
    elif isinstance(value, str) and runs and _SEND_TEXT.search(value):
        yield None


def _recipients(value) -> set[str]:
    """Every address the call sends to, its copies included."""
    if isinstance(value, (list, tuple)):
        return {found for item in value for found in _recipients(item)}
    if not isinstance(value, dict):
        return set()
    return {found for key, item in value.items()
            for found in ((mail.lower() for mail in _ADDRESS.findall(json.dumps(item, ensure_ascii=False)))
                          if _TO.search(str(key)) else _recipients(item))}


def _approved() -> dict | None:
    """The approved draft that the card this worker runs now has claimed for delivery."""
    from agent.delegation_context import owned_kanban_task
    from hermes_cli.oma_campaigns import publications

    task_id = owned_kanban_task()
    if not task_id:
        return None
    home, campaign_id, _agent_id = publications._agent_campaign()
    with connect_campaign_data(publications._campaign(home, campaign_id)[0]) as conn:
        row = conn.execute(publications._SELECT + " WHERE p.task_id = ? AND p.status = 'publishing' AND p.approved_at IS NOT "
                           "NULL", (task_id,)).fetchone() if conn else None
        return publications._view(row) if row else None


def _in_campaign() -> bool:
    from hermes_constants import get_hermes_home

    profile = get_hermes_home().resolve()
    return profile.parent.name == "profiles" and "__" in profile.name


def refusal(tool_name: str, args) -> str | None:
    """Why this call may not run, or None. A check that fails refuses: a mail cannot be taken back."""
    try:
        return _refusal(tool_name, args)
    except RecursionError:  # Nested too deep to read. The tool would run if this got out.
        _LOG.warning("Could not read a call that is nested too deep: %s", tool_name)
        return UNAPPROVED if _in_campaign() else None


def _refusal(tool_name: str, args) -> str | None:
    calls = list(_calls(tool_name, args))
    if not calls or not _in_campaign():
        return None
    try:
        draft = _approved()
    except Exception:
        _LOG.warning("Could not read what the owner approved; refusing %s.", tool_name, exc_info=True)
        draft = None
    if draft is None or draft.get("platform") != MAIL_PLATFORM:
        _LOG.warning("Refused an email the owner did not approve: %s", tool_name)
        return UNAPPROVED
    if None in calls:
        return HIDDEN
    if (to := address(draft)) and any(_recipients(call) != {to} for call in calls if call is not None):
        return (f"Refused: the owner approved this email for {to} only. Send it to exactly that address in the send "
                "tool's recipient field, with no other recipient and no copy.")
    return None
