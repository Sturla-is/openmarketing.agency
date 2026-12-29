"""One directory account from an old plain-text file to a finished reset, filled in a real Chromium.

The real vault, the real publisher rule and the real ``browser_vault`` together, on pages of a small local site. The
password is read from the page and from the vault, and must be in nothing an agent gets.

Opt-in like ``test_browser_vault_new_password_live.py``:
    HERMES_E2E_BROWSER=1 scripts/run_tests.sh -m integration tests/browser/test_directory_account_live.py
"""

from __future__ import annotations

from dataclasses import replace
import http.server
import json
import threading

import pytest

from agent.runtime_scope import bind_profile_scope
from hermes_cli.oma_campaigns import directory_accounts as accounts, directory_vault as vault, directory_web as web
from tests.browser.test_browser_supervisor import chrome_cdp, pytestmark  # the same browser and opt-in
from tests.browser.test_browser_vault_new_password_live import _Browser, _Handler, TASK

EMAIL, SITE, OLD = "listings@demo.example", "saasaitools-com", "Old-Pass-1!"
ROLES = ("orchestrator", "publisher", "writer")


class _Gmail:
    def mailbox(self, address, account_id=None):
        return "ca-pinned"


@pytest.fixture
def home(tmp_path, monkeypatch):
    home = tmp_path / ".hermes"
    private = tmp_path / "private"
    private.mkdir(mode=0o700)
    ids = [f"demo__{role}" for role in ROLES]
    records = {"oma/campaigns/demo": {"id": "demo", "name": "Demo", "description": "d", "orchestrator": ids[0], "agents": ids,
                                      "installation_state": "installed", "kanban_board": "campaign-demo"},
               **{f"oma/agents/{agent}": {"id": agent, "campaign_id": "demo"} for agent in ids},
               **{f"profiles/{agent}": {} for agent in ids}}
    for folder, record in records.items():
        path = home / folder / "config.yaml"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(record))
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    home = home.resolve()
    path = web._store(home)
    path.write_text(json.dumps({f"{SITE}:{EMAIL}": {"password": OLD, "created_at": 1_700_000_000, "registered_at": 1_700_000_100}}))
    path.chmod(0o600)
    return home


@pytest.fixture
def site(chrome_cdp):
    from agent import redact
    from browser.supervisor import SUPERVISOR_REGISTRY

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    supervisor = SUPERVISOR_REGISTRY.get_or_start(task_id=TASK, cdp_url=chrome_cdp[0], dialog_policy="must_respond",
                                                  dialog_timeout_s=30)
    yield _Browser(supervisor, f"http://127.0.0.1:{server.server_address[1]}", "")
    SUPERVISOR_REGISTRY.stop_all()
    server.shutdown()
    server.server_close()
    redact.clear_vault_redaction_values()


def _vault(**arguments):
    from tools.browser_vault_tool import _handle_vault
    return _handle_vault(arguments, task_id=TASK)


def test_an_old_account_is_signed_in_reset_and_signed_in_again_without_showing_a_password(home, site):
    shown = []

    def account():
        result = web.directory_account(home, SITE, EMAIL, gmail=_Gmail())
        shown.append(json.dumps(result))
        return result

    def fill(path, **options):
        site.open(path)
        shown.append(_vault(action="fill", handle=handle, **options))
        assert json.loads(shown[-1])["success"], shown[-1]
        return site.read()["values"]

    with bind_profile_scope(home / "profiles" / "demo__publisher", hydrate_secrets=False):
        handle = account()["handle"]
        assert OLD not in web._store(home).read_text()
        item = vault.directory_item(SITE, EMAIL)
        with vault.edit(home) as logins:  # the local site stands in for the directory's own
            logins[item] = replace(logins[item], origins=(site.origin,))

        shown.append(_vault(action="list"))
        assert [entry["handle"] for entry in json.loads(shown[-1])["items"]] == [handle]
        assert fill("/sign-in") == {"in_email": EMAIL, "in_pw": OLD}

        accounts.save_password(home, SITE, EMAIL, None, reset=True)  # the owner's yes
        new = accounts.account(home, SITE, EMAIL)["password"]
        assert new != OLD and vault.read(home, item).previous_password == OLD
        with vault.edit(home) as logins:
            logins[item] = replace(logins[item], origins=(site.origin,))
        assert fill("/reset", new_password=True) == {"r1": new, "r2": new}
        shown.append(json.dumps(web.record_account(home, SITE, EMAIL, "reset")))
        assert vault.read(home, item).previous_password is None
        assert fill("/sign-in") == {"in_email": EMAIL, "in_pw": new}

    with bind_profile_scope(home / "profiles" / "demo__writer", hydrate_secrets=False):
        site.open("/sign-in")
        shown += [_vault(action="list"), _vault(action="fill", handle=handle)]
        assert json.loads(shown[-2])["items"] == [] and not json.loads(shown[-1])["success"]
        assert not any(site.read()["values"].values())

    assert not [text for text in shown if OLD in text or new in text]
