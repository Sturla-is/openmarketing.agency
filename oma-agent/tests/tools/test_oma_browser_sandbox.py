"""While session sandboxing is on, browser_exec runs in the session's container or not at all."""

from __future__ import annotations

import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile

import psutil
import pytest

from agent.terminal_env_provider import ScriptBackend
from approval import gate
from approval.gate import check_all_command_guards
from browser import launcher, lightpanda
from hermes_constants import get_hermes_home
from terminal_backends import sandbox_required
from terminal_backends.session_origin import current_origin
from tools import browser_use_cli, browser_use_sandbox

# The bypass is for the "container"'s browser, which leaves the test's process tree on purpose.
pytestmark = [pytest.mark.platforms("posix"), pytest.mark.live_system_guard_bypass]

ROOT = Path(__file__).resolve().parents[2]

# Stands in for harness_launcher.py and browser-harness: runs the code and starts a daemon the way the harness does.
HARNESS = """
import json, os, subprocess, sys
def run(shot, activate, pins):
    daemon = subprocess.Popen([sys.executable, "-c", "import os, sys; print(sorted(os.environ))", "-m", "browser_harness.daemon"],
                              stdout=subprocess.PIPE, env=dict(os.environ))
    exec(sys.stdin.read(), {"pins": pins, "daemon_env": daemon.communicate()[0].decode()})
"""
CHROMIUM = """#!{python}
import http.server, json, pathlib, sys
folder = pathlib.Path(next(word for word in sys.argv if word.startswith("--user-data-dir=")).partition("=")[2])
class Answer(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps({{"webSocketDebuggerUrl": "ws://127.0.0.1/devtools/browser/abc"}}).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def log_message(self, *_): pass
server = http.server.HTTPServer(("127.0.0.1", 0), Answer)
(folder / "argv").write_text(json.dumps(sys.argv[1:]))
(folder / "DevToolsActivePort").write_text(f"{{server.server_port}}\\n/devtools/browser/abc")
server.serve_forever()
"""


class Box(ScriptBackend):
    """A "container": commands run here with only these variables."""

    def __init__(self, env: dict[str, str]) -> None:
        self.env, self.commands = env, 0

    def start(self, request):
        self.commands += 1
        proc = subprocess.Popen(["bash", "-c", request.script], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, env={**self.env, "OMA_PASS": "the-pass", "OMA_COMMAND": "c1"})
        if request.stdin:
            proc.stdin.write(request.stdin)
        proc.stdin.close()
        return proc


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setattr(sandbox_required, "required", lambda: True)
    monkeypatch.setattr(browser_use_cli.subprocess, "Popen", _no_host_harness(subprocess.Popen))


def _no_host_harness(real):
    class Popen(real):
        def __init__(self, args, *rest, **options):
            assert "browser_harness" not in str(args), "the harness ran on the host"
            super().__init__(args, *rest, **options)
    return Popen


@pytest.fixture
def box(on, monkeypatch, tmp_path):
    home, work = tmp_path / "container", tmp_path / "work"
    for folder in (home / "bin", work, tmp_path / "tmp"):
        folder.mkdir(parents=True)
    (home / "bin/chromium").write_text(CHROMIUM.format(python=sys.executable))
    (home / "bin/chromium").chmod(0o755)
    (home / "bin/python3").symlink_to(sys.executable)
    inside = (ROOT / "browser/oma_container_browser.py").read_text()
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as tar:
        for name, text in {"oma_container_browser.py": inside, "harness_launcher.py": HARNESS, "browser_use_shot.py": ""}.items():
            info = tarfile.TarInfo(name)
            info.size = len(text.encode())
            tar.addfile(info, io.BytesIO(text.encode()))
    backend = Box({"HOME": str(home), "PATH": f"{home}/bin:/usr/bin:/bin"})
    env = backend.open(cwd=str(work), timeout=30, scratch=str(tmp_path / "tmp"))
    env.exec_prefix = lambda *, user=None, interactive=True: ["env", "-i", *(f"{k}={v}" for k, v in backend.env.items())]
    env.home, env.work, env.backend = home, work, backend
    monkeypatch.setattr(browser_use_sandbox, "_bundle", lambda: ("code-test", out.getvalue()))
    monkeypatch.setattr(browser_use_sandbox, "_STATE", str(home / ".oma-browser"))
    monkeypatch.setattr(browser_use_sandbox, "_get_or_create_env", lambda task: (env, sandbox_required.BACKEND))
    monkeypatch.setattr(browser_use_sandbox, "_workspace", lambda task: str(work / "browser" / task))
    yield env
    env.cleanup()
    for proc in psutil.process_iter():
        try:
            if str(tmp_path) in " ".join(proc.cmdline()):
                proc.kill()
        except psutil.Error:
            continue


def go(code, **options):
    answer = browser_use_cli.browser_exec(code, task_id="chat-1", **options)
    return json.loads(answer["text_summary"] if isinstance(answer, dict) else answer)


def test_code_and_browser_run_in_the_container(box, monkeypatch):
    monkeypatch.setenv("BROWSER_USE_API_KEY", "host-key")
    first = go("import os; print(sorted(os.environ)); print(os.environ['BU_CDP_WS'], os.getcwd()); print(daemon_env)")
    workspace = box.work / "browser/chat-1"
    assert first["success"] and first["workspace"] == str(workspace) and "new, empty browser" in first["browser"]
    environ, place, daemon = first["output"].strip().splitlines()
    assert "BROWSER_USE_API_KEY" not in environ and "'OMA_PASS'" in environ
    assert place.startswith("ws://127.0.0.1:") and place.endswith(str(workspace.resolve()))
    assert "OMA_PASS" not in daemon and "OMA_COMMAND" not in daemon and "BU_CDP_WS" in daemon
    argv = json.loads((box.home / ".oma-browser/browsers/default/argv").read_text())
    assert "--proxy-server=http://oma-gate:3128" in argv and "--headless=new" in argv
    assert "browser" not in go("print(1)")  # the same browser again


def test_a_session_has_its_own_browser(box):
    assert "browser" in go("print(1)") and "browser" in go("print(1)", session="r7")
    assert "browser" not in go("print(1)", session="r7")
    assert "Invalid session name" in go("print(1)", session="../x")["error"]


def test_a_failure_and_a_timeout_say_so(box):
    assert go("raise SystemExit(3)")["exit_code"] == 3
    monkey = go("import time\nprint('before', flush=True)\ntime.sleep(60)", timeout_s=5)
    assert not monkey["success"] and "before" in monkey["output"] and "stopped after 5s" in monkey["error"]


def test_a_picture_comes_back_as_bytes_and_only_when_the_code_made_it(box, monkeypatch, tmp_path):
    seen = []
    monkeypatch.setattr("tools.vision_tools._should_use_native_vision_fast_path", lambda: True)
    monkeypatch.setattr("tools.vision_tools._resize_image_for_vision",
                        lambda path, **_: seen.append((str(path), path.read_bytes())) or "data:image/png;base64,QUJD")
    old = tmp_path / "old.png"
    old.write_bytes(b"old")
    os.utime(old, (1, 1))
    assert "screenshot_path" not in go(f"print({str(old)!r}, '/no/such.png')") and not seen
    code = "open('new.png', 'wb').write(b'new'); import os; print(os.path.abspath('new.png'))"
    answer = browser_use_cli.browser_exec(code, task_id="chat-1")
    made = str((box.work / "browser/chat-1/new.png").resolve())
    assert answer["meta"]["screenshot_path"] == made and seen[0][1] == b"new" and seen[0][0] != made


def test_a_picture_is_found_in_a_workspace_with_a_space_in_its_path(box, monkeypatch):
    monkeypatch.setattr(browser_use_sandbox, "_workspace", lambda task: str(box.work / "OMA data" / task))
    answer = go("open('a.txt', 'w'); open('new.png', 'wb').write(b'new'); import os; print(os.path.abspath('a.txt'), os.path.abspath('new.png'))")
    assert answer["screenshot_path"] == str((box.work / "OMA data/chat-1/new.png").resolve())


@pytest.fixture
def asked(monkeypatch):
    """The approval gate: remembers what it was asked and answers with ``answer``."""
    seen = []

    def guard(script, env_type, tool, contained):
        assert contained
        seen.append((script(), env_type, tool))
        return guard.answer

    guard.answer, guard.seen = {"approved": True, "user_approved": True}, seen
    monkeypatch.setattr(browser_use_sandbox, "check_execute_code_guard", guard)
    return guard


def test_the_approval_shows_the_files_the_harness_loads(box, asked):
    workspace = box.work / "browser/chat-1"
    workspace.mkdir(parents=True)
    (workspace / "agent_helpers.py").write_text("HELPER = 1\n")
    answer = go("print(pins)")
    script, env_type, tool = asked.seen[0]
    assert "HELPER = 1" in script and (env_type, tool) == ("oma_session", "browser_exec")
    assert "'.env': None" in answer["output"] and "'agent_helpers.py': '" in answer["output"]

    (workspace / "agent_helpers.py").unlink()
    (workspace / "agent_helpers.py").mkdir()
    assert "agent_helpers.py" in go("print('ran')")["error"]


def test_a_denied_call_starts_nothing(box, asked):
    asked.answer = {"approved": False, "message": "The owner said no."}
    before = box.backend.commands
    assert "said no" in go("print(1)")["error"]
    assert box.backend.commands == before and not (box.home / ".oma-browser/browsers").exists()


@pytest.fixture
def unattended(monkeypatch):
    """A campaign's card: Hermes started it, and nobody is there to answer. Returns a function that writes config.yaml."""
    monkeypatch.setenv("HERMES_SINGLE_QUERY_SESSION", "1")

    def approvals(**settings):
        (get_hermes_home() / "config.yaml").write_text(json.dumps({"approvals": settings}))
    return approvals


def test_a_card_nobody_watches_can_use_the_browser(box, unattended):
    unattended(mode="manual")
    # The same container runs any script file for the same card, so refusing browser code there protects nothing.
    assert check_all_command_guards(f"python3 {box.work}/job.py", sandbox_required.BACKEND)["approved"]
    assert go("print('ran')")["output"].strip() == "ran"


@pytest.mark.parametrize("settings", [{"single_query_mode": "deny"}, {"single_query_mode": "sometimes"}])
def test_an_owners_own_deny_still_counts(box, unattended, settings):
    unattended(mode="manual", **settings)
    before = box.backend.commands
    assert "BLOCKED" in go("print('ran')")["error"] and box.backend.commands == before


def test_a_config_nobody_can_read_is_a_deny(box, unattended, monkeypatch):
    def broken(*_, **__):
        raise OSError("unreadable")
    unattended(mode="manual")
    monkeypatch.setattr(gate, "load_user_config_effective", broken)
    assert "BLOCKED" in go("print('ran')")["error"]


def test_browser_code_on_the_host_is_still_refused(unattended):
    unattended(mode="manual")
    assert not gate.check_execute_code_guard("print(1)", "local", tool="browser_exec")["approved"]
    assert not gate.check_execute_code_guard("print(1)", "local")["approved"]


def test_a_broken_container_is_an_error(box, monkeypatch):
    (box.home / "bin/chromium").write_text("#!/bin/sh\necho no display >&2; exit 1\n")
    assert "Chromium did not start in the session container. no display" in go("print('ran')")["error"]
    box.exec_prefix = lambda **_: None
    assert "nothing ran" in go("print('ran')")["error"]

    def refuse(task):
        raise sandbox_required.SandboxRequired("Docker is down.")
    monkeypatch.setattr(browser_use_sandbox, "_get_or_create_env", refuse)
    assert go("print('ran')")["error"] == "Docker is down."


@pytest.mark.parametrize("setting", ["local", "real_profile", "connected", "environment"])
def test_the_users_own_browser_is_refused(on, monkeypatch, setting):
    monkeypatch.setattr(browser_use_sandbox, "_get_or_create_env", lambda task: pytest.fail("a container was opened"))
    if setting == "real_profile":
        monkeypatch.setattr(browser_use_cli, "_real_profile_consented", lambda: True)
    if setting == "connected":
        monkeypatch.setattr(browser_use_sandbox, "get_cdp_override_raw", lambda: "ws://127.0.0.1:9222/devtools/browser/x")
    if setting == "environment":
        monkeypatch.setenv("BU_CDP_URL", "http://127.0.0.1:9222")
    error = go("print(1)", local=setting == "local")["error"]
    assert "signed-in browser" in error and "Camofox tools" in error and "127.0.0.1" not in error


def test_blocked_addresses_are_refused_and_loopback_is_the_containers(on, monkeypatch):
    monkeypatch.setattr(browser_use_sandbox, "_get_or_create_env", lambda task: (_ for _ in ()).throw(RuntimeError("opened")))
    assert "metadata" in go("goto_url('http://169.254.169.254/latest')")["error"]
    assert go("goto_url('http://localhost:3000/')")["error"] == "opened"


def test_nothing_starts_on_the_host(on, monkeypatch):
    with pytest.raises(sandbox_required.SandboxRequired):
        browser_use_cli._run_cli_killing_process_group([sys.executable, "-c", "print(1)"], "", {}, 5)
    monkeypatch.setattr(launcher, "chromium_ready", lambda: (False, "past the gate"))
    monkeypatch.setattr(lightpanda, "find_lightpanda_binary", lambda: pytest.fail("past the gate"))
    assert "no browser starts on the host" in launcher.launch_chromium("k")[1]
    assert "no browser starts on the host" in lightpanda.launch_lightpanda("s")[1]
    assert launcher.launch_chromium("k", fixed_steps=True) == (None, "past the gate")


def test_the_schema_says_what_the_browser_is(monkeypatch):
    monkeypatch.setattr(browser_use_cli, "_real_profile_consented", lambda: True)
    off = browser_use_cli._dynamic_schema_overrides()
    assert browser_use_sandbox.NOTE not in off["description"] and "local" in off["parameters"]["properties"]
    monkeypatch.setattr(sandbox_required, "required", lambda: True)
    now = browser_use_cli._dynamic_schema_overrides()
    assert browser_use_sandbox.NOTE in now["description"] and "parameters" not in now


def test_the_code_for_the_container_is_plain_python():
    name, data = browser_use_sandbox._bundle()
    with tarfile.open(fileobj=io.BytesIO(data)) as tar:
        names = tar.getnames()
    assert name.startswith("code-") and {"oma_container_browser.py", "harness_launcher.py", "browser_use_shot.py",
                                         "browser_harness/run.py", "cdp_use/client.py", "typing_extensions.py"} <= set(names)
    assert not [name for name in names if name.endswith((".so", ".dylib", ".pyc")) or name.startswith(("/", ".."))]


def test_the_workspace_is_in_the_folder_the_broker_mounts_first(monkeypatch, tmp_path):
    from hermes_cli.oma_broker import sessions

    monkeypatch.setenv("HERMES_HOME", str(tmp_path / ".hermes"))
    root = (tmp_path / ".hermes").resolve()
    (root / "oma/agents/default/tmp").mkdir(parents=True)
    work = sessions.mounts_for(root, sessions.identify(root, "default"))[0]
    assert current_origin().profile == "default"
    assert Path(browser_use_sandbox._workspace("../chat 1")) == Path(work.path) / "browser" / "_chat_1"
