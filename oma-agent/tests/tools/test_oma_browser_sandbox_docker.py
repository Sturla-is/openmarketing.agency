"""browser_exec in a real session container, with the real launcher, web proxy, harness and Chromium.

Runs only when ``HERMES_TEST_DOCKER_IMAGE`` names a session image (``oma-session:dev``) that this Docker has, like
``tests/plugins/test_oma_session_sandbox_docker.py``. The website is a server on this computer that the web proxy lets
through as an app address, so nothing leaves the machine.
"""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import socket
import sys
import tempfile
import threading

import pytest

IMAGE = os.environ.get("HERMES_TEST_DOCKER_IMAGE", "")

pytestmark = [pytest.mark.platforms("posix"),
              pytest.mark.skipif("session" not in IMAGE, reason="needs HERMES_TEST_DOCKER_IMAGE=oma-session:dev")]

from hermes_cli.oma_broker import webproxy
from hermes_cli.oma_broker.addresses import AppAddress
from hermes_cli.oma_broker.protocol import Session
from terminal_backends import sandbox_required
from tests.waiting import wait_until
from tools import browser_use_cli, browser_use_sandbox, terminal_tool

if sys.platform != "win32":
    from plugins.oma_session_sandbox.launcher import Launcher
    from plugins.oma_session_sandbox.settings import Settings
    from tests.plugins.test_oma_session_sandbox_docker import World

PAGE = b"""<title>Shop</title><h1>Hello from the site</h1><input id=name><script>
document.cookie = 'visited=yes; max-age=9999'</script>"""


class _Site(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(PAGE)))
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *_: object) -> None:
        pass


@pytest.fixture
def world(monkeypatch):
    root = Path(tempfile.mkdtemp(prefix="t-", dir=Path.home())).resolve()
    site = ThreadingHTTPServer(("127.0.0.1", 8088), _Site)
    threading.Thread(target=site.serve_forever, args=(0.05,), daemon=True).start()
    made = World(root, monkeypatch)
    session = Session("s1", "default", made.home, "default", None, None, "chat-1", web="public+apps")
    if sys.platform == "linux":
        listener = socket.socket(socket.AF_UNIX)
        listener.bind(str(made.settings.run_dir / "gate/proxy.sock"))
        port = None
    else:
        listener = socket.create_server(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    proxy = webproxy.serve([listener], lambda token: session if token in made.tokens else None,
                           app_addresses=lambda: [AppAddress("shop.localhost", 8088, "127.0.0.1")])
    made.tokens = set()
    give = made.broker.open

    def opened(body):
        status, answer = give(body)
        made.tokens.add(answer.get("web_token"))
        return status, answer

    made.broker.open = opened
    made.settings = Settings(made.settings.run_dir, IMAGE, made.settings.install, made.settings.gate_port, port, prefix="t17")
    made.launcher = Launcher(made.settings, slot_wait=0)
    env = made.open()
    monkeypatch.setattr(sandbox_required, "required", lambda: True)
    monkeypatch.setattr(terminal_tool, "_active_environments", {"chat-1": env})
    monkeypatch.setattr(browser_use_sandbox, "_get_or_create_env", lambda task: (env, sandbox_required.BACKEND))
    monkeypatch.setattr(browser_use_sandbox, "_workspace", lambda task: str(made.work / "browser" / (task or "default")))
    made.env = env
    yield made
    env.cleanup()
    left = made.left()
    proxy.close()
    made.broker.stop()
    made.gate.shutdown()
    site.shutdown()
    shutil.rmtree(root)
    assert not left


def go(code: str, **options):
    answer = browser_use_cli.browser_exec(code, task_id=options.pop("task_id", "chat-1"), **options)
    return json.loads(answer["text_summary"] if isinstance(answer, dict) else answer)


def test_a_browser_task_works_and_reaches_nothing_of_the_host(world, monkeypatch):
    secret = world.home / ".env"
    secret.write_text("KEY=host-secret")
    monkeypatch.setenv("SOME_KEY", "from-the-agent")
    first = go("new_tab('http://shop.localhost:8088/')\nwait_for_load()\nprint(page_info()['title'], js('document.body.innerText'))\n"
               "fill_input('#name', 'Ann')\nprint(js(\"document.querySelector('#name').value\"))\n"
               "print(capture_screenshot())\nopen('found.txt', 'w').write('kept')")
    assert first["success"], first
    assert "Shop Hello from the site" in first["output"] and "Ann" in first["output"]
    assert "new, empty browser" in first["browser"]
    workspace = world.work / "browser" / "chat-1"
    assert first["workspace"] == str(workspace) and (workspace / "found.txt").read_text() == "kept"
    assert first["screenshot_path"].startswith(str(workspace)) and Path(first["screenshot_path"]).read_bytes()[:4] == b"\x89PNG"

    second = go("import os, pathlib, platform, subprocess\nprint(page_info()['title'], js('document.cookie'))\n"
                "print(platform.system(), 'some-key', os.environ.get('SOME_KEY'), 'pass', len(os.environ['OMA_PASS']))\n"
                f"print('secret there', pathlib.Path({str(secret)!r}).exists())\n"
                f"goto_url('file://{secret}')\nwait_for_load()\nprint('page', js('document.body.innerText')[:200])\n"
                "goto_url('http://127.0.0.1:8088/')\nwait_for_load()\nprint('loopback', js('document.body.innerText')[:200])")
    assert second["success"] and "browser" not in second, second
    assert "Shop visited=yes" in second["output"] and "Linux some-key None pass 64" in second["output"]
    assert "secret there False" in second["output"]
    assert "host-secret" not in second["output"] and "Hello from the site" not in second["output"]


def test_the_browser_stays_but_keeps_no_pass(world):
    assert go("print(1)")["success"]
    wait_until(lambda: not world.env.is_busy(), timeout=20)
    wait_until(lambda: not world.broker.passes, timeout=20)
    seen = world.env.execute("cat /proc/[0-9]*/cmdline | tr '\\0' ' '")["output"]
    assert "browser_harness.daemon" in seen and "--remote-debugging-port=0" in seen


def test_a_timeout_ends_the_code_but_not_the_browser(world):
    slow = go("new_tab('http://shop.localhost:8088/')\nwait_for_load()\nprint('before')\nimport time\ntime.sleep(60)", timeout_s=8)
    assert not slow["success"] and "before" in slow["output"] and "stopped after 8s" in slow["error"]
    again = go("print(page_info()['title'])")
    assert "Shop" in again["output"] and "browser" not in again


def test_named_sessions_and_subagents_have_their_own_tabs(world):
    go("new_tab('http://shop.localhost:8088/')\nwait_for_load()")
    named = go("print(page_info()); print('cookie', js('document.cookie'))", session="r7")
    assert "Shop" not in named["output"] and "visited" not in named["output"]
    child = go("print(page_info())", task_id="child-1")
    assert "Shop" not in child["output"]
    assert "Shop" in go("print(page_info())")["output"]


def test_a_dead_browser_is_replaced(world):
    go("print(1)")
    world.env.execute("pkill -KILL chrome")
    again = go("new_tab('http://shop.localhost:8088/')\nwait_for_load()\nprint(page_info()['title'])")
    assert "Shop" in again["output"] and "new, empty browser" in again["browser"]


def test_a_picture_of_the_host_is_never_read(world):
    mine = world.home / "private.png"
    mine.write_bytes(b"\x89PNG private")
    answer = go(f"import os\nos.symlink({str(mine)!r}, 'link.png')\nprint({str(mine)!r}, os.path.abspath('link.png'))")
    assert answer["success"] and "screenshot_path" not in answer


def test_without_a_container_nothing_runs(world):
    world.env.cleanup()
    answer = go("print('ran')")
    assert "ran" not in answer.get("output", "") and "error" in answer
