"""A publisher card that delivers no listing asks the owner before it sets a new password on a directory account."""

from pathlib import Path

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns import directory_accounts, waiting
from hermes_cli.oma_campaigns.block_triage import TRIAGE_AUTHOR
from tests.hermes_cli.test_oma_directory_mail_card import BOARD, DIRECTORY, EMAIL, _block, _choose, _shown, bundle, card

__all__ = ["bundle", "card"]
ASK = {"mail": None, "password_reset": {"directory_id": DIRECTORY, "email": EMAIL}}


def _account(home: Path):
    return directory_accounts.account(home, DIRECTORY, EMAIL)


def test_only_the_owners_yes_lets_oma_set_a_new_password(card):
    home, start = card
    task_id = start()
    assert "leave out options" in _block(**ASK, options=["Yes"])["error"]
    assert "error" not in _block(**ASK)
    shown, comments = _shown(task_id)
    assert shown["block"]["options"] == ["Yes, set a new one", "No, skip SaaS AI Tools"]
    assert shown["blockReason"].startswith("Can OMA set a new password for your SaaS AI Tools account?")
    assert "try once more" not in comments[-1].user_summary, "OMA's words, not the agent's"
    with connect_closing(board=BOARD) as conn:
        assert not [task for task in kb.list_tasks(conn) if task.created_by == TRIAGE_AUTHOR], "it is the owner's to say"
    with pytest.raises(ValueError, match="owner's own click can let OMA set a new password"):
        waiting.answer(home, "demo", task_id, shown["block"]["event"], "Yes, set a new one", "OMA")
    assert _account(home) is None

    assert _choose(task_id, 0)["status"] == "ready"
    assert "The owner says yes" in _shown(task_id)[1][-1].body
    assert _account(home)["reset_pending"]


def test_a_no_leaves_the_account_alone(card):
    home, start = card
    task_id = start()
    assert "error" not in _block(**ASK)
    assert _choose(task_id, 1)["status"] == "ready"
    assert "does not want a new password" in _shown(task_id)[1][-1].body
    assert _account(home) is None


def test_a_listings_own_card_asks_in_approvals_and_a_yes_is_asked_once(card):
    home, start = card
    task_id = start()
    with connect_closing(board=BOARD) as conn:
        conn.execute("UPDATE tasks SET created_by = 'oma-publications' WHERE id = ?", (task_id,))
        conn.commit()
    assert "next_step account_password" in _block(**ASK)["error"]
    with connect_closing(board=BOARD) as conn:
        conn.execute("UPDATE tasks SET created_by = 'orchestrator' WHERE id = ?", (task_id,))
        conn.commit()
    directory_accounts.save_password(home, DIRECTORY, EMAIL, None, reset=True)
    assert "said yes to this already" in _block(**ASK)["error"]
