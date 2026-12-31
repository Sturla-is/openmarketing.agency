"""A publisher card that asked about a directory's mail before OMA read such mail itself still takes the owner's answer,
and only their own click lets that mail be read."""

from base64 import urlsafe_b64encode
import json
from time import time

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli.config import atomic_config_replace
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns import directory_web as web, waiting
from hermes_cli.oma_campaigns.block_triage import TRIAGE_AUTHOR
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_workspace.blocked_tasks import blocker
from hermes_cli.oma_workspace.server import update_workspace_task
from plugins.kanban.dashboard.plugin_api import _compact_task_detail
from tests import oma_campaign_fixtures
import tools.kanban_tools  # registers the kanban tools
from tools.registry import registry

bundle = oma_campaign_fixtures.bundle
BOARD, PUBLISHER = "campaign-demo", "demo__publisher"
DIRECTORY, EMAIL = "saasaitools-com", "listings@demo.example"
ANSWERS = ["Yes, open it", "No, skip SaaS AI Tools", "I confirmed it myself"]


class Gmail:
    def __init__(self, *messages):
        self.messages = messages

    def mailbox(self, address, account_id=None):
        return "ca-pinned"

    def fetch_messages(self, account_id, address, query, *, limit=10):
        return list(self.messages)


def _code_mail(code, at, *, dmarc="pass"):
    """A sign-in code for SaaS AI Tools that comes from another company's address."""
    return {"messageId": f"m{at}", "internalDate": str(at * 1000), "payload": {"mimeType": "text/plain", "headers": [
        {"name": "From", "value": "Sam <sam@maker.example>"}, {"name": "To", "value": EMAIL},
        {"name": "Subject", "value": "Your SaaS AI Tools sign-in"}, {"name": "Message-ID", "value": f"<m{at}@maker.example>"},
        {"name": "Authentication-Results", "value": f"mx.google.com; dmarc={dmarc} header.from=maker.example"},
    ], "body": {"data": urlsafe_b64encode(f"Your sign-in code is {code}".encode()).decode().rstrip("=")}}}


@pytest.fixture
def card(bundle, monkeypatch):
    """Start the publisher on a form read; returns the campaign's home and a function that starts such a card."""
    home, source, main = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_replace(path, {**read_mapping(path), "model": "provider/test-model"})
    assert main(["install", "demo"]) == 0
    assert main(["lifecycle", "demo", "resumed"]) == 0
    monkeypatch.setenv("HERMES_PROFILE", PUBLISHER)
    monkeypatch.setenv("HERMES_KANBAN_BOARD", BOARD)

    def start():
        with connect_closing(board=BOARD) as conn:
            task_id = kb.create_task(conn, title="Read the SaaS AI Tools form signed in", assignee=PUBLISHER)
            claim = kb.claim_task(conn, task_id, expect_assignee=PUBLISHER)
        monkeypatch.setenv("HERMES_KANBAN_TASK", task_id)
        monkeypatch.setenv("HERMES_KANBAN_RUN_ID", str(claim.current_run_id))
        return task_id

    return home, start


def _block(**extra):
    return json.loads(registry.dispatch("kanban_block", {
        "reason": "Drop SaaS AI Tools or try once more?", "user_summary": "The code came from sam@maker.example.",
        "kind": "needs_input", **extra}))


def _shown(task_id):
    with connect_closing(board=BOARD) as conn:
        detail = _compact_task_detail(conn, kb.get_task(conn, task_id))
        return blocker(detail["task"], detail), kb.list_comments(conn, task_id)


def _choose(task_id, option):
    return update_workspace_task(BOARD, task_id, {"action": "choose", "author": "me@x.com", "option": option,
                                                  "blockEvent": _shown(task_id)[0]["block"]["event"]})


def _asked_before(task_id, at):
    """The card as the version before left it: the answers, and on its event the mail they settle."""
    assert "error" not in _block(options=ANSWERS)
    with connect_closing(board=BOARD) as conn:
        event = kb.latest_block_event(conn, task_id)
        payload = {**json.loads(event["payload"]), "mail": {
            "from": "sam@maker.example", "received_at": at, "why": "other_sender", "inbox": EMAIL,
            "directory": DIRECTORY, "email": EMAIL, "name": "SaaS AI Tools", "answers": ["open", "stop", "confirmed"]}}
        conn.execute("UPDATE task_events SET payload = ? WHERE id = ?", (json.dumps(payload), event["id"]))
        conn.commit()


def test_a_yes_from_before_lets_oma_sign_in_with_a_new_code(card):
    home, start = card
    task_id, asked_at = start(), int(time()) - 5 * 3600
    inbox = lambda since, *mails: web.directory_inbox(home, DIRECTORY, EMAIL, since, gmail=Gmail(*mails),
                                                      policy=lambda sender, domain: None)
    _asked_before(task_id, asked_at)
    with pytest.raises(ValueError, match="owner's own click"):
        waiting.answer(home, "demo", task_id, _shown(task_id)[0]["block"]["event"], ANSWERS[0], "OMA")
    assert _choose(task_id, 0)["status"] == "ready"
    assert "sam@maker.example is real" in _shown(task_id)[1][-1].body
    # The code died while the card waited: OMA asks the site for a new one instead of typing it.
    old = _code_mail("551122", asked_at)
    stale = inbox(asked_at - 60, old)
    assert not stale["found"] and "mails" not in stale and "new code" in stale["hint"]
    now = int(time())
    fresh = inbox(now - 30, old, _code_mail("908172", now))
    assert fresh["owner_approved"] and fresh["code"] == "908172"
    # A mail that only claims the sender's address doesn't pass as the one they said yes to.
    assert "owner_approved" not in inbox(now - 30, old, _code_mail("666666", now, dmarc="fail"))


def test_a_no_from_before_stops_the_directory(card):
    task_id = card[1]()
    _asked_before(task_id, int(time()) - 60)
    assert _choose(task_id, 1)["status"] == "ready"
    assert "directory-existing skip saasaitools-com" in _shown(task_id)[1][-1].body
