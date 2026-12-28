"""The broker's command list: what matches, what is refused, and in which order the checks run."""

import argparse
from pathlib import Path
import sys
from types import SimpleNamespace

from hypothesis import given
from hypothesis import strategies as st
import pytest

from hermes_cli.oma_broker import table
from hermes_cli.oma_broker.protocol import (Caller, Exit, FilePart, Need, Output, Refused, Request, Rule, Session)

ROOT = Path("/srv/agent")


def caller(role="default", agent_role=None, turn="owner", **extra):
    name = {"default": "default", "maintenance": "maintenance"}.get(role, f"spring__{agent_role}")
    home = ROOT if role == "default" else ROOT / "profiles" / name
    session = Session("s1", name, home, role, "spring" if role == "campaign" else None, agent_role, "chat1")
    return Caller(session, turn, "p1", **extra)


OWNER = caller()
LEAD = caller("campaign", "orchestrator", turn="task", task_id="t_1")
WRITER = caller("campaign", "content_marketer", turn="task", task_id="t_2")
ran = []


def handler(who, request):
    ran.append(table.find(request, who)[1])
    yield Output("stdout", b"done")
    yield Exit(0)


def refuse_far(who, args):
    if args.value("--where") == "far":
        raise Refused("Not that far.")


CAMPAIGNS = ("--run-module", "hermes_cli.oma_campaigns")
RULES = (
    Rule("hermes", ("kanban", "show"), handler, table.everyone, options=frozenset({"--board", "--json"}),
         values=frozenset({"--board"}), positionals=1, help="Show a card"),
    Rule("hermes", ("kanban", "comment"), handler, table.everyone, options=frozenset({"--board", "--ids"}),
         values=frozenset({"--board", "--ids+"}), positionals=None),
    Rule("hermes", (*CAMPAIGNS, "plan-save"), handler, table.agent_roles("orchestrator"),
         options=frozenset({"--file", "--out", "--where", "-n"}), values=frozenset({"--file", "--out", "--where", "-n"}),
         files=frozenset({"--file", "@1+"}), outputs=frozenset({"--out"}), positionals=3, check=refuse_far),
    Rule("hermes", (*CAMPAIGNS, "answer"), handler, table.roles("default"), positionals=1, owner_turn=True),
    Rule("hermes", (*CAMPAIGNS, "delete"), handler, table.roles("default"), positionals=1, owner_turn=True, approval=True,
         help="Delete a campaign"),
    Rule("hermes", ("config", "path"), handler, table.roles("default")),
    Rule("hermes", ("-p", "default", "config", "path"), handler, table.everyone),
    Rule("oma", ("status",), handler, table.roles("maintenance")),
)


@pytest.fixture(autouse=True)
def fake_list(monkeypatch):
    ran.clear()
    logged = []
    monkeypatch.setattr(table, "all_rules", lambda: RULES)
    monkeypatch.setattr(table, "_summaries", dict)
    monkeypatch.setitem(sys.modules, "hermes_cli.oma_broker.audit",
                        SimpleNamespace(log=lambda who, request, outcome, **_: logged.append(outcome)))
    monkeypatch.setattr("hermes_cli.oma_broker.audit", sys.modules["hermes_cli.oma_broker.audit"], raising=False)
    return logged


def request(*argv, program="hermes", files=None):
    return Request(program, argv, "/work", files=files or {})


def answer(who, *argv, **extra):
    events = list(table.run(who, request(*argv, **extra)))
    text = b"".join(event.data for event in events if isinstance(event, Output)).decode()
    return events[-1], text


def plan(*argv, **extra):
    return answer(LEAD, *CAMPAIGNS, "plan-save", *argv, **extra)


def test_runs_the_handler_and_keeps_the_order_typed(fake_list):
    assert answer(OWNER, "kanban", "--board", "spring", "show", "t_1", "--json") == (Exit(0), "done")
    assert ran[0].argv == ("kanban", "--board", "spring", "show", "t_1", "--json")
    assert ran[0].args == ("--board", "spring", "t_1", "--json")
    assert (ran[0].args.value("--board"), ran[0].args.positionals, ran[0].args.has("--json")) == ("spring", ("t_1",), True)
    assert fake_list == ["exit 0"]


def test_unknown_command_names_the_closest_and_only_the_callers_own():
    end, text = answer(WRITER, "kanban", "shwo", "t_1")
    assert end == Exit(2) and "The closest is: hermes kanban show" in text
    assert "plan-save" not in text and "oma status" not in text
    assert not ran


def test_no_command_at_all_is_refused():
    assert answer(OWNER)[0] == Exit(2)
    assert answer(OWNER, "--", "kanban", "show")[0] == Exit(2)


@pytest.mark.parametrize("argv", [
    ("-p", "spring__orchestrator", "kanban", "show", "t_1"),
    ("--profile", "maintenance", "kanban", "show", "t_1"),
    ("--profile=maintenance", "kanban", "show", "t_1"),
    ("-p", "MAINTENANCE", "config", "path"),
    ("kanban", "show", "t_1", "-p", "maintenance"),
    ("kanban", "-p", "maintenance", "show", "t_1"),
    ("kanban", "show", "t_1", "--profile=maintenance"),
    ("-p",),
])
def test_acting_as_another_agent_is_refused(argv):
    assert answer(OWNER, *argv)[0] == Exit(2)
    assert not ran


def test_own_profile_is_dropped_and_a_listed_one_is_kept():
    assert answer(OWNER, "-p", "default", "config", "path")[0] == Exit(0)
    assert ran[-1].argv == ("config", "path")
    assert answer(WRITER, "--profile=default", "config", "path")[0] == Exit(0)
    assert ran[-1].argv == ("-p", "default", "config", "path")
    assert answer(WRITER, "config", "path")[0] == Exit(2)


def test_python_dash_m_is_the_same_command():
    assert answer(OWNER, "-m", "hermes_cli.oma_campaigns", "answer", "t_1")[0] == Exit(0)
    assert ran[0].argv == (*CAMPAIGNS, "answer", "t_1")
    assert answer(OWNER, "-m", "some/model", "kanban", "show", "t_1")[0] == Exit(2)


@pytest.mark.parametrize("option", ["--fil", "--fil=notes.md", "--files", "--fil=my notes.md", "-x", "--nope", "-n x y"])
def test_only_whole_listed_options(option):
    end, text = plan(option, "a")
    assert end == Exit(2 if option != "-n x y" else 0) or isinstance(end, Need)
    if option != "-n x y":
        assert "can't be used here" in text and "--file <value>" in text


def test_values_in_every_form_are_seen():
    plan("--where=near", "-n5", "--where", "here", "-n=6", "c")
    assert ran[0].args.values("--where") == ("near", "here")
    assert ran[0].args.values("-n") == ("5", "6")
    assert ran[0].args.value("--where") == "here"


def test_a_value_that_looks_like_an_option_needs_an_equals_sign():
    assert plan("--where", "--file")[0] == Exit(2)
    assert plan("--where")[0] == Exit(2)
    assert plan("--where", "- first point")[0] == Exit(0)
    assert plan("--where=--file")[0] == Exit(0)
    assert ran[-1].args.value("--where") == "--file"


def test_an_option_without_a_value_takes_none():
    assert answer(OWNER, "kanban", "show", "t_1", "--json=x")[0] == Exit(2)


def test_after_two_dashes_everything_is_text():
    assert answer(OWNER, "kanban", "comment", "t_1", "--", "--board", "-p")[0] == Exit(0)
    assert ran[0].args.positionals == ("t_1", "--board", "-p")
    assert ran[0].argv == ("kanban", "comment", "t_1", "--", "--board", "-p")


def test_an_option_with_several_values():
    answer(OWNER, "kanban", "comment", "t_1", "--ids", "t_2", "t_3", "--board", "b", "text")
    assert ran[0].args.values("--ids") == ("t_2", "t_3")
    assert ran[0].args.positionals == ("t_1", "text")


def test_too_many_positionals():
    assert answer(OWNER, "kanban", "show", "t_1", "t_2")[0] == Exit(2)


def test_files_are_asked_for_once_each_and_only_after_the_checks():
    assert plan("spring", "a.md", "--file", "b.md", "--file=a.md", "--out", "c.md")[0] == Need(("a.md", "b.md"))
    assert plan("spring", "a.md", "--where", "far")[0] == Exit(2)
    assert answer(WRITER, *CAMPAIGNS, "plan-save", "spring", "a.md")[0] == Exit(2)
    assert plan("spring", "a.md", files={"a.md": FilePart(data=b"x")})[0] == Exit(0)
    assert plan("spring", "a.md", files={"a.md": FilePart(missing=True)})[0] == Exit(0)


def test_the_first_positional_of_a_file_rule_and_stdin_are_no_files():
    assert plan("spring", "-", "--file", "-", "--file=-")[0] == Exit(0)
    assert not any(isinstance(token, table.FileArg) for token in ran[0].argv)


@pytest.mark.parametrize("path", ["", "a\nb", "a\x1b[0m"])
def test_strange_file_names_are_refused(path):
    assert plan(f"--file={path}")[0] == Exit(2)


def test_paths_are_marked_where_they_stand():
    plan("a.md", "a.md", "--file=a.md", files={"a.md": FilePart(data=b"x")})
    marked = [(i, token.path, token.prefix) for i, token in enumerate(ran[0].argv) if isinstance(token, table.FileArg)]
    assert marked == [(4, "a.md", ""), (5, "a.md", "--file=")]


def test_role_comes_before_everything_else():
    end, text = answer(WRITER, *CAMPAIGNS, "plan-save", "--nope")
    assert end == Exit(2) and "isn't one of your commands" in text


@pytest.mark.parametrize("who", [caller(turn="oma"), caller(turn="schedule"), caller(turn="task", task_id="t_9")])
def test_owner_turn(who):
    end, text = answer(who, *CAMPAIGNS, "answer", "t_1")
    assert end == Exit(2) and "chat with the owner" in text
    assert answer(OWNER, *CAMPAIGNS, "answer", "t_1")[0] == Exit(0)


@pytest.mark.parametrize("command", ["answer", "delete"])
def test_a_subagent_has_no_owner_and_asks_for_no_approval(command, monkeypatch):
    end, text = answer(caller(subagent=True), *CAMPAIGNS, command, "spring")
    assert end == Exit(2) and "subagent" in text


def test_approval_waits_and_then_runs_the_saved_request(monkeypatch, fake_list):
    asked = []
    monkeypatch.setattr(table, "_approvals", lambda: SimpleNamespace(
        ask=lambda *given: asked.append(given) or SimpleNamespace(id="a1")))
    monkeypatch.setattr(table, "_summaries", lambda: {
        (*CAMPAIGNS, "delete"): lambda who, args: f"Delete {args.positionals[0]} and all its work"})
    end, text = answer(OWNER, *CAMPAIGNS, "delete", "spring")
    assert end == Exit(75) and "oma approval show a1" in text and "Delete spring and all its work" in text
    assert not ran and len(asked) == 1
    later = list(table.run_approved(caller(turn="oma"), request(*CAMPAIGNS, "delete", "spring")))
    assert later[-1] == Exit(0) and len(ran) == 1
    assert list(table.run_approved(LEAD, request(*CAMPAIGNS, "delete", "spring")))[-1] == Exit(2)
    assert fake_list == ["exit 75", "exit 0", "refused 2"]


def test_help_lists_the_callers_commands_of_an_area():
    end, text = answer(OWNER, "kanban", "--help")
    assert end == Exit(0) and "hermes kanban show  Show a card" in text and "config" not in text
    end, text = answer(WRITER, "--help")
    assert end == Exit(0) and "plan-save" not in text
    assert answer(OWNER, "nope", "--help")[0] == Exit(2)


def test_help_of_a_command_never_runs_it(monkeypatch):
    end, text = answer(caller(turn="schedule"), *CAMPAIGNS, "delete", "spring", "--help")
    assert end == Exit(0) and "Delete a campaign" in text and not ran
    assert answer(WRITER, *CAMPAIGNS, "delete", "--help")[0] == Exit(2)
    asked = []
    monkeypatch.setattr("hermes_cli.oma_broker.runner.run_hermes", lambda who, sent, argv: asked.append(argv) or iter([Exit(0)]))
    assert answer(OWNER, "kanban", "show", "t_1", "-h")[0] == Exit(0)
    assert asked == [("kanban", "show", "--help")] and not ran


@pytest.mark.parametrize("error", [RuntimeError("key=secret"), SystemExit("key=secret")])
def test_a_broken_handler_gives_nothing_away(monkeypatch, fake_list, error):
    def broken(who, request):
        raise error
        yield

    monkeypatch.setattr(table, "all_rules", lambda: (Rule("hermes", ("x",), broken, table.everyone),))
    end, text = answer(OWNER, "x")
    assert end == Exit(70) and "secret" not in text and fake_list == ["failed"]


def test_leaving_early_stops_the_handler(monkeypatch, fake_list):
    stopped = []

    def slow(who, request):
        try:
            yield Output("stdout", b"")
            yield Exit(0)
        finally:
            stopped.append(True)

    monkeypatch.setattr(table, "all_rules", lambda: (Rule("hermes", ("x",), slow, table.everyone),))
    events = table.run(OWNER, request("x"))
    next(events)
    events.close()
    assert stopped == [True] and fake_list == ["stopped"]


def test_two_rules_with_the_same_words_pick_the_callers(monkeypatch):
    rules = (Rule("hermes", ("x",), handler, table.roles("default"), positionals=1),
             Rule("hermes", ("x",), handler, table.agent_roles("orchestrator")))
    monkeypatch.setattr(table, "all_rules", lambda: rules)
    assert table.find(request("x"), LEAD)[0] is rules[1]
    assert answer(OWNER, "x", "one")[0] == Exit(0)
    assert answer(LEAD, "x", "one")[0] == Exit(2)


_TOKENS = st.sampled_from(["--file", "--file=a b", "--fil=a", "--fil=a b", "--fil", "--json", "--js", "--json=1", "-n", "-n5", "-n=5",
                           "-n 5", "- a", "-", "--", "-- a", "-5", "-5 a", "a", "a b", "", "--file=", "--x y", "-j", "-jn5", "--file a"])


@given(st.lists(_TOKENS, max_size=6))
def test_never_reads_a_command_differently_from_argparse(tokens):
    """What the broker accepts, the real command must read the same way: else a check looks at the wrong value."""
    parser = argparse.ArgumentParser(exit_on_error=False)
    parser.add_argument("--file", action="append")
    parser.add_argument("-n", action="append")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("rest", nargs="*")
    rule = Rule("hermes", ("x",), handler, table.everyone, options=frozenset({"--file", "--json", "-n"}),
                values=frozenset({"--file", "-n"}), positionals=None)
    try:
        ours = table._parse(rule, ["x", *tokens], [0]).args
    except Refused:
        return
    try:
        theirs = parser.parse_args(tokens)
    except (argparse.ArgumentError, SystemExit):
        return  # the real command says itself what is wrong, and does nothing
    assert (list(ours.values("--file")), list(ours.values("-n")), ours.has("--json"), list(ours.positionals)) == (
        theirs.file or [], theirs.n or [], theirs.json, theirs.rest)
