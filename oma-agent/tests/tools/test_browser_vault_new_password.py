"""``browser_vault action=fill new_password=true``: who may use it, and what the agent is told."""

from __future__ import annotations

import json
from unittest.mock import patch

import pytest

from agent.browser_page_backend import BrowserPageBackend
from agent.vault_backends.local import LocalLoginBackend
from agent.vault_store import VaultStore

PASSWORD = "dummy-Pw-8842!"
SIGN_UP = [
    {"autocomplete": "", "formIndex": 0, "index": 0, "label": "Email", "name": "email", "type": "email"},
    {"autocomplete": "new-password", "formIndex": 0, "index": 1, "label": "Password", "name": "pw", "type": "password"},
    {"autocomplete": "", "formIndex": 0, "index": 2, "label": "Confirm password", "name": "pw2", "type": "password"},
]


class _Page(BrowserPageBackend):
    name = "fakefox"

    def __init__(self):
        self.controls, self.secret_scripts = SIGN_UP, []

    def has_page(self, task_id):
        return True

    def evaluate(self, task_id, expression, *, secret):
        if PASSWORD in expression:
            assert secret
            self.secret_scripts.append(expression)
        if "location.href" in expression:
            return "https://directory.example/join"
        if "reverted" in expression:
            return {"landed": expression.count('"index"'), "reverted": 0, "missing": []}
        if "filled" in expression:
            return {"filled": expression.count('"index"')}
        return json.dumps(self.controls)


class _MakesAccounts(LocalLoginBackend):
    fills_new_password = True


@pytest.fixture
def fill(tmp_path):
    from agent import browser_page_registry, redact
    from tools.browser_vault_tool import _handle_vault

    page, store = _Page(), VaultStore(base_dir=tmp_path / "vault")
    browser_page_registry.register_provider(page)
    ids = {"login": store.add_item("login", "Toolhub", {"identifier_type": "email", "identifier": "me@example.com",
                                                        "password": PASSWORD}, origin="https://directory.example").id}

    def run(backend=_MakesAccounts, **args):
        with patch("agent.vault_store.get_vault_store", return_value=store), \
                patch("agent.vault_backends.backend_for_handle", return_value=backend()):
            raw = _handle_vault({"action": "fill", "handle": ids["login"], **args}, task_id="t")
        assert PASSWORD not in raw
        return json.loads(raw)

    run.page = page
    yield run
    browser_page_registry._reset_for_tests()
    redact.clear_vault_redaction_values()


def test_a_sign_up_form_gets_the_password_twice_and_the_identifier(fill):
    from agent.redact import redact_sensitive_text

    out = fill(new_password=True)
    assert out["success"] and out["filled_fields"] == 3 and out["identifier_filled"] is True
    fills = json.loads(fill.page.secret_scripts[0].split("const fills = ", 1)[1].split(";\n", 1)[0])
    assert [(item["index"], item["token"]) for item in fills] == [(1, "new-password"), (2, "new-password"), (0, "email")]
    assert PASSWORD not in redact_sensitive_text(f"value: {PASSWORD}", force=True)


def test_a_login_the_owner_saved_is_never_used_to_set_a_password(fill):
    out = fill(LocalLoginBackend, new_password=True)
    assert out["error_type"] == "new_password_unsupported" and not fill.page.secret_scripts


def test_an_unclear_form_is_refused_before_the_password_is_read(fill):
    fill.page.controls = [{**SIGN_UP[1], "autocomplete": "", "index": index} for index in range(2)]
    with patch.object(_MakesAccounts, "resolve_password", side_effect=AssertionError("password read")):
        assert fill(new_password=True)["error_type"] == "ambiguous_form"


def test_the_current_password_box_is_named_as_left_empty(fill):
    fill.page.controls = [*SIGN_UP[1:], {**SIGN_UP[1], "index": 3, "label": "Current password"}]
    out = fill(new_password=True)
    assert out["filled_fields"] == 2 and "current password was left empty" in out["next"]


@pytest.mark.parametrize("args", [{}, {"new_password": False}])
def test_without_the_flag_a_sign_up_form_is_still_not_filled_with_the_password(fill, args):
    out = fill(**args)
    assert not fill.page.secret_scripts and out.get("error_type") != "new_password_unsupported"


def test_the_agent_is_told_to_fill_directory_accounts_instead_of_typing_their_password():
    from tools.browser_vault_tool import BROWSER_VAULT_SCHEMA, browser_vault_list

    with patch("agent.vault_backends.enabled_backends", return_value=[]):
        hint = json.loads(browser_vault_list())["hint"]
    for text in (hint, BROWSER_VAULT_SCHEMA["description"]):
        assert "new_password=true" in text and "`vault_fill: false`" in text and "`handle`" in text
    assert BROWSER_VAULT_SCHEMA["parameters"]["properties"]["new_password"]["type"] == "boolean"
