"""One desktop session: the container's session, with a sandbox of the system in its place."""

from __future__ import annotations

import re
import shlex
import subprocess
from collections.abc import Sequence
from contextlib import suppress
from contextvars import ContextVar
from functools import partial
from secrets import token_hex
from tempfile import TemporaryFile
from typing import TYPE_CHECKING, Any

from agent.terminal_env_provider import ShellScript
from hermes_cli.oma_broker.protocol import CAMOFOX_PREFIX, PASS_ENV
from plugins.oma_session_sandbox.backend import _KEEP, _PART, Command, SessionBackend
from plugins.oma_session_sandbox.desktop import limits
from plugins.oma_session_sandbox.desktop.box import Box
from plugins.oma_session_sandbox.desktop.channel import Stream
from plugins.oma_session_sandbox.desktop.settings import why
from plugins.oma_session_sandbox.passes import COMMAND_ENV, Keeper
from plugins.oma_session_sandbox.settings import SandboxError

if TYPE_CHECKING:
    from plugins.oma_session_sandbox.desktop.launcher import DesktopLauncher
    from plugins.oma_session_sandbox.desktop.records import Records
    from terminal_backends.session_origin import Origin

_LONG = '__oma_script=$(cat "$1"; echo x); rm -f "$1"; set --; eval "${__oma_script%x}"'
_ASKED: ContextVar[str] = ContextVar("oma_asked", default="")  # what the agent wrote, for the list of running commands

_BACKGROUND = re.compile(r"mkdir -p .+? && \{ set -m; \( nohup bash -lc ")  # Hermes puts this before a background command


def _written(command: str) -> str:
    """What the agent wrote. Only for the list: what runs is *command*, unchanged."""
    if (found := _BACKGROUND.match(command)) is not None:
        with suppress(ValueError, IndexError):  # the agent's own words, which only look the same
            return shlex.split(command[found.end():])[0]
    return command


class DesktopCommand(Command):
    _backend: DesktopBackend

    def held_seconds(self) -> float:
        """The command's limit gets this much longer. Who asks comes with #802: Hermes' wait in ``terminal_backends/environment.py``."""
        return limits.held_seconds(self._backend.records.name(self._command))


class DesktopBackend(SessionBackend):
    handle = DesktopCommand
    _launcher: DesktopLauncher
    _box: Box

    def __init__(self, launcher: DesktopLauncher, origin: Origin, kind: str, *, fixed_origin: bool = False) -> None:
        self._listed: set[str] = set()
        super().__init__(launcher, origin, kind, fixed_origin=fixed_origin)

    @property
    def records(self) -> Records:
        return self._launcher.records

    @property
    def home(self) -> str:
        return str(self._box.home)

    @property
    def scratch(self) -> str:
        return str(self._box.temp)

    @property
    def camofox(self) -> str:
        return f"http://127.0.0.1:{self._box.gate.broker_port}{CAMOFOX_PREFIX}"

    def exec_prefix(self, *, user: str | None = None, interactive: bool = True) -> list[str]:
        """None: OMA couldn't prove that such a program is its own, as nothing here would have started it. See ``open_stream``."""
        return []

    def open_stream(self, argv: Sequence[str], *, stderr: int = subprocess.DEVNULL) -> Stream:
        """A program with open pipes. It gets no pass, and it ends with its caller's ``kill`` or with the session."""
        with self._lock:
            self._need_container()
            box, command = self._box, token_hex(8)
            return box.channel.open(command, argv, box.environment, box.home, errors=stderr == subprocess.PIPE,
                                    known=lambda pid: self._launcher.builder.known(box, command, pid) is not None)

    # --- commands
    def prepare(self, command: str, cwd: str) -> str:
        _ASKED.set(_written(command))
        return super().prepare(command, cwd)

    def _exec(self, container: str, request: ShellScript, values: dict[str, str]) -> Any:
        """``request.login`` changes nothing: a session begins with its whole environment, and the Mac's own profile would
        put the system's programs before the session's."""
        box, command, script = self._box, values[COMMAND_ENV], f"{_KEEP}\n{request.script}"
        argv, long = ["/bin/bash", "-c", script], None
        if len(script.encode("utf-8", "surrogateescape")) > _PART:
            argv, long = ["/bin/bash", "-c", _LONG, "bash", str(box.temp / f".oma-{command}")], script
        listed, who = PASS_ENV in values, self._asks()

        def known(pid: int) -> bool:
            program = self._launcher.builder.known(box, command, pid)
            if program is not None and listed:
                self.records.write(command, program, _ASKED.get(), who, self._opened.campaign)
                self._listed.add(command)  # only now, or it could be taken off the list before it is on it
            return program is not None

        environment = {**box.environment, **values}
        try:
            with TemporaryFile() as source:
                source.write((request.stdin or "").encode("utf-8", "surrogateescape"))
                source.seek(0)
                return box.channel.start(command, argv, environment, box.home, source.fileno(), long, known,
                                         limits.progress(partial(self.records.progress, command)) if listed else None)
        except OSError as error:
            raise SandboxError(f"This command could not be started: {why(error)}.") from error

    def kill(self, command: str) -> None:
        self._box.channel.end(command)

    def close(self) -> None:
        super().close()
        self._unlist(self._listed)

    def _unlist(self, commands: set[str]) -> None:
        for command in list(commands):
            self.records.remove(command)
            self._listed.discard(command)

    # --- the box
    def _box_again(self) -> Box:  # ty: ignore[invalid-method-override]
        self._box.opened = self._opened
        return self._box

    def _replace(self) -> None:
        """The old one goes first: the new one gets its folder, as Hermes has the names of files in it."""
        self._keeper.close()
        self._unlist(self._listed)
        self._box = self._launcher.renew(self._box, self._opened, self._origin)
        self._keeper = self._new_keeper()
        self._outdated = self._stale_gate = False
        self._visited.clear()
        self.recreated = True

    def _new_keeper(self) -> Keeper:
        box = self._box

        def list_ids() -> frozenset[str] | None:
            listed = self._listed.copy()  # one that starts after the question isn't in the answer
            if (alive := box.channel.commands()) is None:
                return None
            alive = frozenset(command for command in alive if not box.watch.let_go(command))
            self._unlist(listed - alive)
            return alive

        return Keeper(list_ids=list_ids, end_pass=self._end_pass, look_at_broker=self._look_at_broker)
