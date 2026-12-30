"""browser_exec while session sandboxing is on: the agent's Python and Chromium both run in the session's container.

The container is the one the terminal uses, reached through the same environment object. browser-harness isn't in the
image: its pure Python packages are copied in from this Hermes, so their version always matches. Chromium starts empty
and only reaches the web through OMA's web proxy. No profile, cookie, key or browser address of the host goes in, and the
host opens no path the code names: pictures come back as bytes.

``browser/oma_container_browser.py`` is the part that runs inside.
"""

from __future__ import annotations

import base64
import functools
import hashlib
import importlib.util
import io
import json
import logging
import os
from pathlib import Path
import re
from secrets import token_hex
import shlex
import subprocess
import tarfile
import tempfile
from typing import Any

from agent.redact import redact_sensitive_text
from approval.gate import check_execute_code_guard
from browser.exec_workspace import _LISTING_MAX_BYTES, _LOADED_FILES, LoadedFile, UnshowableWorkspaceFile, WorkspaceSnapshot
from browser.launcher import build_chromium_argv
from browser.session_cdp import get_cdp_override_raw
from browser.session_cloud import get_cloud_provider
from hermes_cli.oma_broker.protocol import PROXY_HOST
from hermes_constants import get_default_hermes_root
from terminal_backends import sandbox_required, streams
from terminal_backends.config import plugin_sandbox_home
from terminal_backends.lifecycle import _call_in_flight
from terminal_backends.session_origin import current_origin
from tools import browser_use_cli
from tools.browser_url_policy import evaluate_url_safety
from tools.code_execution_tool import _get_or_create_env
from tools.context import clear_current_thread_interrupt
from tools.registry import tool_error, tool_result
from tools.terminal_tool import _resolve_container_task_id

logger = logging.getLogger(__name__)

# What the harness imports. Compiled speed-ups stay behind: they are built for this computer, and each has a Python twin.
_PACKAGES = ("browser_harness", "cdp_use", "typing_extensions", "websockets")
_COMPILED = {".so", ".pyd", ".dylib", ".pyc"}
_STATE = f"{sandbox_required.HOME}/.oma-browser"
_NOT_THERE = 97
_START_S = 150.0  # a first start waits for an old daemon and Chromium

NOTE = (" The code and its Chromium run in this session's private container. They start signed out, can't use the user's "
        "own browser or saved sign-ins, and end with the container. Files saved in the workspace are kept. For a website "
        "that needs a sign-in, use the Camofox tools.")
SIGNED_IN = ("browser_exec can't use the user's own signed-in browser while session sandboxing is on: its code would get "
             "every sign-in in it. Nothing ran. Use the Camofox tools, which keep their own sign-ins. ")


class _Failed(RuntimeError):
    """The browser in the container can't be used. The text is for the agent."""


def _refusal(code: str, local: bool) -> str | None:
    if local:
        return SIGNED_IN + "For public pages, call browser_exec again without `local`."
    if browser_use_cli._real_profile_consented():
        return SIGNED_IN + "To use browser_exec for public pages, the owner has to turn browser.use_real_profile off."
    if get_cdp_override_raw() or os.environ.get("BU_CDP_URL") or os.environ.get("BU_CDP_WS"):
        return SIGNED_IN + "To use browser_exec for public pages, the owner has to disconnect that browser (/browser disconnect)."
    for url in browser_use_cli._URL_RE.findall(code):
        # Private addresses are the web proxy's to refuse: here ``localhost`` is the container itself.
        if error := evaluate_url_safety(url, auto_local=True):
            return str(error.get("error", "Blocked: unsafe URL"))
    return None


@functools.cache
def _bundle() -> tuple[str, bytes]:
    """``(name, tar)`` of the code for the container; the name changes with the content."""
    root = Path(__file__).resolve().parents[1]
    entries = {name: root / folder / name for folder, name in (
        ("browser", "oma_container_browser.py"), ("browser", "harness_launcher.py"), ("tools", "browser_use_shot.py"))}
    for package in _PACKAGES:
        spec = importlib.util.find_spec(package)
        if spec is None or not spec.origin or not Path(spec.origin).is_file():
            raise _Failed(f"The {package} package is missing from Hermes, so browser_exec can't run. Run `hermes update`.")
        if not spec.submodule_search_locations:
            entries[f"{package}.py"] = Path(spec.origin)
            continue
        folder = Path(spec.origin).parent
        entries |= {str(Path(package) / path.relative_to(folder)): path for path in sorted(folder.rglob("*"))
                    if path.is_file() and path.suffix not in _COMPILED}
    out, digest = io.BytesIO(), hashlib.sha256()
    with tarfile.open(fileobj=out, mode="w:gz", compresslevel=6) as tar:
        for name, path in entries.items():
            data = path.read_bytes()
            digest.update(f"{name}\0{len(data)}\0".encode() + data)
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(data), 0o644
            tar.addfile(info, io.BytesIO(data))
    return f"code-{digest.hexdigest()[:16]}", out.getvalue()


def _state(env: Any) -> str:
    """On OMA Desktop each session has a home of its own."""
    return f"{home}/.oma-browser" if (home := plugin_sandbox_home(env)) else _STATE


def _script(env: Any) -> str:
    return f"{_state(env)}/{_bundle()[0]}/oma_container_browser.py"


def _run_in(env: Any, script: str, *words: str, stdin: bytes | None = None, timeout: float = 60.0):
    try:
        return streams.run_in(env, ["bash", "-c", script, "bash", *words], stdin=stdin, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        raise _Failed("The session container did not answer in time, so nothing ran. Try again.") from exc
    except (OSError, RuntimeError) as exc:
        raise _Failed(f"The browser can't run in the session container, so nothing ran: {exc}") from exc


def _install(env: Any) -> None:
    name, data = _bundle()
    script = ('set -e; umask 077; mkdir -p "$1"; part=$(mktemp -d "$1/part.XXXXXX"); tar -xz -C "$part"; '
              '[ -d "$1/$2" ] || mv "$part" "$1/$2" 2>/dev/null || true; rm -rf "$part"; [ -f "$1/$2/oma_container_browser.py" ]')
    done = _run_in(env, script, _state(env), name, stdin=data)
    if done.returncode:
        raise _Failed("The browser code could not be copied into the session container, so nothing ran. "
                      f"{done.stderr.decode('utf-8', 'replace')[-300:]}".strip())


def _inside(env: Any, command: str, timeout: float = 60.0, **options: Any) -> bytes:
    """One command of ``oma_container_browser.py``. It gets no pass."""
    script = f'[ -f "$1" ] || exit {_NOT_THERE}; exec python3 "$@"'
    for last in (False, True):
        done = _run_in(env, script, _script(env), command, json.dumps(options), timeout=timeout)
        if done.returncode != _NOT_THERE or last:
            break
        _install(env)
    if done.returncode:
        raise _Failed(done.stderr.decode("utf-8", "replace").strip()[-1500:]
                      or f"The browser in the session container failed (exit {done.returncode}), so nothing ran.")
    return done.stdout


def _workspace(task_id: str | None) -> str:
    """In the agent's work folder, which has the same path in the container (``mounts_for`` in the broker's sessions)."""
    task = browser_use_cli._TASK_ID_SAFE_RE.sub("_", task_id or "default")[:80].lstrip(".") or "default"
    return str(get_default_hermes_root() / "oma" / "agents" / current_origin().profile / "tmp" / "browser" / task)


def _approve(env: Any, code: str, workspace: str) -> tuple[str | None, dict[str, str | None] | None]:
    """``(refusal, digests of the workspace files that were shown)``, like ``browser_use_cli._exec_refusal``."""
    shown: WorkspaceSnapshot | None = None

    def script() -> str:
        nonlocal shown
        found = json.loads(_inside(env, "files", workspace=workspace, names=[name for name, _ in _LOADED_FILES]))
        raw = {name: None if data is None else base64.b64decode(data) for name, data in found["files"].items()}
        if any(data is not None and len(data) > _LISTING_MAX_BYTES for data in raw.values()):
            raise UnshowableWorkspaceFile("a workspace file is too large")
        shown = WorkspaceSnapshot(tuple(LoadedFile(Path(found["workspace"]) / name, role, raw[name])
                                        for name, role in _LOADED_FILES))
        return code + shown.listing()

    try:
        guard = check_execute_code_guard(script, sandbox_required.BACKEND, tool="browser_exec", contained=True)
    except UnshowableWorkspaceFile as exc:
        return tool_error(f"browser_exec was not run: {exc}, so the approval could not show everything this call would "
                          "run. Remove or fix that file and retry."), None
    if not guard.get("approved", False):
        return tool_error(guard.get("message") or "browser_exec blocked by approval guard.",
                          user_summary=guard.get("user_summary")), None
    if guard.get("user_approved"):
        clear_current_thread_interrupt()
    reviewed = shown is not None and (guard.get("user_approved") or guard.get("smart_approved"))
    return None, (shown.digests() if reviewed else None)


def _chromium(env: Any) -> list[str]:
    # Only the container's own loopback goes past the proxy. Chromium would also keep ``<app>.localhost`` to itself,
    # which is how Maintenance reaches an app.
    web = ["--proxy-bypass-list=<-loopback>;localhost;127.0.0.1;[::1]"]
    if getattr(env, "chromium_has_proxy", None) is not True:
        web.insert(0, f"--proxy-server=http://{PROXY_HOST}")
    return build_chromium_argv("chromium", "{profile}", packaged=True, headed=False, sandbox_bypass=False, extra_args=web)


def browser_exec(code: str, session: str, timeout: int, task_id: str | None, local: bool) -> Any:
    if refusal := _refusal(code, local):
        return tool_error(refusal)
    try:
        env, _ = _get_or_create_env(task_id or "default")
        with _call_in_flight(_resolve_container_task_id(task_id or "default")):
            return _exec(env, code, session, timeout, task_id)
    except RuntimeError as exc:  # no container, or nothing usable in it: never a reason to run on the host
        logger.info("browser_exec did not run in the session container: %s", exc)
        return tool_error(str(exc))


def _exec(env: Any, code: str, session: str, timeout: int, task_id: str | None) -> Any:
    refusal, pins = _approve(env, code, _workspace(task_id))
    if refusal:
        return refusal
    name, call = session or "default", token_hex(8)
    ready = json.loads(_inside(env, "start", timeout=_START_S, name=name, workspace=_workspace(task_id), chromium=_chromium(env)))
    options = {"name": name, "workspace": ready["workspace"], "owner": task_id or "default", "call": call, "pins": pins}
    # The same way in as a terminal command: it gets a pass, and a timeout or a stop ends it in the container too.
    done = env.execute(shlex.join(["python3", "-u", _script(env), "run", json.dumps(options)]), cwd="/", timeout=timeout,
                       stdin_data=code)
    output = str(done.get("output") or "")
    result: dict[str, Any] = {"success": done["returncode"] == 0, "exit_code": done["returncode"],
                              "output": redact_sensitive_text(output, force=True), "workspace": ready["workspace"]}
    if session:
        result["session"] = session
    if ready["started"]:
        result["browser"] = "This call started a new, empty browser: tabs and sign-ins of an earlier one are gone."
        if get_cloud_provider() is not None:
            result["browser"] += " The cloud browser in the settings isn't used while session sandboxing is on."
    if done.get("hermes_timed_out"):
        result["error"] = (f"The code was stopped after {timeout}s. The browser is still open and files in the workspace are "
                           "kept: use a larger timeout_s or split the work into several calls.")
    return _with_picture(env, result, output, call)


def _with_picture(env: Any, result: dict[str, Any], output: str, call: str) -> Any:
    # The workspace's own path may have a space, as in a Mac's "Application Support". The pattern for any path stops there.
    picture = re.compile(rf"{re.escape(result['workspace'])}/[^\s\"']+?\.(?:png|jpe?g|webp)|{browser_use_cli._IMAGE_PATH_RE.pattern}", re.IGNORECASE)
    paths = list(dict.fromkeys(reversed([found[0] for found in picture.finditer(output)])))[:5]
    if not paths:
        return tool_result(result)
    try:
        path, _, data = _inside(env, "picture", call=call, paths=paths).partition(b"\n")
    except _Failed as exc:
        logger.debug("no screenshot from the session container: %s", exc)
        return tool_result(result)
    if not data:
        return tool_result(result)
    result["screenshot_path"] = path.decode("utf-8", "replace")
    with tempfile.NamedTemporaryFile(suffix=".png") as copy:
        copy.write(data)
        copy.flush()
        native = browser_use_cli._native_screenshot_result(result, copy.name)
    if native is None:
        return tool_result(result)
    native["meta"]["screenshot_path"] = result["screenshot_path"]
    return native
