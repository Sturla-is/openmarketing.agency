"""The session launcher against a fake broker on a real socket and a fake ``docker`` that runs commands here."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import socket
import socketserver
import stat
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from secrets import token_hex
from types import SimpleNamespace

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
        self.tokens: list[str] = []
        self.known = {"default", "writer", "maintenance"}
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

            def do_GET(self) -> None:
                self._answer(200, {"sessions": list(broker.sessions)})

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
        role = "maintenance" if body["profile"] == "maintenance" else "default"
        self.tokens.append(token_hex(32))
        return 200, {"session": session, "web_token": self.tokens[-1], "mounts": self.mounts, "role": role,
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
if args[0] == "run" and "host" in values("--network"):
    print((state / "rp_filter").read_text()); sys.exit()
if flag("no-macvlan") and args[0] in ("run", "create"):
    network = values("--network")[0].removeprefix("name=").split(",")[0]
    if (state / "networks" / network).read_text().endswith("macvlan"):
        stop("Error response from daemon: failed to set up container networking: failed to create the macvlan port: operation not supported")
if args[0] == "run":
    (state / "token").write_text(os.environ["OMA_GATE_WEB_TOKEN"] if "OMA_GATE_WEB_TOKEN" in values("--env") else "")
if args[:2] == ["network", "create"] or args[0] in ("run", "create"):
    name = args[-1] if args[0] == "network" else values("--name")[0]
    labels = dict(value.split("=", 1) for value in values("--label"))
    driver = " " + values("--driver")[0] if args[0] == "network" else ""
    (state / ("networks" if args[0] == "network" else "containers") / name).write_text(json.dumps(labels) + driver); sys.exit()
if args[0] == "ps" or args[:2] == ["network", "ls"]:
    want = [value.removeprefix("label=").split("=", 1) for value in values("--filter")]
    for path in sorted((state / ("containers" if args[0] == "ps" else "networks")).iterdir()):
        labels = json.JSONDecoder().raw_decode(path.read_text())[0]
        if all(labels.get(key) == value for key, value in want):
            print(path.name + "\\t" + labels.get("oma.run", ""))
    sys.exit()
if args[0] == "rm" or args[:2] == ["network", "rm"]:
    if flag("stuck"): stop("Error response from daemon: device or resource busy")
    path = state / ("containers" if args[0] == "rm" else "networks") / args[-1]
    if not path.exists(): stop("Error response from daemon: No such container: " + args[-1])
    path.unlink(); sys.exit()
if args[0] == "inspect":
    names = args[args.index("--format") + 2:]
    for name in names:
        if (state / "containers" / name).exists(): print("true")
    gone = [name for name in names if not (state / "containers" / name).exists()]
    if gone: stop("Error response from daemon: No such container: " + gone[0])
    sys.exit()
if args[0] == "exec":
    names, at = [], 1
    while args[at].startswith("-"):
        if args[at] == "--env": names.append(args[at + 1])
        at += 1 if args[at] == "-i" else 2
    if not (state / "containers" / args[at]).exists(): stop("Error response from daemon: No such container: " + args[at])
    if "fail()" in args[-1]:
        if flag("check-once"):
            text = (state / "check-once").read_text(); (state / "check-once").unlink(); stop(text, 9)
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


def last_token(world: World) -> str:
    return world.broker.tokens[-1]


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


def test_the_memory_limit_is_optional_and_never_guessed():
    env = {"OMA_BROKER_DIR": "/run/oma", "OMA_SESSION_IMAGE": "image", "OMA_INSTALL_ID": "here",
           "OMA_BROKER_GATE_PORT": "7001", "OMA_BROKER_PROXY_PORT": "7002"}
    assert read_settings(env).memory_mb is None
    assert read_settings({**env, "OMA_SESSION_MEMORY_MB": "6144"}).memory_mb == 6144
    for bad in ("6g", "0", "-1"):
        with pytest.raises(SandboxError, match="OMA_SESSION_MEMORY_MB"):
            read_settings({**env, "OMA_SESSION_MEMORY_MB": bad})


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


def test_a_file_deleted_during_the_check_does_not_stop_a_session(world):
    world.docker.set("check-once", "missing 0")
    assert world.open().execute("echo works")["output"].strip() == "works"


def test_a_folder_is_not_checked_by_another_sessions_probe(world):
    (world.work / ".oma-check-0123456789ab").touch()  # it goes when the other session has started
    world.open()
    check = next(call[-1] for call in world.docker.calls("exec") if "fail()" in call[-1])
    assert f"{world.work}/.oma-check-" in check and "0123456789ab" not in check
    assert [path.name for path in world.work.iterdir()] == [".oma-check-0123456789ab"]  # its own is gone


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
    assert network[network.index("--driver") + 1] == "macvlan" and "--ipv6=false" in network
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


@pytest.mark.parametrize(("chosen", "limit"), [(None, 4096), (6144, 6144), (1024, 1024), (16384, 8192)])
def test_the_owner_sets_the_memory_of_a_session_up_to_what_docker_has(world, chosen, limit):
    from dataclasses import replace

    world.settings = replace(world.settings, memory_mb=chosen)
    world.launcher = world.new_launcher()
    world.open()
    session, gate = last_run(world, "session"), last_run(world, "gate")
    for option in ("--memory", "--memory-swap"):
        assert session[session.index(option) + 1] == str(limit * 1024 ** 2)
        assert gate[gate.index(option) + 1] == "128m"


def _drivers(world) -> list[str]:
    return [call[call.index("--driver") + 1] for call in world.docker.calls("network", "create") if "--internal" in call]


def test_without_macvlan_a_session_gets_a_bridge_that_the_host_is_safe_from(world):
    world.docker.set("no-macvlan")
    world.docker.set("rp_filter", "0\n2")
    assert world.open().execute("echo in")["output"].strip() == "in"
    network = [call for call in world.docker.calls("network", "create") if "--internal" in call][-1]
    assert "com.docker.network.bridge.gateway_mode_ipv4=isolated" in network
    world.open("chat-2")
    assert _drivers(world) == ["macvlan", "bridge", "bridge"]
    assert len(world.docker.names("networks")) == 4  # nothing of the first try


@pytest.mark.parametrize("said", ["0\n0", ""])
def test_a_bridge_the_host_is_not_safe_from_is_refused(world, said):
    world.docker.set("no-macvlan")
    world.docker.set("rp_filter", said)
    for _ in range(2):  # the owner may have changed it in between, so it is looked at each time
        with pytest.raises(SandboxError, match="oma doctor"):
            world.open()
    assert not world.docker.names("containers") and not world.docker.names("networks")
    assert _drivers(world) == ["macvlan"]
    world.docker.set("rp_filter", "2\n0")
    assert world.open().execute("echo in")["output"].strip() == "in"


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


# --- where work starts

def _open_in(world, cwd: str):
    env = provider_module.SessionProvider().create_environment(cwd=cwd, timeout=20, task_id="chat-1")
    world.environments.append(env)
    return env


def _own(env, command: str, cwd: str) -> str:
    """A command as the terminal tool sends it when the call names no folder."""
    return env.execute(command, cwd=cwd, allow_cwd_fallback=True)["output"].strip()


@pytest.mark.parametrize("wanted", ["", ".", "/", "{root}", "{home}", "/home/agent", "/somewhere/else", "{work}/gone", "{work}/../home"])
def test_work_starts_in_the_work_folder_unless_the_settings_name_one_of_the_agents(world, wanted):
    wanted = wanted.format(root=world.work.parent, home=world.home, work=world.work)
    env = _open_in(world, wanted)
    assert env.cwd == env.start_folder(wanted) == str(world.work)
    assert _own(env, "pwd; echo kept > note", wanted) == str(world.work) and (world.work / "note").exists()


def test_a_folder_of_the_agent_is_kept_also_through_a_link(world):
    inside, link = world.work / "site", world.home / "link"
    inside.mkdir()
    link.symlink_to(world.work)
    for wanted, start in ((inside, inside), (world.notes, world.notes), (link / "site", inside), (f"{inside}/", inside)):
        env = _open_in(world, str(wanted))
        assert env.cwd == _own(env, "pwd", str(wanted)) == str(start)
        env.cleanup()


def test_a_cards_worker_starts_in_its_workspace(world):
    from dataclasses import replace

    mine, other = (world.work.parent / "workspaces" / name for name in ("t_1", "t_2"))
    for path in (mine, other):
        path.mkdir(parents=True)
    world.broker.mounts += [{"path": str(other), "write": False}, {"path": str(mine), "write": True}]
    world.origin = replace(world.origin, turn="task", task_id="t_1", actor=None)
    for wanted in ("", str(world.home), str(mine)):
        env = _open_in(world, wanted)
        assert env.cwd == _own(env, "pwd", wanted) == str(mine)
        env.cleanup()


def test_a_command_can_go_anywhere_and_the_next_one_follows(world):
    env, above = world.open(), str(world.work.parent)
    assert env.execute("pwd", cwd=above)["output"].strip() == above  # the call named it
    assert env.start_folder(above) == str(world.work)
    _own(env, f"cd {above}", str(world.work))
    assert env.start_folder(above) == _own(env, "pwd", above) == above
    for name in world.docker.names("containers"):  # another container was never there
        (world.docker.state / "containers" / name).unlink()
    _own(env, "true", above)
    assert _own(env, "pwd", above) == str(world.work) == env.start_folder(above)


def test_a_job_without_folders_starts_in_the_containers_home(world):
    world.broker.mounts = []
    world.launcher.runs.slot = lambda *_, **__: type("Slot", (), {"release": lambda self: None})()
    backend = provider_module.SessionBackend(world.launcher, world.origin, "collector")
    assert backend.start_folder("") == backend.start_folder("/tmp") == "/home/agent"  # no-tmp: ok — the container's own
    backend.close()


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


def test_scripts_reach_the_agents_browser_with_the_commands_pass(world):
    env, ask = world.open(), 'echo "[$CAMOFOX_URL][$CAMOFOX_API_KEY][$OMA_PASS]"'
    assert env.execute(ask)["output"].strip() == f"[][][{world.broker.given[-1]['pass']}]"
    (world.home / ".env").write_text("CAMOFOX_URL=http://127.0.0.1:9377\nCAMOFOX_API_KEY=the-real-key\n", encoding="utf-8")
    for _ in range(2):  # the shell keeps what a command exported, but never an old pass
        said = env.execute(f"{ask}; export CAMOFOX_API_KEY CAMOFOX_URL; env | grep -c the-real-key")["output"].split()
        token = world.broker.given[-1]["pass"]
        assert said == [f"[http://oma-gate:8080/camofox][{token}][{token}]", "0"]
    assert token not in json.dumps(world.docker.calls())
    (world.home / ".env").unlink()
    assert env.execute(ask)["output"].strip() == f"[][][{world.broker.given[-1]['pass']}]"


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


def _while_it_runs(world, env, monkeypatch, change):
    """Restart the broker during a command, and wait until the session is open again without another command."""
    monkeypatch.setattr("plugins.oma_session_sandbox.passes._BACKGROUND_S", 0.2)
    done: dict = {}
    thread = threading.Thread(target=lambda: done.update(env.execute("while [ ! -e stop ]; do sleep 0.1; done; echo whole")))
    thread.start()
    wait_until(lambda: world.broker.given)
    world.broker.stop()
    change()
    world.broker.start()
    wait_until(lambda: len(world.docker.calls("run")) == 2, timeout=20)
    wait_until(lambda: (world.docker.state / "token").read_text(encoding="utf-8") == env._backend._opened.web_token)
    time.sleep(1)
    assert len(world.broker.opened) == 2  # once is enough
    (world.work / "stop").touch()
    thread.join(20)
    assert done["output"].strip() == "whole"


def test_a_running_program_gets_the_web_back_by_itself(world, monkeypatch):
    env = world.open()
    _while_it_runs(world, env, monkeypatch, lambda: None)
    assert len(world.docker.calls("create")) == 1
    assert env.execute("true", bounded_capture=True).get("environment_recreated") is None


def test_a_running_program_is_not_ended_for_a_folder_taken_away(world, monkeypatch):
    env = world.open()
    _while_it_runs(world, env, monkeypatch, lambda: setattr(world.broker, "mounts", world.broker.mounts[:1]))
    assert len(world.docker.calls("create")) == 1
    assert env.execute("true", bounded_capture=True)["environment_recreated"] is True  # the next command does it
    assert not any(str(world.notes) in word for word in last_run(world, "session"))


def test_a_lost_container_is_replaced_and_said_so(world):
    env = world.open()
    for name in world.docker.names("containers"):
        (world.docker.state / "containers" / name).unlink()
    result = env.execute("echo again", bounded_capture=True)
    assert result["output"].strip() == "again" and result["environment_recreated"] is True


def test_a_lost_gate_is_replaced_before_the_next_command(world):
    env = world.open()
    assert env.execute("true")["returncode"] == 0  # nothing said that anything is wrong
    [gate] = [name for name in world.docker.names("containers") if name.endswith("-gate")]
    (world.docker.state / "containers" / gate).unlink()
    env.execute("test -e gone", bounded_capture=True)
    assert gate in world.docker.names("containers")
    assert "environment_recreated" not in env.execute("true", bounded_capture=True)


def test_a_gate_that_could_not_be_renewed_is_tried_again(world):
    env = world.open()
    world.broker.stop()
    world.broker.start()
    world.docker.set("stuck")  # the old gate stays, with the token of the session that ended
    with pytest.raises(SandboxError):
        env.execute("true")
    world.docker.unset("stuck")
    assert env.execute("true")["returncode"] == 0
    assert (world.docker.state / "token").read_text() == last_token(world)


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


# --- Maintenance, whose web access includes the installed apps

def test_only_maintenance_asks_a_program_about_local_addresses(world):
    from plugins.oma_session_sandbox import local_proxy

    world.open()
    others = last_run(world, "session")
    assert "NO_PROXY=oma-gate,localhost,127.0.0.1,::1" in others and "HTTP_PROXY=http://oma-gate:3128" in others
    world.origin = Origin("maintenance", world.home, "chat-2", "task")
    world.open("chat-2")
    own = last_run(world, "session")
    assert {"NO_PROXY=oma-gate", "no_proxy=oma-gate", "HTTP_PROXY=http://127.0.0.1:3129"} <= set(own)
    assert "/etc/oma-local-proxy" in own[-1] and "oma-local-proxy" not in others[-1]
    with tarfile.open(world.docker.state / "copied") as archive:
        entry = archive.getmember("oma-local-proxy")
        assert (entry.uid, entry.mode) == (0, 0o755)
        assert archive.extractfile(entry).read() == Path(local_proxy.__file__).read_bytes()


class _Named(BaseHTTPRequestHandler):
    """Answers with its own name and what it was asked. As the gate, it refuses what is no app's."""

    protocol_version = "HTTP/1.1"

    def _answer(self) -> None:
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
        self.server.seen.append((self.command, self.path, dict(self.headers)))
        app = self.server.name != "gate" or "//app.localhost" in self.path or "example.com" in self.path
        self.send_response(200 if app else 403, None if app else "Address refused")
        data = f"{self.server.name} {self.command} {self.path} {body}".encode()
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = do_CONNECT = _answer

    def log_message(self, *_: object) -> None:
        pass


@pytest.fixture
def local(monkeypatch):
    """``local_proxy`` with a server of the container's own and a stand-in for the gate."""
    from plugins.oma_session_sandbox import local_proxy

    servers = []
    for name in ("own", "gate"):
        server = ThreadingHTTPServer(("127.0.0.1", 0), _Named)
        server.name, server.seen = name, []
        threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
        servers.append(server)
    with socket.create_server(("127.0.0.1", 0)) as unused:
        port = unused.getsockname()[1]
    monkeypatch.setattr(local_proxy, "GATE", servers[1].server_address)
    monkeypatch.setattr(local_proxy, "LISTEN", ("127.0.0.1", port))
    loop = asyncio.new_event_loop()
    main = loop.create_task(local_proxy.main())
    thread = threading.Thread(target=lambda: loop.run_until_complete(asyncio.gather(main, return_exceptions=True)))
    thread.start()

    def curl(*words: str) -> tuple[int, str]:
        done = subprocess.run(["curl", "-sS", "-m", "10", *words], text=True, capture_output=True, check=False, env={
            "PATH": os.environ["PATH"], "http_proxy": f"http://127.0.0.1:{port}", "https_proxy": f"http://127.0.0.1:{port}"})
        return done.returncode, done.stdout

    wait_until(lambda: curl("http://app.localhost:1/")[0] == 0)
    servers[1].seen.clear()
    yield SimpleNamespace(own=servers[0], gate=servers[1], port=servers[0].server_address[1], curl=curl)
    loop.call_soon_threadsafe(main.cancel)
    thread.join()
    for server in servers:
        server.shutdown()
        server.server_close()


def test_a_local_address_is_the_containers_own_first(local):
    for host in ("localhost", "127.0.0.1"):
        assert local.curl(f"http://{host}:{local.port}/a?b=c", "-d", "x") == (0, "own POST /a?b=c x")
    headers = local.own.seen[-1][2]
    assert headers["Host"] == f"127.0.0.1:{local.port}" and headers["Connection"] == "close"
    assert not any(name.lower().startswith("proxy-") for name in headers)
    assert local.curl(f"http://localhost:{local.port}?q")[1] == "own GET /?q "
    code, said = local.curl("-p", f"http://localhost:{local.port}/tunnel")  # as WebSocket and HTTPS clients do
    assert (code, said) == (0, "own GET /tunnel ")
    assert not local.gate.seen


def test_an_app_and_the_web_go_to_the_gate_unchanged(local):
    assert local.curl("http://app.localhost:1/x") == (0, "gate GET http://app.localhost:1/x ")
    assert local.curl("http://example.com/", "-d", "x")[1] == "gate POST http://example.com/ x"
    assert local.gate.seen[-1][2]["Proxy-Connection"]
    assert not local.own.seen


def test_a_local_address_of_nobody_fails_as_without_a_proxy(local):
    """``until curl -s localhost:3000`` must go on waiting."""
    assert local.curl("http://localhost:1/")[0] != 0 and local.curl("http://127.0.0.1:1/")[0] != 0
    assert local.curl("https://localhost:1/")[0] != 0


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


def test_a_waiting_session_gets_the_place_of_the_longest_idle_one(world, monkeypatch):
    from tools import terminal_tool

    monkeypatch.setattr(launcher_module, "MAX_SESSIONS", 4)
    chats = {name: world.open(name) for name in ("running", "in-a-call", "idle", "idle-longest")}
    wait_until(lambda: not any(env.is_busy() for env in chats.values()))  # what started them has ended
    now = time.time()
    monkeypatch.setattr(terminal_tool, "_active_environments", dict(chats))
    monkeypatch.setattr(terminal_tool, "_last_activity",
                        {"running": now - 299, "in-a-call": now - 298, "idle": now - 100, "idle-longest": now - 200})
    monkeypatch.setattr(terminal_tool, "_calls_in_flight", {"in-a-call": 1})
    chats["running"].is_busy = lambda: True
    world.launcher._slot_wait = 20
    assert world.open("new").execute("echo in")["output"].strip() == "in"
    assert set(terminal_tool._active_environments) == {"running", "in-a-call", "idle"}
    with pytest.raises(SandboxError, match="was removed"):
        chats["idle-longest"].execute("true")

    terminal_tool._last_activity["idle"] = time.time()  # used just now, so it stays
    world.launcher._slot_wait = 1
    with pytest.raises(SandboxError, match="4 sessions already have a container"):
        world.open("one-more")
    assert chats["idle"].execute("echo still")["output"].strip() == "still"


def test_cards_leave_a_place_for_the_owner(world, monkeypatch):
    from dataclasses import replace

    monkeypatch.setattr(launcher_module, "MAX_SESSIONS", 3)
    owner, card = world.origin, replace(world.origin, turn="task", task_id="t_1", actor=None)
    places = provider_module.SessionProvider().card_places
    assert places() == 2
    world.origin = card
    first = world.open("card-1")
    world.open("card-2")
    assert places() == 2  # these two are the cards that may run
    with pytest.raises(SandboxError, match="already have a container"):
        world.open("card-3")
    world.origin = owner
    world.open("chat-1")
    assert places() == 2
    first.cleanup()
    world.open("chat-2")  # the owner opens another chat, which has a card's place now
    assert places() == 1
    world.launcher = world.new_launcher()  # another process counts the same
    assert places() == 1
    world.launcher = world.new_launcher()
    world.docker.set("down")
    assert places() == 0


def test_the_owners_free_place_is_not_promised_to_a_card(world, monkeypatch):
    from dataclasses import replace

    monkeypatch.setattr(launcher_module, "MAX_SESSIONS", 3)
    oldest = world.open("chat-1")
    world.open("chat-2")
    oldest.cleanup()  # it had the last place, and chat-2 still has one that a card could use
    assert provider_module.SessionProvider().card_places() == 1
    world.origin = replace(world.origin, turn="task", task_id="t_1", actor=None)
    world.open("card-1")
    with pytest.raises(SandboxError, match="already have a container"):
        world.open("card-2")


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
