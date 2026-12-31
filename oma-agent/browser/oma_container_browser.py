"""browser_exec's side inside a session container: its Chromium and the harness that runs the agent's code.

``tools/browser_use_sandbox.py`` copies this file into the container, with browser-harness beside it, and runs it there.
So it uses only the standard library and imports nothing from Hermes. Every command takes one JSON argument:

* ``start``    starts Chromium unless it runs; prints ``{"workspace", "started"}``
* ``files``    prints the workspace files the harness will load, for the approval
* ``run``      runs the agent's code (stdin) in the harness
* ``picture``  prints a screenshot the code just made

Chromium and the harness daemon stay between calls and never hold a pass.
"""

from __future__ import annotations

import base64
from collections.abc import Generator
from contextlib import contextmanager, suppress
import fcntl  # windows-footgun: ok — runs only in a Linux container
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request

HERE = Path(__file__).resolve().parent
STATE = HERE.parent  # .oma-browser in the container's home; this file is in a folder of its own there
START_S = 60.0
MAX_FILE = 256 * 1024 + 1  # one more than the approval shows, so a longer file is noticed
MAX_PICTURE = 20 * 1024 * 1024
_DAEMON = ["-m", "browser_harness.daemon"]
_PASS_NAMES = ("OMA_PASS", "OMA_COMMAND")


@contextmanager
def _locked() -> Generator[None]:
    with (STATE / "lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


# --- Chromium
def _launch(name: str, chromium: list[str]) -> None:
    profile, log = STATE / "browsers" / name, STATE / f"{name}.log"
    profile.mkdir(parents=True, exist_ok=True)
    (profile / "DevToolsActivePort").unlink(missing_ok=True)
    argv = [word.replace("{profile}", str(profile)) for word in chromium]
    env = {key: value for key, value in os.environ.items() if key not in _PASS_NAMES}
    with log.open("wb") as out:
        process = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=out, stderr=out, env=env,
                                   start_new_session=True)  # detached-spawn: ok — it ends with the container
    end = time.monotonic() + START_S
    while _devtools(name) is None:
        if process.poll() is not None or time.monotonic() > end:
            process.kill()
            tail = log.read_bytes()[-1500:].decode("utf-8", "replace")
            sys.exit(f"Chromium did not start in the session container. {tail}".strip())
        time.sleep(0.05)


def _devtools(name: str) -> str | None:
    """The address of the Chromium of session *name*, when it answers. A crash leaves the port file behind."""
    try:
        port, path = (STATE / "browsers" / name / "DevToolsActivePort").read_text(encoding="utf-8-sig").split()[:2]
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(f"http://127.0.0.1:{int(port)}/json/version", timeout=3) as answer:
            address = json.load(answer).get("webSocketDebuggerUrl", "")
    except (OSError, ValueError):
        return None
    return f"ws://127.0.0.1:{port}{path}" if address.endswith(path) else None


def _workspace(wanted: str) -> Path:
    """*wanted* in the agent's work folder, or a folder in the container for a session that has no work folder."""
    path = Path(wanted)
    if not os.access(path.parents[1], os.W_OK):
        path = STATE.parent / "browser" / path.name
    path.mkdir(parents=True, exist_ok=True)
    return path


def start(name: str, workspace: str, chromium: list[str]) -> None:
    folder = _workspace(workspace)
    with _locked():
        started = _devtools(name) is None
        if started:
            _stop_daemon(name)
            _launch(name, chromium)
    print(json.dumps({"workspace": str(folder), "started": started}))


# --- the harness
def _meeting_place(name: str) -> tuple[Path, str]:
    """Where the harness and its daemon find each other, and their name there. That is a socket, and a Mac takes at most 103
    letters for its whole path. In a session's home on a Mac there is no room for one, so there it is in the temporary folder."""
    if len(os.fsencode(STATE / "run" / f"bu-{name}.sock")) <= 103:
        return STATE / "run", name
    return Path(tempfile.gettempdir()), hashlib.sha256(name.encode()).hexdigest()[:8]


def _harness_env(name: str) -> dict[str, str]:
    folder, short = _meeting_place(name)
    return {"BU_NAME": short, "BH_HOME": str(STATE / "harness"), "BH_RUNTIME_DIR": str(folder),
            "BH_UPDATE_CHECK": "0", "ANONYMIZED_TELEMETRY": "false"}


def _stop_daemon(name: str) -> None:
    """A daemon keeps the address of the browser it started with, so a new browser needs a new one."""
    folder, short = _meeting_place(name)
    if (folder / f"bu-{short}.pid").exists():
        env = {**_outside_harness(), **_harness_env(name), "PYTHONPATH": str(HERE), "BH_AGENT_WORKSPACE": str(STATE / "none")}
        subprocess.run([sys.executable, "-m", "browser_harness.run", "--reload"], env=env, stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30, check=False)


def _outside_harness() -> dict[str, str]:
    """This environment without what an earlier command exported for the harness."""
    return {name: value for name, value in os.environ.items() if not name.startswith(("BU_", "BH_", "BROWSER_USE_"))}


def _load(file: str):
    spec = importlib.util.spec_from_file_location(f"oma_{file.partition('.')[0]}", HERE / file)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {file}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _daemon_without_pass() -> None:
    """The daemon outlives the command, so it must not keep the command's pass, or the session would never look idle."""
    class Popen(subprocess.Popen):
        def __init__(self, args, *rest, **options):
            if isinstance(args, (list, tuple)) and list(args[-2:]) == _DAEMON:
                env = options.get("env") or os.environ
                options["env"] = {**{key: value for key, value in env.items() if key not in _PASS_NAMES},
                                  "PYTHONPATH": str(HERE)}
            super().__init__(args, *rest, **options)
    subprocess.Popen = Popen  # ty: ignore[invalid-assignment]  # as in harness_launcher.py


def run(name: str, workspace: str, owner: str, call: str, pins: dict[str, str | None] | None) -> None:
    address = _devtools(name)
    if address is None:
        sys.exit("The browser in the session container has stopped. Nothing ran. Run the same code again.")
    (STATE / f"call-{call}").touch()
    env = {**_outside_harness(), **_harness_env(name), "BU_CDP_WS": address, "BH_OWNER": owner,
           "BH_OWNS_BROWSER": "1",  # after half an hour without use the daemon closes the browser
           "BH_AGENT_WORKSPACE": workspace, "BH_TMP_DIR": str(Path(workspace) / "screenshots")}
    os.environ.clear()
    os.environ.update(env)
    os.chdir(workspace)
    _daemon_without_pass()
    sys.argv = ["browser-harness"]
    _load("harness_launcher.py").run(str(HERE / "browser_use_shot.py"), "never", pins)


# --- files for the host
def files(workspace: str, names: list[str]) -> None:
    """The host never opens these itself: a link in the workspace would lead it to one of its own files."""
    folder, found = _workspace(workspace), {}
    for name in names:
        try:
            fd = os.open(folder / name, os.O_RDONLY | os.O_NONBLOCK)
        except FileNotFoundError:
            found[name] = None
            continue
        except OSError as error:
            sys.exit(f"{folder / name} cannot be read ({error.strerror})")
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            sys.exit(f"{folder / name} is not a regular file")
        with open(fd, "rb") as file:
            found[name] = base64.b64encode(file.read(MAX_FILE)).decode()
    print(json.dumps({"workspace": str(folder), "files": found}))


def picture(call: str, paths: list[str]) -> None:
    """The first of *paths* that is a picture file made since the call began: its path, a line end, its bytes."""
    mark = STATE / f"call-{call}"
    try:
        since = mark.stat().st_mtime - 1
    except OSError:
        return
    mark.unlink(missing_ok=True)
    for path in paths:
        with suppress(OSError):
            info = os.stat(path)
            if stat.S_ISREG(info.st_mode) and info.st_mtime >= since and info.st_size <= MAX_PICTURE:
                sys.stdout.buffer.write(path.encode() + b"\n" + Path(path).read_bytes())
                return


if __name__ == "__main__":
    command, options = sys.argv[1], json.loads(sys.argv[2])
    {"start": start, "run": run, "files": files, "picture": picture}[command](**options)
