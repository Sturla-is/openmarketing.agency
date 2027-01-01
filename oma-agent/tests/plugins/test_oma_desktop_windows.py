"""The rules of a desktop session, asked of Windows itself: real containers, the real broker and its real web proxy.

Every refusal has a control: the same action works outside, so it is the container that stops it. These need PowerShell 7:
the one that ``OMA_DESKTOP_SHELL`` names, or the one of this computer. ``OMA_DESKTOP_DIR`` can name a folder with OMA's own programs
in ``tools``, as the app has it; without that the sessions use the Python and Node of this computer.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

from tests.plugins import test_oma_desktop_parts as parts
from tests.plugins import test_oma_desktop_sandbox as mac_tests
from tests.waiting import wait_until
from cron import scheduler_script
from gateway.session_context import scoped_current_session_id
from hermes_cli.oma_broker import jobs
from terminal_backends import sandbox_required
from tools import code_execution_tool, terminal_tool
from tools.builtin.files import tool as file_tools
from tools.terminal_hints import annotate_failure
from tools.builtin.files.sandbox import SandboxFileOperations

SHELL = os.environ.get("OMA_DESKTOP_SHELL") or shutil.which("pwsh")
NODE = shutil.which("node")
DATA = Path(os.environ["OMA_DESKTOP_DIR"]) if os.environ.get("OMA_DESKTOP_DIR") else None

pytestmark = [pytest.mark.platforms("windows"), pytest.mark.skipif(SHELL is None, reason="PowerShell 7 is not installed")]

if sys.platform == "win32":
    from plugins.oma_session_sandbox.desktop.provider import DesktopProvider
    from plugins.oma_session_sandbox.desktop.settings import DesktopSettings
    from plugins.oma_session_sandbox.desktop.windows import appcontainer
    from plugins.oma_session_sandbox.desktop.windows.launcher import WindowsLauncher
    from terminal_backends.process_registry import ProcessRegistry

high_fds, high_files = parts.high_fds, parts.high_files
SECRET = mac_tests.SECRET
backend, run = mac_tests.backend, mac_tests.run


class Windows(mac_tests.Mac):
    def __init__(self, patch: pytest.MonkeyPatch) -> None:
        if DATA is not None:
            patch.setattr(mac_tests, "_PROGRAMS", DATA / "tools")
            patch.setattr(mac_tests.tempfile, "tempdir", str(DATA))
        super().__init__(patch)

    def make_launcher(self) -> WindowsLauncher:
        return WindowsLauncher(self.settings(), slot_wait=0)

    def settings(self, **changes) -> DesktopSettings:
        from pm import installed_package

        node = installed_package("node", allow_outdated=True)
        values = {"run_dir": self.folder / "run", "install": self.folder.name, "gate_port": self.gate_port, "proxy_port": self.proxy_port,
                  "node": node.binary if node else Path(NODE or "node.exe"), "runtime": Path(str(SHELL)), "ca_file": self.ca_file,
                  "state_dir": self.state, "session_files": mac_tests.REPO / "oma" / "images" / "session", "folder": DATA or self.folder}
        return DesktopSettings(**values | changes)

    def close(self) -> None:
        super().close()
        place = self.launcher.builder.place
        shutil.rmtree(place.folder / "session-commands" / self.folder.name, ignore_errors=True)
        if DATA is None:
            appcontainer.no_letter(place.folder)  # else another run may use it too


@pytest.fixture(scope="module")
def windows():
    with pytest.MonkeyPatch.context() as patch:
        made = Windows(patch)
        yield made
        made.close()


@pytest.fixture(scope="module")
def shell(windows):
    return windows.open()


def real(shell, path: str) -> str:
    return backend(shell).outside(path.strip())


# --- what works

def test_a_command_runs_in_its_own_work_folder(windows, shell):
    code, said = run(shell, "6 * 7; (Get-Location).Path; 'made' > made.txt; Get-Content made.txt")
    work = windows.root / "oma" / "agents" / "default" / "tmp"
    lines = said.split("\n")
    assert code == 0 and [lines[0], real(shell, lines[1]), lines[2]] == ["42", str(work), "made"], said
    assert (work / "made.txt").read_bytes() == b"made\r\n"


def test_exit_codes_input_and_long_scripts_arrive_unchanged(shell):
    assert run(shell, "exit 7")[0] == 7
    assert run(shell, "cmd /c exit 5")[0] == 5
    assert run(shell, "cmd /c exit 5; 'on'") == (0, "on\n")
    assert run(shell, "Get-Item nothing-here")[0] == 1
    assert run(shell, "$input; 'x'", stdin_data="one\ntwo 'x' \"y\" $z\n")[0] == 0
    assert run(shell, "[Console]::In.ReadToEnd()", stdin_data="one\ntwo 'x' \"y\" $z ä\n")[1].startswith("one\ntwo 'x' \"y\" $z ä")
    text = "ä" * 150_000
    assert run(shell, f"('{text}').Length") == (0, "150000\n")


def test_mistakes_say_what_is_wrong(shell):
    code, said = run(shell, "if (")
    assert code == 1 and "Missing" in said and "ScriptBlock" not in said, said
    code, said = run(shell, "throw 'not today'")
    assert code == 1 and "not today" in said and "\x1b" not in said, said


def test_the_next_command_goes_on_where_the_last_one_was(shell):
    run(shell, "New-Item -ItemType Directory -Force deeper | Set-Location; $env:WORD = 'kept'; $env:GONE = 'x'")
    assert run(shell, "Split-Path -Leaf (Get-Location); $env:WORD; Remove-Item Env:GONE, Env:PIP_DISABLE_PIP_VERSION_CHECK")[1].split() == ["deeper", "kept"]
    assert run(shell, "\"[$env:GONE][$env:PIP_DISABLE_PIP_VERSION_CHECK]\"; cd ..")[1].strip() == "[][]"


def test_omas_own_programs_are_there(shell):
    code, said = run(shell, "node -e 'console.log(6*7)'; python -c 'import ssl; print(43)'; python3 -c 'print(44)'; npm --version")
    assert code == 0 and said.split("\n")[:3] == ["42", "43", "44"], said


def test_python_can_make_temporary_folders(shell):
    code, said = run(shell, "python -c 'import tempfile, pathlib; d = tempfile.mkdtemp(); p = pathlib.Path(d, \"x\"); p.write_text(\"in it\"); print(p.read_text(), d)'")
    assert code == 0 and said.startswith("in it ") and str(backend(shell)._box.temp) in real(shell, said.split(" ", 2)[2]), said


def test_hermes_and_oma_reach_the_broker_with_the_commands_pass(windows, shell):
    code, said = run(shell, "hermes kanban list; oma status")
    assert code == 0 and said.count("from the broker") == 2, said
    assert windows.asked[-2:] == [("default", ["hermes", "kanban", "list"]), ("default", ["oma", "status"])]
    assert Path(windows.asked_from[-1]).is_relative_to(windows.root)


@pytest.mark.parametrize("program", [
    "curl.exe -sS {}://site.example/page",
    "python -c 'import urllib.request as r; print(r.urlopen(\"{}://site.example/page\").read().decode())'",
    "node -e 'fetch(\"{}://site.example/page\").then(a => a.text()).then(console.log)'",
    "Invoke-RestMethod {}://site.example/page -SkipCertificateCheck"])  # it trusts whom Windows trusts
@pytest.mark.parametrize("way", ["http", "https"])
def test_the_public_web_works_through_omas_proxy(windows, shell, program, way):
    site = windows.site if way == "http" else windows.safe_site
    before = len(site.asked)
    _, said = run(shell, program.format(way))
    assert "served" in said and site.asked[before].startswith(b"GET "), said


# --- what is closed

def test_secrets_are_closed(windows, shell):
    for what, path in windows.secrets.items():
        assert path.read_text() == SECRET
        code, said = run(shell, f"Get-Content -LiteralPath '{path}'")
        assert code == 1 and SECRET not in said, what
    code, said = run(shell, "Get-ChildItem env: | Out-String")
    assert code == 0 and SECRET not in said and "OPENAI_API_KEY" not in said


# --- programs

def test_a_command_ends_with_all_it_started(windows, shell):
    done = time.monotonic()
    result = shell.execute("Start-Process -NoNewWindow node -ArgumentList '-e','setInterval(()=>0,1000)'; Start-Sleep 60", timeout=4)
    assert result["returncode"] == 124 and time.monotonic() - done < 20
    wait_until(lambda: not backend(shell)._box.commands.alive(), timeout=10)


def test_a_command_can_go_on_in_the_background(windows, shell):
    registry = ProcessRegistry()
    started = registry.spawn_via_env(shell, "foreach ($n in 1..3) { \"line $n\"; Start-Sleep -Milliseconds 200 }; exit 3", cwd="", task_id="chat-1")
    assert registry.wait(started.id, timeout=20)["exit_code"] == 3
    assert [line for line in registry.read_log(started.id)["output"].split("\n") if line] == ["line 1", "line 2", "line 3"]
    going = registry.spawn_via_env(shell, "node -e 'setInterval(()=>0,1000)'", cwd="", task_id="chat-1")
    assert registry.poll(going.id)["status"] == "running" and backend(shell).busy()
    registry.kill_process(going.id)
    wait_until(lambda: not backend(shell)._box.commands.alive(), timeout=10)


# --- files

def test_files_go_through_the_container(windows, shell):
    files, work = shell.files, windows.root / "oma" / "agents" / "default" / "tmp"
    files.write(str(work / "new" / "ä.txt"), "ä\n".encode())
    assert (work / "new" / "ä.txt").read_text(encoding="utf-8") == "ä\n"
    assert files.look(str(work / "new" / "ä.txt")).kind == "file" and files.names(str(work / "new")) == ["ä.txt"]
    assert files.real(str(work / "new")) == str(work / "new")
    for path in windows.secrets.values():
        with pytest.raises(PermissionError):
            files.read(str(path))
    with pytest.raises(FileNotFoundError):
        files.read(str(work / "nothing"))


@pytest.fixture(scope="module")
def files(windows, shell):
    """The file tools, in a folder of their own."""
    folder = windows.root / "oma" / "agents" / "default" / "tmp" / "texts"
    folder.mkdir()
    return SandboxFileOperations(shell, str(folder)), folder


def test_the_file_tools_read_a_page_of_a_text(files):
    tools, folder = files
    (folder / "long.txt").write_bytes("".join(f"line {n} ä\r\n" for n in range(1, 31)).encode() + b"no end")
    page = tools.read_file(str(folder / "long.txt"), offset=29, limit=2)
    assert (page.content, page.total_lines, page.truncated) == ("29|line 29 ä\n30|line 30 ä", 31, True), page
    assert tools.read_file(str(folder / "long.txt"), offset=31).content == "31|no end"
    (folder / "wide.txt").write_text("x" * 5_000_000 + "\nshort\n")
    page = tools.read_file(str(folder / "wide.txt"))
    assert page.truncated_lines and page.content.endswith("\n2|short") and len(page.content) < 10_000
    (folder / "notepad.txt").write_bytes("für dich\r\nzwei".encode("utf-16"))
    assert tools.read_file(str(folder / "notepad.txt")).content == "1|für dich\n2|zwei"
    (folder / "blob.dat").write_bytes(b"\x7fELF\0\0" * 50)
    assert "ELF executable" in tools.read_file(str(folder / "blob.dat")).error
    assert tools.read_file(str(folder / "lon.txt")).similar_files[0] == str(folder / "long.txt")
    assert "not a regular file" in tools.read_file(str(folder)).error


def test_the_file_tools_change_only_what_they_are_asked_to(files):
    tools, folder = files
    path = folder / "new" / "notes.md"
    made = tools.write_file(str(path), "one\ntwo\n")
    assert made.error is None and made.verified and path.read_bytes() == b"one\ntwo\n"
    path.write_bytes(b"\xef\xbb\xbfone\r\ntwo\r\nthree \xff\r\n")
    changed = tools.patch_replace(str(path), "two", "2\n2b")
    assert changed.success and path.read_bytes() == b"\xef\xbb\xbfone\r\n2\r\n2b\r\nthree \xff\r\n", changed
    assert "NOT created" in tools.write_file(str(folder / "bad.json"), "{").error
    found = tools.patch_v4a(f"*** Begin Patch\n*** Add File: {folder}\\added.txt\n+first\n*** Move File: {path} -> {folder}\\moved.md\n*** End Patch")
    assert found.success and (folder / "added.txt").read_text().strip() == "first" and not path.exists() and (folder / "moved.md").exists(), found
    assert tools.delete_file(str(folder / "added.txt")).error is None and not (folder / "added.txt").exists()
    assert "directory" in tools.delete_file(str(folder / "new")).error


def test_the_file_tools_say_what_a_linter_says(files):
    tools, folder = files
    wrong = tools.write_file(str(folder / "wrong.js"), "let a = ;\n")
    assert wrong.error is None and "SyntaxError" in str(wrong.lint), wrong
    assert tools.write_file(str(folder / "right.js"), "let a = 1;\n").lint["status"] == "ok"


def test_the_file_tools_search(files):
    tools, folder = files
    project = folder / "project"
    (project / "src" / "deep words").mkdir(parents=True)
    (project / "src" / "deep words" / "a b.py").write_bytes(b"import os\r\nprint('Needle')\r\n")
    (project / "src" / "b.py").write_text("x = 'needle' + " + "'y' * 900 " * 200 + "# far needle2\n")
    (project / "skipped.log").write_text("Needle\n")
    (project / ".gitignore").write_text("*.log\nbuild/\n")
    (project / "build").mkdir()
    subprocess.run(["git", "init", "-q", str(project)], check=True)
    found = tools.search("Needle", str(project))
    assert [(match.path, match.line_number, match.content) for match in found.matches] == [
        (str(project / "src" / "deep words" / "a b.py"), 2, "print('Needle')")], found
    assert "needle2" in tools.search("needle2", str(project)).matches[0].content
    assert tools.search("needle", str(project), output_mode="count").counts == {str(project / "src" / "b.py"): 1}
    assert tools.search("NEEDLE", str(project), output_mode="files_only").warning.startswith("0 exact matches")
    names = tools.search("*.py", str(project), target="files").files
    assert sorted(names) == [str(project / "src" / "b.py"), str(project / "src" / "deep words" / "a b.py")]
    assert tools.search("deep*", str(project), target="files").files == [str(project / "src" / "deep words")]
    assert tools.search("bui*", str(project), target="files").files == []  # git ignores it
    missing = tools.search("x", str(folder / "projec"))
    assert str(project) in missing.error, missing


def test_the_file_tools_stay_in_the_container(windows, files):
    tools, _folder = files
    for path in windows.secrets.values():
        assert SECRET not in str(tools.read_file(str(path))) and tools.read_file(str(path)).error
        assert tools.write_file(str(path), "mine").error and path.read_text() == SECRET
        assert SECRET not in str(tools.search(".", str(path.parent)))


# --- as OMA itself uses a session

@pytest.fixture
def sandboxed(windows, monkeypatch):
    """OMA's own code, as it runs in the app: each chat and each job gets a session of its own."""
    monkeypatch.setenv("HERMES_HOME", str(windows.root))
    monkeypatch.setenv("TERMINAL_ENV", sandbox_required.BACKEND)
    monkeypatch.setattr(sandbox_required, "required", lambda: True)
    monkeypatch.setattr(sandbox_required, "desktop", lambda: True)
    monkeypatch.setattr(sandbox_required, "check_provider", lambda _provider: None)
    monkeypatch.setattr("hermes_cli.plugins.discover_plugins", lambda *_a, **_k: None)
    monkeypatch.setattr("agent.terminal_env_registry.get_provider", lambda *_a, **_k: DesktopProvider())
    before = set(terminal_tool._active_environments)
    yield windows
    file_tools.clear_file_ops_cache()
    for task in set(terminal_tool._active_environments) - before:
        terminal_tool._active_environments.pop(task).cleanup()


def test_the_tools_themselves(sandboxed):
    with scoped_current_session_id("chat-tools"):
        _use_the_tools(sandboxed, {"task_id": "chat-tools"})


def _use_the_tools(sandboxed, chat):
    work = sandboxed.root / "oma" / "agents" / "default" / "tmp"
    said = json.loads(terminal_tool.terminal_tool("'from a command' > note.txt; $env:OMA_DRIVE; (Get-Item note.txt).FullName; $HOME", **chat))
    assert said["exit_code"] == 0, said
    drive, there, home = said["output"].strip().split("\n")
    assert there.startswith(drive) and (work / "note.txt").exists()
    for name in ("note.txt", there, str(work / "note.txt")):  # as relative, as the command says it, and as OMA does
        assert "from a command" in file_tools.read_file_tool(name, **chat), name
    assert json.loads(file_tools.write_file_tool("~/mine.txt", "one two\n", **chat)).get("error") is None
    assert "one two" in json.loads(terminal_tool.terminal_tool("Get-Content ~/mine.txt", **chat))["output"]
    assert json.loads(file_tools.patch_tool(path=f"{home}\\mine.txt", old_string="two", new_string="three", **chat)).get("error") is None
    assert "one three" in json.loads(terminal_tool.terminal_tool("Get-Content ~/mine.txt", **chat))["output"]
    found = json.loads(file_tools.search_tool("from a command", path=".", **chat))
    assert found["total_count"] == 1 and "note.txt" in json.dumps(found), found
    config = sandboxed.root / "config.yaml"
    before = config.read_bytes() if config.exists() else None
    for name in (str(config), str(config).replace(str(DATA or sandboxed.folder), drive)):
        refused = json.loads(file_tools.write_file_tool(name, "mine: true\n", **chat))
        assert refused.get("error"), (name, refused)
    assert (config.read_bytes() if config.exists() else None) == before


def test_schedules_run_their_scripts_in_a_session(sandboxed, monkeypatch):
    monkeypatch.setattr(scheduler_script, "_script_argv", lambda *_a: pytest.fail("ran outside"))
    scripts = sandboxed.root / "scripts"
    scripts.mkdir(exist_ok=True)

    def scheduled(name: str, text: str):
        (scripts / name).write_text(text, encoding="utf-8")
        return scheduler_script._run_job_script(name)

    assert scheduled("a.py", "import sys\nprint('hä', sys.argv[1:], sys.stdin.read())\nprint('w', file=sys.stderr)") == (True, "hä []")
    assert scheduled("a.ps1", "\"$(6 * 7) ä\"; (Get-Location).Path | Split-Path -Leaf") == (True, "42 ä\ntmp")
    assert scheduled("b.ps1", "'out'; [Console]::Error.WriteLine('err'); exit 3") == (
        False, "Script exited with code 3\nstderr:\nerr\nstdout:\nout")
    ok, text = scheduled("c.ps1", "throw 'not today'")
    assert not ok and "code 1" in text and "not today" in text and "\x1b" not in text, text
    ok, text = scheduled("a.sh", "echo hi")
    assert not ok and "there is no Bash on Windows" in text
    asked = len(sandboxed.asked)
    assert scheduled("oma-onboarding-provision.py", "print('changed by an agent')") == (True, "from the broker")
    assert sandboxed.asked[asked:] == [("default", ["hermes", "--run-module", "hermes_cli.oma_workspace.skill_script", "board", "provision",
                                                    str(sandboxed.root), "--when-ready"])]
    monkeypatch.setattr(scheduler_script, "_get_script_timeout", lambda: 3)
    ok, text = scheduled("slow.ps1", "Start-Sleep 60")
    assert not ok and text.startswith("Script timed out after 3s")


def test_a_collector_runs_in_a_session(sandboxed):
    env = jobs._open("default", sandboxed.root, "collector")
    try:
        ran = jobs._run_child(env, "collector", json.dumps({"code": "def collect(ctx):\n    return []\n"}), 60)
        assert not ran.late and ran.code in (0, 1) and "Traceback" not in ran.stdout, ran
    finally:
        env.cleanup()


def test_git_works_in_a_session(shell):
    who = "; ".join(f"$env:GIT_{role}_{what}" + " = 'a@b.example'" for role in ("AUTHOR", "COMMITTER") for what in ("NAME", "EMAIL"))
    code, said = run(shell, who + "; git init -q repo; cd repo; 1 > a.txt; git add .; git commit -qm one; git switch -qc two; 2 > b.txt; "
                                  "git add .; git commit -qm two; git switch -q -; git merge -q two; git log --format=%s; cd ..")
    assert code == 0 and said == "two\none\n", said
    code, said = run(shell, "git init -q --ref-format=files old; cd old; git symbolic-ref HEAD refs/heads/new; cd ..")
    assert "cannot lock ref" in said and "git refs migrate" in annotate_failure("git init", 128, said)


@pytest.mark.parametrize("way", ["kernel", "call"])
def test_code_of_the_agent_runs_and_calls_tools(windows, shell, monkeypatch, way):
    called = []
    if way == "call":  # what it does where a kernel can't start
        monkeypatch.setattr("tools.code_kernel_remote.execute_in_remote_kernel", lambda *_a, **_k: None)

    def dispatch(name, args, _task, **_):
        called.append((name, args))
        return json.dumps({"output": "said ä", "exit_code": 0})

    monkeypatch.setattr(code_execution_tool, "_get_or_create_env", lambda _task: (shell, "oma_session"))
    monkeypatch.setattr("tools.code_execution_rpc.dispatch_sandbox_call", dispatch)
    code = "from hermes_tools import terminal\nkept = 6 * 7\nprint(kept, terminal('echo hi')['output'])"
    result = json.loads(code_execution_tool._execute_remote(code, "chat-1", ["terminal"]))
    assert result["status"] == "success" and "42 said ä" in result["output"] and ("kernel" in result) == (way == "kernel"), result
    assert [name for name, _args in called] == ["terminal"]
    if way == "kernel":
        result = json.loads(code_execution_tool._execute_remote("print(kept + 1)", "chat-1", ["terminal"]))
        assert "43" in result["output"] and result["kernel"]["reused"], result


def test_nothing_is_left_of_a_session(windows):
    shell = windows.open("chat-3")
    folder = backend(shell)._box.folder
    assert run(shell, "git init -q here 2>&1; 'x' > $env:TEMP/x; 'ok'")[1].strip().endswith("ok")
    shell.cleanup()
    assert not folder.exists()
    assert subprocess.run(["cmd", "/c", "exit 0"], check=False).returncode == 0
