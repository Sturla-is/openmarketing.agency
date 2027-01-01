"""The web proxy: gives session containers the public web and nothing else.

``serve(sockets, session_for_web_token, app_addresses=...)`` runs it beside the broker's other listeners, on its own
thread, and returns a ``WebProxy`` to stop it with.

Each connection carries one request: ``CONNECT host:port`` or ``GET http://host/path``. The web token in
``Proxy-Authorization`` names the session, and ``Session.web`` decides. A name is looked up once, every address in the
answer must be public, and the connection goes to a checked address, so a second DNS answer can't change the target.
Plain HTTP requests are parsed and written again, one per connection, so nothing can hide a second request in the first.

A campaign's session also reaches the campaign's own app copy, as ``http://<campaign>-app:<port>``, while it runs. The host
service says where that is. Every other name or address on this machine stays refused.

Camofox, the agents' shared browser, uses it too, as the one session ``BROWSER``: its container has no other way out. So a
private address in a frame, a script or a redirect of a page is refused here like any other.

Only refusals are logged, with session, host and port. Paths, headers, contents and tokens never are.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
from collections.abc import Awaitable, Callable, Iterable, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from ipaddress import ip_address
import logging
from pathlib import Path
import re
import socket
import sys
import threading
from typing import TypeVar

from . import host_client
from .addresses import Address, AppAddress, HostRefused, OwnAddresses, parse_answers, parse_host, refusal
from .protocol import Session

logger = logging.getLogger(__name__)

# The web's own ports and their usual alternatives. Package registries, git hosts and APIs all use 443. A list of allowed
# ports also refuses what a hijacked session would be used for: mail (25, 465, 587), SSH, databases, IRC, remote desktops.
PORTS = frozenset({80, 443, 8000, 8008, 8080, 8443, 8880, 8888})

#: What ``session_for_web_token`` gives for Camofox's token.
BROWSER = Session("camofox", "camofox", Path("/"), "default", None, None, "camofox")
BROWSER_PORTS = 1024  # and up, besides PORTS: some sites use odd ports, and a page can't speak anything but the web's protocols

MAX_HEAD = 64 * 1024  # request or response line with all headers
MAX_HEADERS = 200
CHUNK = 64 * 1024
MAX_ADDRESSES = 6  # tried per host, one after the other

SESSION_CONNECTIONS = 128  # uv and pnpm open 50 to 64 at once
BROWSER_CONNECTIONS = 512  # every agent's tabs together
SESSION_LOOKUPS = 8
TOTAL_CONNECTIONS = 1024
WAITING_CONNECTIONS = 256  # connections that haven't sent a valid token yet

HEAD_TIMEOUT = 15.0
LOOKUP_TIMEOUT = 10.0
CONNECT_TIMEOUT = 10.0
IDLE_TIMEOUT = 300.0
HALF_CLOSED_TIMEOUT = 60.0
CLOSE_TIMEOUT = 30.0
CHECK_SESSIONS = 5.0
REFRESH_ADDRESS, RETRY_ADDRESS = 600.0, 60.0

_TOKEN = r"[!#$%&'*+.^_`|~0-9A-Za-z-]+"
_TEXT = r"[\t\x20-\x7e\x80-\xff]*"
_HOST = r"\[[0-9A-Fa-f:.]+\]|[^\[\]:/?#@%\\]{1,255}"
_REQUEST_LINE = re.compile(rf"({_TOKEN}) ([\x21-\x7e\x80-\xff]+) HTTP/1\.([01])")
_STATUS_LINE = re.compile(rf"HTTP/1\.[01] ([1-5][0-9][0-9])(?: ({_TEXT}))?")
_HEADER = re.compile(rf"({_TOKEN}):({_TEXT})")
_AUTHORITY = re.compile(rf"({_HOST}):([0-9]{{1,5}})")
_HTTP_URL = re.compile(rf"(?i:http)://({_HOST})(?::([0-9]{{1,5}}))?((?:[/?][^#]*)?)")
_CHUNK_SIZE = re.compile(rb"([0-9A-Fa-f]{1,15})[ \t]*(?:;[\t\x20-\x7e\x80-\xff]*)?\r\n")

_HOP_BY_HOP = frozenset({"connection", "keep-alive", "proxy-connection", "proxy-authorization", "proxy-authenticate",
                         "proxy-authentication-info", "te", "trailer", "transfer-encoding", "upgrade", "content-length"})
_CHUNKED, _UNTIL_CLOSE = -1, -2  # body lengths that aren't a number of bytes

Headers = list[tuple[str, str]]
_T = TypeVar("_T")
SessionLookup = Callable[[str], Session | None]


class _Refusal(Exception):
    """An answer from the proxy itself. ``title`` goes in the status line, the only part some programs show."""

    def __init__(self, status: int, title: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.title = title


class _Idle(Exception):
    """No bytes moved in either direction for too long."""


@dataclass(slots=True)
class _Target:
    host: str  # as written, lower case
    port: int
    path: str | None = None  # None for a tunnel


@dataclass(slots=True)
class _Request:
    method: str
    version: str
    headers: Headers
    target: str


@dataclass(slots=True, eq=False)
class _Connection:
    reader: asyncio.StreamReader
    writer: asyncio.StreamWriter
    task: asyncio.Task[None] = field(init=False)
    token: str = field(default="", repr=False)
    session: Session | None = None
    answered: bool = False  # part of an answer is out, so an error can only cut the connection


@dataclass(slots=True)
class _Lookups:
    """The name lookups of one session."""

    running: int = 0
    places: asyncio.Semaphore = field(default_factory=lambda: asyncio.Semaphore(SESSION_LOOKUPS))


class _Flow:
    """When bytes last moved on a connection."""

    def __init__(self) -> None:
        self._clock = asyncio.get_running_loop().time
        self.half_closed = False
        self.moved()

    def moved(self) -> None:
        self._last = self._clock()

    def left(self) -> float:
        limit = HALF_CLOSED_TIMEOUT if self.half_closed else IDLE_TIMEOUT
        return self._last + limit - self._clock()

    async def run(self, *needed: Awaitable[None], also: Sequence[Awaitable[None]] = ()) -> None:
        """Wait for ``needed`` while bytes move. ``also`` runs beside them and is stopped with them."""
        required = {asyncio.ensure_future(item) for item in needed}
        tasks = required | {asyncio.ensure_future(item) for item in also}
        running = set(tasks)
        try:
            while required & running:
                done, running = await asyncio.wait(running, timeout=max(self.left(), 0.01),
                                                   return_when=asyncio.FIRST_COMPLETED)
                for task in done:
                    task.result()
                if not done and self.left() <= 0:
                    raise _Idle
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


def serve(sockets: Sequence[socket.socket], session_for_web_token: SessionLookup, *,
          app_addresses: Callable[[], Iterable[AppAddress]] = tuple,
          app_copy: Callable[[str], Iterable[AppAddress]] = host_client.app_copy) -> WebProxy:
    """Start the proxy on its own thread and return once it accepts connections.

    ``sockets`` are bound stream sockets, Unix or TCP. The proxy listens on them, owns them and closes them; the caller
    sets the mode of a Unix socket's file and removes it.

    ``session_for_web_token(token)`` gives the live session or None. It is called from the proxy's thread, for each request
    and every few seconds for open connections, so it must be quick and safe to call from another thread. A connection
    ends soon after its session does; ``WebProxy.end_session`` ends it at once.

    ``app_addresses()`` lists the app and Traefik addresses ``public+apps`` sessions may use. It is called on a worker
    thread for each of their requests, so an app installed later works without a restart. ``app_copy(campaign)`` does the same
    for a campaign's running app copy, and is asked only about the session's own campaign.
    """
    return WebProxy(sockets, session_for_web_token, app_addresses, app_copy)


class WebProxy:
    """A running proxy. Every method may be called from any thread."""

    def __init__(self, sockets: Sequence[socket.socket], session_for_web_token: SessionLookup,
                 app_addresses: Callable[[], Iterable[AppAddress]], app_copy: Callable[[str], Iterable[AppAddress]]) -> None:
        self._proxy = _Proxy(session_for_web_token, app_addresses, app_copy)
        started: Future[asyncio.AbstractEventLoop] = Future()
        self._thread = threading.Thread(target=self._run, args=(sockets, started), name="oma-web-proxy", daemon=True)
        self._thread.start()
        self._loop = started.result()

    def _run(self, sockets: Sequence[socket.socket], started: Future) -> None:
        try:
            # Windows' usual loop can't watch a listening socket by itself, which `run` needs at its end.
            asyncio.run(self._proxy.run(sockets, started),
                        loop_factory=asyncio.SelectorEventLoop if sys.platform == "win32" else None)
        except BaseException as error:
            if started.done():
                logger.exception("The web proxy stopped")
            else:
                started.set_exception(error)

    @property
    def alive(self) -> bool:
        return self._thread.is_alive()

    def end_session(self, session_id: str) -> None:
        """Cut the session's connections."""
        self._call(self._proxy.end_session, session_id)

    def close(self, timeout: float = 10.0) -> None:
        """Stop listening, cut every connection and wait for the thread. Safe to call twice."""
        self._call(self._proxy.stop.set)
        self._thread.join(timeout)

    def _call(self, function: Callable, *args: object) -> None:
        try:
            self._loop.call_soon_threadsafe(function, *args)
        except RuntimeError:  # the loop is closed: nothing left to end
            pass


class _Proxy:
    """Everything that runs on the proxy's own event loop."""

    def __init__(self, session_for_web_token: SessionLookup, app_addresses: Callable[[], Iterable[AppAddress]],
                 app_copy: Callable[[str], Iterable[AppAddress]]) -> None:
        self._session_for_web_token = session_for_web_token
        self._app_addresses, self._app_copy = app_addresses, app_copy
        self._own = OwnAddresses()
        self._own_known = asyncio.Event()  # the first question about the public address is over
        self._threads = ThreadPoolExecutor(32, thread_name_prefix="oma-web-proxy")
        self._waiting: dict[_Connection, None] = {}  # oldest first
        self._active: dict[_Connection, Session] = {}
        self._lookups: dict[str, _Lookups] = {}
        self.stop = asyncio.Event()

    async def run(self, sockets: Sequence[socket.socket], started: Future) -> None:
        self._total = _connection_budget()
        servers, helpers = [], []
        try:
            for item in sockets:
                start = asyncio.start_server if item.family == socket.AF_INET else asyncio.start_unix_server
                servers.append(await start(self._accepted, sock=item, limit=MAX_HEAD))
            helpers = [asyncio.create_task(self._watch_sessions()), asyncio.create_task(self._watch_public_address())]
            started.set_result(asyncio.get_running_loop())
            await self.stop.wait()
        finally:
            # Closing a server at once leaks a connection it has accepted but not handed over yet. So stop accepting, give
            # those the few steps they need to reach ``_accepted``, and close then.
            for item in sockets:
                asyncio.get_running_loop().remove_reader(item)
            for _ in range(5):
                await asyncio.sleep(0)
            for server in servers:
                server.close()
            for item in sockets:
                item.close()
            tasks = [*helpers, *(connection.task for connection in (*self._waiting, *self._active))]
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await asyncio.sleep(0)  # aborted connections close on the loop's next step
            self._threads.shutdown(wait=False, cancel_futures=True)

    def end_session(self, session_id: str) -> None:
        for connection, session in self._active.items():
            if session.id == session_id:
                connection.task.cancel()

    async def _watch_sessions(self) -> None:
        while True:
            await asyncio.sleep(CHECK_SESSIONS)
            for connection in tuple(self._active):
                session = self._session(connection.token)
                if session is None or session.web == "none":
                    connection.task.cancel()
            busy = {session.id for session in self._active.values()}
            self._lookups = {key: item for key, item in self._lookups.items() if item.running or key in busy}

    async def _watch_public_address(self) -> None:
        warned = False
        while True:
            found = await asyncio.get_running_loop().run_in_executor(self._threads, self._own.refresh)
            self._own_known.set()
            if not found and not warned:
                logger.warning("The web proxy could not find this machine's public address, so it can't refuse it")
            warned = not found
            await asyncio.sleep(REFRESH_ADDRESS if found else RETRY_ADDRESS)

    # One connection

    def _accepted(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        if len(self._waiting) >= WAITING_CONNECTIONS:
            # Real clients send their request at once, so the oldest silent one makes room.
            oldest = next(iter(self._waiting))
            del self._waiting[oldest]
            oldest.task.cancel()
        connection = _Connection(reader, writer)
        self._waiting[connection] = None
        connection.task = asyncio.create_task(self._serve(connection))
        # A task cancelled before its first step runs none of its own code, so the cleanup is here.
        connection.task.add_done_callback(lambda task: self._ended(connection, task))

    def _ended(self, connection: _Connection, task: asyncio.Task[None]) -> None:
        self._waiting.pop(connection, None)
        self._active.pop(connection, None)
        connection.writer.transport.abort()  # does nothing after a clean close
        if not task.cancelled() and (error := task.exception()):
            logger.error("A web connection failed: %s", type(error).__name__)

    async def _serve(self, connection: _Connection) -> None:
        try:
            await self._answer(connection)
        except _Refusal as error:
            if not connection.answered:
                await self._refuse(connection, error)
        except (OSError, EOFError, asyncio.LimitOverrunError, _Idle):
            pass  # one side went away, stopped, or broke off its message

    async def _answer(self, connection: _Connection) -> None:
        try:
            async with asyncio.timeout(HEAD_TIMEOUT):
                request = _parse_request(await _read_head(connection.reader))
        except TimeoutError:
            raise _Refusal(408, "Request too slow", "The request did not arrive in time.") from None
        connection.token = _web_token(request.headers)
        session = self._session(connection.token) if connection.token else None
        if session is None:
            raise _Refusal(407, "Proxy Authentication Required", "OMA doesn't know this session any more, maybe because "
                           "it restarted. The session's next command gets web access again: start this one again as a new command.")
        connection.session = session
        if session.web not in ("public", "public+apps"):
            raise _Refusal(403, "No web access", "This session has no web access.")
        target = _parse_target(request)
        self._admit(connection, session)
        try:
            addresses = await self._addresses(session, target)
        except HostRefused as error:
            raise _Refusal(403, "Address refused", f"{target.host} is refused: {error}. "
                           "Sessions reach the public web only.") from None
        reader, writer = await _connect(addresses, target)
        try:
            if target.path is None:
                await _tunnel(connection, reader, writer)
            else:
                await _forward(connection, request, target, reader, writer)
            await _finish(connection)
            await _close(writer)
        finally:
            writer.transport.abort()

    def _session(self, token: str) -> Session | None:
        try:
            return self._session_for_web_token(token)
        except Exception as error:
            logger.error("The web proxy could not look up a session: %s", type(error).__name__)
            return None

    def _admit(self, connection: _Connection, session: Session) -> None:
        """Count the connection as the session's until it ends."""
        used = sum(item.id == session.id for item in self._active.values())
        if used >= min(BROWSER_CONNECTIONS if session is BROWSER else SESSION_CONNECTIONS, self._total):
            raise _Refusal(503, "Too many connections",
                           f"This session already has {used} open web connections. Close some and try again.")
        if len(self._active) >= self._total:
            raise _Refusal(503, "Too many connections", "All sessions together use too many web connections. Try again soon.")
        self._waiting.pop(connection, None)
        self._active[connection] = session

    async def _refuse(self, connection: _Connection, error: _Refusal) -> None:
        if error.status != 407 and connection.session:
            logger.info("Web request refused, session %s: %s", connection.session.id, error)
        body = f"OMA web proxy: {error}\n".encode()
        headers = [("Content-Type", "text/plain; charset=utf-8"), ("Content-Length", str(len(body)))]
        if error.status == 407:
            headers.append(("Proxy-Authenticate", 'Basic realm="OMA session"'))
        try:
            connection.writer.write(_head(f"HTTP/1.1 {error.status} {error.title}", headers) + body)
            await _finish(connection)
        except OSError:
            pass

    # Where it may go

    async def _addresses(self, session: Session, target: _Target) -> list[Address]:
        """The checked addresses to connect to. Nothing after this looks at the name again."""
        if session.web == "public+apps" and (app := await self._app(target)):
            if target.path is None and not app.tls:
                raise _Refusal(403, "Use plain HTTP", f"{target.host}:{target.port} answers plain HTTP. "
                               "Use an http:// address without a tunnel.")
            return [ip_address(app.ip)]
        if session.role == "campaign" and session.campaign_id and target.host == f"{session.campaign_id}-app":
            return [ip_address((await self._own_copy(session, session.campaign_id, target)).ip)]
        host = parse_host(target.host)
        if isinstance(host, str):
            _check_port(session, target.port)
            answers = await self._look_up(session, host, target.port)
        else:
            answers = [host]
        await self._own_known.wait()
        for address in answers:
            if reason := refusal(address, self._own):
                if session is BROWSER and address != host and await self._own_app(target, address):
                    continue
                raise HostRefused(f"it is {reason}" if address == host else f"its name leads to {reason}")
        _check_port(session, target.port)
        return answers[:MAX_ADDRESSES]

    async def _app(self, target: _Target) -> AppAddress | None:
        return next((app for app in await self._apps() if (app.host.lower(), app.port) == (target.host, target.port)), None)

    async def _own_copy(self, session: Session, campaign: str, target: _Target) -> AppAddress:
        """The campaign's app copy, where the host service says it runs now. Nothing else answers on its port, so a tunnel may
        go there too: a page needs one for its WebSockets."""
        try:
            found = await self._in_turn(session, lambda: tuple(self._app_copy(campaign)))
        except Exception as error:
            logger.warning("The web proxy could not look up an app copy: %s", type(error).__name__)
            found = ()
        for app in found:
            if (app.host, app.port) == (target.host, target.port):
                return app
        raise _Refusal(403, "App copy not running", f"Your app copy doesn't answer at {target.host}:{target.port}. "
                       "Start it with `oma app-copy start`, which prints its address.")

    async def _own_app(self, target: _Target, address: Address) -> bool:
        """Whether this is an installed app's own domain that leads to this machine, such as a WordPress site served here.
        Camofox opens those as any visitor does, at the address the name has. No other name may lead here."""
        if address.is_loopback or address.is_link_local or address.is_unspecified or address not in self._own:
            return False
        ports = {app.port for app in await self._apps() if app.host.lower() == target.host}
        return bool(ports) and target.port in ports | {80, 443}  # the owner's own proxy may serve HTTPS in front

    async def _apps(self) -> tuple[AppAddress, ...]:
        try:
            return await asyncio.get_running_loop().run_in_executor(self._threads, lambda: tuple(self._app_addresses()))
        except Exception as error:
            logger.warning("The web proxy could not list the app addresses: %s", type(error).__name__)
            return ()

    async def _look_up(self, session: Session, host: str, port: int) -> list[Address]:
        try:
            answers = await self._in_turn(session, lambda: _lookup(host, port))
        except TimeoutError:
            raise _Refusal(504, "Name lookup too slow", f"Looking up {host} took too long.") from None
        if not answers:
            raise _Refusal(502, "Host not found", f"No address was found for {host}.")
        return answers

    async def _in_turn(self, session: Session, work: Callable[[], _T]) -> _T:
        """Run a lookup on a worker thread. Each session has a few places, so one can't take every thread."""
        lookups = self._lookups.setdefault(session.id, _Lookups())

        def finished(_: object) -> None:
            lookups.running -= 1
            lookups.places.release()

        async with asyncio.timeout(LOOKUP_TIMEOUT):
            await lookups.places.acquire()
            lookup = asyncio.get_running_loop().run_in_executor(self._threads, work)
            # A lookup can't be stopped, so it keeps its place until the system gives up on it.
            lookups.running += 1
            lookup.add_done_callback(finished)
            return await asyncio.shield(lookup)


def _connection_budget() -> int:
    """How many connections fit in the open files ``server.serve`` allows. Each needs two, and the broker needs some too."""
    if sys.platform == "win32":
        # Its files have no limit, but this loop watches 512 connections at most there.
        return max(16, (512 - WAITING_CONNECTIONS - 32) // 2)
    import resource

    files, _ = resource.getrlimit(resource.RLIMIT_NOFILE)
    if files == resource.RLIM_INFINITY:
        return TOTAL_CONNECTIONS
    return max(16, min(TOTAL_CONNECTIONS, (files - WAITING_CONNECTIONS - 256) // 2))


def _check_port(session: Session, port: int) -> None:
    if port not in PORTS and not (session is BROWSER and port >= BROWSER_PORTS):
        allowed = ", ".join(map(str, sorted(PORTS)))
        raise _Refusal(403, "Port refused", f"Port {port} is refused. Sessions can use the web ports {allowed}.")


def _lookup(host: str, port: int) -> list[Address]:
    try:
        # The final dot keeps the system from adding a local search domain.
        return parse_answers(socket.getaddrinfo(host + ".", port, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP))
    except (OSError, UnicodeError):
        return []


async def _dial(address: Address, port: int) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
    """Connect to an address, never to a name."""
    sock = socket.socket(socket.AF_INET6 if address.version == 6 else socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.setblocking(False)
        await asyncio.get_running_loop().sock_connect(sock, (str(address), port))
        return await asyncio.open_connection(sock=sock, limit=MAX_HEAD)
    except BaseException:
        sock.close()
        raise


async def _connect(addresses: list[Address], target: _Target) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
    slow = False
    for address in addresses:
        try:
            async with asyncio.timeout(CONNECT_TIMEOUT):
                return await _dial(address, target.port)
        except TimeoutError:
            slow = True
        except OSError:
            pass
    if slow:
        raise _Refusal(504, "Host too slow", f"{target.host} did not accept a connection on port {target.port} in time.")
    raise _Refusal(502, "Host not reachable", f"{target.host} refused the connection on port {target.port}.")


# Moving bytes

async def _pump(flow: _Flow, reader: asyncio.StreamReader, writer: asyncio.StreamWriter, size: int | None = None) -> None:
    """Copy ``size`` bytes, or everything until the sender finishes. ``drain`` holds the sender to the receiver's speed."""
    while size is None or size > 0:
        data = await reader.read(CHUNK if size is None else min(CHUNK, size))
        if not data:
            if size:
                raise EOFError
            return
        size = None if size is None else size - len(data)
        flow.moved()
        writer.write(data)
        await writer.drain()
        flow.moved()


async def _tunnel(connection: _Connection, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    flow = _Flow()

    async def one_way(source: asyncio.StreamReader, sink: asyncio.StreamWriter) -> None:
        await _pump(flow, source, sink)
        sink.write_eof()  # this side is done; the other may still be sending
        flow.half_closed = True

    connection.answered = True
    connection.writer.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
    await flow.run(one_way(connection.reader, writer), one_way(reader, connection.writer))


async def _forward(connection: _Connection, request: _Request, target: _Target,
                   reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    """Send one plain HTTP request and its answer. Both are written again from their parsed parts."""
    length = _body_length(request.headers, 0)
    host = target.host if target.port == 80 else f"{target.host}:{target.port}"
    writer.write(_head(f"{request.method} {target.path} HTTP/1.{request.version}",
                       [("Host", host), *_end_to_end(request.headers, "host"), *_framing(length, request.headers)]))
    flow = _Flow()

    async def upload() -> None:
        try:
            await _copy_body(flow, connection.reader, writer, length)
        except ConnectionError:
            pass  # the site stopped reading, but may have answered already

    async def download() -> None:
        try:
            status, reason, headers = await _read_response(reader, connection.writer)
        except (_Refusal, EOFError, OSError, asyncio.LimitOverrunError):
            raise _Refusal(502, "Bad answer", f"{target.host} did not send a valid HTTP answer.") from None
        empty = request.method == "HEAD" or status in (204, 304)
        size = _body_length(headers, _UNTIL_CLOSE)
        connection.answered = True
        connection.writer.write(_head(f"HTTP/1.1 {status} {reason}", [*_end_to_end(headers), *_framing(size, headers)]))
        if not empty:
            await _copy_body(flow, reader, connection.writer, size)

    try:
        await flow.run(download(), also=(upload(),))
    except _Idle:
        raise _Refusal(504, "Host too slow", f"{target.host} did not answer in time.") from None


async def _read_response(reader: asyncio.StreamReader, client: asyncio.StreamWriter) -> tuple[int, str, Headers]:
    while True:
        line, headers = _split_head(await _read_head(reader))
        match = _STATUS_LINE.fullmatch(line)
        if not match or match[1] == "101":  # no upgrade was asked for
            raise _Refusal(502, "Bad answer", "")
        if match[1] == "100":
            client.write(b"HTTP/1.1 100 Continue\r\n\r\n")
        if not match[1].startswith("1"):
            _body_length(headers, 0)  # refuse an unclear length before anything is sent on
            return int(match[1]), match[2] or "", headers


async def _copy_body(flow: _Flow, reader: asyncio.StreamReader, writer: asyncio.StreamWriter, length: int) -> None:
    if length != _CHUNKED:
        await _pump(flow, reader, writer, None if length == _UNTIL_CLOSE else length)
        return
    while True:
        match = _CHUNK_SIZE.fullmatch(await reader.readuntil(b"\r\n"))
        if not match:
            raise _bad_request("a chunk size is not valid")
        size = int(match[1], 16)
        writer.write(b"%x\r\n" % size)
        if not size:
            break
        await _pump(flow, reader, writer, size)
        if await reader.readexactly(2) != b"\r\n":
            raise _bad_request("a chunk is longer than its size")
        writer.write(b"\r\n")
    for _ in range(MAX_HEADERS):
        if await reader.readuntil(b"\r\n") == b"\r\n":  # trailers are dropped
            writer.write(b"\r\n")
            await writer.drain()
            return
    raise _bad_request("there are too many trailers")


async def _finish(connection: _Connection) -> None:
    """Close the client's side without losing the end of the answer to bytes it still sends."""
    writer = connection.writer
    await writer.drain()
    if not writer.is_closing():
        writer.write_eof()
        try:
            async with asyncio.timeout(1):
                while await connection.reader.read(CHUNK):
                    pass
        except TimeoutError:
            pass
    await _close(writer)


async def _close(writer: asyncio.StreamWriter) -> None:
    writer.close()
    async with asyncio.timeout(CLOSE_TIMEOUT):  # what is still buffered goes out first
        await writer.wait_closed()


# Reading and writing HTTP

def _bad_request(why: str) -> _Refusal:
    return _Refusal(400, "Bad request", f"The request is not valid HTTP: {why}.")


async def _read_head(reader: asyncio.StreamReader) -> str:
    try:
        return (await reader.readuntil(b"\r\n\r\n"))[:-4].decode("latin-1")
    except asyncio.LimitOverrunError:
        raise _Refusal(431, "Headers too large", f"The headers are larger than {MAX_HEAD // 1024} KB.") from None


def _split_head(head: str) -> tuple[str, Headers]:
    line, *rows = head.split("\r\n")
    if len(rows) > MAX_HEADERS:
        raise _Refusal(431, "Too many headers", f"There are more than {MAX_HEADERS} headers.")
    headers = []
    for row in rows:
        match = _HEADER.fullmatch(row)
        if not match:
            raise _bad_request("a header line is malformed")
        headers.append((match[1], match[2].strip(" \t")))
    return line, headers


def _parse_request(head: str) -> _Request:
    line, headers = _split_head(head)
    match = _REQUEST_LINE.fullmatch(line)
    if not match:
        raise _bad_request("the first line is malformed")
    return _Request(match[1], match[3], headers, match[2])


def _parse_target(request: _Request) -> _Target:
    if request.method == "CONNECT":
        match = _AUTHORITY.fullmatch(request.target)
        if not match:
            raise _bad_request("CONNECT needs a host and a port, such as example.com:443")
        if _body_length(request.headers, 0):
            raise _bad_request("CONNECT can't have a body")
        return _Target(match[1].lower(), _port(match[2]))
    match = _HTTP_URL.fullmatch(request.target)
    if not match:
        raise _bad_request("this is a proxy, so it needs CONNECT or a full http:// address without a user name")
    _body_length(request.headers, 0)
    path = match[3] if match[3].startswith("/") else "/" + match[3]
    return _Target(match[1].lower(), _port(match[2] or "80"), path)


def _port(text: str) -> int:
    if not 1 <= int(text) <= 65535:
        raise _bad_request("the port is not valid")
    return int(text)


def _values(headers: Headers, name: str) -> list[str]:
    return [value for key, value in headers if key.lower() == name]


def _web_token(headers: Headers) -> str:
    """The password of ``session:<web token>``, or an empty string."""
    values = _values(headers, "proxy-authorization")
    if len(values) > 1:
        raise _bad_request("Proxy-Authorization is there more than once")
    scheme, _, encoded = (values or [""])[0].partition(" ")
    if scheme.lower() != "basic":
        return ""
    try:
        return base64.b64decode(encoded.strip(), validate=True).decode("ascii").partition(":")[2]
    except (binascii.Error, ValueError):
        return ""


def _body_length(headers: Headers, default: int) -> int:
    """Bytes in the body, or ``_CHUNKED``. A message two programs could read differently is refused."""
    encodings, lengths = _values(headers, "transfer-encoding"), set(_values(headers, "content-length"))
    if encodings:
        if lengths or [value.lower() for value in encodings] != ["chunked"]:
            raise _bad_request("the length of the body is unclear")
        return _CHUNKED
    if not lengths:
        return default
    length = lengths.pop()
    if lengths or not re.fullmatch(r"[0-9]{1,18}", length):
        raise _bad_request("the length of the body is unclear")
    return int(length)


def _framing(length: int, headers: Headers) -> Headers:
    if length == _CHUNKED:
        return [("Transfer-Encoding", "chunked")]
    return [("Content-Length", str(length))] if _values(headers, "content-length") else []


def _end_to_end(headers: Headers, *drop: str) -> Headers:
    """Without the headers meant for the proxy alone, those ``Connection`` names included."""
    named = {name.strip().lower() for value in _values(headers, "connection") for name in value.split(",")}
    return [(name, value) for name, value in headers if name.lower() not in _HOP_BY_HOP | named | set(drop)]


def _head(first: str, headers: Headers) -> bytes:
    lines = [first, *(f"{name}: {value}" for name, value in headers), "Connection: close", "", ""]
    return "\r\n".join(lines).encode("latin-1")
