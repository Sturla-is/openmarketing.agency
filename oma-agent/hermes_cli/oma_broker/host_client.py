"""The broker's calls to the host service (``oma-cli/src/broker-host-service.ts``): the host's own list of things it looks up,
fixes or asks the owner about.

The key in ``OMA_BROKER_HOST_KEY_FILE`` opens only those ``/broker/*`` routes, and none of them approves a change. The host
can't check for which agent the broker asks, so it doesn't rely on that: see the note in the service.
"""

from __future__ import annotations

from collections.abc import Iterator
import http.client
import json
import os
from pathlib import Path
import re
from threading import Event as Flag, Lock, Thread
import time
from urllib.parse import urlsplit

from hermes_cli.oma_files import files

from .addresses import AppAddress
from .protocol import ENV_HOST_KEY_FILE, Caller, Event, Output, Refused

CHANGE = re.compile(r"host-[a-f0-9]{32}")
_LIMIT = 8 * 1024 * 1024
_LONGEST = 3600.0  # each request has a shorter limit on the host
_ADDRESSES_FOR = 15.0
_COPY_FOR = 2.0  # one page asks for many files, but a stopped copy's port may soon belong to another program
_LIST_WITHIN = 10.0
_QUIET = 1.0  # the server notices a caller that left when a handler yields
_CODES = {400: 2, 403: 2, 404: 1, 409: 1, 422: 1, 429: 75}


class HostUnavailable(ConnectionError):
    """No answer from the host service, or none that makes sense."""


class _Call:
    """One request on its own thread, so the handler can go on yielding. ``cancel`` closes the connection, which also
    stops a look-up on the host."""

    def __init__(self, method: str, path: str, body: dict | None) -> None:
        self.done, self.status, self.answer, self.error = Flag(), 0, {}, None
        self._client: http.client.HTTPConnection | None = None
        self._request = method, path, body
        self._thread = Thread(target=self._run, name="oma-host-call", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        method, path, body = self._request
        try:
            parts = urlsplit(os.environ.get("OMA_APP_MANAGER_URL", ""))
            if parts.scheme != "http" or parts.hostname != "127.0.0.1" or not parts.port:
                raise HostUnavailable("OMA_APP_MANAGER_URL isn't this machine's app manager.")
            self._client = http.client.HTTPConnection("127.0.0.1", parts.port, timeout=_LONGEST)
            headers = {"Authorization": f"Bearer {_key()}", "Accept": "application/json"}
            if body is not None:
                headers["Content-Type"] = "application/json"
            self._client.request(method, f"/broker/{path}", None if body is None else json.dumps(body).encode(), headers)
            response = self._client.getresponse()
            data = response.read(_LIMIT + 1)
            answer = json.loads(data) if len(data) <= _LIMIT else None
            if not isinstance(answer, dict):
                raise HostUnavailable("The host service gave an answer that can't be read.")
            self.status, self.answer = response.status, answer
        except (OSError, ValueError, http.client.HTTPException, AttributeError) as error:
            self.error = error
        finally:
            self.cancel()
            self.done.set()

    def cancel(self) -> None:
        client = self._client
        sock = client.sock if client else None
        if sock is not None:
            try:
                sock.shutdown(2)
            except OSError:
                pass
        if client is not None:
            client.close()

    def result(self) -> dict:
        if self.error is not None:
            raise HostUnavailable(str(self.error))
        if self.status != 200:
            text = self.answer.get("error")
            raise Refused(text if isinstance(text, str) else "The host service refused this.", _CODES.get(self.status, 1))
        return self.answer


def _key() -> str:
    """The key, read each time: OMA writes a new one at every start."""
    try:
        with open(files.open(Path(os.environ[ENV_HOST_KEY_FILE]), os.O_RDONLY | files.O_NOFOLLOW), encoding="ascii") as file:
            key = file.read(100).strip()
    except KeyError:
        raise HostUnavailable(f"{ENV_HOST_KEY_FILE} isn't set.") from None
    if not re.fullmatch(r"[a-f0-9]{64}", key):
        raise HostUnavailable("The key for the host service isn't valid.")
    return key


def call(path: str, body: dict | None = None) -> Iterator[Event]:
    """Send one request; the answer is this generator's value: ``answer = yield from call(...)``. ``Refused`` holds the
    host's own words. An empty ``Output`` comes every second while it waits."""
    request = _Call("GET" if body is None else "POST", path, body)
    try:
        while not request.done.wait(_QUIET):
            yield Output("stdout", b"")
        try:
            return request.result()
        except HostUnavailable:
            raise Refused("OMA's host service doesn't answer, so nothing on the host can be checked or changed now. "
                          "Tell the owner to look at `oma doctor` on the host.", 1) from None
    finally:
        request.cancel()


def asker(caller: Caller) -> dict:
    return {"profile": caller.session.profile, "campaign_id": caller.session.campaign_id}


_addresses: tuple[float, tuple[AppAddress, ...]] = (0.0, ())
_reading = Lock()


def app_addresses() -> tuple[AppAddress, ...]:
    """Where the installed apps answer on this machine. Kept for a few seconds, because the web proxy asks per connection."""
    global _addresses
    with _reading:
        until, known = _addresses
        if time.monotonic() < until:
            return known
        found = _listed(_Call("GET", "addresses", None))
        _addresses = time.monotonic() + _ADDRESSES_FOR, found
        return found


_copies: dict[str, tuple[float, tuple[AppAddress, ...]]] = {}


def app_copy(campaign: str) -> tuple[AppAddress, ...]:
    """Where the campaign's own app copy answers right now. Empty unless it runs and the owner allowed it: the host service
    looks at the container and says the address, so nothing an agent sends can name one."""
    until, known = _copies.get(campaign, (0.0, ()))
    if time.monotonic() < until:
        return known
    found = _listed(_Call("POST", "app-copy/addresses", {"campaign_id": campaign}))
    _copies[campaign] = time.monotonic() + _COPY_FOR, found
    return found


def forget_copy(campaign: str) -> None:
    """The copy was started or stopped, so where it answers has to be asked again."""
    _copies.pop(campaign, None)


def _listed(request: _Call) -> tuple[AppAddress, ...]:
    if not request.done.wait(_LIST_WITHIN):
        request.cancel()
        raise HostUnavailable("The host service didn't list the addresses in time.")
    return tuple(AppAddress(item["host"], item["port"], item["ip"], bool(item["tls"])) for item in request.result()["addresses"])
