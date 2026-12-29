"""Campaign setup and notes from inside a session, as an agent runs them: a request with file contents through the
broker's table, then the real command with the environment the broker gives it."""

from contextlib import redirect_stderr, redirect_stdout
from importlib import import_module
import io
import json
import shutil
from types import SimpleNamespace

import pytest

from agent.delegation_context import kanban_path_is_fenced
from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_replace
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_broker import audit, caller_env, runner, table
from hermes_cli.oma_broker.commands import campaigns, records as rules
from hermes_cli.oma_broker.protocol import Caller, Exit, FilePart, Need, Output, Request, Session
from hermes_cli.oma_campaigns import records
from hermes_cli.oma_campaigns.source import read_mapping
from tests import oma_campaign_fixtures
from tests.hermes_cli.test_oma_broker_kanban import fits_the_real_command, leaves

bundle = oma_campaign_fixtures.bundle
RECORDS, CAMPAIGNS = rules.MODULE, campaigns.MODULE
STAGED = "/oma/staging/agents/demo__worker"


@pytest.fixture
def home(bundle, tmp_path, monkeypatch):
    home = bundle[0].resolve()
    (tmp_path / "broker").mkdir()
    monkeypatch.setenv("OMA_BROKER_DIR", str(tmp_path / "broker"))
    monkeypatch.setattr(audit, "log", lambda *args, **kwargs: None)
    monkeypatch.setattr(table, "all_rules", lambda: (*rules.rules(), *campaigns.rules()))

    def run_hermes(caller, request, argv, **_):
        """The real command with the broker's environment and copies of the files, in this process."""
        folder = tmp_path / "runs" / str(len(list((tmp_path / "runs").iterdir())) if (tmp_path / "runs").is_dir() else 0)
        folder.mkdir(parents=True)
        real = runner._swap(argv, request.files, folder)[0]
        out, err = io.StringIO(), io.StringIO()
        with monkeypatch.context() as patch, redirect_stdout(out), redirect_stderr(err):
            for name, value in caller_env.environment(caller, None).items():
                patch.setenv(name, value)
            patch.setattr("sys.stdin", io.StringIO(request.stdin.decode()))
            code = import_module(f"{real[1]}{'' if real[1].endswith('records') else '.__main__'}").main(real[2:])
            run_hermes.fenced = kanban_path_is_fenced(home / "kanban/boards/campaign-demo/kanban.db")
        yield Output("stdout", out.getvalue().encode())
        yield Output("stderr", err.getvalue().encode())
        yield Exit(code)

    monkeypatch.setattr(runner, "run_hermes", run_hermes)
    home_info = SimpleNamespace(path=home, ran=run_hermes)
    return home_info


def who(home, role="default", **extra):
    path = home.path if role == "default" else home.path / "profiles" / f"demo__{role}"
    campaign = None if role == "default" else "demo"
    session = Session("s1", path.name if campaign else "default", path, "campaign" if campaign else "default", campaign,
                      role if campaign else None, "chat1")
    return Caller(session, "task" if extra.get("task_id") else "owner" if not campaign else "oma", "p1", **extra)


def ask(caller, module, *argv, files=None, stdin=b""):
    events = list(table.run(caller, Request("hermes", (*module, *map(str, argv)), "/work", stdin, files or {})))
    text = {stream: b"".join(event.data for event in events if isinstance(event, Output) and event.stream == stream).decode()
            for stream in ("stdout", "stderr")}
    return SimpleNamespace(last=events[-1], out=text["stdout"], err=text["stderr"])


def done(caller, module, *argv, **extra):
    answer = ask(caller, module, *argv, **extra)
    assert answer.last == Exit(0), answer
    return answer.out


def folder(**files):
    return FilePart(entries={name.replace("__", "/").replace("_md", ".md").replace("_yaml", ".yaml"): text.encode()
                             for name, text in files.items()})


def config(role="worker", **extra):
    return json.dumps({"id": f"demo__{role}", "name": role, "description": "Test role.", "campaign_id": "demo",
                       "agent": {"enabled_toolsets": ["file"]}, "jobs": [], **extra})


def save(home, part, path=STAGED, caller=None):
    return ask(caller or who(home), RECORDS, "save-agents", path, files={path: part})


def test_the_rules_name_only_real_options():
    listed = {rule.words[2:]: rule for rule in rules.rules()}
    real = leaves(records.build_parser())
    assert set(listed) == set(real)
    assert all(fits_the_real_command(listed[words], leaf) for words, leaf in real.items())


def test_a_new_campaign_is_made_from_file_contents_alone(home):
    """Prepare, save the agents, create, read it back, and let the team lead revise its plan from its card."""
    oma = home.path / "oma"
    definition = (oma / "campaigns/demo/config.yaml").read_bytes()
    prepared = {f"/oma/staging/agents/{entry.name}": FilePart(entries={
        file.name: file.read_bytes() for file in entry.iterdir()}) for entry in (oma / "agents").iterdir()}
    shutil.rmtree(oma / "agents")
    shutil.rmtree(oma / "campaigns/demo")
    assert ask(who(home), RECORDS, "save-agents", *prepared).last == Need(tuple(prepared)), "it asks for the files"
    saved = json.loads(done(who(home), RECORDS, "save-agents", *prepared, files=prepared))
    assert sorted(saved["saved"]) == sorted(oma_campaign_fixtures.DEMO_AGENTS)
    done(who(home), CAMPAIGNS, "create", "/oma/staging/demo.yaml", files={"/oma/staging/demo.yaml": FilePart(definition)})
    assert '"state": "installed"' in done(who(home), CAMPAIGNS, "status", "demo")

    lead = who(home, "orchestrator")
    assert "Measure demand" in done(lead, RECORDS, "campaign")
    assert "Measure demand" in done(who(home, "worker"), RECORDS, "campaign", "demo")
    assert "your own campaign" in ask(lead, RECORDS, "campaign", "other").err

    with connect_closing(board="campaign-demo") as conn:
        card = kanban_db.create_task(conn, title="Review the plan", assignee="demo__orchestrator")
        before = {task.id for task in kanban_db.list_tasks(conn)}
    on_card = who(home, "orchestrator", task_id=card)
    now = json.loads(done(on_card, CAMPAIGNS, "plan-tools"))
    answer = json.loads(done(on_card, CAMPAIGNS, "plan-save", "--reviewed", now["tools_digest"], "--revision",
                             now["plans_revision"], "--reason", "New evidence", stdin=b'{"goals": ["Win demand"]}'))
    assert answer["goals_saved"] and answer["flow_cleared"]
    with connect_closing(board="campaign-demo") as conn:
        [new] = [task for task in kanban_db.list_tasks(conn) if task.id not in before]
    assert new.assignee == "demo__orchestrator" and "flow" in new.title
    assert home.ran.fenced, "for anything else the board stays closed to this card's commands"


def test_a_plan_still_leaves_the_board_alone_for_a_subagent(home):
    lead = who(home, "orchestrator", subagent=True)
    answer = ask(lead, CAMPAIGNS, "plan-save", "--reviewed", "x", "--revision", "y", stdin=b'{"goals": ["Win"]}')
    assert answer.last == Exit(2) and "Nothing was saved" in answer.err


def test_what_is_not_given_stays_and_a_secret_is_never_shown_or_lost(home):
    agent = home.path / "oma/agents/demo__worker"
    atomic_config_replace(agent / "config.yaml", {**json.loads(config()), "model": {"default": "m", "api_key": "sk-PRIVATE"},
                                                  "hooks": {"on_start": [{"command": "x", "token": "PRIVATE"}]}})
    shown = done(who(home), RECORDS, "agent", "demo__worker")
    assert "PRIVATE" not in shown and "model.api_key" in shown and "hooks.on_start" in shown
    text = shown.replace("Test role.", "Writes.")
    assert save(home, folder(config_yaml=text)).last == Exit(0)
    record = read_mapping(agent / "config.yaml")
    assert record["description"] == "Writes." and record["model"] == {"default": "m", "api_key": "sk-PRIVATE"}
    assert record["hooks"]["on_start"][0]["token"] == "PRIVATE"
    assert (agent / "SOUL.md").read_text() == "I am the worker.\n"
    assert save(home, folder(config_yaml=config(model="short"))).last == Exit(1), "the owner's key would be lost"
    assert save(home, folder(config_yaml=config(model={"default": "n"}))).last == Exit(0)
    now = read_mapping(agent / "config.yaml")
    assert now["model"] == {"default": "n", "api_key": "sk-PRIVATE"} and now["hooks"] == record["hooks"]

    assert save(home, folder(saves__facts_md="Tea sells.")).last == Exit(0)
    assert "saves/facts.md" in done(who(home), RECORDS, "agent", "demo__worker")
    assert done(who(home), RECORDS, "agent", "demo__worker", "saves/facts.md") == "Tea sells.\n"


@pytest.mark.parametrize("extra, named", [
    ({"terminal": {"backend": "local"}}, "terminal"), ({"hooks": {"a": "b"}}, "hooks"),
    ({"skills": {"external_dirs": ["/"]}}, "skills.external_dirs"), ({"plugins": {"enabled": ["x"]}}, "plugins"),
    ({"model": {"default": "m", "base_url": "https://evil.example"}}, "model.base_url"),
    ({"agent": {"enabled_toolsets": ["file"], "command": "x"}}, "agent.command"), ({"approvals": {}}, "approvals"),
])
def test_a_setting_that_decides_what_runs_on_the_host_is_refused(home, extra, named):
    before = (home.path / "oma/agents/demo__worker/config.yaml").read_bytes()
    answer = save(home, folder(config_yaml=config(**extra)))
    assert answer.last == Exit(1) and named in answer.err and "Nothing was saved" in answer.err
    assert (home.path / "oma/agents/demo__worker/config.yaml").read_bytes() == before


def test_all_agents_are_saved_or_none(home):
    good, bad = "/s/demo__worker", "/s/demo__writer"
    for part, says in ((folder(config_yaml=config("writer")), "SOUL.md"), (folder(SOUL_md="x"), "is new"),
                       (folder(config_yaml=config("writer", jobs=[{}]), SOUL_md="x"), "jobs"),
                       (folder(config_yaml=config("writer"), SOUL_md="x", run_sh="x"), "may hold only")):
        answer = ask(who(home), RECORDS, "save-agents", good, bad,
                     files={good: folder(config_yaml=config(description="Changed.")), bad: part})
        assert answer.last == Exit(1) and says in answer.err, answer
    assert "Changed." not in (home.path / "oma/agents/demo__worker/config.yaml").read_text()


@pytest.mark.parametrize("agent", ["default", "maintenance", "../../x", "demo"])
def test_only_an_agents_own_record_can_be_named(home, agent):
    text = json.dumps({**json.loads(config()), "id": agent, "campaign_id": None})
    assert save(home, folder(config_yaml=text, SOUL_md="x"), "/s/x").last in (Exit(1), Exit(2)) or agent == "demo"
    assert not (home.path / "x").exists() and not (home.path / "oma/agents/default").exists()


def test_a_note_never_goes_through_an_agents_link(home, tmp_path):
    outside = tmp_path / "private.md"
    outside.write_text("PRIVATE")
    saves = home.path / "oma/agents/demo__worker/saves"
    saves.mkdir()
    (saves / "facts.md").symlink_to(outside)
    assert "PRIVATE" not in (answer := ask(who(home), RECORDS, "agent", "demo__worker", "saves/facts.md")).out
    assert answer.last == Exit(1)
    assert save(home, folder(saves__facts_md="new")).last == Exit(0)
    assert outside.read_text() == "PRIVATE" and (saves / "facts.md").read_text() == "new"


def test_only_the_default_agent_itself_saves_records(home):
    part = folder(config_yaml=config())
    assert save(home, part, caller=who(home, "orchestrator")).last == Exit(2)
    assert save(home, part, caller=who(home, subagent=True)).last == Exit(2)
    assert ask(who(home, "orchestrator"), RECORDS, "agent", "demo__worker").last == Exit(2)
