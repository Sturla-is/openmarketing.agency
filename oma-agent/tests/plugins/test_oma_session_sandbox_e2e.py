"""The real broker, launcher, gate and session image together, as an installed OMA runs them.

Runs only when ``HERMES_TEST_DOCKER_IMAGE`` names a session image (``oma-session:dev``) that this Docker has:
``HERMES_TEST_DOCKER_IMAGE=oma-session:dev scripts/run_tests.sh tests/plugins/test_oma_session_sandbox_e2e.py``.
Folders are made below the home folder, because Docker's virtual machine on a Mac shares only that. The web tests need
the public web.
"""

from __future__ import annotations

from contextlib import suppress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from secrets import token_hex
import shutil
import shlex
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import urllib.request

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing
from terminal_backends.session_origin import Origin
from tests.hermes_cli.test_oma_broker_camofox import KEY as CAMOFOX_KEY, SCRIPTS, FakeCamofox
from tests.waiting import wait_until

IMAGE = os.environ.get("HERMES_TEST_DOCKER_IMAGE", "")
REPO = Path(__file__).resolve().parents[2]

pytestmark = [pytest.mark.platforms("posix"),
              pytest.mark.skipif("session" not in IMAGE, reason="needs HERMES_TEST_DOCKER_IMAGE=oma-session:dev")]

if sys.platform != "win32":
    from plugins.oma_session_sandbox import provider as provider_module
    from plugins.oma_session_sandbox.launcher import Launcher
    from plugins.oma_session_sandbox.settings import SandboxError, Settings

LEAD, WRITER = "spring__orchestrator", "spring__writer"
PASSWORD = "p&ss-w0rd/9"


def _free_ports(count: int) -> list[int]:
    socks = [socket.socket() for _ in range(count)]
    for sock in socks:
        sock.bind(("127.0.0.1", 0))
    ports = [sock.getsockname()[1] for sock in socks]
    for sock in socks:
        sock.close()
    return ports


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


class _Host(BaseHTTPRequestHandler):
    """An installed app, and the host service, which says where that app answers."""

    def do_GET(self) -> None:
        port = self.server.server_address[1]
        addresses = [{"host": host, "port": port, "ip": "127.0.0.1", "tls": False} for host in ("shop.localhost", "127.0.0.1")]
        said = json.dumps({"addresses": addresses}) if self.path == "/broker/addresses" else f"the app at {self.headers['Host']}"
        self.send_response(200)
        self.send_header("Content-Length", str(len(said)))
        self.end_headers()
        self.wfile.write(said.encode())

    def log_message(self, *_: object) -> None:
        pass


# The broker as the supervisor starts it, and one more command: no real one sends files back yet.
BROKER = """
import sys
from hermes_cli.oma_broker import table
from hermes_cli.oma_broker.__main__ import main
from hermes_cli.oma_broker.protocol import Exit, Rule, WriteFile
def copy(caller, request):
    source, target = table.find(request, caller)[1].args.positionals
    for name, data in (request.files[source].entries or {"": request.files[source].data}).items():
        yield WriteFile(f"{target}/{name}".rstrip("/"), data, 0o755)
    yield Exit(0)
real = table.all_rules()
table.all_rules = lambda: (*real, Rule("oma", ("test-copy",), copy, table.everyone, files=frozenset({"@0"}), positionals=2))
sys.exit(main(["serve"]))
"""


class World:
    """One installed OMA: its agents' homes, a broker process, and this process as the agent with the launcher."""

    def __init__(self) -> None:
        self.folder = Path(tempfile.mkdtemp(prefix="t20-", dir=Path.home())).resolve()
        self.root, self.run = self.folder / ".oma" / "agent", self.folder / "b"
        self.run.mkdir(mode=0o700)
        _write(self.root / "config.yaml", "{}\n")
        self.host, self.fox = ThreadingHTTPServer(("127.0.0.1", 0), _Host), FakeCamofox()
        for server in (self.host, self.fox):
            threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
        _write(self.folder / "host.key", "a" * 64)
        _write(self.root / ".env", f"SECRET_KEY=hunter2\nCAMOFOX_URL={self.fox.url}\nCAMOFOX_API_KEY={CAMOFOX_KEY}\n")
        for name in ("config.yaml", ".env"):
            _write(self.root / "profiles" / "maintenance" / name, "{}\n" if name == "config.yaml" else "SECRET_KEY=hunter2\n")
        _write(self.root / "oma" / "brand" / "config.yaml", "id: brand\nname: Spring Shoes\n")
        self._campaign("spring", LEAD, WRITER)
        self._campaign("autumn", "autumn__orchestrator")
        with pytest.MonkeyPatch.context() as patch:
            patch.setenv("HERMES_HOME", str(self.root))
            for name in ("spring", "autumn"):
                kb.create_board(f"campaign-{name}")
        ports = _free_ports(2) if sys.platform == "darwin" else (None, None)
        self.settings = Settings(self.run, IMAGE, f"t20-{token_hex(4)}", *ports, prefix="t20")
        self.launcher = Launcher(self.settings, slot_wait=0)
        self.environments: list = []
        self.log = open(self.folder / "broker.log", "ab")
        self.start_broker()

    def _campaign(self, name: str, *agents: str) -> None:
        record = {"id": name, "name": name, "description": "d", "orchestrator": agents[0], "agents": list(agents),
                  "installation_state": "installed", "kanban_board": f"campaign-{name}",
                  "app_login": {"url": "https://app.shoes.example", "why": "x"}}
        _write(self.root / "oma" / "campaigns" / name / "config.yaml", json.dumps(record))
        for agent in agents:
            _write(self.root / "oma" / "agents" / agent / "config.yaml", json.dumps({"id": agent, "campaign_id": name}))
            _write(self.root / "profiles" / agent / "config.yaml", "{}\n")
            _write(self.root / "profiles" / agent / ".env", "SECRET_KEY=hunter2\n")

    # --- the broker's process
    def start_broker(self) -> None:
        env = {"PATH": os.environ["PATH"], "HOME": str(Path.home()), "HERMES_HOME": str(self.root), "LANG": "C.UTF-8",
               "OMA_SESSION_SANDBOX": "required", "OMA_BROKER_DIR": str(self.run), "OMA_SESSION_IMAGE": IMAGE,
               "OMA_INSTALL_ID": self.settings.install, "OMA_BROKER_HOST_KEY_FILE": str(self.folder / "host.key"),
               "OMA_APP_MANAGER_URL": f"http://127.0.0.1:{self.host.server_address[1]}"}
        if self.settings.gate_port:
            env |= {"OMA_BROKER_GATE_PORT": str(self.settings.gate_port),
                    "OMA_BROKER_PROXY_PORT": str(self.settings.proxy_port)}
        self.process = subprocess.Popen([sys.executable, "-c", BROKER], cwd=REPO, env=env,
                                        stdin=subprocess.DEVNULL, stdout=self.log, stderr=self.log)
        assert wait_until(lambda: self.ask("GET", "/health")[0] == 200, timeout=60)

    def ask(self, method: str, target: str) -> tuple[int, dict]:
        """The control socket, for what the launcher itself doesn't ask."""
        try:
            return self.launcher.broker._send(method, target, None)
        except OSError:
            return 0, {}

    def stop_broker(self, number: int = signal.SIGTERM) -> None:
        self.process.send_signal(number)
        self.process.wait(30)

    # --- agents and their sessions
    def origin(self, profile: str = "default", chat: str = "chat-1", turn: str = "owner", **more) -> Origin:
        home = self.root if profile == "default" else self.root / "profiles" / profile
        actor = "Ann (console)" if turn == "owner" else None
        return Origin(profile, home, chat, turn, actor=actor, **more)

    def open(self, profile: str = "default", chat: str | None = None, turn: str = "owner", **more):
        origin = self.origin(profile, chat or f"chat-{token_hex(4)}", turn, **more)
        env = provider_module.open_environment(self.launcher, origin, "agent", cwd="", timeout=60, fixed_origin=True)
        self.environments.append(env)
        return env

    def left(self) -> list[str]:
        mine = ("--filter", f"label=oma.install={self.settings.install}", "--format", "{{.Label \"oma.part\"}}")
        docker = self.launcher.docker
        return (docker.run("ps", "--all", *mine) + docker.run("network", "ls", *mine)).split()

    def close(self) -> None:
        for env in self.environments:
            env.cleanup()
        left = self.left()
        if left:  # a test failed before its own cleanup
            Launcher(self.settings, slot_wait=0).clean_up()
        self.stop_broker()
        for server in (self.host, self.fox):
            server.shutdown()
            server.server_close()
        self.log.close()
        shutil.rmtree(self.folder)
        assert not left and self.process.returncode == 0


@pytest.fixture(scope="module")
def world():
    made = World()
    yield made
    made.close()


@pytest.fixture(scope="module")
def owner(world):
    """The default agent, in a chat with the owner."""
    return world.open()


@pytest.fixture(autouse=True)
def _sessions_end_with_their_test(world, owner):
    yield
    for env in world.environments:
        if env is not owner:
            env.cleanup()
    world.environments = [owner]


def run(env, command: str, code: int | None = 0, **options) -> str:
    done = env.execute(command, **options)
    assert code is None or done["returncode"] == code, done
    return done["output"].strip()



# --- the agent's own account and tools

def test_the_user_has_a_name_and_is_not_root(owner):
    uid = os.getuid()  # windows-footgun: ok — OMA runs on Linux and macOS
    assert run(owner, "whoami; id -u; python3 -c 'import getpass, pwd, os; print(getpass.getuser(), pwd.getpwuid(os.getuid()).pw_dir)'"
               ).split() == ["agent", str(uid), "agent", "/home/agent"]
    assert run(owner, "id -gn; stat -c %U:%a /etc/passwd /etc/group").split()[1:] == ["root:644", "root:644"]
    assert "enied" in run(owner, "echo x >> /etc/passwd; su -c id 2>&1; true", None)
    assert run(owner, "grep CapEff /proc/self/status").split()[1] == "0" * 16


def test_the_public_web_works_without_the_token_in_the_container(world, owner):
    assert run(owner, "curl -sS -o /dev/null -w '%{http_code}' https://example.com") == "200"
    assert run(owner, "curl -sS -o /dev/null -w '%{http_code}' http://example.com") == "200"
    # Keep-alive: the second request of one curl, and a header that names another session.
    assert run(owner, "curl -sS -o /dev/null -o /dev/null -w '%{http_code} ' -H 'Connection: keep-alive' "
                      "--proxy-header 'Proxy-Authorization: Basic c2Vzc2lvbjp4' http://example.com https://example.com").split() == ["200"] * 2
    page = run(owner, "chromium --headless --disable-gpu --dump-dom https://example.com 2>/dev/null")
    assert "<title>Example Domain</title>" in page
    assert run(owner, "python3 -c \"import urllib.request as r; print(r.urlopen('https://example.com').status)\"") == "200"
    assert run(owner, "node -e \"fetch('https://example.com').then(r => console.log(r.status))\"") == "200"
    environment = run(owner, "env; cat /proc/*/environ 2>/dev/null | tr '\\0' '\\n'")
    assert owner._backend._opened.web_token not in environment and "http://oma-gate:3128" in environment
    gate = json.loads(world.launcher.docker.run("inspect", owner._backend._box.gate))[0]
    assert owner._backend._opened.web_token not in json.dumps([gate["Path"], gate["Args"], gate["Config"]["Cmd"]])


def test_private_addresses_and_the_hosts_files_are_out_of_reach(world, owner):
    for url in (f"http://127.0.0.1:{world.settings.gate_port or 1}/", "http://169.254.169.254/", "http://host.docker.internal/",
                "http://localhost:3128/"):
        assert run(owner, f"curl -s --noproxy '' -o /dev/null -w '%{{http_code}}' {url}", None) == "403"
    assert run(owner, f"cat {world.root}/.env {world.root}/config.yaml {world.run}/control.sock 2>&1 | grep -c 'No such file'") == "3"


def test_git_npm_and_pip(owner):
    run(owner, "cd /tmp && git clone -q --depth 1 https://github.com/octocat/Hello-World.git && test -s Hello-World/README", timeout=120)
    run(owner, "cd /tmp/Hello-World && git -c user.name=a -c user.email=a@b.c commit -q --allow-empty -m x && git log --format=%an -1")
    run(owner, "cd /tmp && mkdir -p n && cd n && npm init -y >/dev/null && npm install --silent is-odd && node -e \"require('is-odd')\"",
        timeout=120)
    run(owner, "pip install -q --user --break-system-packages six 2>&1 && python3 -c 'import six'", timeout=120)


# --- where work starts

def test_work_starts_in_the_agents_own_folder_and_a_card_in_its_workspace(world):
    env = world.open(LEAD, turn="oma")
    work = world.root / "oma/agents" / LEAD / "tmp"
    assert run(env, "pwd; echo kept > first.txt") == str(work) and (work / "first.txt").is_file()
    card = json.loads(run(env, f"hermes kanban create 'Own folder' --assignee {WRITER} --json"))["id"]
    with connect_closing(world.root / "kanban/boards/campaign-spring/kanban.db") as board:
        assert kb.claim_task(board, card)
    writer = world.open(WRITER, turn="task", task_id=card)
    place = world.root / "kanban/boards/campaign-spring/workspaces" / card
    assert run(writer, "pwd; echo kept > first.txt") == str(place) and (place / "first.txt").is_file()
    with connect_closing(world.root / "kanban/boards/campaign-spring/kanban.db") as board:
        # A running card would keep the writer's other cards waiting: an agent works on one at a time.
        assert kb.complete_task(board, card, summary="The file is there.", force=True)


# --- the agent's browser and the installed apps

def test_an_agent_reads_the_captcha_pictures_of_its_own_browser_only(world, owner):
    pictures = {name: home / "cache/captcha/20261226-101112/01-start.png" for name, home in (
        ("default", world.root), (LEAD, world.root / "profiles" / LEAD), (WRITER, world.root / "profiles" / WRITER))}
    for name, path in pictures.items():
        _write(path, f"seen by {name}")
    for name, env in (("default", owner), (LEAD, world.open(LEAD, turn="oma")), (WRITER, world.open(WRITER, turn="oma"))):
        assert run(env, f"cat {' '.join(map(str, pictures.values()))} 2>/dev/null", None) == f"seen by {name}"
        assert "Read-only" in run(env, f"touch {pictures[name].parent}/x 2>&1", None)


def test_a_shipped_script_uses_the_agents_browser_in_camofox(world, owner):
    shipped = world.root / "oma-bundle/skills/oma/oma-creatives/scripts/oma_collect"
    _write(shipped / "browser.py", (SCRIPTS / "oma-creatives/scripts/oma_collect/browser.py").read_text(encoding="utf-8"))
    run(owner, "pip install -q --user --break-system-packages requests 2>&1", timeout=120)
    # The class asks Hermes for the two settings; in the container they are plain environment variables.
    script = f"""
import os, sys, types
config = types.ModuleType("hermes_cli.config")
config.get_env_value = os.environ.get
sys.modules |= {{"hermes_cli": types.ModuleType("hermes_cli"), "hermes_cli.config": config}}
sys.path.insert(0, {str(shipped)!r})
from browser import CamofoxBrowser
browser = CamofoxBrowser.from_env()
browser._navigate("https://example.com/")
print(browser.js("document.title"), browser.click("#a"), len(browser._png()))
browser.close()
"""
    world.fox.answers["screenshot"] = (200, b"\x89PNG", "image/png")
    assert run(owner, "cat > /tmp/shot.py && python3 /tmp/shot.py", stdin_data=script) == "content of https://example.com/ True 4"
    assert {entry.body.get("userId") or entry.query.get("userId") for entry in world.fox.seen} == {"oma-default"}
    assert not world.fox.tabs
    ask = "curl -s -o /dev/null -w '%{http_code}' -H \"Authorization: Bearer $CAMOFOX_API_KEY\" "
    old = run(owner, "echo $CAMOFOX_API_KEY; env | grep -c '^CAMOFOX_'").split()
    assert old[1] == "2" and CAMOFOX_KEY not in run(owner, "env")
    wait_until(lambda: run(owner, f"CAMOFOX_API_KEY={old[0]}; {ask} $CAMOFOX_URL/tabs") == "401", timeout=30)  # it ended
    assert run(owner, f"{ask} $CAMOFOX_URL/tabs") == "200"
    assert run(world.open(LEAD, turn="oma"), "echo \"[$CAMOFOX_URL$CAMOFOX_API_KEY]\"") == "[]"  # its profile has no Camofox


def test_maintenance_reaches_apps_and_its_own_servers(world, owner):
    port, env = world.host.server_address[1], world.open("maintenance", turn="oma")
    own = "mkdir -p /tmp/site; cd /tmp/site; echo mine > index.html; nohup python3 -m http.server 8123 --bind 127.0.0.1 >/dev/null 2>&1 &"
    for each in (env, owner):
        each.execute(own, rewrite_compound_background=False)
        assert run(each, "until curl -s http://localhost:8123/; do sleep 0.2; done; curl -s http://127.0.0.1:8123/").split() == ["mine"] * 2
    for url in (f"http://shop.localhost:{port}/x", f"http://127.0.0.1:{port}/x"):
        said = f"the app at {url.split('/')[2]}"
        assert run(env, f"curl -sS {url}") == said
        assert run(env, f"python3 -c \"import urllib.request as r; print(r.urlopen('{url}').read().decode())\"") == said
        assert run(env, f"node -e \"fetch('{url}').then(r => r.text()).then(console.log)\"") == said
        assert said not in run(owner, f"curl -s -m 5 {url}; curl -s -m 5 --noproxy '' {url}", None)
    assert run(env, "node -e \"fetch('http://localhost:8123/').then(r => r.text()).then(t => console.log(t.trim()))\"") == "mine"
    assert run(env, "curl -s http://localhost:8199/ || echo nobody") == "nobody"
    assert run(env, "curl -sS -o /dev/null -w '%{http_code} ' https://example.com http://example.com -o /dev/null").split() == ["200"] * 2
    assert "403" in run(env, "curl -s -o /dev/null -w '%{http_code}' http://169.254.169.254/", None)
    find = "ps -eo pid,args | awk '$4 == \"/etc/oma-local-proxy\" {print $1}'"
    first = int(run(env, f"touch /tmp/kept; {find}"))
    run(env, f"kill {first}")  # the program comes back when the agent ends it, in the same container
    wait_until(lambda: run(env, f"curl -s http://shop.localhost:{port}/x", None).startswith("the app"), timeout=20)
    assert int(run(env, find)) != first
    assert run(env, "ls /tmp/kept; stat -c %U:%a /etc/oma-local-proxy").split() == ["/tmp/kept", "root:755"]


# --- commands through the broker

def test_kanban_config_campaigns_and_preferences(world, owner):
    assert run(owner, "hermes config path") == str(world.root / "config.yaml")
    run(owner, "hermes config set display.language de")
    assert run(owner, "hermes config get display.language") == "de"
    assert [item["id"] for item in json.loads(run(owner, "hermes --run-module hermes_cli.oma_campaigns list"))] == ["autumn", "spring"]
    said = json.loads(run(owner, "echo 'Short answers' | hermes --run-module hermes_cli.oma_workspace.preferences note"))
    assert said["notes"][-1]["said"] == "Short answers"
    # `hermes kanban` in a role's own campaign, with a body that is a file of the container.
    lead = world.open(LEAD, turn="oma")
    run(lead, "printf 'Write about \\303\\251' > /tmp/body.md")
    card = json.loads(run(lead, f"hermes kanban create 'A post' --assignee {WRITER} --body-file /tmp/body.md --json"))
    shown = json.loads(run(lead, f"hermes kanban show {card['id']} --json"))
    assert "Write about \u00e9" in json.dumps(shown, ensure_ascii=False)
    assert card["id"] in run(lead, "hermes kanban list")


def test_output_exit_code_and_refusals(world, owner):
    assert run(owner, "hermes kanban show t_none 2>/dev/null; echo $?") == "1"
    assert "no such task" in run(owner, "hermes kanban show t_none 2>&1 >/dev/null", None)
    assert "There is no command hermes config show" in run(owner, "hermes config show", 2)
    assert "isn't one of your commands" in run(world.open(WRITER, turn="oma"),
                                               "hermes --run-module hermes_cli.oma_campaigns delete autumn", 2)
    assert "can't read 'terminal.backend'" in run(owner, "hermes config get terminal.backend", 2)
    assert run(owner, "hermes config path | head -1 | wc -l") == "1"


def test_a_loop_keeps_its_list(owner):
    """Only a command that reads its input takes it, as with any other program."""
    found = run(owner, "printf '%s\\n' a b c | while read id; do hermes kanban show $id 2>&1; done", 1)
    assert [line.rsplit(" ", 1)[1] for line in found.splitlines()] == ["a", "b", "c"]
    note = "hermes --run-module hermes_cli.oma_workspace.preferences note >/dev/null"
    assert run(owner, f"printf '%s\\n' first second third | (read id; {note}; read rest || echo empty)") == "empty"
    notes = json.loads(run(owner, "hermes --run-module hermes_cli.oma_workspace.preferences show"))["notes"]
    assert notes[-1]["said"] == "second third"  # a note is one line


def test_files_go_both_ways(owner):
    run(owner, "mkdir -p in/deep && printf '\\0\\377' > in/a.bin && echo b > in/deep/b.txt && ln -sf /etc/passwd in/link")
    assert "links in in were left out: link" in run(owner, "oma test-copy in out 2>&1")
    assert run(owner, "cmp in/a.bin out/a.bin && cmp in/deep/b.txt out/deep/b.txt && find out -type f | wc -l; stat -c %a out/a.bin"
               ).split() == ["2", "755"]
    assert "leads out of" in run(owner, "ln -sf /etc/passwd leak; oma test-copy leak out2", 2)


def test_a_test_account_reaches_one_program_and_stays_hidden(world, monkeypatch):
    from hermes_cli.oma_campaigns import app_logins

    monkeypatch.setattr(app_logins, "_queue_check", lambda *_, **__: None)
    monkeypatch.setattr(app_logins, "_resume_waiting", lambda *_, **__: None)
    monkeypatch.setenv("HERMES_HOME", str(world.root))
    app_logins.save(world.root, "spring", url="https://app.shoes.example/login", identifier="demo@x.example", password=PASSWORD)
    writer = world.open(WRITER, turn="oma")
    login = "hermes --run-module hermes_cli.oma_campaigns app-login run https://app.shoes.example --"
    assert run(writer, f"{login} sh -c 'echo $APP_EMAIL; echo $APP_PASSWORD; echo ${{#APP_PASSWORD}}; exit 5'", 5).split("\n") == [
        "demo@x.example", "[password hidden]", str(len(PASSWORD))]
    assert run(writer, f"echo typed | {login} cat") == "typed"
    assert PASSWORD not in (world.run / "audit.jsonl").read_text(encoding="utf-8")


def test_an_action_that_needs_a_click_waits_for_it(world, owner):
    command = "hermes --run-module hermes_cli.oma_campaigns replies autumn auto"
    said = run(owner, command, 75)
    approval = said.rsplit(" ", 1)[1]
    assert "This waits for the owner" in said
    assert [item["id"] for item in world.ask("GET", "/v1/approvals")[1]["approvals"]] == [approval]
    assert run(owner, f"oma approval show {approval}", None)
    assert run(owner, f"curl -s -o /dev/null -w '%{{http_code}}' -X POST -H \"Authorization: Bearer $OMA_PASS\" -d '{{\"approve\":true}}' "
                      f"http://oma-gate:8080/v1/approvals/{approval}") == "404"


# --- sessions

def test_two_sessions_see_nothing_of_each_other(world, owner):
    other = world.open("autumn__orchestrator", turn="oma")
    run(owner, "echo mine > /tmp/x; echo mine > ~/x; nohup sleep 200 >/dev/null 2>&1 &")
    assert run(other, "ls /tmp/x ~/x 2>&1 | grep -c 'No such'; pgrep -c nohup; pgrep -xc sleep", None).split() == ["2", "0", "1"]
    address = run(owner, "hostname -I").split()[0]
    assert run(other, f"timeout 3 bash -c 'exec 3<>/dev/tcp/{address}/8080' 2>/dev/null && echo open || echo shut") == "shut"
    assert run(other, f"ls {world.root}/oma/agents/{WRITER} {world.root}/oma/agents/default 2>&1 | grep -c 'No such file'") == "2"
    # A pass names its own agent, whoever uses it: a stolen one ends with its command.
    stolen = run(owner, "echo $OMA_PASS")
    wait_until(lambda: run(other, f"OMA_PASS={stolen} hermes config path", None).startswith("hermes: OMA refused"), timeout=30)
    run(owner, "pkill -x sleep", None)


def test_a_card_is_named_in_its_session_and_passes(world):
    lead = world.open(LEAD, turn="oma")
    card = json.loads(run(lead, f"hermes kanban create 'Another' --assignee {WRITER} --json"))["id"]
    writer = world.open(WRITER, turn="task", task_id=card)
    assert run(writer, f"hermes kanban show {card} --json")
    entries = [json.loads(line) for line in (world.run / "audit.jsonl").read_text(encoding="utf-8").splitlines()]
    assert [item["task"] for item in entries if item.get("agent") == WRITER and "command" in item][-1] == card


def test_the_limit_on_sessions(world, monkeypatch):
    monkeypatch.setattr("plugins.oma_session_sandbox.launcher.MAX_SESSIONS", 2)
    small = World()
    try:
        first, _ = small.open(), small.open()
        with pytest.raises(SandboxError, match="2 sessions already have a container"):
            small.open()
        first.cleanup()
        assert run(small.open(), "echo in") == "in"
    finally:
        small.close()


# --- when a part goes away

def test_a_restarted_broker(world):
    env = world.open()
    run(env, "export KEPT=yes; echo kept > /tmp/kept")
    before = env._backend._opened.web_token
    for number in (signal.SIGTERM, signal.SIGKILL):
        world.stop_broker(number)
        world.start_broker()
        assert run(env, "echo $KEPT $(cat /tmp/kept); hermes config path; curl -sS -o /dev/null -w '%{http_code}' https://example.com"
                   ).split() == ["yes", "kept", str(world.root / "config.yaml"), "200"]
    assert env._backend._opened.web_token != before


def test_a_background_program_gets_the_web_back_by_itself(world):
    env, codes = world.open(LEAD, turn="oma"), world.root / "oma/agents" / LEAD / "tmp" / "codes"
    loop = "while :; do curl -s -o /dev/null -w '%{http_code}\\n' -m 5 https://example.com >> codes; sleep 0.5; done"
    env.execute(f"nohup bash -c {shlex.quote(loop)} > /dev/null 2>&1 &", rewrite_compound_background=False)
    wait_until(lambda: codes.exists() and "200" in codes.read_text(encoding="utf-8"), timeout=30)
    world.stop_broker(signal.SIGKILL)
    wait_until(lambda: codes.read_text(encoding="utf-8").splitlines()[-1] != "200", timeout=30)
    failed = len(codes.read_text(encoding="utf-8").splitlines())
    world.start_broker()
    wait_until(lambda: "200" in codes.read_text(encoding="utf-8").splitlines()[failed:], timeout=40)
    assert run(env, "pgrep -fc 'example.com >> [c]odes'") == "1"  # still the same one


def test_a_broker_that_goes_away_during_a_command(world):
    env = world.open(LEAD, turn="oma")
    done = {}

    def work():
        done.update(env.execute("hermes kanban watch"))

    thread = threading.Thread(target=work)
    thread.start()
    # The real `hermes`, started by the broker; other processes only mention these words.
    wait_until(lambda: any("runpy" in line and " watch" in line for line in subprocess.run(
        ["ps", "-axwwo", "command"], capture_output=True, text=True, check=False).stdout.splitlines()), timeout=30)
    world.stop_broker(signal.SIGKILL)
    thread.join(60)
    world.start_broker()
    assert done["returncode"] == 69 and "ended before the command finished" in done["output"]
    assert run(env, "hermes config path")


def test_the_next_command_has_a_gate_and_a_container_again(world):
    env = world.open()
    for command in ("kill", "rm --force"):
        assert run(env, "hermes config path; echo kept > /tmp/kept")
        world.launcher.docker.run(*command.split(), env._backend._box.gate)
        assert run(env, "cat /tmp/kept; hermes config path; curl -sS -o /dev/null -w '%{http_code}' https://example.com"
                   ).split() == ["kept", str(world.root / "config.yaml"), "200"]
        world.launcher.docker.run(*command.split(), env._backend._box.session)
        assert run(env, "ls /tmp/kept 2>/dev/null; hermes config path", bounded_capture=True) == str(world.root / "config.yaml")


# --- a real gateway

CHAT_KEY = "k" * 40


def _agent(record: dict):
    """The model: a file by its relative name, a command that looks for it, then the end of the card or of the turn."""
    from tests.fakes.fake_llm_provider import Text, ToolCall

    body = record["body"]
    after = body["messages"][max(at for at, message in enumerate(body["messages"]) if message["role"] == "user"):]
    step = sum(message["role"] == "tool" for message in after)
    if step < 2:
        return (ToolCall("write_file", {"path": "file.txt", "content": "kept"}),
                ToolCall("terminal", {"command": "pwd; cat file.txt; sleep 3"}))[step]
    if step == 2 and any(tool["function"]["name"] == "kanban_complete" for tool in body["tools"]):
        return ToolCall("kanban_complete", {"summary": "The files are there."})
    return Text("done")


@pytest.mark.spawns_gateway_lookalike
def test_a_real_gateway_starts_cards_and_chats_in_their_own_folder(world, tmp_path):
    """The gateway as OMA's supervisor starts it: its dispatcher starts the cards' workers, no more than there are
    containers for, and the Console's chats arrive at its API. The model is a stand-in."""
    from tests.fakes.fake_llm_provider import MODEL_ID, FakeLLMServer
    from hermes_cli.kanban_db_dispatch import _pid_alive as alive
    from tests.gateway.test_multiplex_hot_serve_live import start_daemon, stop, tail

    managed, [port] = world.folder / "managed-gateway", _free_ports(1)
    _write(managed / "config.yaml", json.dumps({"terminal": {"backend": "oma_session", "container_persistent": False}}))
    env = {"PATH": os.environ["PATH"], "HOME": str(world.root), "HERMES_HOME": str(world.root), "LANG": "C.UTF-8",
           "HERMES_MANAGED_DIR": str(managed), "OMA_SESSION_SANDBOX": "required", "OMA_BROKER_DIR": str(world.run),
           "OMA_SESSION_IMAGE": IMAGE, "OMA_INSTALL_ID": world.settings.install, "PYTHONUNBUFFERED": "1",
           "API_SERVER_ENABLED": "true", "API_SERVER_HOST": "127.0.0.1", "API_SERVER_PORT": str(port), "API_SERVER_KEY": CHAT_KEY,
           "HERMES_DISABLE_LAZY_INSTALLS": "1",
           "DOCKER_HOST": world.launcher.docker.run("context", "inspect", "--format", "{{.Endpoints.docker.Host}}").strip()}
    if world.settings.gate_port:
        env |= {"OMA_BROKER_GATE_PORT": str(world.settings.gate_port), "OMA_BROKER_PROXY_PORT": str(world.settings.proxy_port)}
    agents = {LEAD: "campaign-spring", WRITER: "campaign-spring", "autumn__orchestrator": "campaign-autumn"}
    kept = {path: path.read_text(encoding="utf-8")
            for path in (world.root / "config.yaml", *(world.root / "profiles" / agent / "config.yaml" for agent in agents))}
    gateway, process = {"root": world.root, "env": env, "log": tmp_path / "gateway.log"}, None
    _write(world.root / ".oma" / "supervised-gateway", "")  # as OMA does: a worker never starts a gateway of its own
    workers: set[int] = set()

    def ask(path: str, body: dict) -> dict:
        request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", json.dumps(body).encode(),
                                         {"Authorization": f"Bearer {CHAT_KEY}", "Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=120) as answer:
            return json.loads(answer.read())

    boards = {name: world.root / "kanban/boards" / name for name in set(agents.values())}

    def on_the_boards() -> list:
        found = []
        for path in boards.values():
            with connect_closing(path / "kanban.db") as conn:
                found += kb.list_tasks(conn)
        workers.update(card.worker_pid for card in found if card.worker_pid)
        return found

    def answers() -> set[str]:
        return {message["content"] for body in model.main_requests() for message in body["messages"] if message["role"] == "tool"}

    def outputs() -> set[str]:
        return {str(json.loads(answer).get("output")).strip() for answer in answers() if answer.startswith("{")}

    def told() -> str:
        """For a failure."""
        cards = []
        for path in boards.values():
            with connect_closing(path / "kanban.db") as conn:
                cards += [f"{card.id} {card.assignee} {card.status}: {[(e.kind, e.payload) for e in kb.list_events(conn, card.id)]}"[:900]
                          for card in kb.list_tasks(conn)]
        return "\n".join([*(answer[:600] for answer in sorted(answers())), *cards, tail(gateway)])

    with FakeLLMServer(_agent) as model:
        for path in kept:
            _write(path, json.dumps({
                "model": {"provider": "custom", "default": MODEL_ID, "base_url": model.base_url, "api_key": "x"},
                "auxiliary": {"title_generation": {"enabled": False}}, "approvals": {"mode": "off"},
                "kanban": {"dispatch_in_gateway": True, "dispatch_interval_seconds": 1, "auto_decompose": False}}))
        try:
            process, _ = start_daemon(gateway)
            session = ask("/api/sessions", {})
            ask(f"/api/sessions/{(session.get('session') or session)['id']}/chat", {"message": "Write two files."})
            work = world.root / "oma/agents/default/tmp"
            assert (work / "file.txt").exists(), told()
            assert f"{work}\nkept" in outputs(), told()

            while world.launcher.card_places() > 2:  # other chats have a container too
                world.open()
            places = world.launcher.card_places()
            cards, most = [], 0
            for agent, name in agents.items():  # one agent works on one card at a time
                with connect_closing(boards[name] / "kanban.db") as conn:
                    cards += [(name, kb.create_task(conn, title=f"Card {number}", assignee=agent)) for number in range(2)]
            named = world.root / "oma/agents" / WRITER / "saves" / "site"
            named.mkdir(parents=True)
            with connect_closing(boards["campaign-spring"] / "kanban.db") as conn:  # a card that names a folder of its agent
                cards.append(("campaign-spring", kb.create_task(conn, title="Site", assignee=WRITER, workspace_kind="dir",
                                                                workspace_path=str(named))))

            def done() -> bool:
                nonlocal most
                found = on_the_boards()
                most = max(most, sum(card.status == "running" for card in found))
                return {card.status for card in found if card.id in {card for _, card in cards}} == {"done"}

            try:
                wait_until(done, timeout=180)
            except AssertionError:
                pytest.fail(told())
            assert most == places and "already have a container" not in told()
            # A card's workspace is deleted when the card is done, so what the command said has to do.
            places = {str(boards[name] / "workspaces" / card) for name, card in cards[:-1]} | {str(named)}
            assert {f"{place}\nkept" for place in places} <= outputs(), (places, outputs())
        finally:
            if process is not None:
                # OMA adds a card of its own after some. A worker without a gateway would wait for the next one.
                with suppress(AssertionError):
                    wait_until(lambda: not {card.status for card in on_the_boards()} & {"ready", "running"}
                               and not any(map(alive, workers)), timeout=90)
                stop(process, expect=None)
            for path, text in kept.items():
                _write(path, text)


# --- Hermes' own tools in an agent process of its own, which then crashes

AGENT = """
import json, sys, time
from types import SimpleNamespace
from agent.subagent_lifecycle import bind_subagent_parent
import tools.schemas
from tools.code_execution_tool import execute_code
from tools.registry import registry
from tools.terminal_tool import terminal_tool

def call(name, **args):
    return json.loads(registry.dispatch(name, args, task_id="chat-9", session_id="chat-9"))

def say(**found):
    print("SAID " + json.dumps(found), flush=True)

with bind_subagent_parent(SimpleNamespace(session_id="chat-9", _current_task_id="chat-9", _delegate_depth=0)):
    say(terminal=json.loads(terminal_tool("whoami; pwd; hermes config path", task_id="chat-9")))
    say(write=call("write_file", path="notes/a.txt", content="one\\ntwo\\n"))
    say(read=call("read_file", path="notes/a.txt"))
    say(patch=call("patch", path="notes/a.txt", old_string="two", new_string="three"))
    say(search=call("search_files", pattern="three", path="."))
    say(code=json.loads(execute_code(f"WORK = {sys.argv[1]!r}\\nimport getpass, os\\nfrom hermes_tools import terminal\\n"
        "print(getpass.getuser(), os.path.exists(WORK + '/notes/a.txt'), terminal('hermes config path')['output'])", task_id="chat-9")))
    started = json.loads(terminal_tool("echo up; sleep 2; hermes config path; exit 3", background=True, task_id="chat-9"))
    say(started=started)
    say(waited=call("process_manage", action="wait", session_id=started["session_id"], timeout=60))
    terminal_tool("sleep 500", background=True, task_id="chat-9")
    say(ready=True)
    time.sleep(500)
"""


def test_hermes_own_tools_and_a_crash(world):
    """The profile's own folder is the user's home, which the container doesn't have."""
    managed = world.folder / "managed"
    work, config = str(world.root / "oma/agents/default/tmp"), str(world.root / "config.yaml")
    _write(managed / "config.yaml", json.dumps({"terminal": {"backend": "oma_session", "container_persistent": False},
                                                "approvals": {"mode": "off"}}))
    _write(world.root / "config.yaml", json.dumps({"terminal": {"cwd": str(Path.home())}}))
    env = {"PATH": os.environ["PATH"], "HOME": str(Path.home()), "HERMES_HOME": str(world.root), "LANG": "C.UTF-8",
           "HERMES_MANAGED_DIR": str(managed), "OMA_SESSION_SANDBOX": "required", "OMA_BROKER_DIR": str(world.run),
           "OMA_SESSION_IMAGE": IMAGE, "OMA_INSTALL_ID": world.settings.install}
    if world.settings.gate_port:
        env |= {"OMA_BROKER_GATE_PORT": str(world.settings.gate_port), "OMA_BROKER_PROXY_PORT": str(world.settings.proxy_port)}
    found: dict = {}
    before = len(world.left())
    with subprocess.Popen([sys.executable, "-c", AGENT, work], cwd=REPO, env=env, text=True, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as agent:
        said, watchdog = [], threading.Timer(150, agent.kill)
        watchdog.start()
        for line in agent.stdout:
            said.append(line)
            if line.startswith("SAID "):
                found |= json.loads(line[5:])
            if "ready" in found:
                break
        watchdog.cancel()
        agent.kill()
    assert "ready" in found, "".join(said)[-4000:]
    assert found["terminal"]["output"].split() == ["agent", work, config], found["terminal"]
    assert (Path(work) / "notes" / "a.txt").read_text(encoding="utf-8") == "one\nthree\n", found
    assert "two" in found["read"]["content"] and "a.txt" in json.dumps(found["search"])
    assert found["code"]["output"].split() == ["agent", "True", config], found["code"]
    assert found["waited"]["exit_code"] == 3 and config in json.dumps(found["waited"]), found["waited"]
    # The process was killed: its container, gate and networks are removed by the next one, and its session ends.
    assert len(world.left()) > before
    after = Launcher(world.settings, slot_wait=0)
    after.clean_up()
    assert len(world.left()) == before
