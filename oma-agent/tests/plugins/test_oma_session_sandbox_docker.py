"""The session launcher against a real Docker.

Runs only when ``HERMES_TEST_DOCKER_IMAGE`` names a session image (``oma-session:dev``) that this Docker has:
``HERMES_TEST_DOCKER_IMAGE=oma-session:dev scripts/run_tests.sh tests/plugins/test_oma_session_sandbox_docker.py``.
Folders are made below the home folder, because Docker's virtual machine on a Mac shares only that.
"""

from __future__ import annotations

import os
import shutil
import socketserver
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from secrets import token_hex

import pytest

IMAGE = os.environ.get("HERMES_TEST_DOCKER_IMAGE", "")

pytestmark = [pytest.mark.platforms("posix"),
              pytest.mark.skipif("session" not in IMAGE, reason="needs HERMES_TEST_DOCKER_IMAGE=oma-session:dev")]

if sys.platform != "win32":
    from plugins.oma_session_sandbox import provider as provider_module
    from plugins.oma_session_sandbox.launcher import Launcher
    from plugins.oma_session_sandbox.settings import SandboxError, Settings
from terminal_backends.session_origin import Origin
from tests.plugins.test_oma_session_sandbox import FakeBroker
from tests.waiting import wait_until


class _UnixHello(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


class _Hello(BaseHTTPRequestHandler):
    def address_string(self) -> str:
        return "gate"

    def do_GET(self) -> None:
        self.send_response(200)
        self.send_header("Content-Length", "5")
        self.end_headers()
        self.wfile.write(b"hello")

    def log_message(self, *_: object) -> None:
        pass


class World:
    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.home, self.work, self.notes = root / "home", root / "work", root / "notes"
        self.empty, run_dir = root / "empty", root / "run"
        for path in (self.home, self.work, self.notes, self.empty, run_dir / "gate"):
            path.mkdir(parents=True)
        (self.notes / "note.md").write_text("read me", encoding="utf-8")
        port = None
        if sys.platform == "linux":  # as OMA does it: the gate gets the folder with the sockets
            self.gate = _UnixHello(str(run_dir / "gate/broker.sock"), _Hello)
            (run_dir / "gate/broker.sock").chmod(0o600)
        else:
            self.gate = ThreadingHTTPServer(("127.0.0.1", 0), _Hello)
            port = self.gate.server_address[1]
        threading.Thread(target=self.gate.serve_forever, args=(0.05,), daemon=True).start()
        self.broker = FakeBroker(run_dir, [
            {"path": str(self.work), "write": True}, {"path": str(self.notes), "write": False},
            {"path": str(self.empty), "write": True}])
        self.settings = Settings(run_dir, IMAGE, f"t03-{token_hex(4)}", port, port, prefix="t03")
        self.launcher = Launcher(self.settings, slot_wait=0)
        self.origin = Origin("default", self.home, "chat-1", "owner", actor="Ann (console)")
        self.environments: list = []
        monkeypatch.setattr("plugins.oma_session_sandbox.backend.current_origin", lambda: self.origin)
        monkeypatch.setattr(provider_module, "current_origin", lambda: self.origin)
        monkeypatch.setattr(provider_module, "launcher", lambda: self.launcher)

    def open(self, task_id: str = "chat-1"):
        env = provider_module.SessionProvider().create_environment(cwd=str(self.work), timeout=30, task_id=task_id)
        self.environments.append(env)
        return env

    def left(self) -> str:
        mine = ("--filter", f"label=oma.install={self.settings.install}", "--format", "{{.Label \"oma.part\"}}")
        return self.launcher.docker.run("ps", "--all", *mine) + self.launcher.docker.run("network", "ls", *mine)


@pytest.fixture
def world(monkeypatch):
    root = Path(tempfile.mkdtemp(prefix="t-", dir=Path.home())).resolve()
    made = World(root, monkeypatch)
    yield made
    for env in made.environments:
        env.cleanup()
    left = made.left()
    made.broker.stop()
    made.gate.shutdown()
    shutil.rmtree(root)
    assert not left


def says(env, command: str, **options) -> str:
    return env.execute(command, **options)["output"].strip()


def test_folders_user_and_environment(world, monkeypatch):
    monkeypatch.setenv("SOME_KEY", "from-the-agent")
    env = world.open()
    assert says(env, "id -u; id -g").split() == [str(os.getuid()), str(os.getgid())]  # windows-footgun: ok
    assert says(env, "grep CapEff /proc/self/status; grep NoNewPrivs /proc/self/status").split() == [
        "CapEff:", "0000000000000000", "NoNewPrivs:", "1"]
    assert says(env, "pwd; echo made > file; ls -A") == f"{world.work}\nfile"
    made = world.work / "file"
    assert made.read_text(encoding="utf-8") == "made\n" and made.stat().st_uid == os.getuid()  # windows-footgun: ok
    assert says(env, f"cat {world.notes}/note.md; touch {world.notes}/x 2>&1 || echo refused").endswith("refused")
    assert not list(world.empty.iterdir())  # the check's own file is gone
    assert says(env, "env | grep -c from-the-agent; ls /var/run/docker.sock 2>&1").startswith("0")
    assert says(env, f"ls -A {world.home} 2>&1 | grep -c 'No such file'") == "1"


def test_only_the_gate_can_be_reached(world):
    env, other = world.open(), world.open("chat-2")
    assert says(env, "curl -s --noproxy '*' http://oma-gate:8080/") == "hello"
    neighbour = says(other, "hostname -I").split()[0]
    own = says(env, "hostname -I").split()[0]
    gateway = own.rpartition(".")[0] + "." + str(int(own.rpartition(".")[2]) // 8 * 8 + 1)
    for target in (f"{gateway}/22", f"{gateway}/80", f"{neighbour}/22", "169.254.169.254/80", "1.1.1.1/443",
                   "host.docker.internal/22"):
        assert says(env, f"(timeout 3 bash -c 'exec 3<>/dev/tcp/{target}') 2>/dev/null && echo open || echo shut") == "shut"
    assert says(env, "getent hosts example.com || echo unknown") == "unknown"
    assert "eth0" not in says(env, "cat /proc/net/if_inet6")
    assert neighbour != own


def test_a_pass_lasts_as_long_as_what_its_command_left_running(world):
    env = world.open()
    env.execute("nohup sleep 300 > /dev/null 2>&1 &", rewrite_compound_background=False)
    env.execute("true")
    held, quick = world.broker.given[-2:]
    wait_until(lambda: quick["id"] not in world.broker.passes, timeout=20)
    assert held["id"] in world.broker.passes and env.is_busy()
    env.execute("pkill sleep")  # and the container stays up
    assert "environment_recreated" not in env.execute("true", bounded_capture=True)
    wait_until(lambda: held["id"] not in world.broker.passes, timeout=20)
    wait_until(lambda: not env.is_busy(), timeout=20)


def test_a_command_that_takes_too_long_is_ended_inside_the_container(world):
    env = world.open()
    assert env.execute("sleep 301", timeout=2)["returncode"] == 124
    wait_until(lambda: says(env, "pgrep -xc sleep; true") == "1", timeout=20)  # only the container's own


def test_a_background_process_runs_and_reports_through_hermes(world):
    from terminal_backends.process_registry import process_registry

    env = world.open()
    session = process_registry.spawn_via_env(env, "echo started; sleep 1; echo done; exit 4", cwd=str(world.work))
    wait_until(lambda: session.exited, timeout=30)
    assert session.exit_code == 4 and "done" in session.output_buffer


def test_a_container_removed_by_someone_else_is_replaced(world):
    env = world.open()
    docker = world.launcher.docker
    docker.run("rm", "-f", *docker.run("ps", "-q", "--filter", f"label=oma.install={world.settings.install}").split())
    env.execute("true")
    result = env.execute("pwd", bounded_capture=True)
    assert result["output"].strip() == str(world.work) and result["environment_recreated"] is True


def test_a_crashed_run_leaves_nothing_behind(world):
    world.open()
    world.environments.clear()
    world.launcher.runs._lock.release()  # as when the process is killed; its containers still run
    world.launcher = Launcher(world.settings, slot_wait=0)
    world.launcher.clean_up()
    assert not world.left()


def test_a_folder_docker_does_not_share_is_named(world, tmp_path):
    if not str(tmp_path.resolve()).startswith("/private/"):
        pytest.skip("this Docker sees every folder")
    folder = tmp_path.resolve() / "work"
    folder.mkdir()
    world.broker.mounts = [{"path": str(folder), "write": True}]
    with pytest.raises(SandboxError, match=f"{folder} did not arrive"):
        world.open()
