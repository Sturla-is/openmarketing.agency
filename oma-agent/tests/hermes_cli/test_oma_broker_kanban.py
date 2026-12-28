"""Kanban through the broker: own board, own card, and nothing for a subagent. The helpers here serve the other
``test_oma_broker_*`` files of the same commands."""

import argparse
import json
from types import SimpleNamespace

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_boards import create_board
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.kanban_parser import build_parser
from hermes_cli.oma_broker import audit, runner, table
from hermes_cli.oma_broker.commands import kanban, schedules, settings, workspace
from hermes_cli.oma_broker.protocol import Caller, Exit, FilePart, Need, Output, Request, Session

AREAS = {"kanban": kanban, "schedules": schedules, "settings": settings, "workspace": workspace}


@pytest.fixture
def root(tmp_path, monkeypatch):
    """An OMA home with two campaigns, and the rules of these four areas alone."""
    home = (tmp_path / ".hermes").resolve()
    for profile in ("spring__orchestrator", "spring__writer", "autumn__writer", "maintenance"):
        (home / "profiles" / profile).mkdir(parents=True)
        (home / "profiles" / profile / "config.yaml").write_text("{}\n")
    (home / "config.yaml").write_text("{}\n")
    (tmp_path / "broker").mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("OMA_BROKER_DIR", str(tmp_path / "broker"))
    monkeypatch.setattr(table, "all_rules", lambda: tuple(rule for area in AREAS.values() for rule in area.rules()))
    monkeypatch.setattr(audit, "log", lambda *args, **kwargs: None)
    return home


@pytest.fixture
def ran(root, monkeypatch):
    """What would reach the real ``hermes``, without starting it."""
    calls = []

    def fake(caller, request, argv, *, files=None, env=None, timeout=None):
        calls.append(SimpleNamespace(argv=[str(token) for token in argv], env=dict(env or {}), timeout=timeout))
        yield Exit(0)

    for module in (runner, kanban, schedules, workspace):
        monkeypatch.setattr(module, "run_hermes", fake)
    return calls


def who(root, role="default", *, turn=None, **extra):
    """``default``, ``maintenance`` or a campaign agent such as ``spring__writer``."""
    campaign, _, agent_role = role.partition("__")
    home = root if role == "default" else root / "profiles" / role
    kind = "campaign" if agent_role else role
    session = Session("s1", role, home, kind, campaign if agent_role else None, agent_role or None, "chat1")
    turn = turn or ("task" if extra.get("task_id") else "owner" if role == "default" else "oma")
    return Caller(session, turn, "p1", **extra)


def ask(caller, *argv, files=None, stdin=b""):
    """The answer to one command: its last event, stdout and stderr."""
    request = Request("hermes", tuple(map(str, argv)), "/work", stdin=stdin,
                      files={name: FilePart(data=data) for name, data in (files or {}).items()})
    events = list(table.run(caller, request))
    text = {stream: b"".join(event.data for event in events if isinstance(event, Output) and event.stream == stream).decode()
            for stream in ("stdout", "stderr")}
    return SimpleNamespace(last=events[-1], out=text["stdout"], err=text["stderr"])


def refused(answer, *words):
    assert answer.last == Exit(2), answer
    assert all(word in answer.err for word in words), answer.err
    return True


def leaves(parser, words=()):
    """Every command of an argparse tree, aliases too, with its own parser."""
    group = next((action for action in parser._actions if isinstance(action, argparse._SubParsersAction)), None)
    if group is None:
        return {words: parser}
    return {name: leaf for word, child in group.choices.items() for name, leaf in leaves(child, (*words, word)).items()}


def options_of(parser):
    """Every option of a real command, and whether it takes a value."""
    return {name: action.nargs != 0 for action in parser._actions for name in action.option_strings
            if name not in ("-h", "--help")}


def fits_the_real_command(rule, parser, **also):
    """The broker's rule names only real options, and agrees with argparse on which take a value."""
    real = options_of(parser) | also
    for name in table._options(rule):
        assert name in real, f"{table.name_of(rule)} has no {name}"
        assert real[name] == table._takes_value(rule, name), f"{table.name_of(rule)} {name}"
    return True


@pytest.fixture(scope="module")
def commands():
    parser = argparse.ArgumentParser()
    return leaves(build_parser(parser.add_subparsers()))


def test_every_subcommand_is_listed_or_refused_on_purpose(commands):
    listed = {rule.words[1:]: rule for rule in kanban.rules()}
    aliases = {("boards", "new"): "create", ("boards", "remove"): "rm", ("boards", "delete"): "rm", ("boards", "use"): "switch"}
    left = {words for words in commands if words not in listed and words not in kanban.REFUSED and words not in aliases}
    assert not left
    assert not set(listed) & set(kanban.REFUSED)
    assert set(kanban.REFUSED) <= set(commands)
    for words, rule in listed.items():
        assert fits_the_real_command(rule, commands[words], **{"--board": True})


@pytest.mark.parametrize("words", sorted(kanban.REFUSED), ids=" ".join)
def test_board_administration_is_refused_for_everyone(root, ran, words):
    for role in ("default", "maintenance", "spring__orchestrator"):
        refused(ask(who(root, role), "kanban", *words, "x"))
    assert not ran


def test_each_agent_gets_its_own_board(root, ran):
    for role, board in (("spring__writer", "campaign-spring"), ("maintenance", "maintenance"), ("default", "default")):
        assert ask(who(root, role), "kanban", "list", "--json").last == Exit(0)
        assert ran[-1].argv == ["kanban", "--board", board, "list", "--json"]
        assert ran[-1].env == {"HERMES_KANBAN_BOARD": board}


def test_a_board_named_after_a_subcommand_is_still_a_board(root, ran):
    ask(who(root), "kanban", "--board", "create", "list")
    assert ran[-1].argv == ["kanban", "--board", "create", "list"]
    ask(who(root), "kanban", "--board=oma-onboarding", "comment", "t_1", "hello")
    assert ran[-1].argv == ["kanban", "--board=oma-onboarding", "comment", "--author", "default", "t_1", "hello"]


@pytest.mark.parametrize("role", ["spring__orchestrator", "spring__writer", "maintenance"])
@pytest.mark.parametrize("board", ["campaign-autumn", "default", "oma-onboarding", "management", "../campaign-autumn"])
def test_a_foreign_board_is_refused(root, ran, role, board):
    for command in (("list",), ("show", "t_1"), ("comment", "t_1", "hello"), ("create", "x")):
        refused(ask(who(root, role), "kanban", "--board", board, *command))
        refused(ask(who(root, role), "kanban", f"--board={board}", *command))
    assert not ran


def test_the_default_agent_reads_every_board_and_helps_a_blocked_card(root, ran):
    alone, asked = who(root, turn="oma"), who(root)
    assert ask(alone, "kanban", "--board", "campaign-spring", "show", "t_1").last == Exit(0)
    assert ask(alone, "kanban", "--board", "campaign-spring", "unblock", "t_1").last == Exit(0)
    assert ask(alone, "kanban", "--board", "campaign-spring", "comment", "t_1", "use the other tool").last == Exit(0)
    refused(ask(alone, "kanban", "--board", "campaign-spring", "archive", "t_1"), "owner")
    assert ask(asked, "kanban", "--board", "campaign-spring", "archive", "t_1").last == Exit(0)
    refused(ask(asked, "kanban", "--board", "management", "comment", "t_1", "hi"), "read")


CHANGES = [("create", "x"), ("comment", "t_1", "hello"), ("heartbeat", "t_1"), ("complete", "t_1"), ("edit", "t_1", "--title", "x"),
           ("block", "t_1", "why"), ("schedule", "t_1"), ("request-review", "t_1"), ("request-changes", "t_1", "why"),
           ("link", "t_2", "t_1"), ("unlink", "t_2", "t_1"), ("unblock", "t_1"), ("assign", "t_1", "none"),
           ("reassign", "t_1", "none"), ("reclaim", "t_1"), ("set-model", "t_1", "none"), ("promote", "t_1"),
           ("reopen-review", "t_1"), ("archive", "t_1"), ("attach-rm", "3"), ("specify", "t_1"), ("attach", "t_1", "a.md"),
           ("swarm", "goal", "--worker", "none:x", "--verifier", "none", "--synthesizer", "none")]
ROUTES = {"unlink", "unblock", "assign", "reassign", "reclaim", "set-model", "promote", "reopen-review", "archive", "attach-rm",
          "specify", "swarm"}


def test_the_changing_commands_are_all_tested_here():
    reads = {rule.words[1] for rule in kanban._reads()}
    assert {command[0] for command in CHANGES} == {rule.words[1] for rule in kanban.rules()} - reads


@pytest.mark.parametrize("command", CHANGES, ids=lambda command: command[0])
def test_a_subagent_changes_nothing(root, ran, command):
    for role in ("default", "spring__orchestrator"):
        refused(ask(who(root, role, subagent=True), "kanban", *command, files={"a.md": b"x"}), "subagent")
        refused(ask(who(root, role, subagent=True, task_id="t_1"), "kanban", *command, files={"a.md": b"x"}), "subagent")
    assert not ran
    assert ask(who(root, "spring__writer", subagent=True), "kanban", "show", "t_1").last == Exit(0)


@pytest.mark.parametrize("command", CHANGES, ids=lambda command: command[0])
def test_a_cards_worker_changes_only_its_own_card(root, ran, command):
    own, other = who(root, "spring__writer", task_id="t_1"), who(root, "spring__writer", task_id="t_9")
    files = {"a.md": b"x"}
    if command[0] in ROUTES:
        refused(ask(own, "kanban", *command), "t_1")
        assert not ran
        return
    assert ask(own, "kanban", *command, files=files).last == Exit(0)
    assert "--board" not in ran[-1].argv and not ran[-1].env, "the runner names the board of its card"
    foreign = ask(other, "kanban", *command, files=files)
    assert foreign.last == Exit(0) if command[0] in ("create", "comment") else refused(foreign, "t_9", "t_1")


def test_a_worker_cant_slip_in_another_card_or_force(root, ran):
    worker = who(root, "spring__writer", task_id="t_1")
    refused(ask(worker, "kanban", "block", "t_1", "why", "--ids", "t_1", "t_2"), "t_2")
    refused(ask(worker, "kanban", "complete", "t_1", "t_2"), "t_2")
    refused(ask(worker, "kanban", "complete", "t_1", "--force"))
    refused(ask(worker, "kanban", "log", "../../../.env"))
    assert not ran


def test_nobody_signs_as_someone_else(root, ran):
    lead = who(root, "spring__orchestrator")
    refused(ask(lead, "kanban", "comment", "t_1", "go", "--author", "Ana (owner)"), "--author")
    refused(ask(lead, "kanban", "create", "x", "--created-by=user"), "--created-by")
    ask(lead, "kanban", "create", "x")
    assert ran[-1].argv[3:] == ["create", "--created-by", "spring__orchestrator", "x"]
    ask(lead, "kanban", "comment", "t_1", "--author", "spring__orchestrator", "--", "--author")
    assert ran[-1].argv[3:] == ["comment", "t_1", "--author", "spring__orchestrator", "--", "--author"]


def test_cards_stay_within_the_team(root, ran):
    lead = who(root, "spring__orchestrator")
    for name in ("autumn__writer", "default", "maintenance", "springtime__writer"):
        refused(ask(lead, "kanban", "create", "x", "--assignee", name), "spring__")
        refused(ask(lead, "kanban", "assign", "t_1", name), "spring__")
        refused(ask(lead, "kanban", "request-review", "t_1", "--reviewer", name), "spring__")
        refused(ask(lead, "kanban", "swarm", "g", "--verifier", "none", "--synthesizer", "none", "--worker", f"{name}:x"))
    assert not ran
    assert ask(lead, "kanban", "create", "x", "--assignee", "Spring__Writer").last == Exit(0)
    assert ask(who(root), "kanban", "create", "x", "--assignee", "maintenance").last == Exit(0)
    refused(ask(who(root), "kanban", "create", "x", "--assignee", "spring__writer"), "campaign-spring")


def test_a_card_works_in_its_own_new_folder(root, ran):
    lead = who(root, "spring__orchestrator")
    assert ask(lead, "kanban", "create", "x", "--workspace", "scratch").last == Exit(0)
    for value in (f"dir:{root}/oma/campaigns/autumn", f"dir:{root}", "dir:/etc", "worktree", f"worktree:{root}/x"):
        refused(ask(lead, "kanban", "create", "x", "--workspace", value))
    refused(ask(lead, "kanban", "create", "x", "--project", "p"), "--project")
    refused(ask(lead, "kanban", "create", "x", "--branch", "b"), "--branch")


def test_files_arrive_as_contents(root, ran):
    lead = who(root, "spring__orchestrator")
    assert ask(lead, "kanban", "attach", "t_1", "../notes/a.md").last == Need(("../notes/a.md",))
    assert ask(lead, "kanban", "create", "x", "--body-file", "/etc/passwd").last == Need(("/etc/passwd",))
    assert ask(lead, "kanban", "create", "x", "--body-file", "-", stdin=b"text").last == Exit(0)


def test_the_default_agent_only_looks_at_what_would_start(root, ran):
    refused(ask(who(root), "-p", "default", "kanban", "--board", "oma-onboarding", "dispatch"), "gateway")
    assert ask(who(root), "kanban", "--board", "oma-onboarding", "dispatch", "--dry-run").last == Exit(0)
    refused(ask(who(root, "spring__orchestrator"), "kanban", "dispatch", "--dry-run"))


def test_following_a_card_ends(root, ran):
    ask(who(root, "spring__writer"), "kanban", "tail", "t_1")
    assert ran[-1].timeout == 600


def test_the_real_command(root):
    """A card with its file, made by the lead, seen by its team and by nobody else."""
    for name in ("campaign-spring", "campaign-autumn"):
        create_board(name)
    lead, other = who(root, "spring__orchestrator"), who(root, "autumn__writer")
    made = ask(lead, "kanban", "create", "Write the post", "--body-file", "brief.md", "--assignee", "spring__writer", "--json",
               files={"brief.md": b"Two paragraphs."})
    assert made.last == Exit(0), made.err
    card = json.loads(made.out)
    assert (card["assignee"], card["created_by"], card["body"]) == ("spring__writer", "spring__orchestrator", "Two paragraphs.")
    added = ask(lead, "kanban", "attach", card["id"], "notes/a.md", files={"notes/a.md": b"abc"})
    assert added.last == Exit(0) and "a.md" in added.out, added.err
    with connect_closing(board="campaign-spring") as conn:
        assert [(file.filename, file.uploaded_by) for file in kb.list_attachments(conn, card["id"])] == [
            ("a.md", "spring__orchestrator")]
    # A worker's terminal stays fenced, as today: it finishes its card with its Kanban tools.
    worker = who(root, "spring__writer", task_id=card["id"])
    assert card["id"] in ask(worker, "kanban", "show", card["id"]).out
    assert ask(worker, "kanban", "comment", card["id"], "done").last == Exit(1)
    foreign = ask(other, "kanban", "show", card["id"])
    assert foreign.last == Exit(1) and "no such task" in foreign.err
