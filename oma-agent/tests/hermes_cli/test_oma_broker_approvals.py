"""Approvals: the exact request, one answer, one run, and nobody else's business."""

import json
import os
import sqlite3
import stat
import subprocess
import sys
from threading import Barrier, Event as Flag, Thread

import pytest

from hermes_cli.oma_broker import approvals, audit, table
from hermes_cli.oma_broker.protocol import (
    Caller, Exec, Exit, FilePart, Need, Output, Refused, Request, Rule, Session, WriteFile,
)
from tests.waiting import wait_until

MODULE = ("--run-module", "hermes_cli.oma_campaigns")
KEY = "k3y-of-the-owner-123456"


@pytest.fixture
def root(tmp_path, monkeypatch):
    """The default agent's home with one campaign, and the broker's folder beside it."""
    home = tmp_path / ".oma" / "agent"
    for role in ("orchestrator", "publisher"):
        agent = f"spring__{role}"
        for path, record in ((home / "oma" / "agents" / agent / "config.yaml", {"id": agent, "campaign_id": "spring"}),
                             (home / "profiles" / agent / "config.yaml", {"model": "x"})):
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps(record))
    campaign = home / "oma" / "campaigns" / "spring" / "config.yaml"
    campaign.parent.mkdir(parents=True)
    campaign.write_text(json.dumps({
        "id": "spring", "name": "Spring", "description": "d", "orchestrator": "spring__orchestrator",
        "agents": ["spring__orchestrator", "spring__publisher"], "installation_state": "installed",
        "kanban_board": "campaign-spring"}))
    (home / ".env").write_text(f"OPENROUTER_API_KEY={KEY}\nOMA_THEME=marketing\n")
    broker = tmp_path / "broker"
    broker.mkdir(mode=0o700)
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("OMA_BROKER_DIR", str(broker))
    monkeypatch.setattr(approvals, "_active", set())
    audit.configure(broker)
    yield home.resolve()
    audit.configure(None)


@pytest.fixture
def ran(monkeypatch):
    """What the approved commands were given. Set ``ran.events`` to choose what they yield."""
    class Ran(list):
        events = (Output("stdout", b"deleted\n"), Exit(0))

    ran = Ran()

    def handler(caller, request):
        ran.append((caller, request))
        yield from ran.events

    rules = tuple(Rule("hermes", (*MODULE, name), handler, table.everyone, positionals=2, approval=True, help=name,
                       files=frozenset({"@1"}) if name == "load" else frozenset(), secret_output=name == "secret")
                  for name in ("delete", "mode", "load", "secret"))
    monkeypatch.setattr(table, "all_rules", lambda: rules)
    monkeypatch.setattr(table, "_summaries", dict)
    return ran


def who(root, profile="default", turn="owner", **extra):
    campaign, _, role = profile.partition("__")
    session = Session("s1", profile, root if profile == "default" else root / "profiles" / profile,
                      "campaign" if role else profile, campaign if role else None, role or None, "chat1")
    return Caller(session, turn, "p1", **extra)


def request(*argv, stdin=b"", files=None):
    return Request("hermes", (*MODULE, *argv), "/work", stdin, files or {})


def ask(caller, *argv, **extra):
    """Ask the way an agent does, and read the ID from the answer."""
    *events, end = table.run(caller, request(*argv, **extra))
    text = b"".join(event.data for event in events).decode()
    assert end == Exit(75), text
    return text.rpartition("oma approval show ")[2].strip()


def show(caller, approval_id):
    *events, end = approvals.show(caller, approval_id)
    printed = {name: b"".join(event.data for event in events if event.stream == name).decode() for name in ("stdout", "stderr")}
    return end.code, printed["stdout"], printed["stderr"]


def rows(root):
    with sqlite3.connect(root.parents[1] / "broker" / approvals.FILE) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(row) for row in conn.execute("SELECT * FROM approvals")]


def change(root, sql, *values):
    with sqlite3.connect(root.parents[1] / "broker" / approvals.FILE) as conn:
        conn.execute(sql, values)


# ---------------------------------------------------------------------------- asking and answering

def test_a_yes_runs_the_saved_request_once_as_the_agent_that_asked(root, ran):
    caller = who(root, actor="Ines (Telegram)")
    files = {"notes": FilePart(entries={"a/b.md": b"\xff\x00"})}
    sent = request("load", "spring", "notes", stdin=b"in\xff", files=files)
    approval = ask(caller, "load", "spring", "notes", stdin=b"in\xff", files=files)
    assert not ran and show(caller, approval)[0] == 75
    [listed] = approvals.pending()
    assert (listed["id"], listed["state"], listed["agent"], listed["result"]) == (approval, "pending", "default", None)
    assert listed["details"][0] == "Asked by the default agent in a chat with Ines (Telegram)."
    assert "Command: hermes --run-module hermes_cli.oma_campaigns load spring notes" in listed["details"]
    assert "Sent with notes: 2 bytes." in listed["details"]

    decided = approvals.decide(approval, True)
    assert (decided["state"], decided["result"]) == ("done", "deleted")
    [(ran_as, ran_with)] = ran
    assert ran_with == sent
    assert (ran_as.session.home, ran_as.actor, ran_as.turn, ran_as.pass_id) == (root, "Ines (Telegram)", "owner", approval)
    for answer in (True, False):
        with pytest.raises(Refused, match="has run"):
            approvals.decide(approval, answer)
    assert len(ran) == 1
    code, stdout, stderr = show(caller, approval)
    assert (code, stdout) == (0, "deleted\n") and "said yes" in stderr


def test_a_no_runs_nothing_and_forgets_the_request(root, ran):
    approval = ask(who(root), "delete", "spring", stdin=b"private")
    assert approvals.decide(approval, False)["state"] == "refused"
    with pytest.raises(Refused):
        approvals.decide(approval, True)
    assert not ran and rows(root)[0]["request"] is None
    assert show(who(root), approval)[0] == 1
    assert ask(who(root), "delete", "spring") != approval


def test_only_a_plain_true_is_a_yes(root, ran):
    approvals.decide(ask(who(root), "delete", "spring"), "true")
    assert not ran


def test_an_unknown_id_is_a_lookup_error(root):
    for answer in (True, False):
        with pytest.raises(LookupError):
            approvals.decide("a0", answer)


def test_two_answers_at_once_run_it_once(root, ran):
    approval, start, found = ask(who(root), "delete", "spring"), Barrier(8), []

    def click():
        start.wait()
        try:
            found.append(approvals.decide(approval, True)["state"])
        except Refused:
            found.append("refused")

    threads = [Thread(target=click) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(ran) == 1 and sorted(found) == ["done"] + ["refused"] * 7


def test_the_same_request_is_one_approval_and_another_is_not(root, ran):
    first = ask(who(root), "delete", "spring")
    assert ask(who(root, turn="oma"), "delete", "spring") == first
    others = {ask(who(root), "delete", "autumn"), ask(who(root), "mode", "spring"),
              ask(who(root), "delete", "spring", stdin=b"x"), ask(who(root, "spring__publisher"), "delete", "spring")}
    assert first not in others and len(others) == 4


def test_limits_are_per_agent(root, ran, monkeypatch):
    for number in range(approvals.MAX_OPEN):
        ask(who(root), "delete", f"c{number}")
    with pytest.raises(Refused, match="already wait"):
        approvals.ask(who(root), table.all_rules()[0], request("delete", "more"), "Delete more")
    ask(who(root, "spring__publisher"), "delete", "c0")
    monkeypatch.setattr(approvals, "MAX_A_DAY", approvals.MAX_OPEN)
    for listed in approvals.pending():
        approvals.decide(listed["id"], False)
    with pytest.raises(Refused, match="tomorrow"):
        approvals.ask(who(root), table.all_rules()[0], request("delete", "more"), "Delete more")


def test_what_the_owner_cant_read_in_full_isnt_asked(root, ran):
    rule = table.all_rules()[0]
    for sent in (request("delete", "x" * approvals.MAX_SHOWN), request("delete", stdin=b"x" * approvals.MAX_SAVED),
                 request("delete", "\udcff")):
        with pytest.raises(Refused):
            approvals.ask(who(root), rule, sent, "Delete it")
    ask(who(root), "delete", "a\nCommand: harmless\u202e")
    [listed] = approvals.pending()
    assert all(line.isprintable() for line in (*listed["details"], listed["summary"]))
    assert "\\u202e" in listed["details"][1]


def test_only_known_actions_are_shown_as_undoable(root, ran):
    for name in ("delete", "mode", "load"):
        ask(who(root), name, "spring", *(["f"] if name == "load" else []), files={"f": FilePart(data=b"x")})
    assert {item["action"]: item["irreversible"] for item in approvals.pending()} == {"delete": True, "mode": False, "load": True}


def test_only_the_agent_that_asked_reads_the_answer(root, ran):
    approval = ask(who(root), "delete", "spring")
    for stranger in (who(root, "spring__orchestrator"), who(root, "maintenance")):
        with pytest.raises(Refused, match="no approval"):
            approvals.get(approval, stranger)
        with pytest.raises(Refused):
            list(approvals.show(stranger, approval))
    assert approvals.get(approval, who(root, turn="oma")).id == approval


def test_the_real_delete_waits_and_then_deletes_the_campaign(root):
    """The shipped rule and the real ``hermes``, from the request to the answer the agent reads."""
    campaign = root / "oma" / "campaigns" / "spring"
    config = campaign / "config.yaml"
    config.write_text(json.dumps(json.loads(config.read_text()) | {"lifecycle_state": "paused"}))
    approval = ask(who(root), "delete", "spring")
    [listed] = approvals.pending()
    assert listed["summary"].startswith("Delete the campaign spring for good") and listed["irreversible"]
    assert (listed["action"], listed["target"], campaign.is_dir()) == ("delete", "spring", True)
    decided = approvals.decide(approval, True)
    assert decided["state"] == "done", decided["result"]
    assert not campaign.exists() and not (root / "profiles" / "spring__publisher").exists()
    assert show(who(root), approval)[0] == 0
    # The campaign is gone, so a new yes on a new request says so instead of claiming success.
    assert approvals.decide(ask(who(root), "delete", "spring"), True)["state"] == "failed"


# ---------------------------------------------------------------------------- things that changed in between

def test_an_old_request_expires(root, ran):
    approval = ask(who(root), "delete", "spring")
    change(root, "UPDATE approvals SET expires_at = 1")
    with pytest.raises(Refused, match="too old"):
        approvals.decide(approval, True)
    assert approvals.pending()[0]["state"] == "expired" and not ran and rows(root)[0]["request"] is None
    change(root, "UPDATE approvals SET settled_at = 1")
    assert approvals.pending() == [] and rows(root) == []


@pytest.mark.parametrize("gone", ["agent", "team"])
def test_an_agent_that_lost_its_place_runs_nothing(root, ran, gone):
    approval = ask(who(root, "spring__publisher", turn="task"), "delete", "spring")
    if gone == "agent":
        (root / "profiles" / "spring__publisher" / "config.yaml").unlink()
    else:
        path = root / "oma" / "campaigns" / "spring" / "config.yaml"
        path.write_text(json.dumps(json.loads(path.read_text()) | {"agents": ["spring__orchestrator"]}))
    decided = approvals.decide(approval, True)
    assert decided["state"] == "failed" and "isn't part of OMA" in decided["result"] and not ran


def test_another_role_runs_nothing(root, ran):
    approval = ask(who(root), "delete", "spring")
    change(root, "UPDATE approvals SET caller = replace(caller, '\"role\": \"default\"', '\"role\": \"maintenance\"')")
    assert "another role" in approvals.decide(approval, True)["result"] and not ran


def test_the_rules_are_checked_again(root, ran, monkeypatch):
    approval = ask(who(root), "delete", "spring")
    monkeypatch.setattr(table, "all_rules", tuple)
    assert approvals.decide(approval, True)["state"] == "failed" and not ran


def test_a_changed_request_isnt_run(root, ran):
    approval = ask(who(root), "delete", "spring")
    change(root, "UPDATE approvals SET request = CAST(replace(request, 'spring', 'autumn') AS BLOB)")
    with pytest.raises(Refused, match="was changed"):
        approvals.decide(approval, True)
    assert not ran and approvals.decide(approval, False)["state"] == "refused"


# ---------------------------------------------------------------------------- restarts

CHILD = """
import os, sys
from hermes_cli.oma_broker import approvals, table
from hermes_cli.oma_broker.protocol import Exit

def crash(caller, request):
    with open(sys.argv[2], "a") as file:
        file.write("ran\\n")
    os._exit(9)
    yield Exit(0)

table.run_approved = crash
approvals.decide(sys.argv[1], True)
"""


def test_a_crash_while_it_runs_ends_as_unknown_and_never_runs_again(root, ran, tmp_path):
    approval, trace = ask(who(root), "delete", "spring"), tmp_path / "trace"
    crashed = subprocess.run([sys.executable, "-c", CHILD, approval, str(trace)], stdin=subprocess.DEVNULL,
                             env={**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)}, timeout=60, check=False)
    assert crashed.returncode == 9 and trace.read_text() == "ran\n"
    assert rows(root)[0]["state"] == "running" and rows(root)[0]["request"] is None
    assert approvals.pending()[0]["state"] == "unknown"
    with pytest.raises(Refused, match="Check whether"):
        approvals.decide(approval, True)
    code, _, text = show(who(root), approval)
    assert code == 1 and "nobody knows" in text and not ran


def test_a_request_that_waits_survives_a_restart(root, ran):
    caller = who(root)
    approval = ask(caller, "delete", "spring")
    code = "import sys; from hermes_cli.oma_broker import approvals; print(approvals.pending()[0]['id'])"
    other = subprocess.run([sys.executable, "-c", code], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60,
                           env={**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)}, check=True)
    assert other.stdout.strip() == approval
    assert approvals.decide(approval, True)["state"] == "done" and len(ran) == 1


def test_a_slow_command_answers_running_first(root, ran, monkeypatch):
    go = Flag()

    def slow():
        go.wait(20)
        yield Exit(3)

    monkeypatch.setattr(approvals, "DECIDE_WAIT", 0.01)
    ran.events = slow()
    approval = ask(who(root), "delete", "spring")
    assert approvals.decide(approval, True)["state"] == "running"
    assert show(who(root), approval)[0] == 75 and ask(who(root), "delete", "spring") == approval
    with pytest.raises(Refused, match="runs now"):
        approvals.decide(approval, True)
    go.set()
    wait_until(lambda: approvals.pending()[0]["state"] == "failed")
    assert show(who(root), approval)[0] == 3


# ---------------------------------------------------------------------------- the result

def test_keys_are_hidden_also_when_cut_in_two(root, ran):
    half = len(KEY) // 2
    ran.events = (Output("stdout", b"theme marketing " + KEY[:half].encode()), Output("stdout", KEY[half:].encode()),
                  Output("stderr", b"Authorization: Bearer sk-proj-" + b"a1B2" * 10), Exit(0))
    approval = ask(who(root), "delete", "spring")
    approvals.decide(approval, True)
    saved = json.dumps(rows(root), default=str)
    assert KEY not in saved and "a1B2a1B2a1B2a1B2" not in saved
    assert show(who(root), approval)[1].startswith("theme marketing [hidden]")


def test_a_secret_result_isnt_kept(root, ran):
    ran.events = (Output("stdout", b"password one"), Exit(0))
    decided = approvals.decide(ask(who(root), "secret", "spring"), True)
    assert decided["state"] == "done" and "password one" not in json.dumps(rows(root), default=str)


def test_a_long_result_is_cut(root, ran):
    ran.events = (*[Output("stdout", b"x" * 60_000)] * 4, Exit(0))
    approval = ask(who(root), "delete", "spring")
    assert len(approvals.decide(approval, True)["result"]) == approvals.MAX_SHOWN
    stdout = show(who(root), approval)[1]
    assert "too long to keep" in stdout and len(stdout) < approvals.MAX_RESULT + 100


@pytest.mark.parametrize(("events", "state", "text"), [
    ((WriteFile("out.md", b"x"), Exit(0)), "done", "out.md"),
    ((Need(("a",)),), "failed", "Nothing was run"),
    ((Exec(("sh",)),), "failed", "Nothing was run"),
    ((Output("stdout", b"half"),), "unknown", "half"),
])
def test_other_endings(root, ran, events, state, text):
    ran.events = events
    decided = approvals.decide(ask(who(root), "delete", "spring"), True)
    assert decided["state"] == state and text in decided["result"]


def test_the_store_is_private_and_the_answers_are_logged(root, ran):
    approval = ask(who(root), "delete", "spring")
    broker = root.parents[1] / "broker"
    assert stat.S_IMODE((broker / approvals.FILE).stat().st_mode) == 0o600
    approvals.decide(approval, True)
    logged = [json.loads(line) for line in (broker / audit.FILE).read_text().splitlines()]
    assert ("approval given", approval) in {(line.get("event"), line.get("id")) for line in logged}
    assert [line["pass"] for line in logged if line.get("outcome") == "exit 0"] == [approval]


def test_a_link_in_place_of_the_store_is_refused(root, ran, tmp_path):
    (tmp_path / "elsewhere").write_text("")
    (root.parents[1] / "broker" / approvals.FILE).symlink_to(tmp_path / "elsewhere")
    with pytest.raises(OSError):
        approvals.pending()
