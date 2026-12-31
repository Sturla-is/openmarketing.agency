"""The CAPTCHA solver through the broker: OMA's own program, checked arguments, the caller's own browser."""

import json
import os

import pytest

from hermes_cli.oma_broker import audit, table
from hermes_cli.oma_broker.commands import captcha
from hermes_cli.oma_broker.protocol import Caller, Exit, Output, Request, Session

WORDS = ("--run-module", "hermes_cli.oma_campaigns", "captcha")


@pytest.fixture
def root(tmp_path, monkeypatch):
    home = (tmp_path / ".oma" / "agent").resolve()
    for role in ("publisher", "writer"):
        folder = home / "profiles" / f"spring__{role}"
        folder.mkdir(parents=True)
        (folder / "config.yaml").write_text(f"browser: {{camofox: {{user_id: oma-spring__{role}}}}}\n")
    (home / "config.yaml").write_text("{}\n")
    (tmp_path / "broker").mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("OMA_BROKER_DIR", str(tmp_path / "broker"))
    monkeypatch.setattr(table, "all_rules", lambda: tuple(captcha.rules()))
    monkeypatch.setattr(audit, "log", lambda *args, **kwargs: None)
    return home


@pytest.fixture
def ran(monkeypatch):
    calls = []

    def fake(caller, request, argv, *, files=None, env=None, timeout=None):
        calls.append((tuple(map(str, argv)), dict(env or {}), timeout))
        yield Exit(0)

    monkeypatch.setattr(captcha, "run_hermes", fake)
    return calls


def ask(root, *argv, role="publisher"):
    campaign = "spring" if role not in ("default", "maintenance") else None
    name = f"spring__{role}" if campaign else role
    home = root if role == "default" else root / "profiles" / name
    session = Session("s1", name, home, "campaign" if campaign else role, campaign, role if campaign else None, "c")
    events = list(table.run(Caller(session, "task", "p1"), Request("hermes", (*WORDS, *argv), "/work")))
    text = {stream: b"".join(e.data for e in events if isinstance(e, Output) and e.stream == stream).decode()
            for stream in ("stdout", "stderr")}
    return events[-1], text["stdout"], text["stderr"]


def test_the_solver_runs_as_typed_in_the_callers_own_browser(root, ran):
    typed = ("solve", "--url", "shop.example/sign-up?a=1&b", "--tab", "0873d311-e589", "--timeout", "900", "--kind", "turnstile",
             "--kind", "press_hold")
    assert ask(root, *typed)[0] == Exit(0)
    assert ran[-1] == ((*WORDS, *typed), {"OMA_CAPTCHA_USER": "oma-spring__publisher"}, 1020.0)
    for typed in (("scan",), ("scan", "--url=shop.example"), ("solve",), ("doctor",)):
        assert ask(root, *typed, role="writer")[0] == Exit(0)
        assert ran[-1] == ((*WORDS, *typed), {"OMA_CAPTCHA_USER": "oma-spring__writer"}, 600.0)
    assert ask(root, "scan", role="default")[0] == Exit(0) and ran[-1][1] == {"OMA_CAPTCHA_USER": "oma-default"}


@pytest.mark.parametrize("typed", [
    ("--user", "oma-spring__writer", "solve"), ("solve", "--user", "oma-spring__writer"), ("solve", "--user=oma-spring__writer"),
    ("solve", "--us", "x"), ("solve", "--tab", "../x"), ("solve", "--tab", "a b"), ("solve", "--url", ""), ("solve", "--url", "a\nb"),
    ("solve", "--timeout", "nan"), ("solve", "--timeout", "inf"), ("solve", "--timeout", "0"), ("solve", "--timeout", "1501"),
    ("solve", "--timeout=-1"), ("solve", "--kind", "A;b"), ("solve", "extra"), ("scan", "--timeout", "5"), ("doctor", "--tab", "a"),
    ("doctor", "--fetch-models"), ("other",), (),
])
def test_other_arguments_are_refused(root, ran, typed):
    last, _, said = ask(root, *typed)
    assert last == Exit(2) and said and not ran


def test_settings_that_name_another_roles_browser_are_refused(root, ran):
    (root / "profiles/spring__publisher/config.yaml").write_text("browser: {camofox: {user_id: oma-spring__writer}}\n")
    last, _, said = ask(root, "solve")
    assert last == Exit(1) and "another agent's browser" in said and not ran


def test_maintenance_has_no_solver(root, ran):
    assert ask(root, "solve", role="maintenance")[0] == Exit(2) and not ran


def test_the_real_command_hands_the_solver_its_arguments_and_browser(root, tmp_path, monkeypatch):
    """Through the release's own ``hermes``, with a stand-in for the solver's program."""
    program = tmp_path / "oma-captcha"
    program.write_text('#!/bin/sh\nprintf \'{"user": "%s", "home": "%s", "args": "%s"}\' "$OMA_CAPTCHA_USER" "$HERMES_HOME" "$*"\nexit 2\n')
    program.chmod(0o755)
    monkeypatch.setenv("OMA_CAPTCHA_BIN", str(program))
    monkeypatch.setenv("OMA_CAPTCHA_USER", "oma-spring__writer")
    last, out, said = ask(root, "solve", "--url", "shop.example")
    assert last == Exit(2), said
    assert json.loads(out) == {"user": "oma-spring__publisher", "home": os.fspath(root / "profiles/spring__publisher"),
                               "args": "solve --url shop.example"}
