"""The owner's Passwords page: ``/workspace/accounts`` over the real Workspace service, with a fake app manager."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from agent.vault_backends import app_logins as product_vault, site_accounts
from hermes_cli.oma_campaigns import (app_logins, directory_accounts as accounts, directory_azn8 as azn8,
                                      directory_vault as vault, directory_web as web, product_analytics)
from hermes_cli.oma_workspace import managed_mcp, saved_accounts, server
from hermes_cli.oma_workspace.integration_bindings import load_app_logins

KEY, PROVISION, INVENTORY = "a" * 64, "b" * 64, "e" * 64
DEPLOYMENT = "22222222-2222-4222-8222-222222222222"
PATH = saved_accounts.PATH
EMAIL, SITE = "listings@demo.example", "saasaitools-com"
OLD, INBOX, AZN8, API_KEY, APP, PRODUCT = ("Old-Pass-1!", "imap-app-pass", "azn8-old-pass", "azn8_dummy_test_key", "umami-pass",
                                           "product-pass")
SECRETS = (OLD, INBOX, AZN8, API_KEY, APP, PRODUCT)
UMAMI = {"app_id": "umami", "name": "Umami", "url": "https://umami.example", "identifier": "admin", "password": APP}


@contextmanager
def _running(http):
    with http:
        Thread(target=http.serve_forever, daemon=True).start()
        yield f"http://127.0.0.1:{http.server_address[1]}"
        http.shutdown()


@pytest.fixture
def home(tmp_path, monkeypatch):
    home = tmp_path / ".hermes"
    home.mkdir()
    private = tmp_path / "private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    home = home.resolve()
    path = web._store(home)
    path.write_text(json.dumps({
        f"{SITE}:{EMAIL}": {"password": OLD, "created_at": 1_700_000_000, "confirmed_at": 1_700_000_100},
        f"mail:{SITE}:{EMAIL}": {"asked": {"why": "unsure"}},
        f"imap:{EMAIL}": {"host": "imap.demo.example", "port": 993, "username": "owner", "password": INBOX}}))
    state = azn8._credential_path(home, EMAIL)
    state.write_text(json.dumps({"password": AZN8, "registered": True, "requested_at": 1_700_000_300, "key": API_KEY}))
    for file in (path, state):
        file.chmod(0o600)
    monkeypatch.setattr(app_logins, "_queue_check", lambda *_, **__: None)
    monkeypatch.setattr(app_logins, "_resume_waiting", lambda *_, **__: None)
    return home


@pytest.fixture
def product(home):
    record = home / "oma" / "campaigns" / "demo" / "config.yaml"
    record.parent.mkdir(parents=True)
    record.write_text(json.dumps({"id": "demo", "name": "Demo", "app_login": {"url": "https://app.shoes.example/login"}}))
    app_logins.save(home, "demo", url="https://app.shoes.example/login", identifier="demo@x.example", password=PRODUCT)


@pytest.fixture
def workspace(home):
    with _running(server.WorkspaceHTTPServer(("127.0.0.1", 0), home / "oma", KEY)) as url:
        yield url


@pytest.fixture
def apps(tmp_path, monkeypatch):
    """The app manager's ``GET /apps/logins`` and ``GET /apps``; change ``answer`` or ``installed`` to change them."""
    class Manager(BaseHTTPRequestHandler):
        def do_GET(self):
            inventory = {"initialized": True, "instance_id": "inst_0123456789ab", "apps": [
                {"app_id": "umami", "installable": True,
                 "deployment": {"deployment_id": DEPLOYMENT} if manager.installed else None}]}
            answers = {("/apps/logins", f"Bearer {PROVISION}"): manager.answer, ("/apps", f"Bearer {INVENTORY}"): inventory}
            asked = (self.path, self.headers["Authorization"])
            known = asked in answers
            body = json.dumps(answers.get(asked, {})).encode()
            self.send_response(200 if known else 403)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    manager = ThreadingHTTPServer(("127.0.0.1", 0), Manager)
    manager.answer, manager.installed = {"logins": [UMAMI]}, True
    with _running(manager) as url:
        monkeypatch.setenv("OMA_APP_MANAGER_URL", url)
        for name, value in (("provision", PROVISION), ("inventory", INVENTORY)):
            key = tmp_path / f"{name}.key"
            key.write_text(value)
            key.chmod(0o600)
            monkeypatch.setenv(f"OMA_APP_MANAGER_{name.upper()}_KEY_FILE", str(key))
        yield manager


def call(url, method="GET", value=None, *, key=KEY, kind="application/json"):
    headers = {"Content-Type": kind} | ({"Authorization": f"Bearer {key}"} if key else {})
    data = None if value is None else json.dumps(value).encode()
    try:
        with urlopen(Request(url, data, headers, method=method), timeout=30) as response:
            assert response.headers["Cache-Control"] == "no-store"
            return response.status, json.load(response)
    except HTTPError as error:
        return error.code, json.load(error)


def listed(workspace):
    status, answer = call(workspace + PATH)
    assert status == 200 and not any(secret in json.dumps(answer) for secret in SECRETS)
    return {(account["kind"], account["name"]): account for account in answer["accounts"]}, answer["unavailable"]


def reveal(workspace, account_id, value=None, **options):
    return call(f"{workspace}{PATH}/{account_id}/reveal", "POST", {} if value is None else value, **options)


def test_the_owner_sees_every_account_and_asks_for_one_password_at_a_time(workspace, product, apps, home):
    found, unavailable = listed(workspace)
    assert unavailable == [] and sorted(kind for kind, _ in found) == ["app", "directory", "directory", "mailbox", "product"]
    [directory] = [account for account in found.values() if account["kind"] == "directory" and account["name"] != "AZN8"]
    assert directory == {
        "id": directory["id"], "kind": "directory", "name": web.web_directory(SITE)["name"], "site": directory["site"],
        "identifier": EMAIL, "made_by": "oma", "created_at": "2023-11-14T22:13:20+00:00", "changed_at": None,
        "reset_pending": False, "has_previous": False, "revealable": True}
    assert found["app", "Umami"]["made_by"] == "install" and found["app", "Umami"]["site"] == "https://umami.example"
    for account, password in ((directory, OLD), (found["directory", "AZN8"], AZN8), (found["mailbox", "Listing inbox"], INBOX),
                              (found["app", "Umami"], APP)):
        assert reveal(workspace, account["id"]) == (200, {"password": password, "previous_password": None})

    accounts.save_password(home, SITE, EMAIL, None, reset=True)
    changed = {account["id"]: account for account in listed(workspace)[0].values()}[directory["id"]]
    assert (changed["made_by"], changed["reset_pending"], changed["has_previous"]) == ("oma-reset", True, True)
    assert changed["changed_at"]
    status, answer = reveal(workspace, directory["id"])
    assert status == 200 and answer["previous_password"] == OLD != answer["password"]


def test_what_cannot_be_shown_says_why(workspace, product, apps):
    found, _ = listed(workspace)
    products = found["product", "app.shoes.example"]
    assert not products["revealable"] and reveal(workspace, products["id"])[0] == 403
    for gone in ("directory_" + "0" * 32, "product_gone", "app_gone"):
        assert reveal(workspace, gone)[0] == 404
    account = found["mailbox", "Listing inbox"]["id"]
    assert reveal(workspace, account, {"all": True})[0] == 422
    assert reveal(workspace, account, kind="text/plain")[0] == 415
    assert call(f"{workspace}{PATH}/{account}/reveal")[0] == 405 and call(workspace + PATH, "POST", {})[0] == 405
    assert call(f"{workspace}{PATH}/..%2f{account}/reveal", "POST", {})[0] == 404


def test_one_source_that_fails_hides_no_other(workspace, product, apps, home):
    listed(workspace)
    apps.answer = {"logins": [{**UMAMI, "password": ""}]}
    found, unavailable = listed(workspace)
    assert [entry["source"] for entry in unavailable] == ["apps"] and ("app", "Umami") in found, "the last copy"

    apps.answer = {"logins": [UMAMI]}
    account = found["mailbox", "Listing inbox"]["id"]
    (site_accounts.store_dir(home) / "vault.key").unlink()
    found, unavailable = listed(workspace)
    assert [entry["source"] for entry in unavailable] == ["accounts"] and "restore it from a backup" in unavailable[0]["message"]
    assert {kind for kind, _ in found} == {"app", "product"}
    status, answer = reveal(workspace, account)
    assert status == 503 and "restore it from a backup" in answer["message"]

    (product_vault.store_dir(home) / "vault.key").unlink()
    found, unavailable = listed(workspace)
    assert [entry["source"] for entry in unavailable] == ["accounts", "product"] and set(found) == {("app", "Umami")}


def test_without_an_app_manager_the_rest_is_listed(workspace):
    found, unavailable = listed(workspace)
    assert [entry["source"] for entry in unavailable] == ["apps"] and len(found) == 3


def test_the_copy_follows_the_apps(workspace, apps, home):
    app = listed(workspace)[0]["app", "Umami"]["id"]
    apps.answer = {"logins": [{**UMAMI, "password": "umami-new-pass", "url": None}]}
    assert listed(workspace)[0]["app", "Umami"]["site"] is None
    assert reveal(workspace, app)[1]["password"] == "umami-new-pass"
    apps.answer, apps.installed = {"logins": []}, False
    assert ("app", "Umami") not in listed(workspace)[0] and reveal(workspace, app)[0] == 404
    assert vault.read(home, app) is None


@pytest.mark.parametrize("inventory", [True, False])
def test_an_installed_app_the_manager_cannot_read_keeps_its_last_copy(workspace, apps, monkeypatch, inventory):
    app = listed(workspace)[0]["app", "Umami"]["id"]
    apps.answer = {"logins": []}
    if not inventory:  # nobody can say whether the app is still there
        monkeypatch.delenv("OMA_APP_MANAGER_INVENTORY_KEY_FILE")
    found, unavailable = listed(workspace)
    assert ("app", "Umami") in found and "Umami" in unavailable[0]["message"]
    assert reveal(workspace, app) == (200, {"password": APP, "previous_password": None})


def test_the_vault_is_not_locked_while_the_app_manager_answers(workspace, apps, home, monkeypatch):
    listed(workspace)
    apps.answer = {"logins": []}
    asked = []

    def inventory():
        with ThreadPoolExecutor(1) as other:  # another sign-in needs the vault meanwhile
            asked.append(other.submit(vault.read_all, home).result(timeout=10))
        return {"apps": []}

    monkeypatch.setattr(saved_accounts.bindings, "load_inventory", inventory)
    assert ("app", "Umami") not in listed(workspace)[0] and len(asked) == 1


def test_apps_without_a_copy_say_so_and_offer_no_password(home, apps, monkeypatch):
    @contextmanager
    def closed(*_):
        raise vault.AccountVaultError("closed")
        yield

    monkeypatch.setattr(saved_accounts.directory_accounts, "saved_accounts", lambda *_: [])
    monkeypatch.setattr(vault, "edit", closed)
    answer = saved_accounts.listing(home)
    assert [(account["name"], account["revealable"]) for account in answer["accounts"]] == [("Umami", False)]
    assert [entry["source"] for entry in answer["unavailable"]] == ["apps"]


def test_an_account_without_a_name_and_a_long_password_are_listed_too(home, product, apps, monkeypatch):
    login = app_logins.list_logins(home)[0]
    monkeypatch.setattr(app_logins, "list_logins", lambda *_: [login, {**login, "id": "other", "identifier": None}])
    apps.answer = {"logins": [{**UMAMI, "password": "x" * 1024}]}
    answer = saved_accounts.listing(home)
    assert answer["unavailable"] == [] and "" in [account["identifier"] for account in answer["accounts"]]


def test_the_manager_is_asked_with_the_provision_key_only(apps, tmp_path, monkeypatch):
    assert [login.password for login in load_app_logins()] == [APP] and APP not in repr(load_app_logins())
    (tmp_path / "provision.key").write_text("c" * 64)
    with pytest.raises(ConnectionError) as refused:
        load_app_logins()
    assert "c" * 64 not in str(refused.value)


def test_an_agents_key_opens_neither_route(workspace, home):
    umami = {"source": "oma-managed", "instance_id": "inst_0123456789ab", "app_id": "umami",
             "deployment_id": "22222222-2222-4222-8222-222222222222"}
    agent = managed_mcp.key_for(home, "demo", "demo__publisher", None)
    managed_mcp.save_access(home, "demo", {"umami": umami}, {"demo__publisher": agent})
    accounts.move_passwords(home)
    account = vault.directory_item(SITE, EMAIL)
    assert reveal(workspace, account)[0] == 200
    for key in (agent, None, "d" * 64):
        assert call(workspace + PATH, key=key)[0] == 401
        assert reveal(workspace, account, key=key)[0] == 401


def test_showing_a_password_reports_nothing(workspace, home, monkeypatch, caplog):
    sent = []
    monkeypatch.setattr(product_analytics, "install_id", lambda *_: "install")
    monkeypatch.setattr(product_analytics, "capture", lambda *event, **more: sent.append((event, more)))
    accounts.move_passwords(home)
    with caplog.at_level("DEBUG"):
        assert reveal(workspace, vault.directory_item(SITE, EMAIL))[1]["password"] == OLD
    assert sent == [] and OLD not in caplog.text
