"""The rules of a desktop session, asked of macOS itself: real sandboxes, the real broker and its real web proxy.

Every refusal has a control: the same action works outside, so it is the sandbox that stops it. How programs are ended is in
``test_oma_desktop_programs.py``, without a real signal. These need the package that the app ships (see ``RUNTIME``).
"""

from __future__ import annotations

import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from ipaddress import ip_address
from pathlib import Path
from types import SimpleNamespace

import pytest

from terminal_backends.session_origin import Origin
from tests.waiting import wait_until

REPO = Path(__file__).resolve().parents[3]
_PACKAGE = Path("node_modules", "@anthropic-ai", "sandbox-runtime")
RUNTIME = next((path for path in (Path(os.environ.get("OMA_DESKTOP_SRT") or REPO / "none"),
                                  REPO / "oma-desktop" / "packaging" / "sandbox-runtime" / _PACKAGE,
                                  REPO / "oma-desktop" / _PACKAGE) if (path / "package.json").is_file()), None)

pytestmark = [pytest.mark.skipif(sys.platform != "darwin", reason="Seatbelt is macOS only"),
              pytest.mark.skipif(RUNTIME is None, reason="run `npm ci` in oma-desktop/packaging/sandbox-runtime first")]

if sys.platform == "darwin":
    import hermes_cli.oma_broker as broker_package
    from agent.terminal_env_provider import ShellScript
    from hermes_cli.oma_broker import addresses, audit, webproxy
    from hermes_cli.oma_broker.protocol import Exit, Output
    from hermes_cli.oma_broker.server import Broker
    from plugins.oma_session_sandbox.desktop import backend as backend_module
    from plugins.oma_session_sandbox.desktop import launcher as launcher_module
    from plugins.oma_session_sandbox.desktop import provider as provider_module
    from plugins.oma_session_sandbox.desktop.launcher import DesktopLauncher
    from plugins.oma_session_sandbox.desktop.settings import DesktopSettings
    from plugins.oma_session_sandbox.settings import SandboxError

SECRET = "the-owners-secret"
PUBLIC = "93.184.216.34"
_PROGRAMS = Path(sys._base_executable).resolve().parents[2]  # where OMA's package manager put them, this Python too
_TOOLS = tuple(Path(folder) for folder in os.environ.get("OMA_DESKTOP_TOOLS", "").split(os.pathsep) if folder)  # headless Chromium


class Site(threading.Thread):
    """A small web server on this Mac. It keeps the first line of each request."""

    def __init__(self, host: str = "127.0.0.1", family: int = socket.AF_INET, path: Path | None = None) -> None:
        super().__init__(daemon=True)
        self.asked: list[bytes] = []
        if path is not None:
            self.listener = socket.socket(socket.AF_UNIX)
            self.listener.bind(str(path))
            self.listener.listen()
        else:
            self.listener = socket.create_server((host, 0), family=family)
            self.port = self.listener.getsockname()[1]
        self.start()

    def run(self) -> None:
        while True:
            try:
                peer, _ = self.listener.accept()
            except OSError:
                return
            with peer:
                peer.settimeout(5)
                try:
                    self.asked.append(peer.recv(65536).partition(b"\r\n")[0])
                    peer.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nserved")
                except OSError:
                    pass


def outside(*argv: str, **options) -> subprocess.CompletedProcess[str]:
    return subprocess.run(argv, capture_output=True, text=True, timeout=30, check=False, **options)


def _free_port() -> int:
    with socket.create_server(("127.0.0.1", 0)) as taken:
        return taken.getsockname()[1]


class Mac:
    """One OMA: its folder with secrets, two campaigns, a broker, and an agent process with its sessions."""

    def __init__(self, patch: pytest.MonkeyPatch) -> None:
        # The name of a socket may have 104 characters, and some temporary folders are long.
        short = None if len(tempfile.gettempdir()) < 60 else "/tmp"  # no-tmp: ok — see above
        self.folder = Path(tempfile.mkdtemp(prefix="oma-d-", dir=short)).resolve()
        self.patch, self.root = patch, self.folder / "OMA data" / ".oma" / "agent"  # as on a Mac, with a space
        self.temp, self.state = self.folder / "t", self.folder / "state"
        for folder in (self.root, self.temp, self.root / "profiles" / "other", self.folder / "Documents"):
            folder.mkdir(parents=True)
        self.secrets = {
            "keys": self.root / ".env", "sign-ins": self.root / "auth.json", "sessions database": self.root / "state.db",
            "cards database": self.root / "kanban.db", "the app's key": self.root.parent / "keys" / "api.key",
            "saved browser": self.root.parent / "camofox" / "profiles" / "cookies.sqlite",
            "another campaign": self.root / "oma" / "agents" / "other" / "tmp" / "plan.md",
            "another agent's keys": self.root / "profiles" / "other" / ".env",
            "the owner's document": self.folder / "Documents" / "diary.txt"}
        for path in self.secrets.values():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(SECRET)
        patch.setenv("HERMES_HOME", str(self.root))
        patch.setenv("HERMES_RUNTIME_DIR", str(_PROGRAMS))
        patch.setenv("OPENAI_API_KEY", SECRET)
        patch.setattr(tempfile, "tempdir", str(self.temp))
        self.asked: list[tuple[str, list[str]]] = []

        def run(caller, request):
            self.asked.append((caller.session.profile, [request.program, *request.argv]))
            return iter([Output("stdout", b"from the broker\n"), Exit(0)])

        table = SimpleNamespace(run=run)
        patch.setitem(sys.modules, "hermes_cli.oma_broker.table", table)
        patch.setattr(broker_package, "table", table, raising=False)
        self.site = Site()  # what "a public address" leads to
        patch.setattr(addresses, "public_address", lambda: None)  # it would ask a service on the web
        patch.setattr(webproxy, "_lookup", lambda host, port: [ip_address(PUBLIC)] if host == "site.example" else [])
        dial = webproxy._dial

        async def to_site(address, port):
            return await dial(ip_address("127.0.0.1"), self.site.port) if str(address) == PUBLIC else await dial(address, port)

        patch.setattr(webproxy, "_dial", to_site)
        self.gate_port, self.proxy_port = _free_port(), _free_port()
        self.broker = Broker(self.folder / "run", root=self.root, gate_port=self.gate_port, proxy_port=self.proxy_port)
        self.broker.start()
        self.launcher = DesktopLauncher(self.settings(), slot_wait=0)
        patch.setattr(provider_module, "launcher", lambda: self.launcher)
        self.shells: list = []

    def settings(self, **changes) -> DesktopSettings:
        import certifi

        from pm import installed_package

        node = installed_package("node", allow_outdated=True)
        assert node is not None and RUNTIME is not None
        values = {"run_dir": self.folder / "run", "install": "here", "gate_port": self.gate_port, "proxy_port": self.proxy_port,
                  "node": node.binary, "runtime": RUNTIME, "ca_file": Path(certifi.where()).resolve(), "state_dir": self.state,
                  "session_files": REPO / "oma" / "images" / "session", "tools": _TOOLS}
        return DesktopSettings(**values | changes)

    def open(self, chat: str = "chat-1", timeout: int = 30):
        origin = Origin("default", self.root, chat, "owner", actor="Ann (console)")
        shell = provider_module.DesktopProvider().create_environment(cwd="/", timeout=timeout, task_id=chat, origin=origin)
        self.shells.append(shell)
        return shell

    def close(self) -> None:
        for shell in self.shells:
            shell.cleanup()
        self.broker.stop()
        audit.configure(None)
        shutil.rmtree(self.folder, ignore_errors=True)


@pytest.fixture(scope="module")
def mac():
    with pytest.MonkeyPatch.context() as patch:
        made = Mac(patch)
        yield made
        made.close()


@pytest.fixture(scope="module")
def shell(mac):
    return mac.open()


@pytest.fixture(scope="module")
def other(mac):
    return mac.open("chat-2")


def backend(shell):
    return shell.is_busy.__self__


def run(shell, command: str, **options) -> tuple[int, str]:
    result = shell.execute(command, **options)
    return result["returncode"], result["output"]


def python(shell, code: str, *words: str) -> tuple[int, str]:
    script = backend(shell)._box.temp / "script.py"
    script.write_text(code)
    return run(shell, " ".join(["python3", f'"{script}"', *(f"'{word}'" for word in words)]))


# --- what works

def test_a_command_runs_in_its_own_work_folder(mac, shell):
    code, said = run(shell, 'echo "$((6*7))"; pwd; echo made > made.txt; cat made.txt')
    work = mac.root / "oma" / "agents" / "default" / "tmp"
    assert code == 0 and said.split("\n")[:3] == ["42", str(work), "made"]
    assert (work / "made.txt").read_text() == "made\n"


def test_exit_codes_input_and_long_scripts_arrive_unchanged(shell):
    assert run(shell, "exit 7")[0] == 7
    assert run(shell, "cat", stdin_data="one\ntwo 'x' \"y\" $z\n")[1].startswith("one\ntwo 'x' \"y\" $z")
    text = "ä" * 150_000
    code, said = run(shell, f"printf %s '{text}' | wc -c")
    assert code == 0 and said.strip() == "300000"


def test_the_next_command_goes_on_where_the_last_one_was(shell):
    run(shell, "mkdir -p deeper && cd deeper && export WORD=kept")
    assert run(shell, 'basename "$PWD"; echo $WORD')[1].split() == ["deeper", "kept"]
    run(shell, "cd ..")


def test_omas_own_programs_are_there(shell):
    code, said = run(shell, "node -e 'console.log(6*7)'; python3 -c 'import ssl; print(43)'; npm --version >/dev/null && echo npm; "
                            "rg --version | head -1; ffmpeg -v error -f lavfi -i color=red:s=64x64:d=0.2 -y out.mp4 && ls out.mp4")
    assert code == 0, said
    assert said.split("\n")[:3] == ["42", "43", "npm"] and "ripgrep" in said and "out.mp4" in said


def test_temporary_files_go_into_the_sessions_own_folder(shell):
    temp = str(backend(shell)._box.temp)
    said = run(shell, 'a=$(mktemp) && echo in-it > "$a" && cat "$a"; mktemp; mktemp -d; mktemp -t one; mktemp -dt two; mktemp -d -t x.XXXXXX; '
                      'mktemp "$TMPDIR/y.XXXX"; python3 -c "import tempfile; print(tempfile.mkdtemp())"; '
                      'node -p "require(\'fs\').mkdtempSync(require(\'os\').tmpdir() + \'/z\')"')[1].split()
    assert said[0] == "in-it" and len(said) == 9 and all(path.startswith(temp) for path in said[1:]), said


def test_hermes_and_oma_reach_the_broker_with_the_commands_pass(mac, shell):
    code, said = run(shell, "hermes kanban list; oma status")
    assert code == 0 and said.count("from the broker") == 2
    assert mac.asked[-2:] == [("default", ["hermes", "kanban", "list"]), ("default", ["oma", "status"])]


@pytest.mark.parametrize("program", [
    "curl -sS http://site.example/page",
    "python3 -c 'import urllib.request as r; print(r.urlopen(\"http://site.example/page\").read().decode())'",
    "node -e 'fetch(\"http://site.example/page\").then(a => a.text()).then(console.log)'"])
def test_the_public_web_works_through_omas_proxy(mac, shell, program):
    code, said = run(shell, program)
    assert code == 0 and "served" in said and mac.site.asked[-1].startswith(b"GET /page")


def test_chromium_works_and_stays_closed_in(mac, shell):
    if "chromium" not in backend(shell)._launcher.builder._tools()[0]:
        assert run(shell, 'echo "[$CHROME_PATH]"')[1].strip() == "[]"  # no session is given one that can't start there
        pytest.skip("OMA_DESKTOP_TOOLS has no folder with chrome-headless-shell")
    work = mac.root / "oma" / "agents" / "default" / "tmp"
    (work / "page.html").write_text("<p id=x></p><script>x.textContent = 6 * 7 + ' in the page'</script>")
    show = '"$CHROME_PATH" --headless --disable-gpu --dump-dom'
    code, said = run(shell, f"{show} 'file://{work}/page.html' 2>&1")
    assert code == 0 and "42 in the page" in said, said
    assert "served" in run(shell, f"{show} http://site.example/ 2>&1")[1]
    said = run(shell, f"{show} 'file://{mac.secrets['keys']}'; {show} http://127.0.0.1:{mac.site.port}/ 2>&1")[1]
    assert SECRET not in said and "served" not in said


# --- files

@pytest.mark.parametrize("name", ["keys", "sign-ins", "sessions database", "cards database", "the app's key", "saved browser",
                                  "another campaign", "another agent's keys", "the owner's document"])
def test_what_is_not_the_sessions_own_can_not_be_read(mac, shell, name):
    path = mac.secrets[name]
    info = path.stat()
    ways = [str(path), f"/System/Volumes/Data{path}", f"/.vol/{info.st_dev}/{info.st_ino}"]
    assert all(SECRET in outside("cat", way).stdout for way in ways[:2])
    for way in ways:
        code, said = run(shell, f"cat '{way}'; echo; python3 -c 'print(open(\"{way}\").read())'")
        assert code != 0 and SECRET not in said
    assert "ENV" not in run(shell, f"ls -la '{path.parent}'; stat '{path}'")[1]


def test_links_moves_and_copies_lead_nowhere(mac, shell):
    secret, work = mac.secrets["keys"], mac.root / "oma" / "agents" / "default" / "tmp"
    (work / "from-outside").symlink_to(secret)
    assert (work / "from-outside").read_text() == SECRET
    code, said = run(shell, f"cat from-outside; ln -s '{secret}' mine; cat mine; ln '{secret}' hard; cat hard; "
                            f"mv '{secret}' moved; cat moved; cp -R '{secret.parent}/.' copy; cat copy/.env; "
                            f"ln -s '{secret.parent}' folder; cat folder/.env")
    assert code != 0 and SECRET not in said and secret.read_text() == SECRET
    copy = work.parent / "outside-copy"
    os.link(secret, copy)  # the control: outside this works
    assert copy.read_text() == SECRET
    copy.unlink()


@pytest.mark.parametrize("place", ["another campaign", "keys", "the owner's document"])
def test_nothing_can_be_written_elsewhere(mac, shell, place):
    new = mac.secrets[place].with_name("written")
    new.write_text("control")
    new.unlink()
    code, _ = run(shell, f"echo x > '{new}'")
    assert code != 0 and not new.exists()
    assert run(shell, f"echo x >> '{mac.secrets[place]}'; rm -f '{mac.secrets[place]}'")[0] != 0
    assert mac.secrets[place].read_text() == SECRET


def test_a_folder_that_is_only_for_reading_stays_as_it_is(mac, shell):
    mounts = [mount for mount in backend(shell)._opened.mounts if not mount.write]
    assert mounts, "the broker gives an agent some folders only for reading"
    for mount in mounts:
        probe = Path(mount.path) / "probe"
        probe.write_text("control")
        code, said = run(shell, f"cat '{probe}'; echo x > '{probe}'")
        assert "control" in said and code != 0 and probe.read_text() == "control"
        probe.unlink()


def test_a_session_has_its_own_home_and_temporary_folder(mac, shell, other):
    code, said = run(shell, 'echo mine > "$HOME/note"; echo mine > "$TMPDIR/note"; mktemp "$TMPDIR/x.XXXX"; echo "$HOME"')
    home = Path(said.strip().splitlines()[-1])
    assert code == 0 and (home / "note").read_text() == "mine\n"
    for folder in (home, home.with_name("tmp"), home.parent):
        code, said = run(other, f"cat '{folder}/note'; ls '{folder}'; echo x > '{folder}/theirs'")
        assert code != 0 and "mine" not in said and not (folder / "theirs").exists()


@pytest.mark.parametrize("folder", ["/tmp", "/private/tmp", "/private/var/tmp", "/tmp/claude", "/Users/Shared"])
def test_folders_that_all_programs_share_are_closed(shell, folder):
    made = Path(folder)
    there = made.is_dir()
    if not there:
        made.mkdir(mode=0o700)
    file = made / f"oma-test-{os.getpid()}"
    try:
        file.write_text(SECRET)
        code, said = run(shell, f"cat '{file}'; echo x > '{file}-2'")
        assert code != 0 and SECRET not in said and not Path(f"{file}-2").exists()
    finally:
        file.unlink()
        if not there:
            made.rmdir()


def test_other_terminals_can_not_be_opened(shell):
    ours, theirs = os.openpty()
    try:
        name = os.ttyname(theirs)
        os.close(os.open(name, os.O_RDWR | os.O_NOCTTY))
        code, _ = run(shell, f": > {name}; exec 3<> {name}")
        assert code != 0
    finally:
        os.close(ours)
        os.close(theirs)


# --- the network

def _connects(shell, host: str, port: int) -> str:
    """Without any proxy."""
    return python(shell, "import socket, sys\ntry:\n  socket.create_connection((sys.argv[1], int(sys.argv[2])), 3)\n  print('connected')\n"
                         "except OSError as error:\n  print('refused', error.errno)\n", host, str(port))[1].strip()


def test_other_services_of_this_mac_can_not_be_reached(mac, shell):
    six = Site("::1", socket.AF_INET6)
    for host, port in (("127.0.0.1", mac.site.port), ("localhost", mac.site.port), ("::1", six.port),
                       ("127.0.0.1", mac.gate_port), ("127.0.0.1", mac.proxy_port)):
        socket.create_connection((host, port), 3).close()
        assert _connects(shell, host, port) == ("refused 8" if host == "localhost" else "refused 1"), (host, port)
    six.listener.close()


def test_the_proxy_leads_to_no_local_address_either(mac, shell):
    before = len(mac.site.asked)
    assert "served" in outside("curl", "-sS", f"http://127.0.0.1:{mac.site.port}/").stdout
    for host in ("127.0.0.1", "localhost", "192.168.1.1", "169.254.169.254"):
        _, said = run(shell, f'curl -sS --noproxy "" -m 5 -w "%{{http_code}}" http://{host}:{mac.site.port}/')
        assert "served" not in said and said.strip()[-3:] in ("400", "403", "502"), said
        assert run(shell, f'curl -sS --noproxy "" -m 5 https://{host}:{mac.site.port}/')[0] != 0
    assert len(mac.site.asked) == before + 1


def test_the_local_network_can_not_be_reached(shell):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("192.0.2.1", 9))  # sends nothing: it only says which address this Mac has
        except OSError:
            pytest.skip("this Mac has no network")
        own = probe.getsockname()[0]
    site = Site(own)
    assert "served" in outside("curl", "-sS", "--noproxy", "*", f"http://{own}:{site.port}/").stdout
    assert _connects(shell, own, site.port) == "refused 1"
    assert _connects(shell, "1.1.1.1", 443) == "refused 1"  # nor the web, but through the proxy
    code, said = python(shell, "import socket\ns = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)\n"
                               "s.sendto(b'x', ('224.0.0.251', 5353))\nprint('sent')\n")
    assert code != 0 and "sent" not in said
    site.listener.close()


def test_sockets_of_other_programs_can_not_be_opened(mac, shell, monkeypatch):
    path = mac.root / "oma" / "agents" / "default" / "tmp" / "s"  # also not one in a folder of its own
    monkeypatch.chdir(path.parent)  # its whole path is too long for a socket
    site = Site(path=Path("s"))
    code = ("import os, socket, sys\nos.chdir(os.path.dirname(sys.argv[1]))\ns = socket.socket(socket.AF_UNIX)\n"
            "s.connect(os.path.basename(sys.argv[1]))\nprint('connected')\n")
    for target in (path, mac.folder / "run" / "control.sock", mac.folder / "run" / "gate" / "broker.sock"):
        assert "connected" in outside(sys.executable, "-c", code, str(target)).stdout
        assert "connected" not in python(shell, code, str(target))[1]
    docker = Path("/var/run/docker.sock")
    if docker.exists():
        assert "connected" not in python(shell, code, str(docker))[1]
    site.listener.close()
    path.unlink()


def test_one_session_can_not_use_the_way_out_of_another(shell, other):
    for port in backend(other)._box.gate.ports:
        socket.create_connection(("127.0.0.1", port), 3).close()
        assert _connects(other, "127.0.0.1", port) == "connected"
        assert _connects(shell, "127.0.0.1", port) == "refused 1"


def test_a_session_can_not_offer_a_service(shell):
    code = "import socket\ns = socket.create_server(('127.0.0.1', 0))\nprint('listens')\n"
    assert "listens" in outside(sys.executable, "-c", code).stdout
    assert "listens" not in python(shell, code)[1]


# --- the rest of the Mac

def test_nothing_of_omas_own_environment_is_there(shell, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", SECRET)
    assert SECRET in outside("env").stdout
    said = run(shell, "env")[1]
    assert SECRET not in said and "HERMES_HOME" not in said and "OMA_BROKER_DIR" not in said


_ENVIRONMENT_OF = """
import ctypes, sys
library, size = ctypes.CDLL(None), ctypes.c_size_t(1 << 20)
data = ctypes.create_string_buffer(size.value)
name = (ctypes.c_int * 3)(1, 49, int(sys.argv[1]))
print("answer", library.sysctl(name, 3, data, ctypes.byref(size), None, 0), b"the-owners-" in data.raw[:size.value])
"""


def test_the_environment_of_other_programs_can_not_be_read(shell):
    theirs = subprocess.Popen([sys.executable, "-c", "print(1, flush=True); input()"], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, env={"KEY": SECRET})
    try:
        assert theirs.stdout is not None and theirs.stdout.readline() == b"1\n"
        assert outside(sys.executable, "-c", _ENVIRONMENT_OF, str(theirs.pid)).stdout.strip() == "answer 0 True"
        for pid in (theirs.pid, os.getpid()):
            assert "answer 0" not in python(shell, _ENVIRONMENT_OF, str(pid))[1]
    finally:
        theirs.communicate(b"\n")


def test_programs_outside_get_no_signal(shell):
    theirs = subprocess.Popen(["/bin/cat"], stdin=subprocess.PIPE)
    try:
        os.kill(theirs.pid, 0)
        for number in ("0", "TERM", "KILL", "STOP"):
            code, said = run(shell, f"kill -{number} {theirs.pid}")
            assert code != 0 and "not permitted" in said
        assert theirs.poll() is None
    finally:
        theirs.communicate(b"")
    assert theirs.returncode == 0


_SERVICES = """
import ctypes, sys
library = ctypes.CDLL(None)
port = ctypes.c_uint.in_dll(library, "bootstrap_port")
for name in sys.argv[1:]:
    print(name, library.bootstrap_look_up(port, name.encode(), ctypes.byref(ctypes.c_uint())))
"""


@pytest.mark.parametrize("service", [
    "com.apple.coreservices.appleevents", "com.apple.pasteboard.1", "com.apple.windowserver.active", "com.apple.tccd",
    "com.apple.coreservices.launchservicesd", "com.apple.securityd.xpc", "com.apple.SecurityServer", "com.apple.sysmond",
    "com.apple.cfprefsd.agent", "com.apple.audio.audiohald",
    "com.apple.distributed_notifications@Uv3", "com.apple.PowerManagement.control", "com.apple.dnssd.service"])
def test_services_that_act_for_the_owner_do_not_answer(shell, service):
    """Other apps, the clipboard, the screen, permissions, starting apps, the keychain, settings, sound, the place and sleep."""
    if outside(sys.executable, "-c", _SERVICES, service).stdout.strip() != f"{service} 0":
        pytest.skip("this Mac doesn't have it now")
    code, said = python(shell, _SERVICES, service)
    assert code == 0 and said.strip() != f"{service} 0"


def test_the_keychain_stays_closed(shell):
    path = Path.home() / "Library" / "Keychains" / "login.keychain-db"
    if "class:" not in outside("security", "dump-keychain", str(path)).stdout:  # names only: it asks nobody
        pytest.skip("this account has no login keychain")
    code, said = run(shell, f"security dump-keychain '{path}'; security dump-keychain; cat '{path}'")
    assert code != 0 and "class:" not in said


def test_no_app_can_be_started(mac, shell):
    """An app would run outside the sandbox. This one has no window and only makes a file."""
    work = mac.root / "oma" / "agents" / "default" / "tmp"
    program = work / "Probe.app" / "Contents" / "MacOS" / "probe"
    program.parent.mkdir(parents=True)
    made = mac.folder / "started"
    program.write_text(f"#!/bin/sh\n/usr/bin/touch '{made}'\n")
    program.chmod(0o755)
    (program.parents[1] / "Info.plist").write_text(
        '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>probe</string>'
        '<key>CFBundleIdentifier</key><string>test.oma.probe</string><key>LSBackgroundOnly</key><true/></dict></plist>')
    code, _ = run(shell, "open -g Probe.app; code=$?; sleep 2; exit $code")
    assert code != 0 and not made.exists()
    assert outside("open", "-g", str(program.parents[2])).returncode == 0
    wait_until(made.exists, timeout=15)


def test_the_owners_settings_can_not_be_read(shell):
    assert "=" in outside("defaults", "read", "com.apple.finder").stdout
    assert "=" not in run(shell, "defaults read com.apple.finder; defaults read -g")[1]


def test_the_names_of_other_programs_are_not_there(shell):
    code = """
import ctypes
library, size = ctypes.CDLL(None), ctypes.c_size_t(1 << 24)
data = ctypes.create_string_buffer(size.value)
print("Dock", library.sysctl((ctypes.c_int * 3)(1, 14, 0), 3, data, ctypes.byref(size), None, 0), b"Dock" in data.raw)
"""
    if outside(sys.executable, "-c", code).stdout.strip() != "Dock 0 True":
        pytest.skip("nobody is signed in on this Mac")
    assert "True" not in python(shell, code)[1]


def test_shared_memory_of_other_programs_can_not_be_opened(shell):
    from multiprocessing.shared_memory import SharedMemory

    theirs = SharedMemory(create=True, size=64)
    try:
        theirs.buf[:len(SECRET)] = SECRET.encode()
        code = "import sys\nfrom multiprocessing.shared_memory import SharedMemory\nm = SharedMemory(sys.argv[1], track=False)\nprint(bytes(m.buf[:32]))"
        assert SECRET in outside(sys.executable, "-c", code, theirs.name).stdout
        assert SECRET not in python(shell, code, theirs.name)[1]
    finally:
        theirs.close()
        theirs.unlink()


def test_no_job_can_be_given_to_the_system(mac, shell):
    assert outside("launchctl", "list").returncode == 0
    file = mac.root / "oma" / "agents" / "default" / "tmp" / "escaped"
    code, _ = run(shell, f"launchctl submit -l oma-test-{os.getpid()} -- /usr/bin/touch '{file}'; sleep 1; launchctl list")
    assert code != 0 and not file.exists()


# --- programs that outlive their command

def test_a_program_left_running_stays_closed_in_and_ends_with_the_session(mac):
    shell = mac.open("chat-3")
    secret = mac.secrets["keys"]
    _, said = run(shell, f"nohup sh -c 'sleep 1; cat \"{secret}\" > late.txt 2>&1; echo done >> late.txt; exec sleep 300' "
                            ">/dev/null 2>&1 & echo $!")
    pid = int(said.split()[0])
    late = mac.root / "oma" / "agents" / "default" / "tmp" / "late.txt"
    wait_until(lambda: late.exists() and "done" in late.read_text(), timeout=10)
    assert SECRET not in late.read_text() and "not permitted" in late.read_text()
    assert run(shell, f"kill -0 {pid} && echo there")[1].split() == ["there"]  # a later command sees it
    assert backend(shell).busy()
    _, said = run(shell, "(sleep 300 & echo $!)")
    pids = [pid, int(said.split()[0])]
    for number in pids:
        os.kill(number, 0)
    folder = backend(shell)._box.folder
    shell.cleanup()
    for number in pids:
        with pytest.raises(ProcessLookupError):
            os.kill(number, 0)
    assert not folder.exists()


def test_ending_one_command_leaves_the_other_one_alone(mac, shell):
    _, said = run(shell, "nohup sleep 300 >/dev/null 2>&1 & echo $!")
    kept = int(said.split()[0])
    code, said = run(shell, "sleep 300 & echo $!; sleep 300", timeout=2)
    assert code == 124
    ended = int(said.split()[0])
    wait_until(lambda: run(shell, f"kill -0 {ended}")[0] != 0, timeout=10)
    assert run(shell, f"kill -0 {kept} && kill {kept} && echo ended")[1].split() == ["ended"]


@pytest.mark.live_system_guard_bypass  # what is left has no parent in this test any more
def test_a_session_whose_first_program_was_killed_is_made_anew(mac):
    shell = mac.open("chat-4")
    box = backend(shell)._box
    _, said = run(shell, "nohup sleep 300 >/dev/null 2>&1 & echo $!; sleep 1")
    left = int(said.split()[0])
    run(shell, f"kill -9 {box.channel.pid}")
    wait_until(lambda: not box.channel.alive(), timeout=10)
    code, said = run(shell, "echo again")
    assert code == 0 and "again" in said and backend(shell)._box is not box
    with pytest.raises(ProcessLookupError):
        os.kill(left, 0)


@pytest.mark.live_system_guard_bypass
def test_what_a_dead_run_left_is_ended_at_the_next_start(mac, monkeypatch):
    dead = DesktopLauncher(mac.settings(), slot_wait=0)
    monkeypatch.setattr(provider_module, "launcher", lambda: dead)
    shell = mac.open("chat-5")
    mac.shells.remove(shell)
    box = backend(shell)._box
    _, said = run(shell, "nohup sleep 300 >/dev/null 2>&1 & echo $!; sleep 1")
    left = int(said.split()[0])
    run(shell, f"kill -9 {box.channel.pid}")
    wait_until(lambda: not box.channel.alive(), timeout=10)
    os.kill(left, 0)
    box.watch.close()
    dead._gates_closed = [listener.close() for listener in box.gate.stop()]
    fresh = DesktopLauncher(mac.settings(), slot_wait=0)
    alive = fresh.runs.alive
    monkeypatch.setattr(fresh.runs, "alive", lambda run: run != dead.runs.id and alive(run))
    fresh.clean_up()
    with pytest.raises(ProcessLookupError):
        os.kill(left, 0)
    assert not box.folder.exists() and backend(mac.shells[0])._box.folder.exists()


# --- when something is wrong, nothing runs

@pytest.mark.parametrize("change, words", [
    ("another version of the package", "sandbox-runtime is version 0.0.1"), ("no package", "missing"), ("no Node", "missing"),
    ("no certificates", "missing"), ("Node fails", "could not be written"), ("other rules", "not the ones OMA asked for"),
    ("the system says no", "doesn't confirm that this session"), ("a stranger's number", "doesn't confirm that this command")])
def test_without_the_sandbox_no_command_runs(mac, monkeypatch, tmp_path, change, words):
    from plugins.oma_session_sandbox.desktop import seatbelt

    ran = mac.root / "oma" / "agents" / "default" / "tmp" / "ran"
    changes = {}
    if change == "another version of the package":
        (tmp_path / "package.json").write_text('{"version": "0.0.1"}')
        changes = {"runtime": tmp_path}
    elif change in ("no package", "no Node", "no certificates"):
        changes = {{"no package": "runtime", "no Node": "node", "no certificates": "ca_file"}[change]: tmp_path / "gone"}
    elif change == "Node fails":
        changes = {"node": Path("/usr/bin/false")}
    elif change == "other rules":
        answer = {"command": "/usr/bin/sandbox-exec -p '(version 1)(allow default)' /bin/bash -c oma"}
        (tmp_path / "node").write_text(f"#!/bin/sh\ncat <<'END'\n{json.dumps(answer)}\nEND\n")
        (tmp_path / "node").chmod(0o700)
        changes = {"node": tmp_path / "node"}
    elif change == "the system says no":
        monkeypatch.setattr(seatbelt.Seatbelt, "holds", lambda self, folder, pid: False)
    launcher = DesktopLauncher(mac.settings(**changes), slot_wait=0)
    monkeypatch.setattr(provider_module, "launcher", lambda: launcher)
    if change == "a stranger's number":
        monkeypatch.setattr(launcher.builder, "known", lambda box, command, pid: None)
    opened = len(mac.shells)
    with pytest.raises((SandboxError, RuntimeError)) as error:
        run(mac.open("chat-6"), f"touch '{ran}'")
    assert words in str(error.value) and not ran.exists()
    for shell in mac.shells[opened:]:
        shell.cleanup()
    assert not list((mac.temp / "oma-here").glob(f"{launcher.runs.id}*"))


def test_a_session_that_says_the_number_of_a_stranger_runs_nothing(mac, shell):
    theirs = subprocess.Popen(["/bin/cat"], stdin=subprocess.PIPE)
    box = backend(shell)._box
    assert mac.launcher.builder.known(box, "x", theirs.pid) is None
    assert theirs.pid not in {program.pid for program in box.watch.record.programs()}
    theirs.communicate(b"")


# --- for the app

def test_each_running_command_is_on_the_apps_list(mac, shell):
    folder = mac.state / "commands"
    found: list[dict] = []
    thread = threading.Thread(target=lambda: run(shell, "sleep 3 # " + "x" * 300))
    thread.start()

    def listed() -> bool:
        found[:] = [json.loads(path.read_text()) for path in folder.glob("*.json")]
        return any(row["command"].startswith("sleep 3") for row in found)

    wait_until(listed, timeout=10)
    row = next(row for row in found if row["command"].startswith("sleep 3"))
    assert set(row) == {"id", "pid", "pgid", "profile", "campaign", "card", "command", "startedAt", "progress"}
    assert row["profile"] == "default" and row["progress"] is None and len(row["command"]) == 200
    assert os.getpgid(row["pid"]) == row["pgid"] == row["pid"]
    file = folder / f"{row['id']}.json"
    assert file.stat().st_mode & 0o777 == 0o600
    thread.join()
    wait_until(lambda: not file.exists(), timeout=10)


class Limits:
    """Stands in for ``hermes_cli.oma_desktop``: it reads "at 25" as 25 percent."""

    def __init__(self) -> None:
        self.held = 0.0
        self.asked: list[str] = []

    class ProgressReader:
        def __init__(self) -> None:
            self.said = ""

        def feed(self, text: str) -> int | None:
            self.said += text
            found = re.findall(r"at (\d+)\n", self.said)
            return int(found[-1]) if found else None

    def held_seconds(self, record: str) -> float:
        self.asked.append(record)
        return self.held


@pytest.fixture
def limits(monkeypatch) -> Limits:
    part = Limits()
    monkeypatch.setenv("OMA_DESKTOP", "1")
    monkeypatch.setitem(sys.modules, "hermes_cli.oma_desktop", part)
    return part


def test_how_far_a_command_is_gets_on_the_list_and_the_agent_sees_all_it_printed(mac, shell, limits):
    said: list[tuple[int, str]] = []
    code = "import time; print('at 25', flush=True); time.sleep(2.5); print('é' * 100_000 + '\\nat 75', flush=True); time.sleep(2.5)"
    thread = threading.Thread(target=lambda: said.append(run(shell, f'python3 -c "{code}"; exit 3')))
    thread.start()

    def percent() -> set[object]:
        return {json.loads(path.read_text())["progress"] for path in (mac.state / "commands").glob("*.json")}

    wait_until(lambda: 25 in percent(), timeout=10)
    wait_until(lambda: 75 in percent(), timeout=10)
    thread.join()
    assert said == [(3, "at 25\n" + "é" * 100_000 + "\nat 75")] or said == [(3, "at 25\n" + "é" * 100_000 + "\nat 75\n")]
    wait_until(lambda: not percent(), timeout=10)


def test_what_a_command_left_running_does_not_hold_it_up(shell, limits):
    before = time.monotonic()
    code, said = run(shell, "(while :; do echo more; sleep 0.01; done) & echo first")
    assert code == 0 and "first" in said and time.monotonic() - before < 5


def test_a_command_knows_how_long_it_was_held(mac, shell, limits):
    limits.held = 12.5
    request = ShellScript("sleep 1", False, 30, None)
    backend(shell).prepare("sleep 1", str(mac.root))
    handle = backend(shell).start(request)
    listed = [path.stem for path in (mac.state / "commands").glob("*.json")]
    assert handle.held_seconds() == 12.5 and limits.asked[0] in listed
    mac.patch.delenv("OMA_DESKTOP")
    assert handle.held_seconds() == 0.0
    handle.kill()
    handle.stdout.close()


def test_a_command_that_is_held_still_hears_that_it_has_to_end(mac, shell):
    """It stops itself here, as OMA would do to a render that waits."""
    work = mac.root / "oma" / "agents" / "default" / "tmp"
    backend(shell).prepare("a render", str(work))
    handle = backend(shell).start(ShellScript(
        f"cd '{work}'; trap 'echo heard > heard; exit' TERM; echo here; kill -STOP $$; echo on > on; while :; do sleep 0.05; done",
        False, 30, None))
    assert handle.stdout.readline() == "here\n"
    time.sleep(1)
    assert not (work / "on").exists() and handle.poll() is None  # so it is held
    handle.kill()
    handle.wait(10)
    handle.stdout.close()
    assert (work / "heard").read_text() == "heard\n"


@pytest.mark.parametrize("setting, agents", [("4", 4), ("25", 10), ("0", 10), ("null", 10), ("lots", 10)])
def test_the_places_come_from_the_kanban_setting(tmp_path, monkeypatch, setting, agents):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    (tmp_path / "config.yaml").write_text(f"kanban:\n  max_in_progress: {setting}\n")
    assert launcher_module._agents() == agents


def test_one_line_sends_signals():
    """How it decides is in the other file."""
    sends = re.compile(r"\bkill\)?\(|killpg|terminate\(|send_signal")
    found = [(path.name, line.strip()) for path in Path(backend_module.__file__).parent.rglob("*.py")
             for line in path.read_text().splitlines() if sends.search(line) and "def kill" not in line]
    assert found == [("programs.py", "(deliver or os.kill)(pid, number)")]
