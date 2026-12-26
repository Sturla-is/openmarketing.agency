"""The session launcher against a fake broker on a real socket and a fake ``docker`` that runs commands here."""

from __future__ import annotations

import json
import os
import shutil
import socketserver
import stat
import sys
import tarfile
import tempfile
import threading
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from secrets import token_hex

import pytest

pytestmark = pytest.mark.platforms("posix")

if sys.platform != "win32":
    from plugins.oma_session_sandbox import launcher as launcher_module
    from plugins.oma_session_sandbox import provider as provider_module
    from plugins.oma_session_sandbox.docker_cli import Docker
    from plugins.oma_session_sandbox.launcher import Launcher
    from plugins.oma_session_sandbox.runs import Runs
    from plugins.oma_session_sandbox.settings import SandboxError, Settings, read_settings
from terminal_backends.session_origin import Origin
from tests.waiting import wait_until


class _UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


class FakeBroker:
    """The control socket of the contract. It keeps what it was asked."""

    def __init__(self, folder: Path, mounts: list[dict[str, object]]) -> None:
        self.path, self.mounts = folder / "control.sock", mounts
        self.sessions: dict[str, dict] = {}
        self.passes: dict[str, dict] = {}
        self.given: list[dict] = []
        self.opened: list[dict] = []
        self.known = {"default", "writer"}
        self.start()

    def start(self) -> None:
        broker = self

        class Handler(BaseHTTPRequestHandler):
            def address_string(self) -> str:
                return "launcher"

            def log_message(self, *_: object) -> None:
                pass

            def _answer(self, status: int, body: dict) -> None:
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self) -> None:
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                self._answer(*(broker.open(body) if self.path == "/v1/sessions" else broker.give(body)))

            def do_DELETE(self) -> None:
                kind, _, key = self.path.removeprefix("/v1/").partition("/")
                (broker.sessions if kind == "sessions" else broker.passes).pop(key, None)
                self._answer(200, {})

        self.path.unlink(missing_ok=True)
        self._server = _UnixServer(str(self.path), Handler)
        threading.Thread(target=self._server.serve_forever, args=(0.05,), daemon=True).start()

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self.path.unlink(missing_ok=True)
        self.sessions.clear()
        self.passes.clear()

    def open(self, body: dict) -> tuple[int, dict]:
        if body["profile"] not in self.known:
            return 403, {"error": "unknown profile"}
        self.opened.append(body)
        session = f"s{token_hex(8)}"
        self.sessions[session] = body
        return 200, {"session": session, "web_token": token_hex(32), "mounts": self.mounts, "role": "default",
                     "campaign_id": None}

    def give(self, body: dict) -> tuple[int, dict]:
        if body["session"] not in self.sessions:
            return 404, {"error": "This session has ended."}
        given = {**body, "id": f"p{token_hex(8)}", "pass": token_hex(32)}
        self.given.append(given)
        self.passes[given["id"]] = given
        return 200, {"id": given["id"], "pass": given["pass"]}


# Keeps containers and networks as files, and runs ``exec`` on this machine with only the environment it was given.
FAKE_DOCKER = '''#!{python} -IS
import json, os, pathlib, sys
state = pathlib.Path({state!r})
args = sys.argv[1:]
with open(state / "calls", "a") as calls:
    calls.write(json.dumps(args) + "\\n")
def stop(text, code=1):
    print(text, file=sys.stderr); sys.exit(code)
def flag(name):
    return (state / name).exists()
def values(name):
    return [args[i + 1] for i, word in enumerate(args) if word == name]
if flag("down"):
    stop("Cannot connect to the Docker daemon at unix:///x. Is the docker daemon running?")
if args[0] == "info":
    version = (state / "version").read_text() if flag("version") else "29.5.2"
    print(json.dumps({{"ServerVersion": version, "NCPU": 4, "MemTotal": 8 << 30}})); sys.exit()
if args[:2] == ["image", "inspect"]:
    if flag("no-image"): stop("Error response from daemon: No such image: " + args[-1])
    sys.exit()
if args[0] in ("cp", "start"):
    name = args[-1].split(":")[0]
    if not (state / "containers" / name).exists(): stop("Error response from daemon: No such container: " + name)
    if args[0] == "cp": (state / "copied").write_bytes(sys.stdin.buffer.read())
    sys.exit()
if args[0] == "run":
    (state / "token").write_text(os.environ["OMA_GATE_WEB_TOKEN"] if "OMA_GATE_WEB_TOKEN" in values("--env") else "")
if args[:2] == ["network", "create"] or args[0] in ("run", "create"):
    name = args[-1] if args[0] == "network" else values("--name")[0]
    labels = dict(value.split("=", 1) for value in values("--label"))
    (state / ("networks" if args[0] == "network" else "containers") / name).write_text(json.dumps(labels)); sys.exit()
if args[0] == "ps" or args[:2] == ["network", "ls"]:
    want = [value.removeprefix("label=").split("=", 1) for value in values("--filter")]
    for path in sorted((state / ("containers" if args[0] == "ps" else "networks")).iterdir()):
        labels = json.loads(path.read_text())
        if all(labels.get(key) == value for key, value in want):
            print(path.name + "\\t" + labels.get("oma.run", ""))
    sys.exit()
if args[0] == "rm" or args[:2] == ["network", "rm"]:
    if flag("stuck"): stop("Error response from daemon: device or resource busy")
    path = state / ("containers" if args[0] == "rm" else "networks") / args[-1]
    if not path.exists(): stop("Error response from daemon: No such container: " + args[-1])
    path.unlink(); sys.exit()
if args[0] == "inspect":
    if not (state / "containers" / args[-1]).exists(): stop("Error: No such object: " + args[-1])
    print("true"); sys.exit()
if args[0] == "exec":
    names, at = [], 1
    while args[at].startswith("-"):
        if args[at] == "--env": names.append(args[at + 1])
        at += 1 if args[at] == "-i" else 2
    if not (state / "containers" / args[at]).exists(): stop("Error response from daemon: No such container: " + args[at])
    if "fail()" in args[-1]:
        if flag("check"): stop((state / "check").read_text(), 9)
        sys.exit()
    os.execvpe(args[at + 1], args[at + 1:], {{"PATH": os.environ["PATH"], "HOME": str(state),
                                             **{{name: os.environ[name] for name in names}}}})
stop("unexpected: " + repr(args))
'''


class FakeDocker:
    def __init__(self, state: Path) -> None:
        self.state = state
        for name in ("containers", "networks"):
            (state / name).mkdir(parents=True)
        self.executable = state / "docker"
        self.executable.write_text(FAKE_DOCKER.format(python=sys.executable, state=str(state)), encoding="utf-8")
        self.executable.chmod(self.executable.stat().st_mode | stat.S_IXUSR)

    def set(self, name: str, text: str = "") -> None:
        (self.state / name).write_text(text, encoding="utf-8")

    def unset(self, name: str) -> None:
        (self.state / name).unlink()

    def calls(self, *start: str) -> list[list[str]]:
        path = self.state / "calls"
        lines = path.read_text(encoding="utf-8-sig").splitlines() if path.exists() else []
        return [call for call in map(json.loads, lines) if call[:len(start)] == list(start)]

    def names(self, kind: str) -> list[str]:
        return sorted(path.name for path in (self.state / kind).iterdir())

    def add(self, name: str, **labels: str) -> None:
        text = json.dumps({"oma.sandbox": "1", **{f"oma.{key}": value for key, value in labels.items()}})
        (self.state / "containers" / f"{name}-session").write_text(text, encoding="utf-8")
        (self.state / "networks" / f"{name}-net").write_text(text, encoding="utf-8")


class World:
    """One install: a work folder, a broker, a Docker and an agent process."""

    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.monkeypatch = monkeypatch
        self.home = root / "home"
        self.work = root / "work"
        self.notes = root / "notes"
        self.scratch = root / "scratch"
        self.run_dir = root / "run"
        for path in (self.home, self.work, self.notes, self.scratch, self.run_dir / "gate"):
            path.mkdir(parents=True)
        self.docker = FakeDocker(root / "docker")
        self.broker = FakeBroker(self.run_dir, [{"path": str(self.work), "write": True},
                                                {"path": str(self.notes), "write": False}])
        self.settings = Settings(self.run_dir, "oma-session:test", "here", 7001, 7002)
        self.launcher = self.new_launcher()
        self.origin = Origin("default", self.home, "chat-1", "owner", actor="Ann (console)")
        self.environments: list = []
        monkeypatch.setattr("plugins.oma_session_sandbox.backend.current_origin", lambda: self.origin)
        monkeypatch.setattr(provider_module, "current_origin", lambda: self.origin)
        monkeypatch.setattr(provider_module, "launcher", lambda: self.launcher)
        monkeypatch.setattr(provider_module, "_SCRATCH", str(self.scratch))

    def new_launcher(self, slot_wait: float = 0) -> Launcher:
        return Launcher(self.settings, Docker(str(self.docker.executable)), slot_wait=slot_wait)

    def open(self, task_id: str = "chat-1", **options):
        env = provider_module.SessionProvider().create_environment(cwd=str(self.work), timeout=20, task_id=task_id,
                                                                    **options)
        self.environments.append(env)
        return env


@pytest.fixture
def world(monkeypatch):
    # A short path: a socket name may only have about 100 characters.
    root = Path(tempfile.mkdtemp(prefix="t03-", dir="/tmp")).resolve()  # no-tmp: ok — see above
    made = World(root, monkeypatch)
    yield made
    for flag in ("down", "stuck"):
        if (made.docker.state / flag).exists():
            made.docker.unset(flag)
    for env in made.environments:
        env.cleanup()
    made.broker.stop()
    shutil.rmtree(root)


def last_run(world: World, part: str) -> list[str]:
    return [call for call in world.docker.calls("run" if part == "gate" else "create") if f"oma.part={part}" in call][-1]


# --- turned on and off

class _Context:
    def __init__(self) -> None:
        self.providers: list = []
        self.hooks: list[str] = []

    def register_terminal_environment_provider(self, provider) -> None:
        self.providers.append(provider)

    def register_hook(self, name: str, _callback) -> None:
        self.hooks.append(name)


@pytest.mark.parametrize("value, registered", [(None, 0), ("", 0), ("off", 0), ("required", 1)])
def test_registers_only_when_the_supervisor_asks(monkeypatch, value, registered):
    from plugins import oma_session_sandbox

    monkeypatch.delenv("OMA_SESSION_SANDBOX", raising=False)
    if value is not None:
        monkeypatch.setenv("OMA_SESSION_SANDBOX", value)
    context = _Context()
    oma_session_sandbox.register(context)
    assert len(context.providers) == len(context.hooks) == registered


def test_hermes_finds_the_backend_and_its_rules(monkeypatch):
    from agent.terminal_env_registry import get_provider, provider_flag
    from hermes_cli.plugins import discover_plugins

    monkeypatch.setenv("OMA_SESSION_SANDBOX", "required")
    discover_plugins(force=True)
    assert get_provider("oma_session") is not None
    assert provider_flag("oma_session", "session_isolated_when_nonpersistent") is True
    assert provider_flag("oma_session", "skip_container_guards", True) is False


@pytest.mark.parametrize("name", ["OMA_BROKER_DIR", "OMA_SESSION_IMAGE", "OMA_INSTALL_ID"])
def test_a_missing_setting_is_named(name):
    env = {"OMA_BROKER_DIR": "/run/oma", "OMA_SESSION_IMAGE": "image", "OMA_INSTALL_ID": "here",
           "OMA_BROKER_GATE_PORT": "7001", "OMA_BROKER_PROXY_PORT": "7002"}
    assert read_settings(env).gate_port == 7001
    del env[name]
    with pytest.raises(SandboxError, match=name):
        read_settings(env)


# --- refusals

@pytest.mark.parametrize("task_id", ["", "default", "home:/x:default", "shared:team", "profile:writer", "home:/srv/oma",
                                     "prompt-backend-probe"])
def test_a_call_without_its_own_session_gets_no_container(world, task_id):
    with pytest.raises(SandboxError):
        world.open(task_id)
    assert not world.docker.calls() and not world.broker.opened


@pytest.mark.parametrize("change", [{"profile": ""}, {"chat_session_id": ""}, {"profile": "stranger"}])
def test_an_unknown_caller_gets_no_container(world, change):
    from dataclasses import replace

    world.origin = replace(world.origin, **change)
    with pytest.raises(SandboxError):
        world.open()
    assert not world.docker.calls("run") and not world.docker.calls("create") and not world.docker.names("networks")


@pytest.mark.parametrize("flag, text, words", [
    ("down", "", "Docker is not running"), ("no-image", "", "session image oma-session:test"),
    ("version", "27.5.1", "Docker 27.5.1 is too old"), ("check", "gate", "gate to OMA did not start"),
    ("check", "missing 1", "did not arrive"), ("check", "readonly 0", "can't write to")])
def test_a_docker_problem_is_explained_and_nothing_stays(world, flag, text, words):
    world.docker.set(flag, text)
    with pytest.raises(SandboxError, match=words):
        world.open()
    assert not world.docker.names("containers") and not world.docker.names("networks")
    assert not world.broker.sessions
    world.docker.unset(flag)
    assert world.open().execute("echo works")["output"].strip() == "works"


def test_errors_avoid_words_hermes_misreads(world):
    world.docker.set("check", "Timeout: container not found (404)")
    with pytest.raises(SandboxError) as caught:
        world.open()
    assert not any(word in str(caught.value).lower() for word in ("timeout", "not found", "404"))


def test_without_a_broker_nothing_runs(world, tmp_path, monkeypatch):
    monkeypatch.setattr("plugins.oma_session_sandbox.broker._RESTART_S", 1.0)
    env = world.open()
    world.broker.stop()
    with pytest.raises(SandboxError, match="broker is not running"):
        env.execute(f"touch {tmp_path}/ran")
    with pytest.raises(SandboxError, match="broker is not running"):
        world.open("chat-2")
    assert not (tmp_path / "ran").exists()
    world.broker.start()
    assert env.execute("echo back")["output"].strip() == "back"


def test_folders_that_hold_settings_or_links_are_refused(world):
    (world.work / ".oma").mkdir()
    link = world.notes.parent / "link"
    link.symlink_to(world.notes)
    for path in (world.work, link, world.home, world.home.parent):
        world.broker.mounts = [{"path": str(path), "write": True}]
        with pytest.raises(SandboxError, match="not given to the session"):
            world.open()
    assert not world.docker.calls("run") and not world.docker.calls("create")


# --- the container

def test_the_container_is_closed_in(world):
    world.open()
    session, gate = last_run(world, "session"), last_run(world, "gate")
    network = next(call for call in world.docker.calls("network", "create") if "--internal" in call)
    assert "com.docker.network.bridge.gateway_mode_ipv4=isolated" in network and "--ipv6=false" in network
    assert [session[at + 1] for at, word in enumerate(session) if word == "--network"] == [network[-1]]
    for call in (session, gate):
        assert call[call.index("--cap-drop") + 1] == "ALL"
        assert call[call.index("--security-opt") + 1] == "no-new-privileges"
        assert call[call.index("--user") + 1] == f"{os.getuid()}:{os.getgid()}"  # windows-footgun: ok
        assert {"--memory", "--pids-limit", "oma.install=here", f"oma.run={world.launcher.runs.id}"} <= set(call)
        assert not any("docker.sock" in word for word in call)
    assert f"type=bind,src={world.work},dst={world.work}" in session
    assert f"type=bind,src={world.notes},dst={world.notes},readonly" in session
    assert not any(str(world.work) in word or str(world.run_dir) in word for word in gate)


def test_the_user_gets_a_name_before_the_container_starts(world):
    world.open()
    order = [call[0] for call in world.docker.calls() if call[0] in ("create", "cp", "start")]
    assert order == ["create", "cp", "start"]
    with tarfile.open(world.docker.state / "copied") as archive:
        assert all((entry.uid, entry.gid, entry.mode) == (0, 0, 0o644) for entry in archive)
        users, groups = (archive.extractfile(name).read().decode() for name in ("passwd", "group"))
    uid, gid = os.getuid(), os.getgid()  # windows-footgun: ok
    assert users.startswith("root:x:0:0:") and f"\nagent:x:{uid}:{gid}:" in users and f":x:{gid}:" in groups


def test_a_linux_gate_gets_the_socket_folder_and_no_second_network(world):
    from dataclasses import replace

    world.settings = replace(world.settings, gate_port=None, proxy_port=None)
    world.launcher = world.new_launcher()
    world.open()
    gate = last_run(world, "gate")
    assert f"type=bind,src={world.run_dir}/gate,dst=/gate,readonly" in gate
    assert gate.count("--network") == 1 and "OMA_GATE_BROKER=unix:/gate/broker.sock" in gate


def test_work_starts_in_the_work_folder_when_the_wanted_one_is_not_there(world):
    provider = provider_module.SessionProvider()
    env = provider.create_environment(cwd="/somewhere/else", timeout=20, task_id="chat-1")
    world.environments.append(env)
    assert env.execute("pwd")["output"].strip() == str(world.work)


# --- commands and passes

def test_every_command_gets_its_own_pass_which_ends_with_it(world):
    env = world.open()
    assert not world.broker.given  # the setup of the shell needs none
    first = env.execute('echo "$OMA_PASS"; export KEPT=yes')["output"].strip()
    second = env.execute('echo "$OMA_PASS $KEPT"')["output"].split()
    assert [first, second[0]] == [given["pass"] for given in world.broker.given] and first != second[0]
    assert second[1] == "yes"
    wait_until(lambda: not world.broker.passes)
    asked = world.broker.given[0]
    assert (asked["turn"], asked["actor"], asked["subagent"]) == ("owner", "Ann (console)", False)


def test_a_subagent_shares_the_container_with_a_pass_of_its_own(world):
    from dataclasses import replace

    env = world.open()
    world.origin = replace(world.origin, turn="oma", subagent=True, actor=None)
    env.execute("true")
    assert world.broker.given[-1]["subagent"] is True and world.broker.given[-1]["turn"] == "oma"


def test_secrets_are_never_in_a_command_line(world):
    env = world.open()
    env.execute("true")
    seen = json.dumps(world.docker.calls())
    assert world.broker.given[0]["pass"] not in seen
    token = (world.docker.state / "token").read_text(encoding="utf-8")
    assert len(token) == 64 and token not in seen  # only the gate has the web proxy's token
    assert env._backend._opened.web_token == token and token not in env.execute("env")["output"]
    assert "HTTPS_PROXY=http://oma-gate:3128" in last_run(world, "session")


def test_another_profiles_housekeeping_gets_no_pass(world):
    from dataclasses import replace

    env = world.open()
    env.execute("true")
    world.origin = replace(world.origin, profile="writer")
    assert env.execute('echo "[$OMA_PASS]"')["output"].strip() == "[]"
    assert len(world.broker.given) == 1


def test_input_and_long_scripts_arrive_unchanged(world):
    env = world.open()
    assert env.execute("cat", stdin_data="a\\nb \u00e9")["output"].strip() == "a\\nb \u00e9"
    long = "x" * 300_000
    assert env.execute(f"printf %s '{long}' | wc -c; exit 3")["output"].strip() == "300000"
    assert env.execute(f": '{long}'; exit 3")["returncode"] == 3


def test_a_restarted_broker_gets_the_session_again(world):
    env = world.open()
    env.execute("export KEPT=yes")
    before = (world.docker.state / "token").read_text(encoding="utf-8")
    world.broker.stop()
    world.broker.start()
    assert env.execute('echo "$KEPT $OMA_PASS"')["output"].split() == ["yes", world.broker.given[-1]["pass"]]
    # The session's container stays, with a new gate that has the new web token.
    assert len(world.broker.opened) == 2 and len(world.docker.calls("create")) == 1 and len(world.docker.calls("run")) == 2
    assert (world.docker.state / "token").read_text(encoding="utf-8") == env._backend._opened.web_token != before
    assert len(world.docker.names("containers")) == 2


def test_a_folder_taken_away_means_a_new_container(world):
    env = world.open()
    before = last_run(world, "session")
    world.broker.stop()
    world.broker.mounts = world.broker.mounts[:1]
    world.broker.start()
    assert env.execute("true", bounded_capture=True)["environment_recreated"] is True
    after = last_run(world, "session")
    assert before != after and not any(str(world.notes) in word for word in after)
    assert len(world.docker.names("containers")) == 2  # the old session and gate are gone


def test_a_lost_container_is_replaced_and_said_so(world):
    env = world.open()
    for name in world.docker.names("containers"):
        (world.docker.state / "containers" / name).unlink()
    assert env.execute("true")["returncode"] != 0
    result = env.execute("echo again", bounded_capture=True)
    assert result["output"].strip() == "again" and result["environment_recreated"] is True


def test_a_reopened_chat_is_told_once_by_its_first_shown_command(world):
    first = world.open()
    assert "environment_recreated" not in first.execute("true", bounded_capture=True)
    first.cleanup()
    again = world.open()
    assert "environment_recreated" not in again.execute("true")  # a file tool, which would drop the note
    assert again.execute("true", bounded_capture=True)["environment_recreated"] is True
    assert "environment_recreated" not in again.execute("true", bounded_capture=True)


def test_the_environment_outlives_a_turn(world):
    assert world.open()._session_scoped is True


def test_jobs_name_their_own_kind_and_origin(world):
    world.broker.mounts = []
    env = world.open("job-1", kind="collector", origin=Origin("writer", world.home, "job-1", "schedule"))
    env.execute("true")
    assert world.broker.opened[-1] == {"profile": "writer", "chat_session_id": "job-1", "kind": "collector", "task_id": None}
    assert world.broker.given[-1]["turn"] == "schedule"


# --- the end

def test_close_removes_everything_and_can_be_repeated(world):
    env = world.open()
    env.execute("true")
    env.cleanup()
    env.cleanup()
    assert not world.docker.names("containers") and not world.docker.names("networks") and not world.broker.sessions
    with pytest.raises(SandboxError, match="was removed"):
        env.execute("true")


def test_a_failed_removal_is_reported_and_tried_again(world):
    env = world.open()
    world.docker.set("stuck")
    with pytest.raises(SandboxError):
        env.cleanup()
    world.docker.unset("stuck")
    world.open("chat-2")
    assert len(world.docker.names("containers")) == 2  # the leftovers went when the next session started


def test_sessions_wait_for_a_place_and_then_say_why(world, monkeypatch):
    monkeypatch.setattr(launcher_module, "MAX_SESSIONS", 2)
    first, _second = world.open("chat-1"), world.open("chat-2")
    with pytest.raises(SandboxError, match="2 sessions already have a container"):
        world.open("chat-3")
    world.launcher = world.new_launcher(slot_wait=20)  # another agent process of the same install
    threading.Timer(0.5, first.cleanup).start()
    assert world.open("chat-3").execute("echo in")["output"].strip() == "in"


def test_leftovers_of_dead_runs_go_and_others_stay(world):
    alive = Runs(world.run_dir / "launcher")
    world.docker.add("oma-dead", install="here", run="0123456789abcdef")
    world.docker.add("oma-alive", install="here", run=alive.id)
    world.docker.add("oma-other", install="elsewhere", run="0123456789abcdef")
    world.launcher.clean_up()
    assert world.docker.names("containers") == ["oma-alive-session", "oma-other-session"]
    assert world.docker.names("networks") == ["oma-alive-net", "oma-other-net"]


def test_a_run_is_dead_once_its_process_let_go(world):
    folder = world.run_dir / "launcher"
    mine, other = Runs(folder), Runs(folder)
    assert mine.alive(other.id) and mine.alive(mine.id)
    other._lock.release()  # what the system does when a process ends
    assert not mine.alive(other.id) and not mine.alive("../../control")
