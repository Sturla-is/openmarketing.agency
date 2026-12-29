"""Directory, AZN8 and listing-inbox passwords live in one encrypted store: how old files move there, what a reset keeps,
and who may fill them."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import logging
from pathlib import Path

import pytest

from agent.runtime_scope import bind_profile_scope
from agent.vault_backends import site_accounts
from agent.vault_backends.base import backend_for_handle, enabled_backends
from agent.vault_store import VaultError, VaultStore
from hermes_cli.oma_broker.protocol import Caller
from hermes_cli.oma_broker.commands.campaigns import PUBLISHER as BROKER_RULE
from hermes_cli.oma_broker.sessions import SessionStore, is_publisher
from hermes_cli.oma_campaigns import (directory_accounts as accounts, directory_azn8 as azn8, directory_vault as vault,
                                      directory_web as web)
from hermes_cli.oma_campaigns.directory_catalog import add_directory
from hermes_cli.oma_campaigns.directory_provider import DirectoryProviderError

EMAIL = "listings@demo.example"
SITE, OTHER = "saasaitools-com", "dodopayments-com"
OLD, SECOND, INBOX, AZN8, API_KEY = "Old-Pass-1!", "Second-Pass-2!", "imap-app-pass", "azn8-old-pass", "azn8_dummy_test_key"
SECRETS = (OLD, SECOND, INBOX, AZN8, API_KEY)


class Gmail:
    def mailbox(self, address, account_id=None):
        return "ca-pinned"


@pytest.fixture
def home(tmp_path, monkeypatch):
    home = tmp_path / ".hermes"
    home.mkdir()
    private = tmp_path / "private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    return home.resolve()


def _old_files(home: Path, **extra) -> tuple[Path, Path]:
    """What a release before the vault left behind."""
    path = web._store(home)
    path.write_text(json.dumps({
        f"{SITE}:{EMAIL}": {"password": OLD, "created_at": 1_700_000_000, "confirmed_at": 1_700_000_100},
        f"{OTHER}:{EMAIL}": {"password": SECOND, "created_at": 1_700_000_200, "origin": "you"},
        f"mail:{SITE}:{EMAIL}": {"asked": {"from": "a@b.example", "received_at": 5, "why": "unsure"}},
        f"imap:{EMAIL}": {"host": "imap.demo.example", "port": 993, "username": "owner", "password": INBOX}, **extra}))
    path.chmod(0o600)
    state = azn8._credential_path(home, EMAIL)
    state.write_text(json.dumps({"password": AZN8, "registered": True, "requested_at": 1_700_000_300, "key": API_KEY}))
    state.chmod(0o600)
    return path, state


def _account(home, site=SITE, **options):
    return web.directory_account(home, site, EMAIL, gmail=Gmail(), **options)


def _password(home, site=SITE):
    return accounts.account(home, site, EMAIL)["password"]


def _saved(home, site=SITE):
    return vault.read(home, vault.directory_item(site, EMAIL))


def _plain(home: Path, *folders: Path) -> list[str]:
    """Every file under the home that shows a password or key."""
    files = [path for folder in (home, *folders) for path in folder.rglob("*") if path.is_file()]
    return [path.name for path in files if any(secret.encode() in path.read_bytes() for secret in SECRETS)]


# Moving old files --------------------------------------------------------------------------------

def test_an_upgrade_moves_every_password_and_keeps_the_rest(home):
    path, state = _old_files(home)
    accounts.move_passwords(home)

    assert _plain(home, state.parent) == [] and not state.exists()
    kept = json.loads(path.read_text())
    assert kept[f"{SITE}:{EMAIL}"] == {"created_at": 1_700_000_000, "confirmed_at": 1_700_000_100}
    assert kept[f"mail:{SITE}:{EMAIL}"]["asked"]["why"] == "unsure"
    assert (_password(home), _password(home, OTHER), _password(home, "azn8")) == (OLD, SECOND, AZN8)
    assert web.imap_settings(home, EMAIL.upper()) == {
        "host": "imap.demo.example", "port": 993, "username": "owner", "password": INBOX}
    assert azn8._load(home, EMAIL)["key"] == API_KEY
    for folder in (site_accounts.store_dir(home), site_accounts.store_dir(home).parent):
        assert folder.stat().st_mode & 0o777 == 0o700
    before = site_accounts.store_dir(home).joinpath("vault.json.enc").read_bytes()
    accounts.move_passwords(home)
    assert site_accounts.store_dir(home).joinpath("vault.json.enc").read_bytes() == before, "nothing left to move"


@pytest.mark.parametrize("stop", ["before the vault", "after the vault"])
def test_an_interrupted_move_loses_nothing_and_finishes_next_time(home, monkeypatch, stop):
    path, state = _old_files(home)
    old = path.read_bytes(), state.read_bytes()

    class Killed(BaseException):
        pass

    def killed(*_, **__):
        raise Killed

    with monkeypatch.context() as patch:
        if stop == "before the vault":
            patch.setattr(VaultStore, "_write_all", killed)
        else:
            patch.setattr(web, "_save_accounts", killed)
            patch.setattr(Path, "unlink", killed)
        for step in (lambda: _password(home), lambda: _password(home, "azn8")):
            with pytest.raises(Killed):
                step()
    assert (path.read_bytes(), state.read_bytes()) == old

    accounts.move_passwords(home)
    assert _plain(home, state.parent) == []
    assert (_password(home), _password(home, "azn8")) == (OLD, AZN8)
    assert _saved(home).previous_password is None, "the same password found twice is no reset"


def test_a_vault_that_does_not_keep_the_password_leaves_the_old_file(home, monkeypatch, caplog):
    path, state = _old_files(home)
    old = path.read_bytes(), state.read_bytes()
    monkeypatch.setattr(VaultStore, "_write_all", lambda *_: None)
    with caplog.at_level(logging.DEBUG):
        accounts.move_passwords(home)
    assert json.loads(path.read_bytes()) == json.loads(old[0]) and state.read_bytes() == old[1]
    assert not any(secret in caplog.text for secret in SECRETS)


def test_a_restored_backup_counts_and_the_newer_password_stays_readable(home):
    _, state = _old_files(home)
    accounts.move_passwords(home)
    for site in (SITE, "azn8"):
        accounts.save_password(home, site, EMAIL, "Newer-Pass-3!")
    _old_files(home)

    assert _password(home) == OLD and _password(home, "azn8") == AZN8
    assert _saved(home).previous_password == "Newer-Pass-3!"
    assert vault.read(home, vault.item_id("azn8", azn8._digest(EMAIL))).previous_password == "Newer-Pass-3!"
    assert _plain(home, state.parent) == []


def test_without_the_vault_key_everything_is_refused_and_nothing_is_replaced(home, monkeypatch):
    _old_files(home)
    accounts.move_passwords(home)
    path, state = _old_files(home)  # a restored backup without the vault's key
    folder = site_accounts.store_dir(home)
    (folder / "vault.key").unlink()
    before = {file: file.read_bytes() for file in (path, state, folder / "vault.json.enc")}

    provider = azn8.AZN8Provider(home)
    monkeypatch.setattr(azn8, "_request", lambda *_, **__: pytest.fail("nothing is sent"))
    for refused in (lambda: _account(home), lambda: _password(home), lambda: _password(home, "azn8"),
                    lambda: accounts.save_password(home, SITE, EMAIL, None, reset=True),
                    lambda: accounts.save_password(home, "azn8", EMAIL, "Owner-Pass-4!"), lambda: accounts.saved_accounts(home),
                    lambda: _account(home, "launchonit")):
        with pytest.raises(ValueError, match="can't open its saved passwords"):
            refused()
    with pytest.raises(DirectoryProviderError, match="can't open its saved passwords") as asked:
        provider.submit("https://demo.example/", EMAIL, "Demo", "Copy", tagline="Line")
    assert asked.value.needs_action
    assert {file: json.loads(file.read_bytes()) if file is path else file.read_bytes() for file in before} == {
        file: json.loads(data) if file is path else data for file, data in before.items()}
    assert not (folder / "vault.key").exists()


def test_a_damaged_key_is_the_same_refusal(home):
    _account(home)
    (site_accounts.store_dir(home) / "vault.key").write_bytes(b"not a key")
    with pytest.raises(vault.AccountVaultError):
        _password(home)


def test_an_account_whose_password_is_gone_asks_the_owner_and_gets_no_new_one(home):
    _account(home)
    (site_accounts.store_dir(home) / "vault.json.enc").unlink()
    with pytest.raises(ValueError, match="is gone.*`account_password`"):
        _account(home)
    assert _saved(home) is None
    accounts.save_password(home, SITE, EMAIL, "Owner-Pass-4!")
    assert _password(home) == "Owner-Pass-4!"


def test_a_lost_state_file_never_replaces_the_password(home):
    _account(home)
    password = _password(home)
    web._store(home).write_text("")
    assert _account(home)["created"] and _password(home) == password


def test_a_broken_azn8_file_does_not_stop_the_owners_password(home):
    _, state = _old_files(home)
    state.write_text("{broken")
    accounts.save_password(home, "azn8", EMAIL, "Owner-Pass-4!")
    assert _password(home, "azn8") == "Owner-Pass-4!" and not state.exists()


# Accounts ----------------------------------------------------------------------------------------

def test_two_directories_on_one_inbox_have_their_own_accounts_whatever_the_case(home):
    first, second = _account(home), _account(home, OTHER)
    assert first["handle"] != second["handle"] and _password(home) != _password(home, OTHER)
    again = web.directory_account(home, SITE, f" {EMAIL.upper()} ", gmail=Gmail())
    assert again["handle"] == first["handle"] and not again["created"]


def test_callers_at_the_same_time_get_one_password(home):
    with ThreadPoolExecutor(8) as pool:
        made = list(pool.map(lambda number: _account(home, (SITE, OTHER)[number % 2]), range(16)))
    assert sum(account["created"] for account in made) == 2 and len({account["handle"] for account in made}) == 2
    assert len(vault.read_all(home)) == 2


def test_a_reset_keeps_the_password_the_site_still_has_until_it_is_done(home):
    _account(home)
    first = _password(home)
    accounts.save_password(home, SITE, EMAIL, None, reset=True)
    second = _password(home)
    accounts.save_password(home, SITE, EMAIL, None, reset=True)
    assert len({first, second, _password(home)}) == 3 and _saved(home).previous_password == first, "the oldest"
    result = _account(home)
    assert result["reset_password"] and first not in str(result) and _password(home) not in str(result)

    web.record_account(home, SITE, EMAIL, "reset")
    assert _saved(home).previous_password is None
    accounts.save_password(home, SITE, EMAIL, None, reset=True)
    accounts.save_password(home, SITE, EMAIL, "Owner-Pass-4!")
    assert (_saved(home).password, _saved(home).previous_password) == ("Owner-Pass-4!", None)


def test_a_reset_that_stopped_halfway_still_knows_the_old_password(home, monkeypatch):
    _account(home)
    first = _password(home)

    class Killed(BaseException):
        pass

    with monkeypatch.context() as patch:
        def killed(*_):
            raise Killed
        patch.setattr(web, "_save_accounts", killed)
        with pytest.raises(Killed):
            accounts.save_password(home, SITE, EMAIL, None, reset=True)
    assert "reset_password" not in _account(home)
    accounts.save_password(home, SITE, EMAIL, None, reset=True)  # the owner's question was still open
    assert _saved(home).previous_password == first and _account(home)["reset_password"]


def test_azn8_keeps_the_old_password_and_never_overwrites_a_newer_one(home):
    _old_files(home)
    running = azn8._load(home, EMAIL)
    accounts.save_password(home, "azn8", EMAIL, None, reset=True)
    item = vault.item_id("azn8", azn8._digest(EMAIL))
    assert vault.read(home, item).previous_password == AZN8
    with pytest.raises(DirectoryProviderError, match="password changed"):
        azn8._save(home, EMAIL, running)
    state = azn8._load(home, EMAIL)
    azn8._save(home, EMAIL, {**state, "reset_done_at": 5})
    assert vault.read(home, item).previous_password is None


def test_the_listing_inbox_password_is_saved_encrypted(home, monkeypatch):
    monkeypatch.setattr(web.ImapMailbox, "fetch", lambda *_, **__: [])
    settings = {"host": "imap.demo.example", "username": "owner", "password": INBOX}
    assert INBOX not in str(web.save_imap(home, EMAIL, settings))
    assert _plain(home) == [] and web.imap_settings(home, EMAIL)["password"] == INBOX
    web.ImapMailbox(web.imap_settings(home, EMAIL))  # the reader takes them as they are


# Where a password may be filled ------------------------------------------------------------------

def test_only_the_directorys_own_addresses_can_be_added(home):
    assert _account(home)["fills_on"] == ["https://saasaitools.com"]
    for page in ("http://auth.saasaitools.com/login", "https://saasaitools.com.evil.example/", "https://evil.example/",
                 "https://user:pw@saasaitools.com/", "https://saasaitools.com:8443/", "javascript:alert(1)", ""):
        with pytest.raises(ValueError, match="own site, over https"):
            _account(home, sign_in_page=page)
    found = _account(home, sign_in_page="https://auth.saasaitools.com/login?next=/")["fills_on"]
    assert found == ["https://saasaitools.com", "https://auth.saasaitools.com"] == _account(home)["fills_on"]


def test_an_added_directory_cannot_be_pointed_elsewhere_later(home):
    add_directory("https://toolhub.example/", submission_url="https://app.toolhub.example/new")
    assert _account(home, "toolhub-example")["fills_on"] == ["https://app.toolhub.example", "https://toolhub.example"]
    add_directory("https://toolhub.example/", submission_url="https://evil.example/new")
    assert not any("evil" in origin for origin in _account(home, "toolhub-example")["fills_on"])
    with pytest.raises(ValueError, match="own site"):
        _account(home, "toolhub-example", sign_in_page="https://evil.example/login")


def test_a_shared_host_is_trusted_for_its_own_name_only():
    entry = {"name": "Demo", "website": "https://demo.github.io/", "submission_url": "https://docs.google.com/forms/d/1"}
    assert web.sign_in_origins(entry) == ("https://demo.github.io",)
    for page in ("https://other.github.io/", "https://accounts.google.com/"):
        with pytest.raises(ValueError):
            web.sign_in_origins(entry, page=page)


# Who may fill them -------------------------------------------------------------------------------

@pytest.fixture
def team(home):
    ids = [f"demo__{role}" for role in ("orchestrator", "publisher", "writer")]
    records = {"campaigns/demo": {"id": "demo", "name": "Demo", "description": "d", "orchestrator": ids[0], "agents": ids,
                                  "installation_state": "installed", "kanban_board": "campaign-demo"},
               **{f"agents/{agent}": {"id": agent, "campaign_id": "demo"} for agent in ids}}
    for folder, record in records.items():
        path = home / "oma" / folder / "config.yaml"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(record))
    for profile in (*ids, "maintenance", "personal__publisher"):
        path = home / "profiles" / profile / "config.yaml"
        path.parent.mkdir(parents=True)
        path.write_text("{}")
    _old_files(home)
    accounts.move_passwords(home)
    with vault.edit(home) as logins:
        logins[vault.item_id("app", "umami")] = vault.SavedLogin("Umami", "admin", "app-pass", origins=("https://umami.example",))
    return home


def _handles(team):
    return [site_accounts.SiteAccountBackend.prefix + item for item in vault.read_all(team)]


def test_a_publisher_lists_and_fills_directory_accounts_and_nothing_else(team):
    with bind_profile_scope(team / "profiles" / "demo__publisher", hydrate_secrets=False):
        handle = _account(team)["handle"]
        backend = backend_for_handle(handle)
        assert backend.fills_new_password and backend.resolve_secret(handle) == {"password": OLD}
        listed = {meta.id: meta for meta in backend.list_items()}
        assert set(listed) == {handle, _account(team, OTHER)["handle"]}
        assert listed[handle].identifier == EMAIL and listed[handle].allowed_origins == ("https://saasaitools.com",)
        assert not any(secret in str(listed) for secret in SECRETS)
        closed = [other for other in _handles(team) if other not in listed]
        assert len(closed) == 3, "the inbox, AZN8 and the app"
        for other in (*closed, handle + "0", "oma_account_"):
            assert backend.get_meta(other) is None
            with pytest.raises(VaultError):
                backend.resolve_password(other)


@pytest.mark.parametrize("profile", ["demo__writer", "demo__orchestrator", "maintenance", "personal__publisher", None])
def test_every_other_agent_gets_no_backend(team, profile, monkeypatch):
    # What a command an agent starts could set says nothing about who it is.
    monkeypatch.setenv("HERMES_PROFILE", "demo__publisher")
    monkeypatch.setenv("HERMES_SESSION_PROFILE", "demo__publisher")
    with bind_profile_scope(team / "profiles" / profile if profile else team, hydrate_secrets=False):
        assert "oma_account" not in {backend.name for backend in enabled_backends()}
        backend = site_accounts.SiteAccountBackend()
        assert backend.list_items() == []
        for handle in _handles(team):
            assert backend_for_handle(handle) is None and backend.get_meta(handle) is None
            with pytest.raises(VaultError):
                backend.resolve_password(handle)


def test_the_rule_is_the_brokers_and_an_unreadable_record_is_a_no(team):
    store = SessionStore(team)
    for profile in ("demo__publisher", "demo__writer", "demo__orchestrator", "maintenance", "default"):
        session = store.open(profile, "chat").session
        assert is_publisher(session.home) == BROKER_RULE(Caller(session, "oma", "p1")) == (profile == "demo__publisher")
    publisher = team / "profiles" / "demo__publisher"
    (team / "oma/campaigns/demo/config.yaml").write_text("{broken: [")
    assert not is_publisher(publisher) and not is_publisher(team / "profiles" / "gone__publisher")


def test_the_password_is_shown_only_when_the_vault_cannot_reach_the_browser(home, monkeypatch):
    from terminal_backends import sandbox_required

    profile = home / "profiles" / "demo__publisher"
    profile.mkdir(parents=True)

    def fills(sandbox: bool, toolsets: list[str], off: tuple[str, ...] = (), **browser) -> bool:
        monkeypatch.setattr(sandbox_required, "required", lambda: sandbox)
        (profile / "config.yaml").write_text(json.dumps({
            "agent": {"enabled_toolsets": toolsets}, "plugins": {"disabled": list(off)},
            "browser": {"camofox": {"user_id": "oma-demo__publisher"}, **browser}}))
        return vault.can_fill(profile)

    assert fills(False, ["browser"]) and not fills(True, ["browser"]) and not fills(True, ["camofox"]), "no address or key"
    (profile / ".env").write_text("CAMOFOX_URL=http://127.0.0.1:9377\nCAMOFOX_API_KEY=dummy\n")
    assert fills(True, ["camofox"]) and not fills(True, ["camofox"], use_real_profile=True)
    assert not fills(True, ["camofox"], off=("camofox",))
    (profile / "config.yaml").write_text("{broken: [")
    assert vault.can_fill(profile), "unclear shows no password"

    shown, hidden = _account(home, vault_fill=False), _account(home)
    assert shown["password"] == _password(home) and shown["vault_fill"] is False and shown["handle"] == hidden["handle"]
    assert "type this email and password yourself" in shown["use"]
    assert "password" not in hidden and shown["password"] not in str(hidden) and "new_password" in hidden["use"]


def test_the_command_prints_no_password(team, monkeypatch, capsys):
    from hermes_cli.oma_campaigns import __main__ as cli, publications

    monkeypatch.setattr(web, "DirectoryGmail", lambda _home: Gmail())
    monkeypatch.setattr(publications, "_campaign", lambda *_: (team, {}))
    monkeypatch.setattr(publications, "_publisher", lambda *_: ("demo__publisher", "campaign-demo"))
    profile = team / "profiles" / "demo__publisher"
    monkeypatch.setenv("HERMES_HOME", str(profile))
    assert cli.main(["directory-account", SITE, EMAIL, "--sign-in-page", "https://auth.saasaitools.com/login"]) == 0
    printed = capsys.readouterr()
    answer = json.loads(printed.out)
    assert answer["fills_on"][-1] == "https://auth.saasaitools.com" and "password" not in answer
    assert not any(secret in printed.out + printed.err for secret in SECRETS)
    assert cli.main(["directory-account", SITE, EMAIL, "--mark", "confirmed", "--sign-in-page", "https://x.example"]) != 0


def test_azn8_accounts_move_for_inboxes_oma_no_longer_knows(home):
    _, state = _old_files(home)
    web._store(home).unlink()
    accounts.move_passwords(home)
    [found] = accounts.saved_accounts(home)
    assert (found["name"], found["identifier"], found["revealable"]) == ("AZN8", "", True) and not state.exists()
    assert state.name == f"directory-azn8-{sha256(EMAIL.encode()).hexdigest()}.json"
    assert _password(home, "azn8") == AZN8, "found again by its inbox"
