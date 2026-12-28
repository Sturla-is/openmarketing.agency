"""``app-login`` through the broker: the campaign's own test account, and a program that never starts on the host."""

import json

import pytest

from hermes_cli.oma_broker import table
from hermes_cli.oma_broker.protocol import Caller, Exec, Exit, Output, Request, Session
from hermes_cli.oma_campaigns import app_logins
from hermes_yaml import safe_dump

APP, OTHER = "https://app.tallyloop.example", "https://app.other.example"
AUTH = "https://auth.shared.example"
PASSWORD = 'p&ss "w0rd"/9'
WORDS = ("--run-module", "hermes_cli.oma_campaigns", "app-login")


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(app_logins, "_queue_check", lambda *_, **__: None)
    monkeypatch.setattr(app_logins, "_resume_waiting", lambda *_, **__: None)
    for campaign, record in {"tutorials": {"app_login": {"url": f"{APP}/dashboard", "why": "x"}},
                             "other": {"app_login": {"url": OTHER, "why": "x"}}, "plain": {}}.items():
        folder = tmp_path / "oma/campaigns" / campaign
        folder.mkdir(parents=True)
        (folder / "config.yaml").write_text(safe_dump({"id": campaign, **record}))
        (tmp_path / "profiles" / f"{campaign}__producer").mkdir(parents=True)
    # Both products sign in on the same page, and the other campaign's account was saved first.
    app_logins.save(tmp_path, "other", url=OTHER, identifier="other@x.example", password="other-password")
    app_logins.save(tmp_path, "tutorials", url=f"{APP}/login", identifier="demo@x.example", password=PASSWORD)
    return tmp_path


def _run(home, *argv, campaign="tutorials", role="campaign"):
    profile = home / "profiles" / f"{campaign}__producer" if campaign else home
    session = Session("s", profile.name if campaign else "default", profile, role, campaign, "producer" if campaign else None, "c")
    events = list(table.run(Caller(session, "task", "p"), Request("hermes", (*WORDS, *argv), "/work")))
    text = {stream: b"".join(e.data for e in events if isinstance(e, Output) and e.stream == stream).decode()
            for stream in ("stdout", "stderr")}
    return events[-1], text["stdout"], text["stderr"]


def test_list_shows_only_the_campaigns_own_product(home):
    last, out, _ = _run(home, "list")
    assert last == Exit(0)
    [login] = json.loads(out)["logins"]
    assert login["identifier"] == "demo@x.example" and "other" not in out and "w0rd" not in out
    app_logins.mark_open(home, "other")
    assert json.loads(_run(home, "list")[1])["no_sign_in_needed"] == []


def test_run_hands_the_program_to_the_session(home, monkeypatch):
    monkeypatch.setattr(app_logins.subprocess, "Popen", lambda *_, **__: pytest.fail("a program started on the host"))
    program = ("node", "explore.mjs", "--out", "x-0", "--", "-p", "a b")
    last, out, err = _run(home, "run", f"{APP}/anything", "--", *program)
    assert isinstance(last, Exec) and last.argv == program and not out and not err
    assert last.env == {"APP_EMAIL": "demo@x.example", "APP_USERNAME": "demo@x.example", "APP_PASSWORD": PASSWORD,
                        "APP_LOGIN_ORIGIN": APP}
    assert set(last.mask) == set(app_logins._masks(PASSWORD)) and "p%26ss%20%22w0rd%22%2F9" in last.mask
    assert len(last.mask[0]) >= len(last.mask[-1]), "the longest form is hidden first"
    assert "w0rd" not in repr(last)


def test_an_account_of_another_product_is_out_of_reach(home):
    for argv in (("run", OTHER, "--", "env"), ("checked", OTHER, "failed", "--note", "x"), ("run", AUTH, "--", "env")):
        last, out, err = _run(home, *argv)
        assert last == Exit(2) and not out and f"signs in to {APP} only" in err and "other-password" not in err
    assert app_logins.find(home, OTHER)["check"] == {"state": "pending"}


def test_a_shared_sign_in_page_gives_the_campaigns_own_account(home):
    app_logins.save(home, "other", url=f"{AUTH}/login", identifier="other@x.example", password="other-password")
    app_logins.remove(home, app_logins.find(home, APP)["id"])
    app_logins.store(home).add_item("login", APP, {"identifier_type": "email", "identifier": "demo@x.example",
                                                   "password": PASSWORD}, origin=AUTH)
    assert app_logins.find(home, AUTH)["app"] == OTHER, "a lookup by the page alone finds the other campaign's account"
    last, _, _ = _run(home, "run", f"{AUTH}/login", "--", "env")
    assert last.env["APP_PASSWORD"] == PASSWORD
    assert _run(home, "checked", AUTH, "works")[0] == Exit(0)
    states = {login["app"]: login["check"]["state"] for login in app_logins.list_logins(home)}
    assert states == {APP: "works", OTHER: "pending"}


def test_a_check_is_kept(home):
    last, out, _ = _run(home, "checked", APP, "failed", "--note", "It asks for a code.")
    assert last == Exit(0) and json.loads(out)["check"]["note"] == "It asks for a code."
    assert _run(home, "checked", APP, "failed")[0] == Exit(1)  # A failure needs its reason, as today.
    assert _run(home, "checked", APP, "great")[0] == Exit(2)


@pytest.mark.parametrize("argv", [("run", APP), ("run",), ("run", APP, "--"), ("run", "not a url", "--", "env"),
                                  ("run", "http://app.tallyloop.example", "--", "env"), ("run", APP, "--", "")])
def test_an_incomplete_run_starts_nothing(home, argv):
    last, out, err = _run(home, *argv)
    assert last == Exit(1) and not out and err.startswith("OMA campaigns: ")


def test_no_account_and_no_product_are_told_apart(home):
    app_logins.remove(home, app_logins.find(home, APP)["id"])
    assert "No sign-in is saved" in _run(home, "run", APP, "--", "env")[2]
    assert "names no product" in _run(home, "run", APP, "--", "env", campaign="plain")[2]


def test_agents_outside_a_campaign_are_refused(home):
    for role in ("default", "maintenance"):
        for argv in (("list",), ("run", APP, "--", "env")):
            last, out, _ = _run(home, *argv, campaign=None, role=role)
            assert last == Exit(2) and not out


def test_a_damaged_vault_is_one_plain_answer(home):
    (app_logins.store_dir(home) / "vault.json.enc").write_bytes(b"broken")
    last, out, err = _run(home, "run", APP, "--", "env")
    assert last == Exit(1) and not out and "can't open its saved sign-ins" in err
