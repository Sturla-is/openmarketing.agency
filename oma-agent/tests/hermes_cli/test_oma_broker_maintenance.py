"""``oma ...`` for the host: who may ask, what exactly reaches the host service, and what the agent is told.

The host service is a small stand-in here. Its own checks are in ``oma-cli/tests/broker-host-service.test.ts``.
"""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
from threading import Event, Thread
import time
from types import SimpleNamespace
from uuid import uuid4

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_broker import audit, host_client, table
from hermes_cli.oma_broker.addresses import AppAddress
from hermes_cli.oma_broker.commands import maintenance, self_help
from hermes_cli.oma_broker.protocol import Caller, Exit, Output, Refused, Request, Session

KEY = "ab" * 32
ID = f"host-{'c' * 32}"
# The host can answer this, but test_oma_broker_coverage.py keeps every `oma maintenance` command away from agents.
_NO_RULE = {"maintenance status"}
SERVICE = Path(__file__).parents[3] / "oma-cli" / "src" / "broker-host-commands.ts"


def approval(**changes):
    return {"id": ID, "agent": "maintenance", "campaign_id": None, "target": "ghost", "action": "apps restart", "summary": "Restart ghost",
            "details": ["Stop ghost and start it again"], "irreversible": False, "state": "pending", "result": None, **changes}


@pytest.fixture
def root(tmp_path, monkeypatch):
    home = tmp_path / "agent"
    for profile in ("maintenance", "spring__producer"):
        (home / "profiles" / profile).mkdir(parents=True)
        (home / "profiles" / profile / "config.yaml").write_text("{}\n")
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.delenv("HERMES_KANBAN_DB", raising=False)
    monkeypatch.delenv("HERMES_KANBAN_BOARD", raising=False)
    rules = (*maintenance.rules(), *self_help.rules())
    monkeypatch.setattr(table, "all_rules", lambda: rules)
    monkeypatch.setattr(audit, "log", lambda *args, **kwargs: None)
    monkeypatch.setattr(host_client, "_addresses", (0.0, ()))
    monkeypatch.setattr(host_client, "_copies", {})
    return home


@pytest.fixture
def host(root, tmp_path, monkeypatch):
    """The host service: it keeps every request and gives the prepared answer for its path."""
    seen, answers, gone = [], {
        "look": (200, {"exit": 0, "stdout": "fine\n", "stderr": ""}), "verify": (200, {"exit": 3, "stdout": "", "stderr": "ghost is down\n"}),
        "changes": (200, {"approval": approval()}),
    }, Event()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            size = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(size)) if size else None
            path = self.path.removeprefix("/broker/")
            seen.append((self.command, path, body, self.headers["Authorization"]))
            answer = answers.get(path, (404, {"error": "Nothing here."}))
            if answer == "wait":
                self.connection.settimeout(20)
                if self.connection.recv(1) == b"":
                    gone.set()
                return
            status, data = answer
            data = data if isinstance(data, bytes) else json.dumps(data).encode()
            self.send_response(status)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        do_POST = do_GET

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    Thread(target=server.serve_forever, daemon=True).start()
    key = tmp_path / "host.key"
    key.write_text(KEY)
    monkeypatch.setenv("OMA_BROKER_HOST_KEY_FILE", str(key))
    monkeypatch.setenv("OMA_APP_MANAGER_URL", f"http://127.0.0.1:{server.server_port}")
    yield SimpleNamespace(seen=seen, answers=answers, gone=gone, key=key, bodies=lambda: [(path, body) for _, path, body, _ in seen])
    server.shutdown()
    server.server_close()


def who(root, profile="maintenance", **extra):
    campaign, _, agent_role = profile.partition("__")
    home = root if profile == "default" else root / "profiles" / profile
    session = Session("s1", profile, home, "campaign" if agent_role else profile, campaign if agent_role else None, agent_role or None, "chat1")
    return Caller(session, extra.pop("turn", "oma"), "p1", **extra)


def ask(caller, command, program="oma"):
    events = list(table.run(caller, Request(program, tuple(command.split()), "/work")))
    text = {name: b"".join(event.data for event in events if isinstance(event, Output) and event.stream == name).decode()
            for name in ("stdout", "stderr")}
    return SimpleNamespace(code=events[-1].code, out=text["stdout"], err=text["stderr"])


LOOKS = {
    "status --output json": ("status", {}, True),
    "cli updates": ("cli updates", {}, False),
    "logs gateway": ("logs", {"target": "gateway"}, False),
    "incidents list": ("incidents list", {}, False),
    "apps status": ("apps status", {}, False),
    "apps logs ghost --tail 100 --since 30m --output json": ("apps logs", {"app": "ghost", "tail": 100, "since": "30m"}, True),
    "apps history --limit 10 --output json": ("apps history", {"limit": 10}, True),
    "apps domain list ghost --route web": ("apps domain list", {"app": "ghost", "route": "web"}, False),
    "apps backup list --app ghost": ("apps backup list", {"app": "ghost"}, False),
    "apps update --check": ("apps update check", {}, False),
    "apps update ghost --check": ("apps update check", {"app": "ghost"}, False),
}


@pytest.mark.parametrize("command", LOOKS)
def test_a_look_is_sent_as_named_fields(root, host, command):
    name, fields, as_json = LOOKS[command]
    answer = ask(who(root), command)
    assert (answer.code, answer.out) == (0, "fine\n")
    assert host.seen == [("POST", "look", {"command": name, "input": fields, "json": as_json}, f"Bearer {KEY}")]


CHANGES = {
    "apps install ghost --set TITLE=a=b": ("apps install", {"app": "ghost", "settings": {"TITLE": "a=b"}}),
    "apps restart ghost": ("apps restart", {"app": "ghost"}),
    "apps update ghost --to 2.0": ("apps update", {"app": "ghost", "to": "2.0"}),
    "apps verify ghost --repair": ("apps verify repair", {"app": "ghost"}),
    "apps link ghost listmonk --capability mail": ("apps link", {"consumer": "ghost", "provider": "listmonk", "capability": "mail"}),
    "apps domain add ghost blog.example.test": ("apps domain add", {"app": "ghost", "host": "blog.example.test"}),
    "apps backup run --app ghost": ("apps backup run", {"app": "ghost"}),
    "apps restore ghost --snapshot abcdef12 --confirm ghost": ("apps restore", {"app": "ghost", "snapshot": "abcdef12", "with_config": False}),
    "apps schedule install": ("apps schedule install", {}),
    "console domain set https://oma.example.test": ("console domain set", {"url": "https://oma.example.test"}),
    "tunnel sync --publish a.example.test --publish b.example.test --apply": (
        "tunnel sync", {"publish": ["a.example.test", "b.example.test"], "unpublish": []}),
}


@pytest.mark.parametrize("command", CHANGES)
def test_a_change_is_only_asked_for(root, host, command):
    name, fields = CHANGES[command]
    answer = ask(who(root), command)
    assert answer.code == table.WAITING
    assert "waits for the owner: Restart ghost" in answer.err and f"oma approval show {ID}" in answer.err
    assert host.bodies() == [("changes", {"command": name, "input": fields, "by": {"profile": "maintenance", "campaign_id": None}, "preview": False})]


def test_a_plan_asks_nobody(root, host):
    host.answers["changes"] = 200, {"title": "Restart ghost", "steps": ["Stop it"]}
    answer = ask(who(root), "apps restart ghost --plan")
    assert answer.code == 0 and "Nothing was changed" in answer.out
    assert json.loads(ask(who(root), "apps restart ghost --plan --output json").out)["plan"]["steps"] == ["Stop it"]
    assert all(body["preview"] for _, body in host.bodies())


def test_the_host_knows_every_command_the_rules_send():
    """A name the host doesn't have would be refused each time, and one without a rule could never be used."""
    if not SERVICE.is_file():
        pytest.skip("needs the whole repository")
    listed, _, asked = SERVICE.read_text().partition("export const changes")
    # `name: look(`, `'two words': plain(`: the entries of the two lists.
    entry = re.compile(r"^  '?([a-z][a-z -]*[a-z])'?: (?:look|plain|change|\{ \.\.\.plain)\(", re.MULTILINE)
    sent = {rule.handler.keywords["command"] for rule in maintenance.rules() if "command" in getattr(rule.handler, "keywords", {})}
    assert set(entry.findall(listed)) | set(entry.findall(asked)) == sent | {"apps update", "apps update check", "apps verify repair"} | _NO_RULE


@pytest.mark.parametrize("command", [
    "apps credentials ghost", "apps exec ghost -- id", "apps overrides ghost", "apps backup init", "sandbox disable", "sandbox status",
    "maintenance disable", "stop", "upgrade", "tunnel setup", "mcp key list", "logs agent --follow", "apps logs ghost --follow",
    "apps remove ghost --purge", "apps status --home /tmp", "status extra", "apps restore ghost", "apps restore ghost --snapshot abcdef12 --confirm other",
    "apps verify ghost --plan", "apps update ghost --check --to 2", "apps restart", "apps link ghost", "apps logs ghost --tail many",
    "apps install ghost --set TITLE", "status --output yaml",
])
def test_other_commands_never_reach_the_host(root, host, command):
    assert ask(who(root), command).code == 2
    assert host.seen == []


def test_each_agent_has_its_own_part(root, host):
    default, producer = who(root, "default", turn="owner"), who(root, "spring__producer")
    assert ask(default, "status").code == 0
    assert ask(default, "apps catalog list").code == 0
    host.seen.clear()
    for command in ("apps restart ghost", "logs agent", "apps verify ghost", "tunnel reconnect", "app-copy start"):
        assert ask(default, command).code == 2
    for command in ("status", "apps status", "apps restart ghost", "tunnel reconnect", "apps logs ghost"):
        assert ask(producer, command).code == 2
    assert ask(who(root), "app-copy start").code == 2
    helper = who(root, subagent=True)
    for command in ("apps restart ghost", "apps verify ghost --repair", "apps update ghost"):
        assert ask(helper, command).code == 2
    assert ask(who(root, "spring__producer", subagent=True), "app-copy start").code == 2
    assert host.seen == []
    assert ask(helper, "apps status").code == 0


def test_the_safe_fixes(root, host):
    checked = ask(who(root), "apps verify ghost")
    assert (checked.code, checked.err) == (3, "ghost is down\n")
    for status, code in (("up", 0), ("reconnected", 0), ("down", 1)):
        host.answers["tunnel/reconnect"] = 200, {"status": status, "message": "The tunnel."}
        assert ask(who(root), "tunnel reconnect").code == code
    host.answers["tunnel/reconnect"] = 429, {"error": "Try again in 4 min."}
    late = ask(who(root), "tunnel reconnect")
    assert (late.code, late.err) == (75, "Try again in 4 min.\n")
    assert host.bodies()[0] == ("verify", {"app": "ghost"})


def test_the_campaign_of_an_app_copy_comes_from_the_session(root, host):
    producer = who(root, "spring__producer")
    host.answers["app-copy"] = 200, {"approval": approval(agent="spring__producer", summary="Let the campaign spring use its app copy")}
    assert ask(producer, "app-copy start").code == table.WAITING
    said = "spring-app is running. Open it at http://spring-app:5000"
    host.answers["app-copy"] = 200, {"status": "running", "message": said}
    assert ask(producer, "app-copy start").out == f"{said}\n"
    assert host.bodies()[-1] == ("app-copy", {"action": "start", "by": {"profile": "spring__producer", "campaign_id": "spring"}})
    count = len(host.seen)
    assert ask(producer, "app-copy start autumn").code == 2
    assert ask(producer, "app-copy remove").code == 2
    assert len(host.seen) == count


@pytest.mark.parametrize(("state", "code"), [("pending", 75), ("running", 75), ("done", 0), ("failed", 1), ("refused", 1), ("expired", 1)])
def test_the_answer_of_the_owner(root, host, state, code):
    host.answers[f"changes/{ID}"] = 200, {"approval": approval(state=state, result="What happened.")}
    answer = ask(who(root), f"approval show {ID}")
    assert answer.code == code
    assert ("What happened." in answer.out) == (state in ("done", "failed", "expired"))
    assert host.seen[0][:3] == ("GET", f"changes/{ID}", None)


def test_an_answer_belongs_to_the_agent_that_asked(root, host, monkeypatch):
    host.answers[f"changes/{ID}"] = 200, {"approval": approval(result="secret plan", state="done")}
    other = ask(who(root, "spring__producer"), f"approval show {ID}")
    assert other.code == 2 and "secret plan" not in other.out + other.err
    from hermes_cli.oma_broker import approvals

    monkeypatch.setattr(approvals, "show", lambda caller, name: iter([Output("stdout", name.encode()), Exit(0)]))
    host.seen.clear()
    assert ask(who(root, "spring__producer"), "approval show a1").out == "a1"
    assert host.seen == []


def test_logs_hide_what_looks_like_a_key(root, host):
    host.answers["look"] = 200, {"exit": 0, "stdout": "key sk-proj-abcdefghijklmnopqrstuvwxyz012345\nplain line\n", "stderr": ""}
    shown = ask(who(root), "logs agent").out
    assert "abcdefghijklmnopqrstuvwxyz" not in shown and "plain line" in shown


@pytest.mark.parametrize("broken", ["key", "missing key", "linked key", "address", "answer", "nobody"])
def test_a_host_that_does_not_answer_is_said_plainly(root, host, monkeypatch, tmp_path, broken):
    if broken == "key":
        host.key.write_text("not a key")
    elif broken == "missing key":
        monkeypatch.delenv("OMA_BROKER_HOST_KEY_FILE")
    elif broken == "linked key":
        (tmp_path / "link").symlink_to(host.key)
        monkeypatch.setenv("OMA_BROKER_HOST_KEY_FILE", str(tmp_path / "link"))
    elif broken == "address":
        monkeypatch.setenv("OMA_APP_MANAGER_URL", os.environ["OMA_APP_MANAGER_URL"].replace("127.0.0.1", "example.test"))
    elif broken == "answer":
        host.answers["look"] = 200, b"[1]"
    else:
        monkeypatch.setenv("OMA_APP_MANAGER_URL", "http://127.0.0.1:9")
    answer = ask(who(root), "status")
    assert answer.code == 1 and "host service doesn't answer" in answer.err
    assert KEY not in answer.err
    assert broken == "answer" or host.seen == []


def test_a_caller_that_leaves_ends_the_request(root, host):
    host.answers["look"] = "wait"
    events = table.run(who(root), Request("oma", ("status",), "/work"))
    assert next(events) == Output("stdout", b"")  # it keeps the caller's connection known while the host works
    events.close()
    assert host.gone.wait(5)


def test_app_addresses_are_kept_for_a_few_seconds(root, host, monkeypatch):
    host.answers["addresses"] = 200, {"addresses": [{"host": "ghost.localhost", "port": 3000, "ip": "127.0.0.1", "tls": False}]}
    expected = (AppAddress("ghost.localhost", 3000, "127.0.0.1", False),)
    assert host_client.app_addresses() == host_client.app_addresses() == expected
    assert len(host.seen) == 1
    monkeypatch.setattr(host_client, "_addresses", (time.monotonic() - 1, ()))
    assert host_client.app_addresses() == expected
    assert len(host.seen) == 2


def test_a_copys_address_is_asked_again_soon_and_after_each_start_or_stop(root, host, monkeypatch):
    path, producer = "app-copy/addresses", who(root, "spring__producer")
    host.answers[path] = 200, {"addresses": [{"host": "spring-app", "port": 5000, "ip": "127.0.0.1", "tls": False}]}
    host.answers["app-copy"] = 200, {"status": "stopped", "message": "spring-app is stopped."}
    expected = (AppAddress("spring-app", 5000, "127.0.0.1", False),)
    assert host_client.app_copy("spring") == host_client.app_copy("spring") == expected
    assert host.bodies() == [(path, {"campaign_id": "spring"})]
    host.answers[path] = 200, {"addresses": []}
    assert host_client.app_copy("autumn") == () and host_client.app_copy("spring") == expected  # each campaign has its own
    assert ask(producer, "app-copy stop").code == 0
    assert host_client.app_copy("spring") == ()
    host.answers[path] = 200, {"addresses": [{"host": "spring-app", "port": 5001, "ip": "127.0.0.1", "tls": False}]}
    monkeypatch.setattr(host_client, "_COPY_FOR", 0.0)
    host_client._copies.clear()
    assert [host_client.app_copy("spring")[0].port for _ in range(2)] == [5001, 5001]
    assert [name for name, _ in host.bodies()].count(path) == 5
    host.answers[path] = 503, {"error": "Docker did not answer."}
    with pytest.raises(Refused):
        host_client.app_copy("spring")


def test_recovery_needs_the_running_card_of_that_incident(root, host):
    from hermes_cli.oma_maintenance import ensure, publish

    ensure()

    def incident():
        name = str(uuid4())
        return name, publish({
            "id": name, "source": "catalog", "target": "ghost", "app_id": "ghost", "instance_id": "demo", "deployment_id": str(uuid4()),
            "first_seen": 1700000000000, "last_seen": 1700000030000, "occurrences": 2, "state": "open", "evidence": {"reason": "exited"},
            "delivery": "pending", "task_id": None})["task_id"]

    def recover(name, **caller):
        return ask(who(root, turn="task", **caller), f"-m hermes_cli.oma_maintenance recover {name}", "hermes")

    host.answers["recover"] = 200, {"status": "started"}
    (first, card), (second, other) = incident(), incident()
    assert recover(first, task_id=card).code == 1  # nobody works on it yet
    with connect_closing(board="maintenance") as conn:
        for task in (card, other):
            assert kb.claim_task(conn, task)
    for name, caller in ((first, {}), (first, {"task_id": other}), (second, {"task_id": card}), (str(uuid4()), {"task_id": card}),
                         ("latest", {"task_id": card}), (first, {"task_id": card, "subagent": True})):
        assert recover(name, **caller).code == 1
    assert host.seen == []
    answer = recover(first, task_id=card)
    assert (answer.code, json.loads(answer.out)) == (0, {"status": "started"})
    assert host.bodies() == [("recover", {"incident_id": first, "task_id": card})]
    assert ask(who(root, "default", turn="owner", task_id=card), f"-m hermes_cli.oma_maintenance recover {first}", "hermes").code == 2
