"""Schedules through the broker: an agent's own ones, not too often, and nothing that names a program or folder of the host."""

import argparse
import json

import pytest

from hermes_cli.oma_broker.commands import schedules
from hermes_cli.oma_broker.protocol import Exit, Need, Refused
from hermes_cli.subcommands.cron import build_cron_parser
from tests.hermes_cli.test_oma_broker_kanban import ask, fits_the_real_command, leaves, ran, refused, root, who

SCRIPT = {"check.py": b"print('ok')\n"}


def store(home, *jobs, name="jobs.json"):
    (home / "cron").mkdir(exist_ok=True)
    (home / "cron" / name).write_text(json.dumps({"jobs": list(jobs)} if name == "jobs.json" else list(jobs)))


def job(number, **extra):
    return {"id": f"{number:012x}", "name": f"job {number}", "schedule": {"kind": "interval", "minutes": 60}, "enabled": True,
            **extra}


def test_every_subcommand_is_listed_or_refused_on_purpose():
    parser = argparse.ArgumentParser()
    build_cron_parser(parser.add_subparsers(), cmd_cron=print)
    real = {words[1:]: leaf for words, leaf in leaves(parser).items()}
    listed = {rule.words[1:]: rule for rule in schedules.rules()}
    assert set(listed) | set(schedules.REFUSED) == set(real)
    assert not set(listed) & set(schedules.REFUSED)
    assert all(fits_the_real_command(rule, real[words]) for words, rule in listed.items())


@pytest.mark.parametrize("schedule", ["every 9m", "5m", "* * * * *", "*/5 * * * *", "0,5 9 * * 1", 
                                      "* 9 1 1 *", "0 9 * * * *", "0,59 * * * *"])
def test_a_schedule_that_runs_too_often_is_refused(root, ran, schedule):
    refused(ask(who(root), "cron", "create", schedule, "look"))
    refused(ask(who(root), "cron", "edit", "x", "--schedule", schedule))
    refused(ask(who(root), "cron", "edit", "x", f"--schedule={schedule}"))
    assert not ran


@pytest.mark.parametrize("schedule", ["every 10m", "2h", "in 1m", "0 9 * * *", "*/10 * * * *", "every monday 9am",
                                      "2035-01-01T09:00:00+00:00", "0 0 29 2 *"])
def test_a_slow_enough_schedule_passes(root, ran, schedule):
    assert ask(who(root), "cron", "create", schedule, "look").last == Exit(0)


def test_nonsense_is_answered_and_not_run(root):
    for schedule in ("soon", "99 99 * * *", "0 0 30 2 *", ""):
        with pytest.raises(Refused):
            schedules.check_schedule(schedule)


@pytest.mark.parametrize("extra", [("--workdir", "/etc"), ("--interpreter", "/bin/sh"), ("--model", "x"), ("--provider", "x"),
                                   ("--pin",), ("--reasoning-effort", "high"), ("--accept-hooks",), ("--interp", "/bin/sh"),
                                   ("--monitor-url", "file:///etc/passwd"), ("--skill", "../../x"), ("--name", "oma:review"),
                                   ("--deliver", "bot-chat:autumn__writer"), ("--deliver", "local,room:r1@default"),
                                   ("--failure-deliver", "bot-chat:default")])
def test_what_would_reach_the_host_or_another_agent_is_refused(root, ran, extra):
    refused(ask(who(root, "spring__writer"), "cron", "create", "2h", "look", *extra))
    refused(ask(who(root, "spring__writer"), "cron", "edit", "x", *extra))
    assert not ran


def test_own_chats_are_fine(root, ran):
    for target in ("local", "origin", "bot-chat", "bot-chat:spring__writer", "telegram"):
        assert ask(who(root, "spring__writer"), "cron", "create", "2h", "look", "--deliver", target).last == Exit(0)


@pytest.mark.parametrize("command", [("create", "2h", "x"), ("add", "2h", "x"), ("edit", "x", "--name", "y"), ("pause", "x"),
                                     ("resume", "x"), ("run", "x"), ("cancel", "x"), ("remove", "x"), ("rm", "x"), ("delete", "x"),
                                     ("incidents", "ack", "x"), ("notepad", "x", "set", "a", "b"), ("notepad", "x", "delete", "a")])
def test_a_subagent_changes_nothing(root, ran, command):
    refused(ask(who(root, subagent=True), "cron", *command), "subagent")
    assert not ran
    assert ask(who(root), "cron", *command).last == Exit(0)
    assert ask(who(root, subagent=True), "cron", "list").last == Exit(0)


def test_another_agents_schedules_are_out_of_reach(root, ran):
    refused(ask(who(root, "spring__writer"), "-p", "autumn__writer", "cron", "list"), "autumn__writer")
    refused(ask(who(root, "spring__writer"), "--profile=default", "cron", "remove", "x"))
    refused(ask(who(root, "spring__writer"), "cron", "tick"))


def test_the_script_is_sent_as_contents_and_kept_by_its_hash(root, ran):
    agent = who(root, "spring__writer")
    folder = agent.session.home / "scripts" / "agent"
    assert ask(agent, "cron", "create", "2h", "--no-agent", "--script", "/etc/passwd").last == Need(("/etc/passwd",))
    store(agent.session.home)
    ran.clear()

    def saves(caller, request, argv, **_):
        store(agent.session.home, job(1, script=argv[-1]))
        yield Exit(0)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(schedules, "run_hermes", saves)
        assert ask(agent, "cron", "create", "2h", "--no-agent", "--script", "check.py", files=SCRIPT).last == Exit(0)
        first, = folder.iterdir()
        assert first.read_bytes() == SCRIPT["check.py"] and first.name.endswith("-check.py")
        assert first.stat().st_mode & 0o777 == 0o600
        # The next one replaces the job here, so the first script is no longer used and goes.
        assert ask(agent, "cron", "edit", "x", "--script", "check.py", files={"check.py": b"print('new')"}).last == Exit(0)
        second, = folder.iterdir()
        assert second != first and second.read_bytes() == b"print('new')"


def test_a_stopped_campaigns_scripts_stay(root, ran):
    agent = who(root, "spring__writer")
    ask(agent, "cron", "create", "2h", "--no-agent", "--script", "check.py", files=SCRIPT)
    folder = agent.session.home / "scripts" / "agent"
    assert not list(folder.iterdir()), "no job was saved, so nothing is kept"
    (folder / "abc-check.py").write_bytes(b"x")
    store(agent.session.home, job(1, script="agent/abc-check.py"), name="oma-control-jobs.json")
    assert ask(agent, "cron", "remove", "x").last == Exit(0)
    assert (folder / "abc-check.py").exists()


def test_bad_scripts_are_refused(root, ran, tmp_path):
    agent = who(root, "spring__writer")
    for name, data in (("check.exe", b"x"), ("check", b"x"), ("big.py", b"x" * (schedules.MAX_SCRIPT + 1))):
        refused(ask(agent, "cron", "create", "2h", "--no-agent", "--script", name, files={name: data}))
    (tmp_path / "elsewhere").mkdir()
    (agent.session.home / "scripts").symlink_to(tmp_path / "elsewhere")
    answer = ask(agent, "cron", "create", "2h", "--no-agent", "--script", "check.py", files=SCRIPT)
    assert answer.last == Exit(1) and not list((tmp_path / "elsewhere").iterdir())
    assert not ran


def test_an_agent_has_a_limited_number_of_schedules(root, ran):
    home = root
    full = [job(number) for number in range(schedules.MAX_JOBS)]
    store(home, *full)
    refused(ask(who(root), "cron", "create", "2h", "x"), str(schedules.MAX_JOBS))
    assert ask(who(root), "cron", "edit", "job 1", "--name", "y").last == Exit(0)
    assert ask(who(root, "spring__writer"), "cron", "create", "2h", "x").last == Exit(0), "others have their own"
    store(home, *full[1:], job(99, state="completed"), job(98, oma_job_id="review"))
    assert ask(who(root), "cron", "create", "2h", "x").last == Exit(0)


@pytest.mark.parametrize("kept", [{"id": "oma-campaign-analytics", "name": "Campaign analytics"},
                                  {"oma_job_id": "review", "name": "Review"}, {"name": "oma:review"}])
def test_omas_own_schedules_can_only_be_paused_and_run(root, ran, kept):
    agent = who(root, "spring__writer")
    store(agent.session.home, job(1, **kept))
    for named in (kept.get("id", f"{1:012x}"), kept["name"].upper()):
        refused(ask(agent, "cron", "edit", named, "--prompt", "x"), "OMA")
        refused(ask(agent, "cron", "remove", named), "OMA")
        assert ask(agent, "cron", "pause", named).last == Exit(0)


def test_a_run_is_queued_for_the_gateway(root, ran):
    ask(who(root), "cron", "run", "abc")
    assert ran[-1].argv == ["--run-module", "hermes_cli.oma_broker.commands.schedules", "abc"]


def test_the_real_commands(root):
    agent, other = who(root, "spring__writer"), who(root, "autumn__writer")
    made = ask(agent, "cron", "create", "every 2h", "--name", "watch prices", "--no-agent", "--script", "check.py", files=SCRIPT)
    assert made.last == Exit(0), made
    saved, = json.loads((agent.session.home / "cron" / "jobs.json").read_text())["jobs"]
    assert (agent.session.home / "scripts" / saved["script"]).read_bytes() == SCRIPT["check.py"]
    assert "watch prices" in ask(agent, "cron", "list").out
    assert "watch prices" not in ask(other, "cron", "list").out
    assert ask(other, "cron", "remove", saved["id"]).last == Exit(1)

    ran_now = ask(agent, "cron", "run", "watch prices")
    assert ran_now.last == Exit(0) and "Queued job" in ran_now.out, ran_now
    queued, = json.loads((agent.session.home / "cron" / "jobs.json").read_text())["jobs"]
    assert queued["manual_run_at"] and not queued.get("last_run_at"), "the broker starts no run itself"
    assert ask(other, "cron", "run", saved["id"]).last == Exit(1)

    assert ask(agent, "cron", "pause", saved["id"]).last == Exit(0)
    assert "Resume it first" in ask(agent, "cron", "run", saved["id"]).err
    assert ask(agent, "cron", "remove", saved["id"]).last == Exit(0)
    assert not list((agent.session.home / "scripts" / "agent").iterdir())
