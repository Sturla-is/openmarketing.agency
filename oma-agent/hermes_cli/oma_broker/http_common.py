"""A small, strict HTTP/1.1 reader and writer for the broker's own listeners.

One request per connection, with ``Content-Length`` only. Anything unusual (a repeated header, a folded line, a bare line
break, chunked input, bytes after the body) is refused instead of guessed at, so a gate, a proxy and the broker can never
disagree about where a request ends.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from http import HTTPStatus
import json
import re
import select
import socket
import time

MAX_HEAD = 32 * 1024
MAX_HEADERS = 64
HEAD_SECONDS = 10.0
BODY_SECONDS = 600.0  # the whole body
STALL_SECONDS = 30.0  # without one byte in or out
_PIECE = 256 * 1024
_REQUEST_LINE = re.compile(rb"([A-Z]{1,16}) (/[A-Za-z0-9\-._~%!$&'()*+,;=:@/?\[\]]{0,8191}) HTTP/1\.1")
_HEADER = re.compile(rb"([!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}):[ \t]*([\t\x20-\x7e\x80-\xff]*)")
_LENGTH = re.compile(r"0|[1-9][0-9]{0,14}")
_HEADER_VALUE = re.compile(r"[\t\x20-\x7e]*")
_OWN_HEADERS = frozenset({"connection", "content-length", "transfer-encoding", "keep-alive", "upgrade", "trailer", "te"})


class HttpError(Exception):
    """A request the broker answers with an error status."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


class Gone(Exception):
    """The other side closed the connection or stopped moving."""


@dataclass(frozen=True, slots=True)
class Head:
    method: str
    path: str  # as sent, without the query; percent signs aren't decoded
    query: str
    headers: Mapping[str, str] = field(repr=False)  # lower-case names
    length: int = 0

    def bearer(self) -> str | None:
        scheme, _, token = self.headers.get("authorization", "").partition(" ")
        return token if scheme.lower() == "bearer" else None


def parse_head(raw: bytes) -> Head:
    """The request line and headers in *raw*, without the empty line that ends them."""
    first, *lines = raw.split(b"\r\n")
    if len(lines) > MAX_HEADERS:
        raise HttpError(431, "The request has too many headers.")
    if not (request := _REQUEST_LINE.fullmatch(first)):
        raise HttpError(400, "The request line isn't valid HTTP/1.1.")
    headers: dict[str, str] = {}
    for line in lines:
        if not (match := _HEADER.fullmatch(line)):
            raise HttpError(400, "A header isn't valid.")
        name = match[1].decode("ascii").lower()
        if name in headers:
            raise HttpError(400, f"The header {name} is there twice.")
        headers[name] = match[2].decode("latin-1").strip(" \t")
    if not headers.get("host"):
        raise HttpError(400, "The Host header is missing.")
    if "transfer-encoding" in headers:
        raise HttpError(411, "Send the request with a Content-Length.")
    length = headers.get("content-length", "0")
    if not _LENGTH.fullmatch(length):
        raise HttpError(400, "The Content-Length isn't valid.")
    path, _, query = request[2].decode("ascii").partition("?")
    return Head(request[1].decode("ascii"), path, query, headers, int(length))


class Connection:
    """One accepted connection: read one request, then write one answer."""

    def __init__(self, sock: socket.socket) -> None:
        self.sock = sock
        self._ahead = b""
        self._chunked = False
        self.answered = False

    def _receive(self, ends: float) -> bytes:
        left = min(STALL_SECONDS, ends - time.monotonic())
        if left <= 0:
            raise HttpError(408, "The request took too long.")
        self.sock.settimeout(left)
        try:
            data = self.sock.recv(_PIECE)
        except TimeoutError:
            raise HttpError(408, "The request took too long.") from None
        except OSError:
            raise Gone from None
        if not data:
            raise Gone
        return data

    def read_head(self) -> Head:
        ends, data = time.monotonic() + HEAD_SECONDS, b""
        while (at := data.find(b"\r\n\r\n")) < 0:
            if len(data) > MAX_HEAD:
                raise HttpError(431, "The request's headers are too large.")
            data += self._receive(ends)
        if at > MAX_HEAD:
            raise HttpError(431, "The request's headers are too large.")
        self._ahead = data[at + 4:]
        return parse_head(data[:at])

    def read_body(self, head: Head, limit: int) -> bytes:
        if head.length > limit:
            raise HttpError(413, f"The request is larger than {limit // 1024} KB.")
        if head.headers.get("expect", "").lower() == "100-continue" and len(self._ahead) < head.length:
            self._send(b"HTTP/1.1 100 Continue\r\n\r\n")
        ends, body = time.monotonic() + BODY_SECONDS, bytearray(self._ahead)
        while len(body) < head.length:
            body += self._receive(ends)
        if len(body) > head.length:
            raise HttpError(400, "There are bytes after the request.")
        self._ahead = b""
        return bytes(body)

    def left(self) -> bool:
        """Whether the caller closed the connection, or sent something after its request."""
        try:
            if not hasattr(select, "poll"):  # Windows, where `select` takes a socket of any number
                return bool(select.select([self.sock], [], [], 0)[0])
            look = select.poll()
            look.register(self.sock, select.POLLIN)
            return bool(look.poll(0))
        except (OSError, ValueError):
            return True

    def _send(self, data: bytes) -> None:
        view = memoryview(data)
        try:
            self.sock.settimeout(STALL_SECONDS)
            for at in range(0, len(view), _PIECE):
                self.sock.sendall(view[at:at + _PIECE])
        except OSError:
            raise Gone from None

    def _head(self, status: int, headers: Mapping[str, str]) -> None:
        try:
            phrase = HTTPStatus(status).phrase
        except ValueError:
            phrase = "Answer"
        lines = [f"HTTP/1.1 {int(status)} {phrase}", *(f"{name}: {value}" for name, value in headers.items()),
                 "Connection: close", "Cache-Control: no-store", "X-Content-Type-Options: nosniff"]
        self.answered = True
        self._send("\r\n".join([*lines, "", ""]).encode("latin-1"))

    def send_json(self, status: int, value: object) -> None:
        body = json.dumps(value).encode()
        extra = {"WWW-Authenticate": "Bearer"} if status == 401 else {}
        self._head(status, {"Content-Type": "application/json", "Content-Length": str(len(body)), **extra})
        self._send(body)

    def start(self, status: int, headers: Mapping[str, str]) -> None:
        """Begin an answer sent in pieces. Headers about the connection itself are the broker's own."""
        kept = {name: str(value) for name, value in headers.items() if name.lower() not in _OWN_HEADERS}
        if not all(_HEADER.fullmatch(f"{name}:".encode()) and _HEADER_VALUE.fullmatch(value) for name, value in kept.items()):
            raise HttpError(502, "The answer has a header that can't be passed on.")
        self._chunked = status >= 200 and status not in (204, 304)
        self._head(status, {**kept, **({"Transfer-Encoding": "chunked"} if self._chunked else {})})

    def piece(self, data: bytes) -> None:
        if data and self._chunked:
            self._send(b"%x\r\n%b\r\n" % (len(data), data))

    def end(self) -> None:
        """Only a whole answer gets its end mark, so a cut one is always noticed."""
        if self._chunked:
            self._send(b"0\r\n\r\n")

    def close(self) -> None:
        """Close so that the answer arrives, also when the caller is still sending."""
        try:
            self.sock.shutdown(socket.SHUT_WR)
            ends = time.monotonic() + 2.0
            while (left := ends - time.monotonic()) > 0:
                self.sock.settimeout(left)
                if not self.sock.recv(_PIECE):
                    break
        except OSError:
            pass
        self.sock.close()


def json_object(body: bytes) -> dict:
    """*body* as one JSON object. A repeated name, NaN or text that isn't UTF-8 is refused."""
    def once(pairs: list[tuple[str, object]]) -> dict:
        found = dict(pairs)
        if len(found) != len(pairs):
            raise ValueError
        return found

    def refuse(_: str) -> None:
        raise ValueError

    try:
        value = json.loads(body.decode("utf-8"), object_pairs_hook=once, parse_constant=refuse)
    except (ValueError, RecursionError):
        raise HttpError(400, "The request isn't valid JSON.") from None
    if not isinstance(value, dict):
        raise HttpError(400, "The request isn't a JSON object.")
    return value


def fields(value: dict, required: frozenset[str] | set[str], optional: frozenset[str] | set[str] = frozenset()) -> dict:
    """*value* when it has every required field and none that isn't listed."""
    if missing := required - value.keys():
        raise HttpError(400, f"The request has no {min(missing)}.")
    if value.keys() - required - optional:
        raise HttpError(400, "The request has a field that isn't known.")
    return value
