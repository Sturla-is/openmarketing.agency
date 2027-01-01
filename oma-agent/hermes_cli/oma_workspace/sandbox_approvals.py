"""What sandboxed agents ask the owner for, and the owner's answers::

    GET  /workspace/sandbox/approvals                        {"approvals": [...]}, see ``oma_broker/approvals.py``
    POST /workspace/sandbox/approvals/<id> {"approve": bool}  the approval as it is then, ``running`` when it takes long

The broker keeps and runs the requests. This passes the owner's answer on over its control socket, which no session
container can reach. The Workspace key, which only the Console sends, is checked before any route. Without the sandbox
nothing waits.
"""

from collections.abc import Callable
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import re

from hermes_cli.oma_broker import local_socket
from hermes_cli.oma_broker.protocol import CONTROL_SOCKET, ENV_RUN_DIR

from .errors import WorkspaceError, reply_with

PATH = "/workspace/sandbox/approvals"
_ONE = re.compile(rf"{PATH}/([A-Za-z0-9_-]{{1,64}})")
_MAX_ANSWER = 8 * 1024 * 1024
_LIST_SECONDS = 5.0  # the Console waits 6
_DECIDE_SECONDS = 60.0  # the broker answers within 45 and the Console waits 70
_GONE = "This request doesn't exist any more."


class _Control(HTTPConnection):
    def __init__(self, path: Path, timeout: float) -> None:
        super().__init__("localhost", timeout=timeout)
        self._path = path
        self.extra: dict[str, str] = {}  # what each request needs besides, once it is connected

    def connect(self) -> None:
        place = local_socket.Client(self._path, self.timeout)
        self.sock, self.extra = place.sock, place.headers


def _broker(directory: str, method: str, target: str, body: dict | None, timeout: float) -> dict:
    connection = _Control(Path(directory) / CONTROL_SOCKET, timeout)
    try:
        connection.connect()
        connection.request(method, target, None if body is None else json.dumps(body), connection.extra)
        response = connection.getresponse()
        raw = response.read(_MAX_ANSWER + 1)
        answer = json.loads(raw) if len(raw) <= _MAX_ANSWER else None
    except (FileNotFoundError, ConnectionRefusedError):
        raise WorkspaceError(503, "OMA's sandbox isn't running. Try again in a moment.") from None
    except (OSError, HTTPException, ValueError):
        raise WorkspaceError(503, "OMA's sandbox didn't answer. Reload the page to see whether your answer arrived."
                             if body else "OMA's sandbox didn't answer. Try again in a moment.") from None
    finally:
        connection.close()
    if response.status == 200 and isinstance(answer, dict):
        return answer
    if response.status == 404:
        raise WorkspaceError(404, _GONE)
    if response.status == 409 and isinstance(answer, dict):
        raise WorkspaceError(409, str(answer.get("error")))
    raise WorkspaceError(503, "OMA's sandbox couldn't do this. The reason is in OMA's logs.")


def waiting() -> dict:
    directory = os.environ.get(ENV_RUN_DIR)
    if not directory:
        return {"approvals": []}
    return {"approvals": _broker(directory, "GET", "/v1/approvals", None, _LIST_SECONDS).get("approvals", [])}


def decide(approval_id: str, answer: object) -> dict:
    if not isinstance(answer, dict) or set(answer) != {"approve"} or not isinstance(answer["approve"], bool):
        raise WorkspaceError(422, "Say yes or no to this request.")
    directory = os.environ.get(ENV_RUN_DIR)
    if not directory:
        raise WorkspaceError(404, _GONE)
    return _broker(directory, "POST", f"/v1/approvals/{approval_id}", answer, _DECIDE_SECONDS)


def route(path: str) -> Callable | None:
    if path == PATH:
        return lambda handler: serve(handler, None)
    match = _ONE.fullmatch(path)
    return (lambda handler: serve(handler, match[1])) if match else None


def serve(handler, approval_id: str | None) -> None:
    def answer(approval_id: str) -> dict:
        if handler.headers.get_content_type() != "application/json" or handler.headers.get("Transfer-Encoding"):
            raise WorkspaceError(415, "Answer with JSON and a content length.")
        return decide(approval_id, handler.read_update(1024))

    if handler.command == "GET" and approval_id is None:
        reply_with(handler, waiting)
    elif handler.command == "POST" and approval_id is not None:
        reply_with(handler, lambda: answer(approval_id))
    else:
        handler.reply(405, {"message": "This request isn't supported."})
