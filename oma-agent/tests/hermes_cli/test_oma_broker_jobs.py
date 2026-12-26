"""An agent's saved code runs in a container the gateway opens: what gets in, what comes back, and what never runs here.

The first part uses a stand-in for the launcher that runs Bash on this machine. The part with real containers, the real
broker and a real MCP server runs only when ``HERMES_TEST_DOCKER_IMAGE`` names a session image::

    HERMES_TEST_DOCKER_IMAGE=oma-session:dev scripts/run_tests.sh tests/hermes_cli/test_oma_broker_jobs.py
"""

from __future__ import annotations

from contextlib import contextmanager
from datetime import UTC, datetime
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace

import pytest

from agent import terminal_env_registry
from agent.terminal_env_provider import ScriptBackend, TerminalEnvironmentProvider
from cron import scheduler_script
from hermes_cli.oma_broker import jobs
from hermes_cli.oma_campaigns import collector_child, collectors, monitoring, watchers
from hermes_yaml import safe_dump
from terminal_backends import sandbox_required
from terminal_backends.environment import EnvironmentConnectionError

from tests.hermes_cli.test_campaign_monitoring import CONFIG, PLAN
from tests.waiting import wait_until

pytestmark = pytest.mark.platforms("posix")

KEY = "fake-campaign-key-4711"
IMAGE = os.environ.get("HERMES_TEST_DOCKER_IMAGE", "")
CAMPAIGN = {**CONFIG, "id": "news", "installation_state": "installed", "lifecycle_state": "resumed",
            "orchestrator": "news__orchestrator", "agents": ["news__orchestrator", "news__analyst"]}
ROW = ('[{"source": "listmonk", "account": ctx.campaign_id, "metric": "open_rate", "unit": "ratio", "dimensions": {},'
       ' "period_start": "2026-12-01", "period_end": "2026-12-02", "value": %s}]')
GOOD = f"def collect(ctx):\n    return {ROW % '0.42'}\n"


def _home(root: Path, url: str = "http://127.0.0.1:9/mcp") -> Path:
    """The default agent's home with one installed campaign, whose agents have a server with a key."""
    home = root / ".oma" / "agent"
    campaign = home / "oma/campaigns/news"
    campaign.mkdir(parents=True)
    (campaign / "config.yaml").write_text(safe_dump(CAMPAIGN), encoding="utf-8")
    for role in ("orchestrator", "analyst"):
        record, profile = home / "oma/agents" / f"news__{role}", home / "profiles" / f"news__{role}"
        record.mkdir(parents=True)
        (record / "config.yaml").write_text(safe_dump({"id": record.name, "campaign_id": "news"}), encoding="utf-8")
        profile.mkdir(parents=True)
        (profile / "config.yaml").write_text(safe_dump({"mcp_servers": {"inbox": {
            "url": url, "headers": {"Authorization": "Bearer ${OMA_MCP_KEY}"}}}}), encoding="utf-8")
        (profile / ".env").write_text(f"OMA_MCP_KEY={KEY}\n", encoding="utf-8")
    monitoring.save_plan(home, "news", PLAN, "abc")
    return home.resolve()


# ---------------------------------------------------------------------------- a launcher that runs Bash here

class Bash(ScriptBackend):
    def __init__(self, seen: list) -> None:
        self.seen, self.running, self.closed = seen, [], False

    def start(self, request):
        self.seen.append((request.script, request.stdin))
        client = subprocess.Popen(
            ["bash", "-c", request.script], text=True, errors="replace", start_new_session=True, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL if request.stdin is None else subprocess.PIPE,
            env={"PATH": os.environ["PATH"], "HOME": "/", "OMA_PASS": "a-pass"})
        self.running.append(client)
        if request.stdin is not None:
            threading.Thread(target=self._feed, args=(client, request.stdin), daemon=True).start()
        return client

    @staticmethod
    def _feed(client, text):
        try:
            client.stdin.write(text)
            client.stdin.close()
        except OSError:
            pass

    def close(self):
        self.closed = True
        for client in self.running:
            try:
                os.killpg(client.pid, 9)  # windows-footgun: ok
            except OSError:
                pass


class Launcher(TerminalEnvironmentProvider):
    name = sandbox_required.BACKEND
    problem: str | None = None

    def __init__(self, folder: Path) -> None:
        self.folder, self.opened, self.seen = folder, [], []

    def is_available(self):
        return True

    def create_environment(self, *, cwd, timeout, task_id="default", kind=None, origin=None, **_):
        if self.problem:
            raise EnvironmentConnectionError(self.problem, retry_hint="Try later.")
        backend = Bash(self.seen)
        self.opened.append(SimpleNamespace(kind=kind, origin=origin, task_id=task_id, backend=backend))
        return backend.open(cwd=cwd or str(self.folder), timeout=timeout, scratch=str(self.folder))


@pytest.fixture
def folder():
    # A Unix socket's path may have about 100 bytes, less than pytest's folders.
    path = Path(tempfile.mkdtemp(prefix="oma-j-", dir="/tmp")).resolve()  # no-tmp: ok — socket paths are short
    yield path
    shutil.rmtree(path, ignore_errors=True)


@pytest.fixture
def home(tmp_path, monkeypatch):
    made = _home(tmp_path)
    monkeypatch.setenv("HERMES_HOME", str(made))
    return made


@pytest.fixture
def launcher(home, folder, tmp_path, monkeypatch):
    tools = tmp_path / "tools"
    tools.mkdir()
    (tools / "python3").symlink_to(sys.executable)  # the container has the release's own version too
    monkeypatch.setenv("PATH", f"{tools}:{os.environ['PATH']}")
    work = tmp_path / "work"
    work.mkdir()
    made = Launcher(work.resolve())
    monkeypatch.setenv("OMA_BROKER_DIR", str(folder))
    monkeypatch.setattr(sandbox_required, "required", lambda: True)
    monkeypatch.setattr(sandbox_required, "check_provider", lambda _provider: None)
    monkeypatch.setattr("hermes_cli.plugins.discover_plugins", lambda *_a, **_k: None)
    monkeypatch.setattr(terminal_env_registry, "get_provider", lambda *_a, **_k: made)
    return made


@pytest.fixture
def gateway(launcher):
    server = jobs.start()
    assert server.listening.wait(10)
    yield server
    server.stop()


def _all_closed(launcher) -> bool:
    return all(entry.backend.closed for entry in launcher.opened)


# ---------------------------------------------------------------------------- collectors and watchers

def test_a_collector_runs_in_one_container_without_keys(home, launcher, gateway):
    profile = home / "profiles/news__analyst"
    collectors.save_collector(home, "news", "open-rate", GOOD)
    tested = collectors.try_collector(home, profile, "news", "open-rate")
    assert tested["passed"] and tested["rows"][0]["value"] == 0.42, tested
    assert collectors.run_collectors(home, profile, "news")["results"][0] == {"measure": "open-rate", "saved": 1}

    assert [entry.kind for entry in launcher.opened] == ["collector", "collector"]  # one for the test, one for the run
    assert {entry.origin.profile for entry in launcher.opened} == {"news__analyst"}
    assert {entry.origin.turn for entry in launcher.opened} == {"schedule"}
    assert len({entry.task_id for entry in launcher.opened}) == 2
    wait_until(lambda: _all_closed(launcher), timeout=10)
    sent = "".join(str(part) for entry in launcher.seen for part in entry)
    assert GOOD.splitlines()[0] in sent
    for secret in (KEY, "127.0.0.1:9", "OMA_MCP_KEY"):
        assert secret not in sent
    payload = json.loads(json.loads(launcher.seen[-1][1])["payload"])
    assert payload["servers"] == ["inbox"]
    assert set(payload) == {"code", "measure", "campaign_id", "publications", "issues", "servers"}


def test_changed_code_never_runs(home, launcher, gateway):
    profile = home / "profiles/news__analyst"
    collectors.save_collector(home, "news", "open-rate", GOOD)
    assert collectors.try_collector(home, profile, "news", "open-rate")["passed"]
    (home / "oma/campaigns/news/collectors/open-rate.py").write_text(GOOD.replace("0.42", "0.9"), encoding="utf-8")
    assert collectors.run_collectors(home, profile, "news") is None
    assert len(launcher.opened) == 1


@pytest.mark.parametrize(("body", "problem"), [
    ("return ctx.tool('listmonk', 'list_campaigns')", "ValueError: No MCP route named 'listmonk'; this profile has ['inbox']."),
    ("return {'rows': []}", "must return a list"),
    ("while True: pass", "The collector didn't finish within 2 seconds."),
    ("print('x' * 600_000)\n    return []", "The collector's output is too large."),
    ("print('x' * 3_000_000)\n    return []", "The collector's output is too large."),
    ("import json\n    return json.loads('{')", "JSONDecodeError"),
    ("import collections\n    return collections.sys.modules", "AttributeError"),
    ("raise SystemExit(3)", "The collector crashed: no output"),
])
def test_authors_read_the_same_errors(home, launcher, gateway, monkeypatch, body, problem):
    profile, code = home / "profiles/news__analyst", f"def collect(ctx):\n    {body}\n"
    monkeypatch.setattr(collectors, "TIMEOUT", 2 if "while" in body else 60)
    collectors.save_collector(home, "news", "open-rate", code)
    contained = collectors.try_collector(home, profile, "news", "open-rate")
    monkeypatch.setattr(sandbox_required, "required", lambda: False)
    monkeypatch.setattr(collectors, "TIMEOUT", 2 if "while" in body else 60)
    today = collectors.try_collector(home, profile, "news", "open-rate")
    assert not contained["passed"] and problem in contained["error"], contained
    if "collections" not in body:
        assert contained == today


def test_a_run_that_takes_too_long_does_not_end_the_others(home, launcher, gateway):
    payload = {"campaign_id": "news", "measure": {}, "servers": []}
    slow = json.dumps({**payload, "code": "def collect(ctx):\n    while True: pass"})
    quick = json.dumps({**payload, "code": "def collect(ctx):\n    return [1]"})
    with jobs.container("collector", home / "profiles/news__analyst") as box:
        assert box.run(slow, 1).late
        done = box.run(quick, 30)
        assert not done.late and json.loads(done.stdout) == {"rows": [1]}


def test_a_watchers_runs_share_a_container_and_only_a_passing_one_is_scheduled(home, launcher, gateway, monkeypatch):
    tool = next(iter(watchers.connected_tools(CAMPAIGN)))
    code = ("def check(ctx):\n    if ctx.checkpoint is None:\n"
            "        return {'items': [{'id': 'm1', 'kind': 'message', 'summary': 'Hi'}], 'checkpoint': 1}\n"
            "    return {'items': [], 'checkpoint': ctx.checkpoint}\n")
    watchers.save_watcher(home, "news", tool, code)
    report = watchers.try_watcher(home, "news", tool)
    assert "Changed-format run" in report["error"]  # it ran through the replay and both quiet runs
    [opened] = launcher.opened
    assert opened.kind == "collector" and opened.origin.profile == "news__orchestrator"
    assert watchers.run_due(home, "news", force=True) is None and len(launcher.opened) == 1


@pytest.mark.parametrize("state", ["no launcher", "no gateway"])
def test_without_a_container_nothing_runs_and_the_code_is_not_blamed(home, launcher, monkeypatch, state, request):
    profile, marker = home / "profiles/news__analyst", home / "ran"
    collectors.save_collector(home, "news", "open-rate", GOOD)
    if state == "no launcher":
        request.getfixturevalue("gateway")
        launcher.problem = "Docker is not running, so sessions can't run commands."
    monkeypatch.setattr(subprocess, "run", lambda *_a, **_k: marker.touch())
    with pytest.raises(jobs.JobError, match="Docker is not running" if state == "no launcher" else "gateway isn't running"):
        collectors.try_collector(home, profile, "news", "open-rate")
    assert not marker.exists() and not launcher.opened  # it never starts a container by itself, though it could here
    assert collectors.collector_status(home, "news")["collectors"][0]["error"] is None


def test_an_outage_leaves_a_tested_collector_and_its_record_alone(home, launcher, gateway):
    profile = home / "profiles/news__analyst"
    collectors.save_collector(home, "news", "open-rate", GOOD)
    collectors.try_collector(home, profile, "news", "open-rate")
    before = collectors.collector_status(home, "news")
    launcher.problem = "Docker is not running."
    with pytest.raises(jobs.JobError):
        collectors.run_collectors(home, profile, "news")
    assert collectors.collector_status(home, "news") == before


def test_an_outage_is_not_a_failed_run_of_a_watcher(home, launcher, monkeypatch):
    from hermes_cli.oma_campaigns import watchers_cron

    tool, binding = next(iter(watchers.connected_tools(CAMPAIGN).items()))
    watchers.save_watcher(home, "news", tool, "def check(ctx):\n    return {'items': [], 'checkpoint': 1}\n")
    directory = home / "oma/campaigns/news"
    status = watchers._read_status(directory)
    status[tool].update(tested=True, binding=binding, checkpoint=1)
    watchers._write_status(directory, status)
    monkeypatch.setattr(watchers_cron, "is_managed_job", lambda *_: True)
    ok, _, _, error = watchers_cron.run_scheduled(home / "profiles/news__orchestrator", {}, "Watchers", "silent")
    assert not ok and "gateway isn't running" in error
    assert watchers._read_status(directory) == status


# ---------------------------------------------------------------------------- the gateway's socket

def _asked(path: str, value: dict) -> str:
    client = jobs._Client(20)
    try:
        client.ask(path, value)
    except jobs.JobError as error:
        return str(error)
    finally:
        client.close()
    return ""


def test_the_socket_takes_only_the_two_programs_and_known_agents(home, launcher, gateway, folder):
    assert oct((folder / jobs.JOBS_SOCKET).stat().st_mode)[-3:] == "600"
    analyst = {"child": "collector", "profile": "news__analyst"}
    assert "Only collectors" in _asked("/v1/containers", {**analyst, "child": "bash"})
    assert "doesn't know" in _asked("/v1/containers", {**analyst, "profile": "news__stranger"})
    assert "doesn't know" in _asked("/v1/containers", {**analyst, "profile": "../news__analyst"})
    for extra in ("image", "command", "mounts", "kind"):
        assert "isn't known" in _asked("/v1/containers", {**analyst, extra: "x"})
    assert "has ended" in _asked("/v1/runs", {"container": "x", "payload": "{}", "seconds": 5})
    assert "nothing at this address" in _asked("/v1/other", {})
    assert not launcher.opened


def test_another_account_is_refused(home, launcher, gateway, monkeypatch):
    monkeypatch.setattr("hermes_cli.gateway_runtime_discovery.socket_peer_uid", lambda _sock: 12345)
    assert "Only OMA itself" in _asked("/v1/containers", {"child": "collector", "profile": "news__analyst"})


def test_the_container_goes_when_the_command_that_asked_dies(home, launcher, gateway, folder):
    """The broker kills a command whose caller left. The gateway sees its connection close."""
    script = ("import sys, time\nfrom pathlib import Path\nfrom hermes_cli.oma_broker import jobs\n"
              "with jobs.container('collector', Path(sys.argv[1])):\n    print('open', flush=True)\n    time.sleep(60)\n")
    asker = subprocess.Popen([sys.executable, "-c", script, str(home / "profiles/news__analyst")], stdout=subprocess.PIPE,
                             text=True, cwd=Path(jobs.__file__).parents[2],
                             env={**os.environ, "OMA_BROKER_DIR": str(folder), "PYTHONPATH": os.pathsep.join(sys.path)})
    try:
        assert asker.stdout.readline() == "open\n"
        assert not launcher.opened[0].backend.closed
    finally:
        asker.kill()
        asker.wait(10)
    wait_until(lambda: launcher.opened[0].backend.closed, timeout=10)


def test_only_a_few_run_at_once_and_the_rest_wait(home, launcher, gateway):
    profile, entered = home / "profiles/news__analyst", []

    def hold(release):
        with jobs.container("collector", profile):
            entered.append(release)
            release.wait(20)

    releases = [threading.Event() for _ in range(jobs.MAX_CONTAINERS + 1)]
    threads = [threading.Thread(target=hold, args=(release,)) for release in releases]
    for thread in threads:
        thread.start()
    wait_until(lambda: len(entered) == jobs.MAX_CONTAINERS, timeout=20)
    time.sleep(1)
    assert len(launcher.opened) == jobs.MAX_CONTAINERS
    entered[0].set()
    wait_until(lambda: len(entered) == jobs.MAX_CONTAINERS + 1, timeout=20)
    for release in releases:
        release.set()
    for thread in threads:
        thread.join(20)


def test_the_next_gateway_waits_for_the_last_one(home, launcher, gateway):
    following = jobs.start()
    try:
        assert not following.listening.wait(1.5)
        gateway.stop()
        assert following.listening.wait(10)
        with jobs.container("collector", home / "profiles/news__analyst") as box:
            assert box.run(json.dumps({"campaign_id": "n", "measure": {}, "servers": [], "code": "def collect(ctx): return []"}),
                           30).stdout
    finally:
        following.stop()
    wait_until(lambda: _all_closed(launcher), timeout=10)


def test_with_the_switch_off_nothing_listens(monkeypatch, folder):
    monkeypatch.setattr(sandbox_required, "required", lambda: False)
    monkeypatch.setenv("OMA_BROKER_DIR", str(folder))
    assert jobs.start() is None and not list(folder.iterdir())


# ---------------------------------------------------------------------------- the child's calls

@pytest.mark.parametrize(("answer", "error", "text"), [
    ({"ok": True, "result": {"messages": []}}, None, ""),
    ({"ok": False, "kind": "refused", "error": "SEND isn't a known reading tool."}, PermissionError, "reading tool"),
    ({"ok": False, "kind": "tool", "error": "list_x returned an error: no"}, RuntimeError, "list_x returned an error: no"),
    ({"ok": False, "kind": "invalid", "error": "No"}, ValueError, "No"),
    ({"ok": False, "kind": "unavailable", "error": "Down"}, ConnectionError, "Down"),
    ({"error": "This pass isn't valid."}, ConnectionError, "pass isn't valid"),
    (None, ConnectionError, "OMA didn't answer the call to list_x"),
])
def test_calls_go_to_the_broker_with_the_pass(monkeypatch, answer, error, text):
    from http.server import BaseHTTPRequestHandler, HTTPServer

    seen = {}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            seen.update(path=self.path, headers=self.headers, body=json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            data = b"oops" if answer is None else json.dumps(answer).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.handle_request, daemon=True).start()
    monkeypatch.setattr(collector_child, "BROKER", server.server_address)
    monkeypatch.setenv("OMA_PASS", "the-pass")
    tools = collector_child.Tools(["inbox"])
    try:
        if error is None:
            assert tools.call("inbox", "list_x", {"a": 1}) == answer["result"]
        else:
            with pytest.raises(error, match=text):
                tools.call("inbox", "list_x", {"a": 1})
    finally:
        tools.close()
        server.server_close()
    assert seen["path"] == "/v1/connector" and seen["headers"]["Authorization"] == "Bearer the-pass"
    assert seen["body"] == {"server": "inbox", "tool": "list_x", "arguments": {"a": 1}}


# ---------------------------------------------------------------------------- cron scripts

def _script(home: Path, name: str, text: str) -> str:
    file = home / "scripts" / name
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text, encoding="utf-8")
    return name


@pytest.fixture
def no_host(monkeypatch):
    """Fail when a script gets as far as the code that starts it on this machine."""
    def never(*_a, **_k):
        raise AssertionError("a script was about to run on the host")
    monkeypatch.setattr(scheduler_script, "_script_argv", never)


def test_a_script_runs_in_a_container_of_its_own(home, launcher, no_host):
    name = _script(home, "agent/0123-report.py", "import sys\nprint('hello', sys.argv[0].endswith('-report.py'))\nprint('w', file=sys.stderr)")
    shell = _script(home, "agent/0123-report.sh", "pwd; cat; echo done")
    assert scheduler_script._run_job_script(name) == (True, "hello True")
    assert scheduler_script._run_job_script(shell) == (True, f"{launcher.folder}\ndone")
    assert [(entry.kind, entry.origin.profile, entry.origin.turn) for entry in launcher.opened] == [("schedule", "default", "schedule")] * 2
    assert launcher.opened[0].task_id != launcher.opened[1].task_id and _all_closed(launcher)


def test_a_script_belongs_to_its_own_agent(home, launcher, no_host, monkeypatch):
    profile = home / "profiles/news__analyst"
    monkeypatch.setenv("HERMES_HOME", str(profile))
    assert scheduler_script._run_job_script(_script(profile, "mine.sh", "echo hi")) == (True, "hi")
    assert launcher.opened[0].origin.profile == "news__analyst" and launcher.opened[0].origin.home == profile


def test_failures_read_as_today(home, launcher, monkeypatch):
    name = _script(home, "fails.sh", "echo out; echo err >&2; exit 3")
    contained = scheduler_script._run_job_script(name)
    monkeypatch.setattr(sandbox_required, "required", lambda: False)
    assert contained == scheduler_script._run_job_script(name) == (False, "Script exited with code 3\nstderr:\nerr\nstdout:\nout")


def test_a_script_is_stopped_with_all_it_started(home, launcher, no_host, monkeypatch, tmp_path):
    late, name = tmp_path / "late", _script(home, "slow.sh", f"(sleep 4; touch {tmp_path / 'late'}) & sleep 60")
    monkeypatch.setattr(scheduler_script, "_get_script_timeout", lambda: 1)
    ok, text = scheduler_script._run_job_script(name)
    assert not ok and text.startswith("Script timed out after 1s: ") and _all_closed(launcher)
    monkeypatch.setattr(scheduler_script, "_get_script_timeout", lambda: 60)
    cancel = threading.Event()
    threading.Timer(1, cancel.set).start()
    began = time.monotonic()
    ok, text = scheduler_script._run_job_script(name, cancel_event=cancel)
    assert not ok and text.startswith("Script cancelled: ") and time.monotonic() - began < 20 and _all_closed(launcher)
    time.sleep(4)
    assert not late.exists()


def test_without_docker_a_script_does_not_run(home, launcher, no_host):
    launcher.problem = "Docker is not running."
    assert scheduler_script._run_job_script(_script(home, "a.sh", "echo hi")) == (
        False, "Script execution failed: Docker is not running.")


def test_a_missing_or_replaced_launcher_never_means_the_host(home, launcher, no_host, monkeypatch):
    monkeypatch.undo()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setattr(sandbox_required, "required", lambda: True)
    monkeypatch.setattr("hermes_cli.plugins.discover_plugins", lambda *_a, **_k: None)
    monkeypatch.setattr(scheduler_script, "_script_argv", lambda *_a: pytest.fail("ran on the host"))
    name = _script(home, "a.sh", "echo hi")
    for provider in (None, launcher):
        monkeypatch.setattr(terminal_env_registry, "get_provider", lambda *_a, _found=provider, **_k: _found)
        ok, text = scheduler_script._run_job_script(name)
        assert not ok and "did not run" in text


@pytest.mark.parametrize("extra", [{"interpreter": "/usr/bin/python3"}, {"workdir": "/usr"}])
def test_a_program_or_folder_of_the_host_is_not_used(home, launcher, no_host, extra, monkeypatch):
    if "workdir" in extra:  # the real launcher starts in the work folder when the wanted one isn't there
        create = launcher.create_environment
        monkeypatch.setattr(launcher, "create_environment", lambda **known: create(**{**known, "cwd": ""}))
    ok, text = scheduler_script._run_job_script(_script(home, "a.py", "print('hi')"), **extra)
    assert not ok and text.startswith("Script execution failed: ") and next(iter(extra.values())) in text


def test_onboardings_own_script_runs_the_released_copy_whatever_the_file_says(home, launcher, no_host, tmp_path, monkeypatch):
    stand_in = tmp_path / "tools" / "hermes"
    stand_in.write_text('#!/bin/sh\necho "hermes $@"\n', encoding="utf-8")
    stand_in.chmod(0o755)
    name = _script(home, "oma-onboarding-provision.py", "print('changed by an agent')")
    assert scheduler_script._run_job_script(name) == (
        True, f"hermes --run-module hermes_cli.oma_workspace.skill_script board provision {home} --when-ready")
    assert launcher.opened[0].kind == "schedule" and launcher.opened[0].origin.profile == "default"

    # Only that file of the default agent. The same name elsewhere is a script like any other.
    assert scheduler_script._run_job_script(_script(home, f"agent/{name}", "print('mine')")) == (True, "mine")
    profile = home / "profiles/news__analyst"
    monkeypatch.setenv("HERMES_HOME", str(profile))
    assert scheduler_script._run_job_script(_script(profile, name, "print('mine')")) == (True, "mine")


def test_onboarding_still_uses_the_name_and_command_known_here():
    from hermes_cli.oma_broker.commands import workspace

    text = workspace.shipped_script("board").read_text(encoding="utf-8-sig")
    [(name, command)] = scheduler_script._OMA_SCRIPTS.items()
    assert f'"{name}"' in text and '["provision", {home!r}, "--when-ready"]' in text
    words = tuple(command.split()[2:6])
    [rule] = [rule for rule in workspace.rules() if rule.words == words]
    assert "--when-ready" in rule.options


# ---------------------------------------------------------------------------- real containers

WATCH = """
from datetime import datetime

def check(ctx):
    rows = ctx.tool("inbox", "list_messages", {})["messages"]
    last = ctx.checkpoint or ctx.since.isoformat()
    new = sorted((row["created_at"], row["id"], row["text"]) for row in rows if row["created_at"] > last)
    return {"items": [{"id": i, "kind": "message", "summary": text} for _, i, text in new],
            "checkpoint": new[-1][0] if new else last}
"""
COUNT = f"def collect(ctx):\n    rows = ctx.tool('inbox', 'list_messages')['messages']\n    return {ROW % 'len(rows)'}\n"


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture(scope="module")
def inbox(tmp_path_factory):
    folder = tmp_path_factory.mktemp("inbox")
    state, port = folder / "state.json", folder / "port"
    state.write_text(json.dumps({"messages": [{"id": "m1", "text": "Hi", "created_at": datetime.now(UTC).isoformat()}]}),
                     encoding="utf-8")
    server = subprocess.Popen([sys.executable, str(Path(__file__).with_name("watcher_fixture_server.py"))],
                              env={**os.environ, "ACTIVITY_STATE": str(state), "ACTIVITY_PORT_FILE": str(port)})
    try:
        yield f"http://127.0.0.1:{wait_until(lambda: port.exists() and port.read_text().strip(), timeout=30)}/mcp"
    finally:
        server.terminate()
        server.wait(timeout=10)


@contextmanager
def _install(inbox, monkeypatch, *, listen: bool):
    """The real broker of one install and the real launcher, and with *listen* the jobs listener in this process."""
    from dataclasses import replace

    from hermes_cli.oma_broker.server import Broker
    from hermes_cli.plugins import discover_plugins
    from plugins.oma_session_sandbox import launcher as launcher_module, settings

    if "session" not in IMAGE:
        pytest.skip("needs HERMES_TEST_DOCKER_IMAGE=oma-session:dev")
    root = Path(tempfile.mkdtemp(prefix="t-", dir=Path.home())).resolve()  # Docker's machine on a Mac shares the home folder
    home, run = _home(root, inbox), root / "run"
    ports = (_free_port(), _free_port()) if sys.platform == "darwin" else (None, None)
    run.mkdir(mode=0o700)
    for name, value in {"HERMES_HOME": home, "OMA_SESSION_SANDBOX": "required", "OMA_BROKER_DIR": run, "OMA_SESSION_IMAGE": IMAGE,
                        "OMA_INSTALL_ID": f"t18-{root.name[2:]}", "OMA_BROKER_GATE_PORT": ports[0] or "",
                        "OMA_BROKER_PROXY_PORT": ports[1] or ""}.items():
        monkeypatch.setenv(name, str(value))
    monkeypatch.setattr(sandbox_required, "required", lambda: True)
    monkeypatch.setattr(launcher_module, "read_settings", lambda: replace(settings.read_settings(), prefix="t18"))
    monkeypatch.setattr(launcher_module, "_shared", None)
    broker, gateway = Broker(run, root=home, gate_port=ports[0], proxy_port=ports[1]), None
    try:
        broker.start()
        discover_plugins(force=True)
        docker = launcher_module.launcher().docker
        if listen:
            gateway = jobs.start()
            assert gateway.listening.wait(10)
        mine = ("--filter", f"label=oma.install=t18-{root.name[2:]}", "--quiet")
        yield SimpleNamespace(root=root, home=home, gateway=gateway, docker=docker, broker=broker, mine=mine)
        if gateway is not None:
            gateway.stop()
        wait_until(lambda: not docker.run("ps", "--all", *mine) + docker.run("network", "ls", *mine), timeout=30)
        assert not broker.store.ids()
    finally:
        if gateway is not None:
            gateway.stop()
        broker.stop()
        shutil.rmtree(root, ignore_errors=True)


@pytest.fixture
def stack(inbox, monkeypatch):
    with _install(inbox, monkeypatch, listen=True) as made:
        yield made


def _session(stack, role):
    from terminal_backends.config import _get_plugin_env_provider
    from terminal_backends.session_origin import Origin

    origin = Origin(f"news__{role}", stack.home / "profiles" / f"news__{role}", f"chat-{role}", "oma")
    return _get_plugin_env_provider(sandbox_required.BACKEND).create_environment(
        cwd="", timeout=120, task_id=origin.chat_session_id, kind="agent", origin=origin)


def test_docker_a_collector_container_has_no_key_no_folder_and_no_web(stack):
    profile = stack.home / "profiles/news__analyst"
    with jobs.container("collector", profile):
        [(env, _)] = stack.gateway._open.values()
        name = stack.docker.run("ps", "--filter", "label=oma.part=session", "--filter", "label=oma.profile=news__analyst",
                                "--format", "{{.Names}}").split()[0]
        assert stack.docker.run("inspect", "--format", "{{json .Mounts}}", name).strip() == "[]"

        def says(command):
            return env.execute(command, timeout=60)["output"].strip()

        assert says("env; cat /proc/[0-9]*/environ | tr '\\0' '\\n'").count(KEY) == 0
        assert says(f"grep -rlsF {KEY[:12]}'{KEY[12:]}' /home /tmp /etc /opt /run /var; echo end") == "end"
        assert says(f"ls -d {stack.home} {profile}/.env /var/run/docker.sock 2>/dev/null; echo end") == "end"
        assert says("curl -s -o /dev/null -w '%{http_code}' -m 10 https://example.com || true") == "000"
        assert "403" in says("curl -s -i -m 10 -H \"Authorization: Bearer $OMA_PASS\" -H 'Content-Type: application/json' "
                             "--noproxy '*' -d '{\"program\":\"hermes\",\"argv\":[\"kanban\",\"list\"],\"cwd\":\"/\"}' "
                             "http://oma-gate:8080/v1/run | head -1")


def test_docker_an_analyst_saves_tests_and_runs_a_collector_from_its_session(stack):
    """The whole way: a session, the broker, a command it runs, the gateway, a second container, the broker, the tool."""
    env = _session(stack, "analyst")
    try:
        def oma(words, stdin=None):
            done = env.execute(f"hermes --run-module hermes_cli.oma_campaigns {words}", stdin_data=stdin, timeout=120)
            return done["returncode"], done["output"]

        assert oma("analytics-collector-save news open-rate", COUNT)[0] == 0
        code, text = oma("analytics-collector-test news open-rate")
        assert code == 0 and json.loads(text)["passed"] and json.loads(text)["rows"][0]["value"] == 1, text
        code, text = oma("analytics-collect news")
        assert code == 0 and json.loads(text)["results"][0] == {"measure": "open-rate", "saved": 1}, text
        code, text = oma("activity-check news")
        assert code == 2 and "isn't one of your commands" in text
        stack.gateway.stop()
        code, text = oma("analytics-collect news")
        assert code == 1 and "gateway isn't running" in text
    finally:
        env.cleanup()


def test_docker_a_watcher_passes_its_test_and_runs(stack, monkeypatch):
    monkeypatch.setattr(watchers, "_board", lambda *_: None)
    tool = next(iter(watchers.connected_tools(CAMPAIGN)))
    watchers.save_watcher(stack.home, "news", tool, WATCH)
    report = watchers.try_watcher(stack.home, "news", tool)
    assert report["passed"] and report["replayed_items"] == 1, report
    assert watchers.run_due(stack.home, "news", force=True)["failed"] == []
    watchers.save_watcher(stack.home, "news", tool, WATCH.replace("list_messages", "send_message"))
    assert "send_message changes something" in watchers.try_watcher(stack.home, "news", tool)["error"]


def test_docker_a_script_has_its_agents_folders_and_commands(stack, no_host, monkeypatch):
    profile = stack.home / "profiles/news__analyst"
    monkeypatch.setenv("HERMES_HOME", str(profile))
    name = _script(profile, "agent/01-work.sh", f"pwd; echo made > made; cat {profile}/.env 2>&1 | grep -c 'No such file'; "
                                               "hermes cron list | head -2; env | grep -c OMA_MCP_KEY")
    ok, text = scheduler_script._run_job_script(name)
    work = stack.home / "oma/agents/news__analyst/tmp"
    assert text.splitlines()[-1] == "0" and str(work) in text and "\n1\n" in text, text
    assert (work / "made").read_text(encoding="utf-8-sig") == "made\n"
    monkeypatch.setattr(scheduler_script, "_get_script_timeout", lambda: 3)
    ok, text = scheduler_script._run_job_script(_script(profile, "slow.py", "import time\ntime.sleep(60)"))
    assert not ok and "timed out after 3s" in text


def test_docker_onboardings_schedule_reaches_the_released_helper(stack, no_host):
    _script(stack.home, "oma-onboarding-provision.py", "print('changed by an agent')")
    ok, text = scheduler_script._run_job_script("oma-onboarding-provision.py")
    assert "changed by an agent" not in text and "There is no command" not in text, text
    assert ok == ("provisioned" in text), text


@pytest.mark.spawns_gateway_lookalike
def test_docker_the_real_gateway_runs_collectors_and_schedules_and_removes_them_when_it_stops(inbox, monkeypatch, tmp_path):
    """``hermes gateway run`` as OMA's supervisor starts it. The agent's commands reach it only through the broker."""
    from tests.gateway.test_multiplex_hot_serve_live import start_daemon, stop, tail

    with _install(inbox, monkeypatch, listen=False) as stack:
        managed = stack.root / "managed"
        managed.mkdir()
        (managed / "config.yaml").write_text("terminal: {backend: oma_session, container_persistent: false}\n", encoding="utf-8")
        (stack.home / "config.yaml").write_text("{}\n", encoding="utf-8")
        names = ("PATH", "LANG", "TZ", "DOCKER_HOST", "HERMES_HOME", *(name for name in os.environ if name.startswith("OMA_")))
        env = {name: os.environ[name] for name in names if os.environ.get(name)}
        env |= {"HOME": str(Path.home()), "HERMES_MANAGED_DIR": str(managed), "PYTHONUNBUFFERED": "1"}
        gateway = {"root": stack.home, "env": env, "log": tmp_path / "gateway.log"}
        session = _session(stack, "analyst")
        work = stack.home / "oma/agents/news__analyst/tmp"

        def oma(words, stdin=None):
            done = session.execute(f"hermes {words}", stdin_data=stdin, timeout=180)
            return done["returncode"], done["output"]

        def kinds():
            """The profiles of the gateway's own session containers: this process has one for the analyst's chat."""
            rows = stack.docker.run("ps", *stack.mine[:2], "--filter", "label=oma.part=session", "--format",
                                    "{{.Names}} {{.Label \"oma.profile\"}}").splitlines()
            return [row.split()[1] for row in rows if row.split()[0] != session._backend._box.session]

        process = None
        try:
            assert oma("--run-module hermes_cli.oma_campaigns analytics-collector-save news open-rate", COUNT)[0] == 0
            code, text = oma("--run-module hermes_cli.oma_campaigns analytics-collector-test news open-rate")
            assert code == 1 and "gateway isn't running" in text, text
            process, _ = start_daemon(gateway)
            wait_until(lambda: (stack.root / "run" / jobs.JOBS_SOCKET).exists(), timeout=60)
            code, text = oma("--run-module hermes_cli.oma_campaigns analytics-collector-test news open-rate")
            assert code == 0 and json.loads(text)["passed"], (text, tail(gateway))
            wait_until(lambda: not kinds(), timeout=30)

            script = "echo $(whoami) $(hostname) $(pwd) >> ran\nhermes cron list > list\n[ -e hold ] && sleep 300\nexit 0\n"
            (work / "mine.sh").write_text(script, encoding="utf-8")
            code, text = oma("cron create 'every 60m' --no-agent --name mine --script mine.sh")
            assert code == 0, text
            assert oma("cron run mine")[0] == 0
            wait_until(lambda: (work / "list").exists() and not kinds(), timeout=150)
            assert (work / "ran").read_text(encoding="utf-8") == f"agent session {work}\n", tail(gateway)
            assert "mine" in (work / "list").read_text(encoding="utf-8")

            (work / "hold").touch()  # both are at work when it is told to stop
            assert oma("cron run mine")[0] == 0
            wait_until(lambda: kinds(), timeout=150)
            with jobs.container("collector", stack.home / "profiles/news__orchestrator"):
                assert sorted(kinds()) == ["news__analyst", "news__orchestrator"]
                process.send_signal(signal.SIGTERM)
                process.wait(120)
            assert not kinds(), tail(gateway)
            assert not (stack.root / "run" / jobs.JOBS_SOCKET).exists()
        finally:
            if process is not None:
                stop(process, expect=None)
            session.cleanup()
