"""The broker's rules for saving, testing and running collectors and activity watchers."""

import argparse

import pytest

from hermes_cli.oma_broker import audit, runner, table
from hermes_cli.oma_broker.commands import campaigns, collectors
from hermes_cli.oma_broker.protocol import Caller, Exit, Output, Request, Session

ANALYST = ("analytics-collector-save spring open-rate", "analytics-collector-test spring open-rate", "analytics-collect spring")
LEAD = ("analytics-refresh spring", "activity-watcher-save spring gmail --every 15", "activity-watcher-test spring gmail",
        "activity-check spring")


@pytest.fixture(autouse=True)
def ran(monkeypatch):
    """What reached the runner, which would start the real ``hermes``."""
    done = []

    def run_hermes(caller, request, argv, **_):
        done.append((caller.session.profile, tuple(argv)[2:], request.stdin))
        yield Exit(0)

    monkeypatch.setattr(runner, "run_hermes", run_hermes)
    monkeypatch.setattr(audit, "log", lambda *_, **__: None)
    return done


def answer(tmp_path, role, words, *, kind="agent", turn="task", stdin=b"", **extra):
    campaign = role not in ("default", "maintenance")
    name = f"spring__{role}" if campaign else role
    session = Session("s1", name, tmp_path / "profiles" / name if role != "default" else tmp_path,
                      "campaign" if campaign else role, "spring" if campaign else None, role if campaign else None, "chat",
                      kind=kind)
    *events, end = table.run(Caller(session, turn, "p1", **extra), Request("hermes", (*campaigns.MODULE, *words.split()), "/w", stdin))
    return end.code, b"".join(event.data for event in events if isinstance(event, Output)).decode()


@pytest.mark.parametrize(("roles", "commands"), [(("analyst",), ANALYST), (("orchestrator", "default"), LEAD)])
def test_only_the_right_agent_runs_each_command(tmp_path, ran, roles, commands):
    for words in commands:
        for role in ("default", "maintenance", "orchestrator", "analyst", "publisher", "writer"):
            ran.clear()
            code, text = answer(tmp_path, role, words, stdin=b"def check(ctx): ...")
            if role in roles:
                assert code == 0 and [(argv, stdin) for _, argv, stdin in ran] == [(tuple(words.split()), b"def check(ctx): ...")]
            else:
                assert code == 2 and not ran and "isn't one of your commands" in text, (role, words, text)


@pytest.mark.parametrize("words", [*ANALYST, *LEAD])
def test_another_campaign_and_other_options_are_refused(tmp_path, ran, words):
    role = "analyst" if words in ANALYST else "orchestrator"
    assert "your own campaign, spring" in answer(tmp_path, role, words.replace("spring", "autumn"))[1]
    assert "can't be used here" in answer(tmp_path, role, f"{words} --profile-dir /tmp")[1]
    assert "one argument too many" in answer(tmp_path, role, f"{words} more")[1]
    assert not ran


def test_the_default_agent_gives_an_id_not_a_path(tmp_path, ran):
    assert answer(tmp_path, "default", "activity-check ../../other", turn="owner")[0] == 2 and not ran


def test_the_rules_take_what_the_real_commands_take(monkeypatch):
    from hermes_cli.oma_campaigns import __main__ as main

    class Built(Exception):
        pass

    def stop(parser, *_a, **_k):
        raise Built(parser)

    with monkeypatch.context() as patched, pytest.raises(Built) as built:
        patched.setattr(argparse.ArgumentParser, "parse_args", stop)
        main.main([])
    [choices] = [action.choices for action in built.value.args[0]._actions if isinstance(action, argparse._SubParsersAction)]
    for rule in collectors.rules():
        actions = [action for action in choices[rule.words[2]]._actions if action.dest != "help"]
        assert rule.positionals == sum(not action.option_strings for action in actions), rule.words
        assert rule.options | rule.values == {name for action in actions for name in action.option_strings}, rule.words
