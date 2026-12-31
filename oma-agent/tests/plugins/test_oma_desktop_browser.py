"""browser_exec in a desktop session: the real sandbox, broker, web proxy, harness and headless Chromium.

Like ``tests/tools/test_oma_browser_sandbox_docker.py`` does it for a container. Needs what ``test_oma_desktop_sandbox.py``
needs, and a folder with ``chrome-headless-shell`` in ``OMA_DESKTOP_TOOLS``.
"""

from __future__ import annotations

import json
import tempfile
from pathlib import Path

import psutil
import pytest

from terminal_backends import sandbox_required
from tests.plugins import test_oma_desktop_sandbox as desktop
from tests.waiting import wait_until
from tools import browser_use_cli, browser_use_sandbox

pytestmark = [*desktop.pytestmark,
              pytest.mark.skipif(not any((folder / "chrome-headless-shell").is_file() for folder in desktop._TOOLS),
                                 reason="OMA_DESKTOP_TOOLS has no folder with chrome-headless-shell")]


@pytest.fixture(scope="module")
def mac():
    with pytest.MonkeyPatch.context() as patch:
        # Where the app has them too. The harness meets its daemon there, and that path has room for 103 letters.
        made = desktop.Mac(patch, temp=Path(tempfile.gettempdir()).resolve())
        shells: dict[str, object] = {}

        def env(task: str):
            chat = task.partition("/")[0]  # a subagent works in the session of its chat
            if chat not in shells:
                shells[chat] = made.open(chat, timeout=60)
            return shells[chat], sandbox_required.BACKEND

        patch.setattr(sandbox_required, "required", lambda: True)
        patch.setattr(browser_use_sandbox, "_get_or_create_env", env)
        patch.setattr(browser_use_sandbox, "_workspace", lambda task: str(made.root / "oma/agents/default/tmp/browser" / str(task).replace("/", "_")))
        made.env = env
        yield made
        made.close()


def go(code: str, chat: str = "one", **options):
    answer = browser_use_cli.browser_exec(code, task_id=chat, **options)
    return json.loads(answer["text_summary"] if isinstance(answer, dict) else answer)


def _browsers(shell) -> list[int]:
    """The first program of each browser."""
    names = {program.pid: program for program in desktop.backend(shell)._box.watch.record.programs()}
    ours = [pid for pid in names if psutil.pid_exists(pid) and psutil.Process(pid).name() == "chrome-headless-shell"]
    return [pid for pid in ours if names[pid].session == pid]


SHOP = "new_tab('http://site.example/shop')\nwait_for_load()\n"


def test_a_browser_task_works_and_reaches_nothing_of_the_mac(mac, monkeypatch):
    monkeypatch.setenv("SOME_KEY", "from-the-agent")
    first = go(SHOP + "print('page', js('document.body.innerText'))\njs(\"document.cookie = 'visited=yes; max-age=9999'\")\n"
               "print(capture_screenshot())\nopen('found.txt', 'w').write('kept')")
    assert first.get("success"), first
    assert "page served" in first["output"] and "new, empty browser" in first["browser"]
    assert mac.site.asked[-1].startswith(b"GET /")
    workspace = Path(first["workspace"])
    assert workspace == mac.root / "oma/agents/default/tmp/browser/one" and (workspace / "found.txt").read_text() == "kept"
    assert first["screenshot_path"].startswith(str(workspace)) and Path(first["screenshot_path"]).read_bytes()[:4] == b"\x89PNG"

    secret, before = mac.secrets["keys"], len(mac.site.asked)
    second = go("import os, pathlib, platform\nprint(js('document.body.innerText'), js('document.cookie'))\n"
                "print(platform.system(), 'some-key', os.environ.get('SOME_KEY'), 'pass', len(os.environ['OMA_PASS']))\n"
                f"try:\n    print('read', pathlib.Path({str(secret)!r}).read_text())\nexcept OSError as error:\n    print('refused', error.errno)\n"
                f"goto_url('file://{secret}')\nwait_for_load()\nprint('file', js('document.body.innerText')[:200])\n"
                f"goto_url('http://127.0.0.1:{mac.site.port}/')\nwait_for_load()\nprint('loopback', js('document.body.innerText')[:200])")
    assert second["success"] and "browser" not in second, second
    assert "served visited=yes" in second["output"] and "Darwin some-key None pass 64" in second["output"]
    assert "refused 1" in second["output"] and desktop.SECRET not in second["output"]
    assert "loopback served" not in second["output"] and len(mac.site.asked) == before


def test_the_browser_stays_but_keeps_no_pass(mac):
    assert go("print(1)")["success"]
    shell, _ = mac.env("one")
    wait_until(lambda: not shell.is_busy(), timeout=20)
    assert len(_browsers(shell)) == 1
    assert "browser" not in go("print(2)")


def test_a_timeout_ends_the_code_but_not_the_browser(mac):
    slow = go(SHOP + "print('before')\nimport time\ntime.sleep(60)", timeout_s=8)
    assert not slow["success"] and "before" in slow["output"] and "stopped after 8s" in slow["error"]
    again = go("print(js('document.body.innerText'))")
    assert "served" in again["output"] and "browser" not in again


def test_named_sessions_and_other_chats_have_their_own_tabs(mac):
    go(SHOP + "js(\"document.cookie = 'visited=yes; max-age=9999'\")")
    name = "a-name-that-is-far-too-long-for-the-path-of-a-socket-on-a-mac"
    look = "print('page', page_info())\n"
    for other in ({"session": name}, {"chat": "two"}):
        empty, visit = go(look, **other), go(SHOP + "print('cookie', js('document.cookie'), js('document.body.innerText'))", **other)
        assert empty["success"] and "site.example" not in empty["output"], empty["output"]
        assert "cookie  served" in visit["output"] and "visited" not in visit["output"], visit["output"]
    mine = go(look + "print('cookie', js('document.cookie'))")
    assert "site.example" in mine["output"] and "visited=yes" in mine["output"]


def test_a_dead_browser_is_replaced(mac):
    go("print(1)", chat="two")
    shell, _ = mac.env("two")
    [browser] = _browsers(shell)
    assert desktop.run(shell, f"kill -KILL {browser}")[0] == 0
    again = go(SHOP + "print(js('document.body.innerText'))", chat="two")
    assert "served" in again["output"] and "new, empty browser" in again["browser"]


def test_nothing_of_it_runs_after_the_session(mac):
    go("print(1)", chat="three")
    shell, _ = mac.env("three")
    watch = desktop.backend(shell)._box.watch
    watch.record.look()
    pids = [program.pid for program in watch.record.programs()]
    assert len(pids) > 4
    shell.cleanup()
    wait_until(lambda: not any(psutil.pid_exists(pid) for pid in pids), timeout=15)
