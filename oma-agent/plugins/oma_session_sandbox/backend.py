"""One session: its container, and every command that runs in it."""

from __future__ import annotations

import logging
import subprocess
import threading
import time
from secrets import token_hex
from tempfile import TemporaryFile
from typing import IO, TYPE_CHECKING

from agent.terminal_env_provider import ProcessHandle, ScriptBackend, ShellScript
from hermes_cli.oma_broker.protocol import PASS_ENV
from plugins.oma_session_sandbox.broker import Opened, Pass, SessionGone
from plugins.oma_session_sandbox.container import HOME, Box, client_environment
from plugins.oma_session_sandbox.docker_cli import DockerError
from plugins.oma_session_sandbox.launcher import Launcher
from plugins.oma_session_sandbox.passes import COMMAND_ENV, LIST_IDS, Keeper, kill_script
from plugins.oma_session_sandbox.settings import SandboxError
from terminal_backends.session_origin import current_origin

if TYPE_CHECKING:
    from terminal_backends.session_origin import Origin

logger = logging.getLogger(__name__)

_QUIET_S = 20.0  # look whether the container still runs before a command that comes after a pause
_WORDS = (PASS_ENV, COMMAND_ENV)
_PART = 100_000  # Linux takes at most 128 KiB in one argument

# Hermes restores the exports of the session's earlier commands before each command, old passes among them. So the
# script first puts this command's own values aside, and ``prepare`` exports them again after that.
_KEEP = " ".join(f'__oma_{name}="${{{name}-}}"' for name in _WORDS)
_RESTORE = "; ".join(f'if [ -n "$__oma_{name}" ]; then export {name}="$__oma_{name}"; else unset {name}; fi'
                     for name in _WORDS)


class Command:
    """A running ``docker exec``. Ending the client alone would leave the command running, so ``kill`` ends both."""

    def __init__(self, client: subprocess.Popen[str], backend: SessionBackend, command: str) -> None:
        self._client, self._backend, self._command = client, backend, command
        self._reported = False

    @property
    def stdout(self) -> IO[str] | None:
        return self._client.stdout

    @property
    def pid(self) -> int:
        return self._client.pid

    @property
    def returncode(self) -> int | None:
        return self._client.returncode

    def poll(self) -> int | None:
        return self._report(self._client.poll())

    def wait(self, timeout: float | None = None) -> int:
        code = self._client.wait(timeout)
        self._report(code)
        return code

    def kill(self) -> None:
        self._backend.kill(self._command)
        self._client.kill()

    def _report(self, code: int | None) -> int | None:
        if code is not None and not self._reported:
            self._reported = True
            self._backend.ended(code)
        return code


class SessionBackend(ScriptBackend):
    def __init__(self, launcher: Launcher, origin: Origin, kind: str, *, fixed_origin: bool = False) -> None:
        self._launcher, self._origin, self._kind = launcher, origin, kind
        self._fixed_origin = fixed_origin
        self._lock = threading.RLock()
        self._closed = self._ready = self._doubt = False
        self.recreated = False  # the next command has to say that this is a new container
        self._slot = launcher.slot()
        try:
            self._opened: Opened = launcher.open(origin, kind)
            try:
                self._box = launcher.build(self._opened, origin)
            except BaseException:
                self._close_session()
                raise
        except BaseException:
            self._slot.release()
            raise
        self._used = time.monotonic()
        self._keeper = self._new_keeper()

    # --- what the environment needs to know
    @property
    def mounts(self) -> tuple[str, ...]:
        """Host folders the container has, the work folder first."""
        return tuple(mount.path for mount in self._opened.mounts)

    def ready(self) -> None:
        """Hermes' own setup is done: from now on commands get passes."""
        self._ready = True

    def busy(self) -> bool:
        return self._keeper.busy()

    def exec_prefix(self, *, user: str | None = None, interactive: bool = True) -> list[str]:
        """For a program with open pipes. It gets no pass and nobody ends it but its caller."""
        with self._lock:
            self._need_container()
            return [self._launcher.docker.executable, "exec", "--workdir", HOME, *(["-i"] if interactive else []),
                    self._box.session]

    # --- ScriptBackend
    def prepare(self, command: str, cwd: str) -> str:
        return f"{_RESTORE}\n{command}"

    def start(self, request: ShellScript) -> ProcessHandle:
        command = token_hex(8)
        with self._lock:
            self._need_container()
            granted = self._pass()
            box = self._box
            self._used = time.monotonic()
            values = {COMMAND_ENV: command}
            if granted is not None:
                values[PASS_ENV] = granted.token
            try:
                client = self._exec(box.session, request, values)
            except OSError as error:
                self._end_pass(granted.id if granted else None)
                raise SandboxError(f"Docker's command could not be started: {error.strerror}.") from error
            self._keeper.add(command, granted.id if granted else None, lambda: client.poll() is not None)
        return Command(client, self, command)

    def _exec(self, container: str, request: ShellScript, values: dict[str, str]) -> subprocess.Popen[str]:
        script = f"{_KEEP}\n{request.script}"
        shell = ["bash", *(["-l"] if request.login else []), "-c"]
        if len(script.encode("utf-8", "surrogateescape")) > _PART:
            parts = [script[at:at + _PART // 4] for at in range(0, len(script), _PART // 4)]
            shell += ["__oma_script=$(printf %s \"$@\"; echo x); set --; eval \"${__oma_script%x}\"", "bash", *parts]
        else:
            shell.append(script)
        argv = [self._launcher.docker.executable, "exec", "--workdir", HOME, *(["-i"] if request.stdin is not None else []),
                *(word for name in values for word in ("--env", name)), container, *shell]
        if request.stdin is None:
            return _popen(argv, subprocess.DEVNULL, values)
        with TemporaryFile() as source:
            source.write(request.stdin.encode("utf-8", "surrogateescape"))
            source.seek(0)
            return _popen(argv, source, values)

    def close(self) -> None:
        """End the session. Safe to repeat; when Docker fails, calling it again tries again."""
        with self._lock:
            if self._closed:
                return
            self._keeper.close()
            self._close_session()
            self._launcher.remove(self._box)
            self._slot.release()
            self._closed = True

    # --- commands
    def kill(self, command: str) -> None:
        """Doesn't wait, and goes on when this process ends right after."""
        try:
            subprocess.Popen(
                [self._launcher.docker.executable, "exec", self._box.session, "bash", "-c", kill_script(command)],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                start_new_session=True)  # detached-spawn: ok — ends by itself after two seconds
        except (OSError, SandboxError) as error:
            logger.warning("A command in %s could not be stopped: %s", self._box.session, error)

    def ended(self, code: int) -> None:
        self._used = time.monotonic()
        if code:  # any failure could be the container's end, and a look costs little
            self._doubt = True
        self._keeper.look()

    def _pass(self) -> Pass | None:
        """A fresh pass, or None for Hermes' own housekeeping outside this session's profile."""
        if not self._ready:
            return None
        origin = self._origin if self._fixed_origin else current_origin()
        if origin.profile != self._origin.profile or not origin.chat_session_id:
            return None
        for _ in range(2):
            try:
                return self._launcher.broker.open_pass(self._opened.session, origin)
            except SessionGone:
                self._reopen()
        raise SandboxError("OMA's broker keeps ending this session, so it can't run commands. Restart OMA.")

    def _end_pass(self, pass_id: str | None) -> None:
        if pass_id is None:
            return
        try:
            self._launcher.broker.close_pass(pass_id)
        except SandboxError:
            logger.debug("a pass outlived its command: the broker is down, which ends it too")

    def _reopen(self) -> None:
        """The broker restarted. The container stays, unless it has folders the agent may no longer have. The gate is
        replaced, because the session has a new web token."""
        before = self._opened
        self._opened = self._launcher.open(self._origin, self._kind)
        now = {(mount.path, mount.write) for mount in self._opened.mounts}
        if any((mount.path, mount.write) not in now for mount in before.mounts):
            self._replace()
        else:
            self._renew_gate(Box(self._box.name, self._opened))

    # --- container
    def _need_container(self) -> None:
        if self._closed:
            raise SandboxError("This session's container was removed. The next command gets a new one.")
        if not self._doubt and time.monotonic() - self._used < _QUIET_S:
            return
        session, gate = self._launcher.builder.running(self._box)
        if not session:
            self._replace()
        elif not gate:
            self._renew_gate(self._box)
        self._doubt = False

    def _renew_gate(self, box: Box) -> None:
        self._box, self._doubt = box, True  # until the new one works
        self._launcher.builder.renew_gate(box, self._origin)
        self._doubt = False

    def _replace(self) -> None:
        self._keeper.close()
        old = self._box
        self._box = self._launcher.build(self._opened, self._origin)
        self._keeper = self._new_keeper()
        self.recreated = True
        try:
            self._launcher.remove(old)
        except SandboxError as error:
            logger.warning("An old session container is still there: %s", error)

    def _new_keeper(self) -> Keeper:
        box = self._box

        def list_ids() -> frozenset[str] | None:
            try:
                answer = self._launcher.docker.run("exec", box.session, "bash", "-c", LIST_IDS)
            except DockerError as error:
                return frozenset() if error.gone else None
            except SandboxError:
                return None
            return frozenset(line.partition("=")[2] for line in answer.splitlines())

        return Keeper(list_ids=list_ids, end_pass=self._end_pass)

    def _close_session(self) -> None:
        try:
            self._launcher.broker.close_session(self._opened.session)
        except SandboxError:
            logger.debug("the broker is down, so its sessions ended already")


def _popen(argv: list[str], source: IO[bytes] | int, values: dict[str, str]) -> subprocess.Popen[str]:
    return subprocess.Popen(argv, stdin=source, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, encoding="utf-8", errors="replace", env=client_environment(values))
