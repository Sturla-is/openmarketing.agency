"""A campaign's email goes out only on the card of a message the owner approved, and only to the address they saw."""

from datetime import UTC, datetime, timedelta
import json

import pytest

from hermes_cli import kanban_db as kb, plugins
from hermes_cli.config import atomic_config_replace
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns import mail_guard, publications
from hermes_cli.oma_campaigns.source import read_mapping
from tests import oma_campaign_fixtures

bundle = oma_campaign_fixtures.bundle
BOARD, PUBLISHER, TO = "campaign-demo", "demo__publisher", "support@toolhub.example"
SEND = {"recipient_email": TO, "subject": "Correction", "body": "Our free plan is missing."}
MESSAGE = {"platform": "email", "kind": "post", "account": {"id": "hello@plumcart.example", "name": "Plumcart"},
           "content": {"title": "Correction to the Plumcart page on Toolhub",
                       "text": "Hi, the Plumcart page says there is no free plan.\nPlumcart has had a free plan since March 2026.\n"
                               "Please change the price line to \"Free, paid plans from $9\".\nThank you, the Plumcart team"},
           "target": {"id": TO, "author_name": "Toolhub"}}


def _multi(slug, arguments):
    return {"tools": [{"tool_slug": "GMAIL_FETCH_EMAILS", "arguments": {}}, {"tool_slug": slug, "arguments": arguments}]}


def _run(tool, arguments):
    return plugins._dispatch_pre_tool_call_hooks(tool, arguments)[0]


def _gmail(**changes):
    return _run("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", _multi("GMAIL_SEND_EMAIL", {**SEND, **changes}))


@pytest.fixture
def publisher(tmp_path, monkeypatch):
    """A campaign agent's own profile, on a card that delivers nothing."""
    home = tmp_path / ".hermes" / "profiles" / PUBLISHER
    home.mkdir(parents=True)
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setattr(mail_guard, "_approved", lambda: None)


SENDS = [
    ("mcp__composio__GMAIL_SEND_EMAIL", SEND),
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", _multi("GMAIL_SEND_EMAIL", SEND)),
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", _multi("GMAIL_SEND_DRAFT", {"draft_id": "r1"})),
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", _multi("GMAIL_REPLY_TO_THREAD", {"thread_id": "t1", "recipient_email": TO})),
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", _multi("OUTLOOK_FORWARD_MESSAGE", {"message_id": "m1"})),
    ("tool_call", {"calls": [{"name": "mcp__gmail__send_message", "arguments": json.dumps(SEND)}]}),
    ("mcp__composio__COMPOSIO_PROXY_EXECUTE", {"method": "POST", "endpoint": "/gmail/v1/users/me/messages/send"}),
    ("mcp__composio__COMPOSIO_REMOTE_WORKBENCH", {"code_to_execute": "run_composio_tool('GMAIL_SEND_EMAIL', {})"}),
    ("terminal", {"command": "python3 -c 'import smtplib'"}),
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", _multi("ZOHO_MAIL_MESSAGES_SEND_EMAIL", SEND)),
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", _multi("RESEND_MCP_SEND_EMAIL", SEND)),
    # OMA reads a list that arrives as JSON text as the list it is, but only after this check.
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", {"tools": json.dumps(_multi("GMAIL_SEND_EMAIL", SEND)["tools"])}),
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", {"tools": [json.dumps({"tool_slug": "GMAIL_SEND_EMAIL", "arguments": SEND})]}),
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", {"name": "x", **_multi("GMAIL_SEND_EMAIL", SEND)}),
    ("tool_call", {"calls": json.dumps([{"name": "mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", "arguments": {
        "tools": json.dumps(_multi("GMAIL_SEND_EMAIL", SEND)["tools"])}}])}),
    *(("mcp__composio__COMPOSIO_REMOTE_WORKBENCH", {"code_to_execute": f"run_composio_tool('{slug}', {{}})"})
      for slug in ("OUTLOOK_ME_SEND_MAIL", "SENDGRID_BATCH_SEND")),
    ("mcp__composio__COMPOSIO_REMOTE_WORKBENCH", {"tools": json.dumps(_multi("GMAIL_SEND_EMAIL", SEND)["tools"])}),
]


@pytest.mark.parametrize(("tool", "arguments"), SENDS)
def test_a_campaign_agent_sends_no_mail_the_owner_did_not_approve(publisher, tool, arguments):
    assert _run(tool, arguments) == mail_guard.UNAPPROVED


@pytest.mark.parametrize(("tool", "arguments"), [
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", _multi("GMAIL_CREATE_EMAIL_DRAFT", SEND)),
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", _multi("GMAIL_LIST_SEND_AS", {})),
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", _multi("OUTLOOK_CREATE_FORWARD_DRAFT", {"message_id": "m1"})),
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", _multi("SLACK_SEND_MESSAGE", {"text": "Mail support@toolhub.example"})),
    ("listmonk_api", {"path": "/api/campaigns/3/status", "body": {"status": "running"}}),
    ("kanban_comment", {"task_id": "t_1", "body": "Toolhub needs a mail. GMAIL_SEND_EMAIL waits for the owner."}),
    ("terminal", {"command": "ls outbox"}),
    ("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", {"tools": json.dumps(_multi("GMAIL_CREATE_EMAIL_DRAFT", SEND)["tools"])}),
    ("write_file", {"path": "plan.json", "content": json.dumps({"tool_slug": "GMAIL_SEND_EMAIL", "arguments": SEND})}),
])
def test_reading_drafting_and_other_channels_go_on(publisher, tool, arguments):
    assert mail_guard.refusal(tool, arguments) is None


def _nested(depth):
    value = []
    for _ in range(depth):
        value = [value]
    return value


def test_a_call_nested_too_deep_to_read_is_refused(publisher):
    wrapper = "mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL"
    for arguments in ("[" * 200_000 + "]" * 200_000, {**SEND, "x": _nested(5_000)}, {**SEND, "to": _nested(5_000)}):
        assert mail_guard.refusal(wrapper, _multi("GMAIL_SEND_EMAIL", arguments)) == mail_guard.UNAPPROVED
    assert mail_guard.refusal(wrapper, {"x": _nested(5_000), **_multi("GMAIL_SEND_EMAIL", SEND)}) == mail_guard.UNAPPROVED


def test_the_owners_own_chat_is_not_a_campaign(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    assert _gmail() is None


def test_a_check_that_fails_refuses(publisher, monkeypatch):
    def broken():
        raise OSError("no database")
    monkeypatch.setattr(mail_guard, "_approved", broken)
    assert _gmail() == mail_guard.UNAPPROVED


@pytest.fixture
def campaign(bundle, monkeypatch):
    home, source, main = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_replace(path, {**read_mapping(path), "model": "provider/test-model"})
    assert main(["install", "demo"]) == 0
    assert main(["lifecycle", "demo", "resumed"]) == 0

    def start(task_id):
        """The publisher runs this card."""
        with connect_closing(board=BOARD) as conn:
            claim = kb.claim_task(conn, task_id, expect_assignee=PUBLISHER)
        monkeypatch.setenv("HERMES_HOME", str(home / "profiles" / PUBLISHER))
        monkeypatch.setenv("HERMES_KANBAN_TASK", task_id)
        monkeypatch.setenv("HERMES_KANBAN_RUN_ID", str(claim.current_run_id))
        monkeypatch.setattr("agent.delegation_context.owned_kanban_task", lambda: task_id)

    return home, start


def _save(home, **changes):
    now = datetime.now(UTC).isoformat()
    draft = {key: value for key, value in {**MESSAGE, "scheduled_at": now, **changes}.items() if value is not None}
    return publications.save_publication(home, "demo", PUBLISHER, draft)


def _approve(home, saved):
    return publications.approve_publication(home, "demo", saved["id"], 1, "owner", schedule_version=1)


def test_an_approved_email_goes_to_the_address_the_owner_saw_and_nowhere_else(campaign):
    home, start = campaign
    saved = _save(home)
    assert saved["status"] == "pending_approval", "it waits for the owner"
    approved = _approve(home, saved)
    with connect_closing(board=BOARD) as conn:
        body = kb.get_task(conn, approved["task_id"]).body
    assert "to exactly `target.id`" in body
    start(approved["task_id"])
    assert _gmail() == mail_guard.UNAPPROVED, "not before the card claimed the approved text"
    claim = publications.claim_publication(home, "demo", PUBLISHER, saved["id"], 1)
    assert claim["target"]["id"] == TO
    assert _gmail() is None
    as_text = {"tools": json.dumps(_multi("GMAIL_SEND_EMAIL", SEND)["tools"])}
    assert _run("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", as_text) is None, "the approved one also goes out as JSON text"
    for changes in ({"recipient_email": "sales@toolhub.example"}, {"cc": ["boss@toolhub.example"]}, {"recipient_email": ""}):
        assert f"approved this email for {TO} only" in _gmail(**changes)
    assert _run("terminal", {"command": "composio execute GMAIL_SEND_EMAIL"}) == mail_guard.HIDDEN
    publications.finish_publication(home, "demo", PUBLISHER, saved["id"], 1, claim["claim_token"], {"provider_id": "m1"})
    assert _gmail() == mail_guard.UNAPPROVED, "one yes is one email"


def test_another_approved_card_is_no_yes_to_an_email(campaign):
    home, start = campaign
    saved = _save(home, platform="x", content={"text": "Plumcart 2 is out."}, target=None)
    approved = _approve(home, saved)
    start(approved["task_id"])
    publications.claim_publication(home, "demo", PUBLISHER, saved["id"], 1)
    assert _gmail() == mail_guard.UNAPPROVED


def test_a_message_names_who_gets_it_and_may_repeat_for_the_next_site(campaign):
    home, _start = campaign
    assert _save(home)["status"] == "pending_approval"
    again = _save(home, target={"id": "team@listly.example", "author_name": "Listly"})
    assert again["status"] == "pending_approval", "the same correction goes to every site with the same fault"
    with pytest.raises(publications.PublicationError, match="subject in content.title"):
        _save(home, content={"text": "Hi"})
    with pytest.raises(publications.PublicationError, match="Say who gets this message"):
        _save(home, target={"id": "toolhub.example"})
    form = _save(home, target={"id": "toolhub.example", "url": "https://toolhub.example/contact"})
    approved = _approve(home, form)
    with connect_closing(board=BOARD) as conn:
        assert "contact form at `target.url`" in kb.get_task(conn, approved["task_id"]).body
    # Only an email has a recipient: a social post still takes no target.
    with pytest.raises(ValueError, match="invalid OMA publication record"):
        _save(home, platform="x")


def test_an_email_that_waited_for_the_owner_still_goes_out_on_their_yes(campaign, monkeypatch):
    home, _start = campaign
    saved = _save(home)
    later = (datetime.now(UTC) + timedelta(days=3)).isoformat()
    monkeypatch.setattr(publications, "_now", lambda: later)
    assert _approve(home, saved)["task_id"]
