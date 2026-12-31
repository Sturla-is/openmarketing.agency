"""The ``oma_session`` terminal backend, as Hermes sees it."""

from __future__ import annotations

import hashlib
import logging
import re
import time
from pathlib import Path
from typing import TYPE_CHECKING

from agent.terminal_env_provider import TerminalEnvironment, TerminalEnvironmentProvider
from hermes_cli.oma_broker.protocol import BACKEND
from plugins.oma_session_sandbox.backend import SessionBackend
from plugins.oma_session_sandbox.container import HOME
from plugins.oma_session_sandbox.launcher import Launcher, launcher
from plugins.oma_session_sandbox.settings import SandboxError, read_settings
from plugins.plugin_storage import plugin_data_dir
from terminal_backends.session_origin import current_origin

if TYPE_CHECKING:
    from terminal_backends.session_origin import Origin

logger = logging.getLogger(__name__)

_SCRATCH = "/tmp"  # no-tmp: ok — the container's own
_SHARED_KEY = re.compile(r"(?:.*:)?default|shared:.*|(?:profile|home):[^:]*", re.DOTALL)
_REMEMBER_S = 90 * 24 * 3600


class SessionProvider(TerminalEnvironmentProvider):
    """Commands, code and file tools of one session run in one container, made for it and removed with it.

    * ``is_container`` is False although it is one: Hermes replaces host paths in "container" backends by a default
      folder, and here a work folder has the same path inside and outside.
    * ``supports_streams`` is False: it would move the Agent screen, computer use and the browser in here, and the image
      has no desktop. ``exec_prefix`` works anyway for code that asks for it.
    """

    name = BACKEND
    display_name = "OMA session container"
    is_remote = True
    is_container = False
    skip_container_guards = False  # real work folders are mounted, so dangerous commands still ask
    session_isolated_when_nonpersistent = True
    supports_streams = False
    cache_path_base = None  # host paths stay right
    default_cwd = HOME
    env_description = "a private Linux container (Debian) of this session, with your work folders at their usual paths"

    @property
    def description(self) -> str:
        return "Run every command of a session in its own container. OMA turns this on and off."

    def is_available(self) -> bool:
        """Also true when Docker is down: a command that says why is better than no terminal at all."""
        try:
            self._settings()
        except SandboxError:
            return False
        return True

    def check_requirements(self, config: dict[str, object]) -> bool:
        return True

    def probe(self) -> tuple[str, str]:
        try:
            self._settings()
        except SandboxError as error:
            return "needs_setup", error.reason
        return "ready", ""

    def card_places(self) -> int:
        """How many Kanban cards may run at once. The dispatcher asks before it starts one; the rest wait on the board."""
        try:
            return self._launcher().card_places()
        except SandboxError as error:
            logger.warning("Cards wait: %s", error.reason)
            return 0

    def create_environment(self, *, cwd: str, timeout: int, task_id: str = "default", image: str | None = None,
                           container_config: dict[str, object] | None = None, kind: str | None = None,
                           origin: Origin | None = None, **kwargs: object) -> TerminalEnvironment:
        """*image* and *container_config* come from a profile or a task and are ignored on purpose. OMA's own jobs may
        name their *kind* (``schedule``, ``collector``) and *origin*; every command then runs for that origin."""
        if not task_id or _SHARED_KEY.fullmatch(task_id):
            raise SandboxError("This command belongs to no chat session, so it gets no container and did not run.")
        if task_id == "prompt-backend-probe":  # Hermes only wants to describe the system; ``env_description`` does
            raise SandboxError("The session container starts with the first command.")
        who = origin or current_origin()
        if not who.profile or not who.chat_session_id:
            raise SandboxError("OMA can't tell which agent and chat this command belongs to, so it did not run.")
        kind = kind or ("schedule" if who.turn == "schedule" else "agent")
        return self._open(who, kind, cwd=cwd, timeout=timeout, fixed_origin=origin is not None)

    # --- what OMA Desktop does in another way
    def _settings(self) -> object:
        return read_settings()

    def _launcher(self) -> Launcher:
        return launcher()

    def _open(self, origin: Origin, kind: str, *, cwd: str, timeout: int, fixed_origin: bool) -> TerminalEnvironment:
        return open_environment(self._launcher(), origin, kind, cwd=cwd, timeout=timeout, fixed_origin=fixed_origin)


def open_environment(shared: Launcher, origin: Origin, kind: str, *, cwd: str, timeout: int,
                     fixed_origin: bool = False) -> TerminalEnvironment:
    backend = SessionBackend(shared, origin, kind, fixed_origin=fixed_origin)
    return start_shell(backend, origin, kind, cwd=cwd, timeout=timeout, scratch=_SCRATCH)


def start_shell(backend: SessionBackend, origin: Origin, kind: str, *, cwd: str, timeout: int,
                scratch: str) -> TerminalEnvironment:
    try:
        shell = backend.open(cwd=backend.start_folder(cwd), timeout=timeout, scratch=scratch)
        backend.recreated = kind == "agent" and _seen_before(origin.chat_session_id)
    except BaseException:
        backend.close()
        raise
    backend.ready()
    _attach(shell, backend)
    return shell


def _attach(shell: TerminalEnvironment, backend: SessionBackend) -> None:
    run = shell.execute

    def execute(command: str, cwd: str = "", **options: object) -> dict[str, object]:
        inherited = bool(options.get("allow_cwd_fallback"))  # the session's own folder, not one that this call names
        result = run(command, backend.start_folder(cwd) if inherited else cwd, **options)  # type: ignore[arg-type]
        if inherited and result.get("cwd_observed"):
            backend.visited(str(result["cwd"]))
        # Only the terminal tool sets this, and only it shows the note. File tools leave it for the next command.
        if backend.recreated and options.get("bounded_capture"):
            backend.recreated = False
            result["environment_recreated"] = True
        return result

    shell.execute = execute  # type: ignore[method-assign]
    shell.exec_prefix = backend.exec_prefix  # type: ignore[attr-defined]
    shell.start_folder = backend.start_folder  # type: ignore[attr-defined]  # the file tools ask it too
    shell.is_busy = backend.busy  # type: ignore[attr-defined]
    shell._session_scoped = True  # type: ignore[attr-defined]  # keep it after a turn; it ends with the session


def _seen_before(chat_session_id: str) -> bool:
    """Whether this chat had a container before. Remembers only a hash of its ID, in the profile's plugin data."""
    folder: Path = plugin_data_dir("oma-session-sandbox") / "chats"
    folder.mkdir(mode=0o700, exist_ok=True)
    for old in folder.iterdir():
        if time.time() - old.stat().st_mtime > _REMEMBER_S:
            old.unlink(missing_ok=True)
    mark = folder / hashlib.sha256(chat_session_id.encode()).hexdigest()
    seen = mark.exists()
    mark.touch(mode=0o600)
    return seen
