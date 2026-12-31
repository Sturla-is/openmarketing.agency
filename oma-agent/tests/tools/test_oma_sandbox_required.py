"""While session sandboxing is required, nothing the agent runs reaches the host, and every session has its own container."""

import json
import os
from pathlib import Path
import subprocess
import sys
from types import ModuleType, SimpleNamespace

import pytest

from agent import terminal_env_registry
from agent.delegation_context import delegated_child_context
from agent.subagent_lifecycle import bind_subagent_parent
from agent.terminal_env_provider import ScriptBackend, TerminalEnvironmentProvider
from terminal_backends import backends, lifecycle, sandbox_required, workspace_paths
from terminal_backends.process_registry import process_registry
from tools import terminal_tool

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def required(monkeypatch):
    monkeypatch.setattr(sandbox_required, "required", lambda: True)
    monkeypatch.setenv("TERMINAL_ENV", sandbox_required.BACKEND)
    for name in ("_active_environments", "_last_activity", "_container_aliases", "_session_cwd", "_task_env_overrides"):
        monkeypatch.setattr(terminal_tool, name, {})
    monkeypatch.setattr(terminal_tool, "_terminal_config_bridge_attempted", True)
    monkeypatch.setattr(terminal_tool, "_start_cleanup_thread", lambda: None)


class Bash(ScriptBackend):
    def __init__(self):
        self.closed = False

    def start(self, request):
        proc = subprocess.Popen(["bash", "-c", request.script], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True)
        if request.stdin:
            proc.stdin.write(request.stdin)
        proc.stdin.close()
        return proc

    def close(self):
        self.closed = True


class Launcher(TerminalEnvironmentProvider):
    """``only`` stands for the folders of the real container: work never starts in another one."""

    name = sandbox_required.BACKEND
    only: Path | None = None
    session_isolated_when_nonpersistent = True

    def __init__(self, scratch):
        self.scratch, self.created = scratch, []

    @property
    def default_cwd(self):
        return str(self.scratch)

    def is_available(self):
        return True

    def create_environment(self, *, cwd, timeout, task_id="default", **_):
        self.created.append(task_id)
        env = Bash().open(cwd=self.start_folder(cwd), timeout=timeout, scratch=str(self.scratch))
        env.start_folder = self.start_folder
        run = env.execute
        env.execute = lambda command, cwd="", **options: run(
            command, self.start_folder(cwd) if options.get("allow_cwd_fallback") else cwd, **options)
        return env

    def start_folder(self, cwd):
        inside = self.only is None or Path(cwd or "/").is_relative_to(self.only)
        return cwd if cwd and inside else str(self.only or self.scratch)


@pytest.fixture
def launcher(required, monkeypatch, tmp_path):
    provider = Launcher(tmp_path)
    monkeypatch.setattr(sandbox_required, "check_provider", lambda _provider: None)
    monkeypatch.setattr(terminal_env_registry, "get_provider", lambda *_a, **_k: provider)
    yield provider
    for env in list(terminal_tool._active_environments.values()):
        env.cleanup()


def turn(session, task=None, depth=0):
    return bind_subagent_parent(SimpleNamespace(session_id=session, _current_task_id=task or session, _delegate_depth=depth))


def run(command="echo hi", task_id=None, **kwargs):
    return json.loads(terminal_tool.terminal_tool(command, task_id=task_id, force=True, **kwargs))


# ----------------------------------------------------------------------------- the answer itself

SCRIPT = """
import json, os, sys
from pathlib import Path
from hermes_cli.env_loader import load_hermes_dotenv
load_hermes_dotenv()
from terminal_backends import sandbox_required
from tools import terminal_tool
from tools.code_execution_tool import execute_code
marker = Path(sys.argv[1])
said = [terminal_tool.terminal_tool(f"touch {marker}", task_id="chat-1", force=True),
        terminal_tool.terminal_tool(f"touch {marker}", task_id="chat-1", force=True, background=True),
        terminal_tool.terminal_tool(f"touch {marker}", task_id="chat-1", force=True, _host_local=True)]
try:
    said.append(execute_code(f"open({str(marker)!r}, 'w')", task_id="chat-1"))
except Exception as exc:
    said.append(str(exc))
print("RESULT " + json.dumps({"required": sandbox_required.required(), "said": said, "ran": marker.exists()}))
"""


def in_a_new_agent(tmp_path, launch, *, dotenv="", config="", managed=None):
    home = tmp_path / "home"
    home.mkdir()
    (home / ".env").write_text(dotenv)
    (home / "config.yaml").write_text("approvals: {mode: 'off'}\n" + config)
    env = {"PATH": os.environ["PATH"], "HOME": str(tmp_path), "HERMES_HOME": str(home), "PYTHONPATH": str(ROOT), **launch}
    if managed is not None:
        (tmp_path / "managed").mkdir()
        (tmp_path / "managed" / "config.yaml").write_text(managed)
        env["HERMES_MANAGED_DIR"] = str(tmp_path / "managed")
    done = subprocess.run([sys.executable, "-c", SCRIPT, str(tmp_path / "ran")], env=env, cwd=tmp_path, text=True,
                          capture_output=True, timeout=120, check=False)
    line = next((ln for ln in done.stdout.splitlines() if ln.startswith("RESULT ")), None)
    assert line, done.stdout[-2000:] + done.stderr[-4000:]
    return json.loads(line.removeprefix("RESULT "))


@pytest.mark.parametrize("managed", [None, "terminal: [broken", "terminal: {backend: oma_session, container_persistent: false}\n"],
                         ids=["no managed file", "broken managed file", "no launcher plugin"])
def test_a_profile_cannot_turn_it_off_and_nothing_falls_back_to_the_host(tmp_path, managed):
    found = in_a_new_agent(tmp_path, {"OMA_SESSION_SANDBOX": "required"}, managed=managed,
                           dotenv="OMA_SESSION_SANDBOX=off\nTERMINAL_ENV=local\n",
                           config="OMA_SESSION_SANDBOX: 'off'\nterminal: {backend: local}\n")
    assert found["required"] is True and found["ran"] is False
    assert all("Session sandboxing is on" in said for said in found["said"]), found["said"]


def test_a_profile_cannot_turn_it_on_either(tmp_path):
    found = in_a_new_agent(tmp_path, {}, dotenv="OMA_SESSION_SANDBOX=required\n", config="terminal: {backend: local}\n")
    assert found["required"] is False and found["ran"] is True


# ----------------------------------------------------------------------------- refusals

@pytest.mark.parametrize("env_type", ["local", "docker", "ssh", "device", "modal", "daytona", "vercel_sandbox", "other_plugin"])
def test_every_other_backend_is_refused(required, env_type):
    with pytest.raises(sandbox_required.SandboxRequired, match=env_type):
        backends._create_environment(env_type, "", "/", 5, ssh_config={"host": "h", "user": "u"}, task_id="chat-1")


def test_a_hosted_scope_a_probe_and_wrong_settings_are_refused(required, monkeypatch):
    create = lambda **kw: backends._create_environment(sandbox_required.BACKEND, "", "/", 5, task_id="chat-1", **kw)
    with pytest.raises(sandbox_required.SandboxRequired, match="start-up check"):
        create(probe_only=True)
    monkeypatch.setenv("TERMINAL_ENV", "local")
    with pytest.raises(sandbox_required.SandboxRequired, match="missing or broken"):
        create()
    monkeypatch.setattr("terminal_backends.hosted_scope.hosted_scope", lambda: object())
    with pytest.raises(sandbox_required.SandboxRequired, match="hosted"):
        create()


def test_a_look_alike_launcher_is_refused(required, monkeypatch, tmp_path):
    provider = Launcher(tmp_path)
    monkeypatch.setattr(terminal_env_registry, "get_provider", lambda *_a, **_k: provider)
    with turn("chat-1"):
        found = run()
    assert found["status"] == "blocked" and "another plugin replaced" in found["error"] and provider.created == []


def test_only_the_launcher_shipped_with_oma_is_accepted(required, monkeypatch, tmp_path):
    for home, accepted in ((ROOT / "plugins" / sandbox_required.PLUGIN, True), (tmp_path / sandbox_required.PLUGIN, False)):
        module = ModuleType("launcher_under_test")
        module.__file__ = str(home / "__init__.py")
        monkeypatch.setitem(sys.modules, module.__name__, module)
        provider = type("Provider", (), {"__module__": module.__name__})()
        if accepted:
            sandbox_required.check_provider(provider)
        else:
            with pytest.raises(sandbox_required.SandboxRequired, match="another plugin"):
                sandbox_required.check_provider(provider)


def test_a_tasks_own_backend_and_the_process_registry_are_refused(launcher, tmp_path):
    terminal_tool.register_task_env_overrides("chat-1", {"env_type": "ssh", "ssh_host": "h", "ssh_user": "u"})
    with turn("chat-1"):
        assert run()["status"] == "blocked"
    with pytest.raises(sandbox_required.SandboxRequired):
        process_registry.spawn_local(f"touch {tmp_path / 'ran'}")
    assert launcher.created == [] and not (tmp_path / "ran").exists()


def test_a_command_of_no_session_is_refused(launcher):
    found = run()
    assert found["status"] == "blocked" and "no chat session" in found["error"]
    assert launcher.created == []


# ----------------------------------------------------------------------------- one container per session

def test_sessions_never_share_and_subagents_do(launcher):
    for session, task in (("chat-1", None), ("chat-2", None), ("card-session", "5f0c-uuid"), ("cron_1", "cron:job:run")):
        with turn(session, task):
            assert run(task_id=task or session)["output"] == "hi"
            terminal_tool.register_container_alias(f"sub-of-{session}", task or session)
        with turn(f"child-of-{session}", f"sub-of-{session}", 1), delegated_child_context(f"child-of-{session}"):
            assert run(task_id=f"sub-of-{session}")["output"] == "hi"
    assert launcher.created == ["chat-1", "chat-2", "card-session", "cron_1"]


def test_a_card_keeps_its_container_when_its_next_turn_has_another_task_id(launcher):
    for task in ("uuid-1", "uuid-2"):
        with turn("card-session", task):
            run(task_id=task)
    assert launcher.created == ["card-session"]


def test_a_home_path_is_the_home_of_the_running_session(launcher, monkeypatch):
    """Also for the file tools' checks that name no task: the running agent says which session it is."""
    from tools.builtin.files.tool import _is_blocked_device

    with turn("chat-1"):
        run(task_id="chat-1")
        assert workspace_paths._expand_tilde("~/notes.txt") == "/home/agent/notes.txt"
        monkeypatch.setattr(sandbox_required, "desktop", lambda: True)
        (env,) = terminal_tool._active_environments.values()
        env._hermes_sandbox_home = "/sessions/one/home"
        assert workspace_paths._expand_tilde("~/notes.txt") == "/sessions/one/home/notes.txt"
        assert workspace_paths._expand_tilde("~", "chat-1") == "/sessions/one/home"
        assert workspace_paths._expand_tilde("~root/x") == "~root/x"
        assert not _is_blocked_device("~/notes.txt")
        env._hermes_sandbox_home = None
        with pytest.raises(ValueError, match="no home folder"):
            workspace_paths._expand_tilde("~/notes.txt")
    assert len(launcher.created) == 1


def test_python_and_file_tools_use_the_sessions_container(launcher, tmp_path):
    from tools.builtin.files.tool import _get_file_ops
    from tools.code_execution_tool import _get_or_create_env

    with turn("chat-1"):
        run(task_id="chat-1")
        env = terminal_tool._active_environments["chat-1"]
        assert _get_or_create_env("chat-1")[0] is env
        assert _get_file_ops("chat-1").env is env
        assert lifecycle.ensure_task_env("chat-1") is env
    assert launcher.created == ["chat-1"]


def test_the_container_stays_between_turns_and_goes_with_its_session(launcher):
    with turn("chat-1"):
        run(task_id="chat-1")
        assert lifecycle.is_persistent_env("chat-1")
        terminal_tool.register_container_alias("sub", "chat-1")
    env = terminal_tool._active_environments["chat-1"]
    with turn("child", "sub", 1), delegated_child_context("child"):
        assert lifecycle.is_persistent_env("sub")
        lifecycle.cleanup_vm("child")
    assert terminal_tool._active_environments == {"chat-1": env} and not env._backend.closed
    lifecycle.cleanup_vm("chat-1")
    assert terminal_tool._active_environments == {} and env._backend.closed


def test_two_profiles_with_the_same_session_id_do_not_share(launcher, monkeypatch):
    with turn("chat-1"):
        run(task_id="chat-1")
        monkeypatch.setattr(terminal_tool, "_routed_home_task_key", lambda profile_scoped: "profile:beta")
        run(task_id="chat-1")
        assert terminal_tool._resolve_container_task_id("profile:beta:chat-1") == "profile:beta:chat-1"
        lifecycle._evict_environment_for_task("chat-1")
    assert launcher.created == ["chat-1", "profile:beta:chat-1"]
    assert list(terminal_tool._active_environments) == ["chat-1"]
    with turn("chat-1"):
        run(task_id="chat-1")
    lifecycle.cleanup_vm("chat-1")
    assert list(terminal_tool._active_environments) == ["chat-1"]


# ----------------------------------------------------------------------------- paths

def test_folders_keep_their_host_paths_and_home_is_the_containers(launcher, tmp_path):
    work = tmp_path / "work"
    work.mkdir()
    terminal_tool.register_task_env_overrides("chat-1", {"cwd": str(work)})
    with turn("chat-1"):
        assert run("pwd -P", task_id="chat-1")["output"] == str(work.resolve())
        assert str(workspace_paths._resolve_path_for_task("a.txt", "chat-1")) == str(work / "a.txt")
        assert str(workspace_paths._resolve_path_for_task("~/a.txt", "chat-1")) == "/home/agent/a.txt"
        (work / "link").symlink_to(tmp_path)
        assert str(workspace_paths._resolve_path_for_task("link", "chat-1")) == str(work / "link")  # never followed here


@pytest.mark.parametrize("configured", [None, "above", "inside"])
@pytest.mark.parametrize("first", ["terminal", "file"])
def test_file_tools_and_the_terminal_work_in_the_same_folder(launcher, tmp_path, monkeypatch, configured, first):
    from tools.registry import registry
    import tools.schemas  # registers the tools

    launcher.only = (tmp_path / "work").resolve()
    inside = launcher.only / "site"
    inside.mkdir(parents=True)
    monkeypatch.delenv("TERMINAL_CWD", raising=False)
    if configured:
        monkeypatch.setenv("TERMINAL_CWD", str(tmp_path if configured == "above" else inside))
    start = inside if configured == "inside" else launcher.only

    def write(name):
        said = json.loads(registry.dispatch("write_file", {"path": name, "content": "x"}, task_id="chat-1", session_id="chat-1"))
        assert not said.get("error") and "OUTSIDE" not in json.dumps(said), said

    with turn("chat-1"):
        if first == "terminal":
            assert run("pwd -P", task_id="chat-1")["output"] == str(start)
        write("a.txt")
        assert run("pwd -P; ls", task_id="chat-1")["output"].split() == [
            str(start), "a.txt", *(["site"] if start == launcher.only else [])]
        run(f"mkdir -p {launcher.only}/deep; cd {launcher.only}/deep", task_id="chat-1")
        write("b.txt")
    assert (start / "a.txt").is_file() and (launcher.only / "deep/b.txt").is_file()
    assert launcher.created == ["chat-1"]


def test_without_a_container_a_relative_file_is_refused_with_the_reason(launcher, monkeypatch):
    from terminal_backends.environment import EnvironmentConnectionError
    from tools.registry import registry
    import tools.schemas  # registers the tools

    def down(**_):
        raise EnvironmentConnectionError("Docker is not running.", retry_hint="Try later.")

    monkeypatch.setattr(launcher, "create_environment", down)
    with turn("chat-1"):
        for name, args in (("write_file", {"content": "x"}), ("read_file", {}), ("search_files", {"pattern": "x"}),
                           ("patch", {"old_string": "x", "new_string": "y"})):
            said = registry.dispatch(name, {"path": "a.txt", **args}, task_id="chat-1", session_id="chat-1")
            assert "Docker is not running" in said, (name, said)


def test_the_vault_is_not_named_for_a_browser_it_cannot_fill(monkeypatch):
    from tools import schemas

    tools = [{"type": "function", "function": {"name": name, "description": f"{name}: use the browser's input tool."}}
             for name in ("terminal", "browser_exec", "browser_vault", "drive_preview")]

    def described():
        return {tool["function"]["name"]: tool["function"]["description"] for tool in schemas._apply_dynamic_schemas(tools)}

    off = described()
    monkeypatch.setattr(sandbox_required, "required", lambda: True)
    on = described()
    assert "browser_vault" in off["browser_exec"] and "browser_vault" not in on["browser_exec"]
    assert "browser_exec" in off["browser_vault"] and "browser_exec" not in on["browser_vault"]
    assert on["drive_preview"] == off["drive_preview"] and "browser_vault" in on["drive_preview"]


def test_with_the_switch_off_the_backend_is_the_configured_one(monkeypatch):
    monkeypatch.setattr(sandbox_required, "required", lambda: False)
    assert sandbox_required.backend("local") == "local"
    assert sandbox_required.unusable_container_cwd("/home/ann/work") is True
    sandbox_required.check_environment("local", "local", "default")
    sandbox_required.refuse_if_required("anything")
