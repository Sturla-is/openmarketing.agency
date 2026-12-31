"""The launcher's side of the broker's control socket: sessions and passes."""

from __future__ import annotations

import http.client
import json
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from typing import TYPE_CHECKING

from hermes_cli.oma_broker import local_socket
from plugins.oma_session_sandbox.settings import SandboxError

if TYPE_CHECKING:
    from terminal_backends.session_origin import Origin

_ANSWER_S = 15.0
_RESTART_S = 10.0  # the supervisor brings a crashed broker back within seconds
_AGAIN_S = 0.5  # Hermes repeats a failed command by itself: only the first one waits long
_REMEMBER_S = 60.0
_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
_MAX_ANSWER = 1024 * 1024


class SessionGone(Exception):
    """The broker doesn't know this session: it restarted, which ends every session and pass."""


@dataclass(frozen=True, slots=True)
class Mount:
    path: str
    write: bool


@dataclass(frozen=True, slots=True)
class Opened:
    session: str
    web_token: str = field(repr=False)
    mounts: tuple[Mount, ...]
    apps: bool = False  # Maintenance: its web access includes the installed apps on this computer
    campaign: str | None = None


@dataclass(frozen=True, slots=True)
class Pass:
    id: str
    token: str = field(repr=False)


class _Connection(http.client.HTTPConnection):
    def __init__(self, path: Path) -> None:
        super().__init__("localhost", timeout=_ANSWER_S)
        self._path = path
        self.extra: dict[str, str] = {}  # what each request needs besides, once it is connected

    def connect(self) -> None:
        place = local_socket.Client(self._path, self.timeout)
        self.sock, self.extra = place.sock, place.headers


class Broker:
    def __init__(self, path: Path) -> None:
        self._path = path
        self._missed_at = float("-inf")  # when it last stayed away

    def _send(self, method: str, target: str, body: dict[str, Any] | None) -> tuple[int, dict[str, Any]]:
        connection = _Connection(self._path)
        try:
            data = None if body is None else json.dumps(body).encode()
            connection.connect()
            connection.request(method, target, data, {**({"Content-Type": "application/json"} if data else {}), **connection.extra})
            answer = connection.getresponse()
            raw = answer.read(_MAX_ANSWER + 1)
        finally:
            connection.close()
        try:
            parsed = json.loads(raw) if raw and len(raw) <= _MAX_ANSWER else {}
        except ValueError:
            parsed = {}
        return answer.status, parsed if isinstance(parsed, dict) else {}

    def _call(self, method: str, target: str, body: dict[str, Any] | None = None, *,
              wait: bool = True) -> tuple[int, dict[str, Any]]:
        """Only a refused connection is tried again: nothing was sent then."""
        missed_lately = time.monotonic() - self._missed_at < _REMEMBER_S
        give_up = time.monotonic() + (0 if not wait else _AGAIN_S if missed_lately else _RESTART_S)
        while True:
            try:
                return self._send(method, target, body)
            except (ConnectionRefusedError, FileNotFoundError) as error:
                if time.monotonic() >= give_up:
                    if wait:
                        self._missed_at = time.monotonic()
                    raise SandboxError("OMA's broker is not running, so this session can't run commands. "
                                       "It normally comes back by itself; if not, restart OMA.") from error
                time.sleep(0.1)
            except (OSError, http.client.HTTPException) as error:
                raise SandboxError("OMA's broker did not answer, so this session can't run commands. "
                                   "If it stays like this, restart OMA.") from error

    def open_session(self, origin: Origin, kind: str) -> Opened:
        status, answer = self._call("POST", "/v1/sessions", {
            "profile": origin.profile, "chat_session_id": origin.chat_session_id, "kind": kind, "task_id": origin.task_id})
        if status == 403:
            raise SandboxError(f"The profile {origin.profile!r} is not one of OMA's agents, so it gets no container.")
        if status != 200:
            raise _unexpected("open a session", status, answer)
        try:
            mounts = tuple(Mount(_text(m["path"]), m["write"] is True) for m in answer["mounts"])
            campaign = answer.get("campaign_id")
            return Opened(_identifier(answer["session"]), _identifier(answer["web_token"]), mounts,
                          apps=answer.get("role") == "maintenance",
                          campaign=campaign if isinstance(campaign, str) else None)
        except (KeyError, TypeError, ValueError) as error:
            raise _unexpected("open a session", status, answer) from error

    def knows(self, session: str) -> bool:
        """Whether the session is still open. A broker that restarted knows none."""
        status, answer = self._call("GET", "/v1/sessions", wait=False)
        sessions = answer.get("sessions")
        if status != 200 or not isinstance(sessions, list):
            raise _unexpected("list its sessions", status, answer)
        return session in sessions

    def close_session(self, session: str) -> None:
        self._call("DELETE", f"/v1/sessions/{session}", wait=False)

    def open_pass(self, session: str, origin: Origin) -> Pass:
        status, answer = self._call("POST", "/v1/passes", {
            "session": session, "turn": origin.turn, "task_id": origin.task_id, "subagent": origin.subagent,
            "actor": origin.actor})
        if status in (404, 410):
            raise SessionGone(session)
        if status != 200:
            raise _unexpected("give this command a pass", status, answer)
        try:
            return Pass(_identifier(answer["id"]), _identifier(answer["pass"]))
        except (KeyError, TypeError, ValueError) as error:
            raise _unexpected("give this command a pass", status, answer) from error

    def close_pass(self, pass_id: str) -> None:
        self._call("DELETE", f"/v1/passes/{pass_id}", wait=False)


def _text(value: object) -> str:
    if not isinstance(value, str):
        raise TypeError("not a text")
    return value


def _identifier(value: object) -> str:
    text = _text(value)
    if not _ID.fullmatch(text):
        raise ValueError("not an identifier")
    return text


def _unexpected(what: str, status: int, answer: dict[str, Any]) -> SandboxError:
    detail = answer.get("error")
    return SandboxError(f"OMA's broker did not {what} (answer {status}"
                        f"{f': {detail[:300]}' if isinstance(detail, str) else ''}).")
