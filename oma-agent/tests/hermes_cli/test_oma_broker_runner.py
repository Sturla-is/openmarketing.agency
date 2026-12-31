"""The broker runs the real command as the caller, on copies of the caller's files, with nothing of its own passed on."""

import json
import os
from pathlib import Path
import signal
import sys

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli.oma_broker import caller_env, runner
from hermes_cli.oma_broker.protocol import Caller, Exit, FilePart, Output, Refused, Request, Session, WriteFile
from hermes_cli.oma_broker.table import FileArg, OutputArg
from tests.waiting import wait_until


@pytest.fixture
def root(tmp_path, monkeypatch):
    home = tmp_path / ".hermes"
    (home / "profiles" / "spring__analyst").mkdir(parents=True)
    (home / "config.yaml").write_text("{}\n")
    (home / "profiles" / "spring__analyst" / "config.yaml").write_text("{}\n")
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("OMA_BROKER_DIR", str(tmp_path / "broker"))
    (tmp_path / "broker").mkdir()
    return home


def caller(root, *, campaign=False, turn="owner", **extra):
    name = "spring__analyst" if campaign else "default"
    home = root / "profiles" / name if campaign else root
    return Caller(Session("s1", name, home, "campaign" if campaign else "default", "spring" if campaign else None,
                          "analyst" if campaign else None, "chat1"), turn, "p1", **extra)


@pytest.fixture
def script(monkeypatch):
    """Stand in for ``hermes`` with a few lines of Python."""
    def use(code):
        monkeypatch.setattr(runner, "_hermes", lambda argv, module="": [sys.executable, "-c", code, *argv])
    return use


def run(who, *argv, stdin=b"", files=None, **extra):
    request = Request("hermes", tuple(map(str, argv)), "/work", stdin=stdin, files=files or {})
    return [event for event in runner.run_hermes(who, request, argv, **extra)
            if not (isinstance(event, Output) and not event.data)]


def out(events, stream="stdout"):
    return b"".join(event.data for event in events if isinstance(event, Output) and event.stream == stream).decode()


def test_real_exit_code_stdin_and_both_streams(root, script):
    script("import sys; sys.stdout.write(sys.stdin.read().upper()); sys.stderr.write('oh'); sys.exit(7)")
    events = run(caller(root), "x", stdin="grüezi".encode())
    assert (out(events), out(events, "stderr"), events[-1]) == ("GRÜEZI", "oh", Exit(7))


def test_a_command_ended_by_a_signal(root, script):
    script("import os; os.kill(os.getpid(), 9)")
    assert run(caller(root), "x")[-1] == Exit(128 + signal.SIGKILL)


def test_output_arrives_while_the_command_runs(root, script, tmp_path):
    go = tmp_path / "go"
    script(f"import os,time\nprint('first', flush=True)\nwhile not os.path.exists({str(go)!r}): time.sleep(0.01)\nprint('last')")
    events = runner.run_hermes(caller(root), Request("hermes", ("x",), "/work"), ("x",))
    assert next(event for event in events if event.data).data == b"first\n"
    go.touch()
    assert [event for event in events if event != Output("stdout", b"")] == [Output("stdout", b"last\n"), Exit(0)]


def test_files_are_copies_and_their_own_names_come_back(root, script):
    script("import json,pathlib,sys\np=pathlib.Path(sys.argv[3])\nprint(p.read_text(), p, p.resolve())\n"
           "print(json.dumps(str(p)))\nprint(sys.argv[4], pathlib.Path(sys.argv[5]).exists(), pathlib.Path.cwd())")
    events = run(caller(root), FileArg("../notes/plan é.md"), "../notes/plan é.md", FileArg("gone.md"),
                 files={"../notes/plan é.md": FilePart(data=b"hello"), "gone.md": FilePart(missing=True)})
    first, second, third = out(events).splitlines()
    assert first == "hello ../notes/plan é.md ../notes/plan é.md"
    assert json.loads(second) == "../notes/plan é.md"
    assert third == "../notes/plan é.md False /work"


def test_only_marked_arguments_are_swapped(root, script):
    script("import sys; print(sys.argv[3:])")
    events = run(caller(root), "--title", "a.md", FileArg("a.md", "--file="), files={"a.md": FilePart(data=b"x")})
    assert out(events).strip() == "['--title', 'a.md', '--file=a.md']"


def test_a_name_cut_in_two_by_the_output(root, script):
    script("import sys\nfor c in sys.argv[3] + '|':\n sys.stdout.write(c); sys.stdout.flush()")
    assert out(run(caller(root), FileArg("a/b.md"), files={"a/b.md": FilePart(data=b"")})) == "a/b.md|"


def test_folders_and_results(root, script):
    script("import pathlib,sys\ns,o,d=map(pathlib.Path,sys.argv[3:])\no.write_bytes(b''.join(sorted(p.read_bytes() for p in "
           "s.rglob('*') if p.is_file())))\n(d/'sub').mkdir(parents=True)\n(d/'sub'/'r.txt').write_text('r')\n"
           "(d/'link').symlink_to('/etc/hosts')\nprint(s.name)")
    events = run(caller(root), FileArg("site/"), OutputArg("out.bin"), OutputArg("made"),
                 files={"site/": FilePart(entries={"a.txt": b"1", "deep/b.txt": b"2"})})
    assert [event for event in events if isinstance(event, WriteFile)] == [
        WriteFile("out.bin", b"12"), WriteFile("made/sub/r.txt", b"r")]
    assert out(events) == "site\n"


def test_an_output_that_is_a_link_gives_nothing(root, script):
    script("import os,sys; os.symlink('/etc/hosts', sys.argv[3])")
    assert run(caller(root), OutputArg("out.txt")) == [Exit(0)]


@pytest.mark.parametrize("name", ["../up", "/etc/x", "a//b", "a/../../b", "", ".", "a/", "a\0b"])
def test_folder_entries_stay_inside(root, script, name):
    script("print('ran')")
    with pytest.raises(Refused):
        run(caller(root), FileArg("site"), files={"site": FilePart(entries={name: b"x"})})


def test_folder_entries_that_collide(root, script):
    script("print('ran')")
    with pytest.raises(Refused):
        run(caller(root), FileArg("site"), files={"site": FilePart(entries={"a": b"x", "a/b": b"y"})})


def test_nothing_is_left_behind(root, script, tmp_path):
    script("print('ran')")
    run(caller(root), FileArg("a.md"), files={"a.md": FilePart(data=b"x")})
    runs = tmp_path / "broker" / "runs"
    assert list(runs.iterdir()) == [] and runs.stat().st_mode & 0o077 == 0
    (runs / "oma-run-old").mkdir()
    runner.remove_leftovers()
    assert list(runs.iterdir()) == []


def test_time_limit(root, script):
    script("import time; print('on', flush=True); time.sleep(60)")
    events = run(caller(root), "x", timeout=1)
    assert events[-1] == Exit(124) and "after 1 seconds" in out(events, "stderr")


def test_output_limit(root, script, monkeypatch):
    monkeypatch.setattr(runner, "MAX_OUTPUT", 100_000)
    script("while True: print('x' * 1000)")
    events = run(caller(root), "x")
    assert events[-1] == Exit(1) and "too much" in out(events, "stderr") and len(out(events)) <= 100_000


def _alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


@pytest.mark.parametrize("leaves", [True, False])
def test_no_process_outlives_the_command(root, script, leaves):
    """The caller goes away, or the command ends and leaves a child that ignores a polite stop."""
    script("import subprocess,sys,time\nc=subprocess.Popen([sys.executable,'-c','import signal,time; "
           "signal.signal(signal.SIGTERM, signal.SIG_IGN); print(1, flush=True); time.sleep(60)'], stdout=subprocess.PIPE)\n"
           f"c.stdout.readline()\nprint(c.pid, flush=True)\nif {leaves}: time.sleep(60)")
    events = runner.run_hermes(caller(root), Request("hermes", ("x",), "/work"), ("x",))
    child = int(next(event for event in events if event.data).data)
    if leaves:
        events.close()
    else:
        assert list(events)[-1] == Exit(0)
    wait_until(lambda: not _alive(child), timeout=10)


def test_a_quiet_command_lets_the_server_look_up(root, script):
    script("import time; time.sleep(60)")
    events = runner.run_hermes(caller(root), Request("hermes", ("x",), "/work"), ("x",))
    assert next(events) == Output("stdout", b"")
    events.close()


# ---------------------------------------------------------------------------- the environment

def test_nothing_of_the_brokers_own_environment(root, script, monkeypatch):
    for name in ("OPENAI_API_KEY", "OMA_BROKER_HOST_KEY_FILE", "OMA_PASS", "HERMES_DASHBOARD_SESSION_TOKEN", "PYTHONPATH",
                 "HERMES_KANBAN_TASK", "HERMES_SESSION_CHAT_ID", "OMA_APP_MANAGER_RECOVERY_KEY_FILE", "SOME_TOKEN"):
        monkeypatch.setenv(name, "leak")
    monkeypatch.setenv("OMA_SESSION_SANDBOX", "required")
    script("import json,os; print(json.dumps(dict(os.environ)))")
    seen = json.loads(out(run(caller(root, campaign=True), "x", env={"EXTRA": "1"})))
    assert "leak" not in seen.values()
    assert seen["HERMES_HOME"] == str(root / "profiles" / "spring__analyst")
    assert (seen["OMA_SESSION_SANDBOX"], seen["EXTRA"]) == ("required", "1")


@pytest.mark.parametrize("value", [None, "1"])
def test_a_command_knows_that_it_runs_on_the_owners_computer(root, monkeypatch, value):
    for name in ("OMA_DESKTOP", "OMA_DESKTOP_STATE_DIR"):
        monkeypatch.delenv(name, raising=False)
        if value:
            monkeypatch.setenv(name, value)
    env = caller_env.environment(caller(root), None)
    assert env.get("OMA_DESKTOP") == env.get("OMA_DESKTOP_STATE_DIR") == value


def guard(monkeypatch, env):
    """What the owner guard answers inside the command."""
    from hermes_cli.oma_campaigns.owner_posts import owner_chat_actor
    for name in list(os.environ):
        if name.startswith("HERMES_"):
            monkeypatch.delenv(name)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    return owner_chat_actor()


def test_the_owner_guard_reads_the_pass(root, monkeypatch):
    env = caller_env.environment(caller(root, actor="Ana (Berlin) (telegram)"), None)
    assert guard(monkeypatch, env) == "Ana (Berlin) (telegram)"
    env = caller_env.environment(caller(root), None)
    assert guard(monkeypatch, env) == "Owner (console)"


@pytest.mark.parametrize("extra", [{"turn": "oma"}, {"turn": "schedule"}, {"subagent": True}])
def test_the_owner_guard_refuses_other_turns(root, monkeypatch, extra):
    env = caller_env.environment(caller(root, **extra), None)
    with pytest.raises(ValueError):
        guard(monkeypatch, env)


@pytest.fixture
def card(root):
    kb.create_board("spring")
    kb.create_board("autumn")
    with kb.scoped_current_board("spring"):
        kb.init_db()
        from hermes_cli.kanban_db_connect import connect_closing
        with connect_closing() as conn:
            return kb.create_task(conn, title="Numbers", assignee="spring__analyst", created_by="user")


def test_a_cards_worker_keeps_its_board_and_the_write_fence(root, card, monkeypatch):
    env = caller_env.environment(caller(root, campaign=True, turn="task", task_id=card), None)
    assert env["HERMES_KANBAN_TASK"] == card and env["HERMES_KANBAN_BOARD"] == "spring"
    assert Path(env["HERMES_KANBAN_DB"]) == (root / "kanban/boards/spring/kanban.db").resolve()
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    from agent import delegation_context as guards
    assert guards.kanban_path_is_fenced(env["HERMES_KANBAN_DB"])
    assert guards.explicit_board_intent_is_pinned()
    assert kb.kanban_db_path(board="autumn") == Path(env["HERMES_KANBAN_DB"])


def test_a_card_of_someone_else_is_refused(root, card):
    with pytest.raises(Refused):
        caller_env.environment(caller(root, turn="task", task_id=card), None)
    with pytest.raises(Refused):
        caller_env.environment(caller(root, campaign=True, turn="task", task_id="t_none"), None)


def test_a_subagent_is_fenced_from_every_board(root, card, monkeypatch):
    env = caller_env.environment(caller(root, campaign=True, turn="oma", subagent=True), None)
    assert "HERMES_KANBAN_TASK" not in env
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    from agent.delegation_context import is_dispatcher_owned_worker_context, kanban_path_is_fenced
    assert not is_dispatcher_owned_worker_context()
    assert kanban_path_is_fenced(root / "kanban/boards/autumn/kanban.db")


def test_the_chat_of_the_session_comes_from_its_own_record(root):
    from persistence.conversation.sessions import NewSession
    from persistence_assembly import open_persistence, profile_scope
    with open_persistence(profile_scope(home=root)) as store:
        store.sessions.create(NewSession("chat1", "telegram", chat_id="42"))
    env = caller_env.environment(caller(root, actor="Ana (telegram)"), None)
    assert (env["HERMES_SESSION_PLATFORM"], env["HERMES_SESSION_CHAT_ID"]) == ("telegram", "42")
    assert "HERMES_SESSION_CHAT_ID" not in caller_env.environment(caller(root, turn="schedule"), None)


# ---------------------------------------------------------------------------- the real hermes

def test_real_commands_run_in_the_callers_home(root):
    who = caller(root, campaign=True)
    assert out(run(who, "config", "path")).strip() == str(who.session.home / "config.yaml")
    assert out(run(who, "-p", "default", "config", "path")).strip() == str(root / "config.yaml")


def test_each_kind_of_install_uses_its_own_launcher(root, monkeypatch, tmp_path):
    from hermes_cli import _launchers, _startup_fast
    from pm import environments

    def first(module="hermes_cli.main"):
        return runner._hermes(["kanban", "list"], module)

    # A checkout whose home has no packages: with those of this process, also when nobody says where they are.
    assert first()[0] == sys.executable
    monkeypatch.setattr(environments, "committed_venv", lambda path: tmp_path)
    monkeypatch.setattr(_launchers, "resolve_store_python", lambda path: tmp_path)
    assert first() == [str(Path(_startup_fast.project_root_str()) / ".hermes/bin/hermes"), "kanban", "list"]
    # A release, which is also what `make dev` runs.
    code = tmp_path / "release" / "oma-agent"
    (tmp_path / "release" / "bin").mkdir(parents=True)
    code.mkdir()
    launcher = tmp_path / "release" / "bin" / "hermes"
    launcher.touch()
    (tmp_path / "release" / "manifest.json").write_text(
        json.dumps({"repo": "oma-agent", "runtime": {"commands": {"hermes": "bin/hermes"}}}))
    monkeypatch.setattr(_startup_fast, "project_root_str", lambda: str(code))
    assert first() == [str(launcher.resolve()), "kanban", "list"]
    assert first("hermes_cli.oma_campaigns")[1:3] == ["--run-module", "hermes_cli.oma_campaigns"]


def test_a_saved_active_profile_does_not_change_who_runs(root):
    (root / "active_profile").write_text("spring__analyst")
    assert out(run(caller(root), "config", "path")).strip() == str(root / "config.yaml")


def test_real_module_with_stdin_and_the_real_guard(root):
    note = ("--run-module", "hermes_cli.oma_workspace.preferences", "note")
    events = run(caller(root, actor="Ana (telegram)"), *note, stdin=b"Short answers")
    assert events[-1] == Exit(0), out(events, "stderr")
    assert json.loads(out(events))["notes"][0]["said"] == "Short answers"
    events = run(caller(root, turn="oma"), *note, stdin=b"No")
    assert events[-1] == Exit(1) and "Only the default agent" in out(events, "stderr")


def test_a_real_worker_cannot_change_kanban(root, card):
    who = caller(root, campaign=True, turn="task", task_id=card)
    assert "Numbers" in out(run(who, "kanban", "show", card))
    events = run(who, "kanban", "comment", card, "hello")
    assert events[-1].code != 0 and "cannot mutate" in out(events, "stderr")
