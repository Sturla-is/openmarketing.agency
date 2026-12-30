"""This process's side of ``session/inside.py``: has it start commands in the sandbox, and end them."""

from __future__ import annotations

import json
import os
import queue
import socket
import subprocess
import tempfile
import threading
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from pathlib import Path
from typing import IO

from agent.memory_provider import spawn_context_thread
from plugins.oma_session_sandbox.desktop.relay import Listener, Relay
from plugins.oma_session_sandbox.settings import SandboxError

_START_S = 30.0
_ANSWER_S = 5.0
_END_S = 8.0  # it asks its programs to end, waits a second and forces them


class Running:
    """A command in the sandbox, with what Hermes needs of a ``Popen``."""

    def __init__(self, output: int, listener: Listener | None) -> None:
        self._relay = Relay(output, listener) if listener is not None else None
        self.stdout: IO[str] = os.fdopen(self._relay.output if self._relay else output, "r", encoding="utf-8", errors="replace")
        self.pid = 0
        self.returncode: int | None = None
        self.error: str | None = None
        self.begun, self.done = threading.Event(), threading.Event()

    def end(self, code: int) -> None:
        def then() -> None:
            self.returncode = code
            self.done.set()

        self.begun.set()
        if self._relay is None:
            then()
        else:
            self._relay.ended(then)

    def poll(self) -> int | None:
        return self.returncode if self.done.is_set() else None

    def wait(self, timeout: float | None = None) -> int:
        if not self.done.wait(timeout):
            raise subprocess.TimeoutExpired("a command in the session", timeout or 0)
        assert self.returncode is not None
        return self.returncode

    def kill(self) -> None:
        """The backend asked the sandbox to end the command with all it started. There is no client besides it."""


class Channel:
    def __init__(self, argv: Sequence[str], environment: Mapping[str, str], folder: Path) -> None:
        self._socket, other = socket.socketpair()
        self._sending, self._asking = threading.Lock(), threading.Lock()
        self._commands: dict[str, Running] = {}
        self._answers: queue.SimpleQueue[dict[str, object] | None] = queue.SimpleQueue()
        self._asked = 0
        self._ready, self._closed, self._works = threading.Event(), False, False
        self._said = tempfile.TemporaryFile()  # until the session ends
        try:
            self._process = subprocess.Popen(
                [*argv, str(other.fileno())], pass_fds=[other.fileno()], env=dict(environment), cwd=folder,
                stdin=subprocess.DEVNULL, stdout=self._said, stderr=self._said, start_new_session=True)  # detached-spawn: ok — ends when the channel closes
        except OSError as error:
            self._socket.close()
            raise SandboxError(f"This session's sandbox could not be started: {error.strerror}.") from error
        finally:
            other.close()
        self.pid = self._process.pid  # sandbox-exec becomes the program it starts
        self._reader = spawn_context_thread(self._read, name="oma-session-channel")
        self._reader.start()

    def wait_ready(self) -> None:
        if not self._ready.wait(_START_S) or not self._works:
            self._said.seek(0)
            said = self._said.read(4000).decode(errors="replace").strip().splitlines()
            raise SandboxError(f"This session's sandbox did not start{f': {said[-1][:300]}' if said else '.'}")

    def alive(self) -> bool:
        return not self._closed and self._process.poll() is None and self._reader.is_alive()

    def start(self, command: str, argv: Sequence[str], environment: Mapping[str, str], folder: Path, stdin: int,
              script: str | None, known: Callable[[int], bool], listener: Listener | None = None) -> Running:
        """The command waits until *known* says that its pid is the one of a program of this session. *listener* hears what it
        prints."""
        output, write = os.pipe()
        running = Running(output, listener)
        self._commands[command] = running
        try:
            self._send({"do": "start", "id": command, "argv": argv, "env": dict(environment), "cwd": str(folder),
                        "script": script}, [stdin, write])
        except OSError as error:
            running.stdout.close()
            running.end(-9)
            raise SandboxError("This session's sandbox ended while a command was starting.") from error
        finally:
            os.close(write)
        if not running.begun.wait(_START_S) or not running.pid:
            running.stdout.close()
            if not running.begun.is_set():  # no answer yet: it may still come, and nobody waits for it
                self.end(command)
                self._commands.pop(command, None)
                running.end(-9)
            raise SandboxError(f"A command could not be started in this session's sandbox: {running.error or 'no answer'}.")
        if not known(running.pid):
            running.stdout.close()
            self.end(command)
            raise SandboxError("The system doesn't confirm that this command is closed in, so it did not run.")
        with suppress(OSError):  # then it ends without having run, and the caller hears that
            self._send({"do": "go", "id": command})
        return running

    def end(self, command: str) -> None:
        """End it and all it started. Returns at once."""
        with suppress(OSError):  # it is gone, and everything it started is ended with the session
            self._send({"do": "end", "id": command})

    def commands(self) -> frozenset[str] | None:
        """Which commands run or left something running. None when it doesn't say."""
        with self._asking:
            self._asked += 1
            try:
                self._send({"do": "alive", "n": self._asked})
                while (answer := self._answers.get(timeout=_ANSWER_S)) is not None:
                    if answer.get("n") == self._asked and isinstance(alive := answer.get("alive"), list):
                        return frozenset(str(name) for name in alive)
            except (OSError, queue.Empty):
                pass
            return None

    def close(self) -> bool:
        """End everything in the sandbox and the sandbox. Returns whether its first program has ended."""
        if not self._closed:
            self._closed = True
            with suppress(OSError):
                self._send({"do": "close"})
            with suppress(OSError):
                self._socket.shutdown(socket.SHUT_WR)
        ended = True
        try:
            self._process.wait(_END_S)
        except subprocess.TimeoutExpired:
            ended = False
            with suppress(OSError):  # nobody listens to it any more
                self._socket.shutdown(socket.SHUT_RDWR)
        self._reader.join(_ANSWER_S)
        self._socket.close()
        return ended

    def reap(self) -> None:
        with suppress(subprocess.TimeoutExpired):
            self._process.wait(1)

    def _send(self, words: Mapping[str, object], files: Sequence[int] = ()) -> None:
        body = json.dumps(words).encode()
        with self._sending:
            socket.send_fds(self._socket, [len(body).to_bytes(8, "big")], list(files))
            self._socket.sendall(body)

    def _read(self) -> None:
        with suppress(OSError, ValueError, AttributeError, TypeError), self._socket.makefile("rb") as answers:
            for line in answers:
                self._hear(json.loads(line))
        self._ready.set()
        self._answers.put(None)
        for running in list(self._commands.values()):  # nobody will say how they ended
            running.end(-9)

    def _hear(self, words: dict[str, object]) -> None:
        if "ready" in words:
            self._works = True
            self._ready.set()
        elif "n" in words:
            self._answers.put(words)
        elif (running := self._commands.get(str(words.get("id")))) is None:
            pass
        elif "pid" in words:
            running.pid = int(str(words["pid"]))
            running.begun.set()
        else:
            self._commands.pop(str(words["id"]), None)
            running.error = str(words["error"]) if "error" in words else None
            running.end(int(str(words.get("code", 126))))
