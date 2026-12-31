"""The ``oma_session`` terminal backend of OMA Desktop, as Hermes sees it."""

from __future__ import annotations

from typing import TYPE_CHECKING

from agent.terminal_env_provider import TerminalEnvironment
from plugins.oma_session_sandbox.desktop.backend import DesktopBackend
from plugins.oma_session_sandbox.desktop.launcher import DesktopLauncher, launcher
from plugins.oma_session_sandbox.desktop.settings import DesktopSettings, read_settings
from plugins.oma_session_sandbox.provider import SessionProvider, start_shell

if TYPE_CHECKING:
    from terminal_backends.session_origin import Origin


class DesktopProvider(SessionProvider):
    display_name = "OMA session sandbox"
    default_cwd = "/"  # no session can work there, so each starts in its own work folder
    env_description = ("a private sandbox of this session on the user's Mac (macOS: bash 3.2 and BSD tools such as sed, date "
                       "and grep), with your work folders at their usual paths. Put temporary files in $TMPDIR: /tmp is closed, "  # no-tmp: ok — it is closed
                       "so a here-document (<<) only works while you are in a folder that you can write to. For Node and "
                       "git, cd to a work folder first: they fail in the folders around it. Also closed are the user's own "
                       "files, programs and network. A server can only listen on 127.0.0.1, on the "
                       "ports $OMA_LOCAL_PORTS (as in 20000-20015); port 0 gets a free one of these")

    @property
    def description(self) -> str:
        return "Run every command of a session in a sandbox of its own. OMA turns this on and off."

    def _settings(self) -> DesktopSettings:
        return read_settings()

    def _launcher(self) -> DesktopLauncher:
        return launcher()

    def _open(self, origin: Origin, kind: str, *, cwd: str, timeout: int, fixed_origin: bool) -> TerminalEnvironment:
        backend = DesktopBackend(self._launcher(), origin, kind, fixed_origin=fixed_origin)
        shell = start_shell(backend, origin, kind, cwd=cwd, timeout=timeout, scratch=backend.scratch)
        shell._hermes_sandbox_home = backend.home  # ty: ignore[unresolved-attribute]  # each session has its own
        shell.open_stream = backend.open_stream  # ty: ignore[unresolved-attribute]
        # At a command's hard limit Hermes also ends whatever has its number. Here that is a number of the Mac and not of a
        # child of ours, so by then it can be another program's. The usual way ends only what the session's record proves.
        shell._kill_spawned_tree = shell._kill_process  # ty: ignore[unresolved-attribute]
        shell.chromium_has_proxy = True  # ty: ignore[unresolved-attribute]  # ``chromium`` there brings its own way to the web
        return shell
