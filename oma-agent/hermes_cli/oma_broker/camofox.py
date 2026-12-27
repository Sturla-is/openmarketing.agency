"""``/camofox/*``: a session's own scripts use the agent's browser in Camofox, never another agent's.

In a session container ``CAMOFOX_URL`` is ``http://oma-gate:8080/camofox`` and ``CAMOFOX_API_KEY`` is the command's pass,
so a script that sends its key as ``Authorization: Bearer`` works unchanged. The broker puts Camofox's real key in.

- Only the routes and fields in ``_READ`` and ``_ACT``, tabs, and ``upload`` in the form below. A field that isn't listed
  is refused.
- ``userId`` and ``sessionKey`` may be sent anywhere and are always replaced by the agent's own. Camofox finds a tab only
  under its own user, so another agent's tab ID leads nowhere.
- ``DELETE /sessions/<any>`` closes the tabs this session's scripts opened. The agent's other tabs and its sign-ins stay.
- ``POST /tabs/<id>/upload`` takes contents: ``{"selector": "input[type=file]", "files": [{"name", "type", "b64"}]}``.
- Cookies, storage, init scripts, traces and the solver's ``captcha`` routes are refused.

Addresses inside the owner's network. An address in a request is looked up and refused before Camofox sees it. The tab's
own address is checked before and after every request, so an answer from a page that a redirect, a click or a script
led there is never given out, and the tab is closed. The connections the browser itself makes, for frames, scripts,
redirects and names that change their address, don't pass here. While the sandbox is on, Camofox has no network but the way
to the broker's web proxy, which refuses private addresses (``oma-cli/src/camofox-gate.ts``, ``webproxy.py``).
"""

from __future__ import annotations

import base64
import binascii
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field
import http.client
import json
import re
from secrets import token_hex
import socket
import tempfile
from threading import Lock
import time
from typing import IO
from urllib.parse import parse_qsl, quote, urlencode, urlsplit

import idna

from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.profile_env import load_env_file

from .addresses import HostRefused, OwnAddresses, parse_answers, parse_host, refusal
from .audit import Redactor
from .http_common import HttpError, json_object
from .protocol import Caller

MAX_ANSWER = 64 * 1024 * 1024  # a screenshot of a long page; the shipped scripts have the same limit
MAX_UPLOAD = 20 * 1024 * 1024  # all files of one request
TIMEOUT = 150.0  # Camofox may open a tab, start the browser and load a page in one request
MAX_EVALUATE = 900.0  # Camofox's own limit for a script
CHECKED_FOR = 30.0  # seconds an address keeps its answer: a script asks for the same page many times

_IDENTITY = frozenset({"userId", "sessionKey", "listItemId"})
#: GET /tabs/<id>/<name> and its query.
_READ = {name: frozenset(fields.split()) for name, fields in {
    "snapshot": "format offset includeScreenshot annotateScreenshot", "screenshot": "fullPage", "links": "limit offset",
    "images": "includeData maxBytes limit", "downloads": "includeData consume maxBytes",
}.items()}
#: POST /tabs/<id>/<name> and its body.
_ACT = {name: frozenset(fields.split()) for name, fields in {
    "navigate": "url macro query", "back": "", "forward": "", "refresh": "", "activate": "",
    "click": "ref selector coordinates expected_role expected_accessible_name",
    "type": "ref selector text mode delay submit pressEnter", "select": "ref selector option", "press": "key",
    "scroll": "direction amount", "mouse-wheel": "ref x y deltaX deltaY", "drag": "start end steps durationMs button",
    "wait": "timeout waitForNetwork dismissConsent", "viewport": "width height", "evaluate": "expression timeoutMs",
    "extract": "schema",
}.items()}
_WHY_NOT = {
    "cookies": "Cookies can't be read or set from a session. Sign in on the page itself.",
    "storage_state": "Saved sign-ins can't be read from a session.",
    "captcha": "Clear a CAPTCHA with `hermes --run-module hermes_cli.oma_campaigns captcha solve --url <part of the address>`.",
    "init-script": "Scripts that stay in the browser aren't possible from a session. Use evaluate after the page has loaded.",
}

_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
_USER = re.compile(r"[A-Za-z0-9._@:-]{1,128}")
_URL = re.compile(r"(https?)://([^/?#]*)([/?#].*)?", re.IGNORECASE)
_AUTHORITY = re.compile(r"(\[[0-9A-Fa-f:.]+\]|[^\[\]:%@]+)(?::([0-9]{1,5}))?")
_HARMLESS = ("about:", "data:", "blob:")  # pages without an address of their own
_TYPE = re.compile(r"[a-z]+/[a-z0-9.+-]+(?:; ?charset=[A-Za-z0-9-]+)?")
_NAME = re.compile(r"attachment; [\x20-\x7e]{1,900}")
_PIECE = 64 * 1024
_CHUNK = 600_000  # base64 per script; Camofox takes 1 MB. A multiple of 4, so each part is whole base64.

Answer = tuple[int, dict[str, str], Iterator[bytes]]


def handle(caller: Caller, method: str, path: str, headers: Mapping[str, str], body: bytes) -> Answer:
    """Answer one request. *path* has no ``/camofox`` and keeps its query. Every refusal is an answer: ``{"error": text}``."""
    try:
        return _route(caller, method, path, body)
    except HttpError as refused:
        return _json(refused.status, {"error": str(refused)})


# ---------------------------------------------------------------------------- whose browser

@dataclass(frozen=True, slots=True)
class Identity:
    url: str
    key: str = field(repr=False)
    user: str
    group: str  # Camofox's sessionKey: the tabs this session's scripts open


def own_user(caller: Caller) -> str:
    """The caller's browser profile in Camofox, from its own settings; ``HttpError`` when they can't be used."""
    return _settings(caller)[0]


def _settings(caller: Caller) -> tuple[str, str]:
    session = caller.session
    try:
        browser = read_mapping(session.home / "config.yaml").get("browser")
    except (OSError, ValueError):
        raise HttpError(503, "This agent's settings can't be read, so its browser can't be used.") from None
    camofox = browser.get("camofox") if isinstance(browser, dict) else None
    camofox = camofox if isinstance(camofox, dict) else {}
    own = f"oma-{session.profile}"  # what ``oma_campaigns.install`` gives every campaign agent
    user = str(camofox.get("user_id") or own).strip()
    if not _USER.fullmatch(user) or (user.startswith("oma-") and user != own):
        raise HttpError(403, "This agent's settings name another agent's browser. Ask the owner to install the campaign again.")
    group = str(camofox.get("session_key") or f"oma_{session.id}").strip()
    if not _ID.fullmatch(group):
        raise HttpError(503, "This agent's browser settings can't be used.")
    return user, group


def _identity(caller: Caller) -> Identity:
    if caller.session.web == "none":
        raise HttpError(403, "This session has no browser.")
    saved = load_env_file(caller.session.home / ".env")
    url, key = (saved.get(name, "").strip() for name in ("CAMOFOX_URL", "CAMOFOX_API_KEY"))
    if not url.startswith(("http://", "https://")) or not urlsplit(url).hostname:
        raise HttpError(503, "OMA's browser (Camofox) isn't set up for this agent.")
    return Identity(url.rstrip("/"), key, *_settings(caller))


# ---------------------------------------------------------------------------- talking to Camofox

@dataclass(slots=True)
class _Reply:
    status: int
    headers: dict[str, str]
    file: IO[bytes]

    def value(self) -> dict:
        with self.file:
            try:
                value = json.loads(self.file.read())
            except ValueError:
                value = None
        if not isinstance(value, dict):
            raise HttpError(502, "OMA's browser gave an answer that can't be read.")
        return value


@dataclass(frozen=True, slots=True)
class _Camofox:
    who: Identity

    def ask(self, method: str, path: str, *, query: Mapping[str, str] | None = None, body: dict | None = None,
            timeout: float = TIMEOUT) -> _Reply:
        """One request as the caller's own user. The answer is kept whole, on disk when it is large."""
        base, own = urlsplit(self.who.url), {"userId": self.who.user}
        make = http.client.HTTPSConnection if base.scheme == "https" else http.client.HTTPConnection
        ends, connection = time.monotonic() + timeout, make(base.hostname or "", base.port, timeout=timeout)
        headers = {"Content-Type": "application/json", **({"Authorization": f"Bearer {self.who.key}"} if self.who.key else {})}
        try:
            connection.request(method, f"{base.path}{path}?{urlencode({**(query or {}), **own})}",
                               None if method == "GET" else json.dumps({**(body or {}), **own}).encode(), headers)
            return self._read(connection.getresponse(), ends)
        except TimeoutError:
            raise HttpError(504, "OMA's browser took too long to answer.") from None
        except (OSError, ValueError, http.client.HTTPException):  # never the error itself: it can hold a header
            raise HttpError(503, "OMA's browser (Camofox) can't be reached. Try again in a minute.") from None
        finally:
            connection.close()

    @staticmethod
    def _read(response: http.client.HTTPResponse, ends: float) -> _Reply:
        if 300 <= response.status < 400 or response.status < 200:
            raise HttpError(502, "OMA's browser gave an answer that can't be passed on.")
        file, size = tempfile.SpooledTemporaryFile(max_size=1024 * 1024), 0
        try:
            while data := response.read(_PIECE):
                size += len(data)
                if size > MAX_ANSWER:
                    raise HttpError(413, f"The browser's answer is larger than {MAX_ANSWER // 1024 // 1024} MB. Ask for less.")
                if time.monotonic() > ends:
                    raise TimeoutError
                file.write(data)
        except BaseException:
            file.close()
            raise
        file.seek(0)
        kind = (response.getheader("Content-Type") or "").strip()
        headers = {"Content-Type": kind if _TYPE.fullmatch(kind) else "application/octet-stream"}
        name = response.getheader("Content-Disposition") or ""  # of a download
        return _Reply(response.status, headers | ({"Content-Disposition": name} if _NAME.fullmatch(name) else {}), file)

    # ------------------------------------------------------------------------ the tab's own address

    def check_page(self, tab: str) -> None:
        """Whether *tab* is the caller's own and shows a public page. One that doesn't is closed."""
        reply = self.ask("GET", f"/tabs/{tab}/stats", timeout=30)
        if reply.status != 200:
            reply.file.close()
            if reply.status in (404, 410):
                raise HttpError(reply.status, "Tab not found. Open the page again in a new tab.")
            raise HttpError(502, "OMA's browser can't say which page this tab shows. Try again.")
        try:
            check_page_url(reply.value().get("url"))
        except HttpError as refused:
            if refused.status == 403:
                self.ask("DELETE", f"/tabs/{tab}", timeout=30).file.close()
                raise HttpError(403, f"{refused} OMA closed the tab.") from None
            raise


def _json(status: int, value: object) -> Answer:
    return status, {"Content-Type": "application/json"}, iter([json.dumps(value).encode()])


def _pass_on(reply: _Reply, key: str) -> Answer:
    def pieces() -> Iterator[bytes]:
        with reply.file as file:
            hide = Redactor([key] if key and not reply.headers["Content-Type"].startswith("image/") else [])
            while data := file.read(_PIECE):
                yield hide.feed(data)
            yield hide.finish()

    return reply.status, reply.headers, pieces()


# ---------------------------------------------------------------------------- addresses

_own = OwnAddresses()
_checked: dict[tuple[str, int], tuple[float, str | None]] = {}
_checked_lock = Lock()


def _lookup(host: str, port: int) -> list:
    try:
        # The final dot keeps the system from adding a local search domain.
        return parse_answers(socket.getaddrinfo(host + ".", port, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP))
    except (OSError, UnicodeError):
        return []


def _problem(host: str, port: int) -> str | None:
    """Why the browser may not open *host*, or None. ``HttpError`` 502 when nobody knows its address."""
    try:
        target = parse_host(host)
    except HostRefused as refused:
        return str(refused)
    with _checked_lock:
        at, known = _checked.get((host, port), (float("-inf"), None))
    if time.monotonic() - at < CHECKED_FOR:
        return known
    answers = _lookup(target, port) if isinstance(target, str) else [target]
    if not answers:
        raise HttpError(502, f"No address was found for {host}.")
    found = next(filter(None, (refusal(address) for address in answers)), None)
    # This machine's public address shows what everyone sees, such as the owner's own site. Its other ports may only look
    # public: a provider's firewall doesn't stand between them and a browser that runs here.
    if found is None and port not in (80, 443) and any(address in _own for address in answers):
        found = "an address of this machine"
    found = found and (f"it is {found}" if answers == [target] else f"its name leads to {found}")
    with _checked_lock:
        if len(_checked) > 2000:
            _checked.clear()
        _checked[host, port] = time.monotonic(), found
    return found


def _split(url: str) -> tuple[str, str, int, str]:
    """Scheme, host, port and the rest. The host is written the one way that Camofox can't read as another one."""
    match = _URL.fullmatch(url)
    authority = _AUTHORITY.fullmatch(match[2]) if match else None
    if not match or not authority or any(ord(char) <= 32 or ord(char) == 127 or char == "\\" for char in url):
        raise HttpError(400, "Give a plain http:// or https:// address, without a user name or spaces.")
    host, scheme = authority[1].lower(), match[1].lower()
    if not host.isascii():
        try:
            host = idna.encode(host, uts46=True).decode("ascii")
        except UnicodeError:
            raise HttpError(400, "The address has a host name that isn't valid.") from None
    port = int(authority[2] or (443 if scheme == "https" else 80))
    if not 0 < port < 65536:
        raise HttpError(400, "The address has a port that isn't valid.")
    return scheme, host, port, f"{f':{port}' if authority[2] else ''}{match[3] or ''}"


def public_url(url: object) -> str:
    """*url* for Camofox when it leads to the public web, else ``HttpError``."""
    if not isinstance(url, str) or len(url) > 16_384:
        raise HttpError(400, "url must be a web address.")
    scheme, host, port, rest = _split(url)
    if reason := _problem(host, port):
        raise HttpError(403, f"The browser can't open {host}: {reason}.")
    return f"{scheme}://{host}{rest}"


def check_page_url(url: object) -> None:
    if not isinstance(url, str) or not url:
        raise HttpError(502, "OMA's browser can't say which page this tab shows. Try again.")
    if url.lower().startswith(_HARMLESS):
        return
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https"):
        raise HttpError(403, "The tab shows something other than a web page.")
    # Only the host and port count here, and the browser itself wrote them.
    _, host, port, _ = _split(f"{parts.scheme}://{parts.netloc.rpartition('@')[2]}")
    if reason := _problem(host, port):
        raise HttpError(403, f"The page led to {host}, which can't be opened: {reason}.")


# ---------------------------------------------------------------------------- the routes

def _route(caller: Caller, method: str, path: str, body: bytes) -> Answer:
    path, _, query = path.partition("?")
    parts = path.strip("/").split("/")
    given = _query(query)
    sent = json_object(body) if body and method != "GET" else {}
    if (method, parts) == ("GET", ["health"]):
        browser = _Camofox(_identity(caller))
        return _json(200, {"ok": browser.ask("GET", "/health", timeout=15).value().get("ok") is True})
    if parts[0] == "sessions" and method == "DELETE" and len(parts) == 2:
        browser = _Camofox(_identity(caller))
        return _pass_on(browser.ask("DELETE", f"/tabs/group/{quote(browser.who.group, safe='')}"), browser.who.key)
    if parts[0] == "tabs":
        if len(parts) == 1 and method in ("GET", "POST"):
            _only(given, frozenset())
            _only(sent, frozenset({"url"}))
            browser = _Camofox(_identity(caller))
            return _tabs(browser) if method == "GET" else _open(browser, sent)
        if len(parts) > 1 and _ID.fullmatch(parts[1]):
            return _tab(caller, method, parts[1], parts[2:], given, sent)
    raise _unknown(method, parts)


def _unknown(method: str, parts: list[str]) -> HttpError:
    why = next((_WHY_NOT[part] for part in parts if part in _WHY_NOT), None)
    return HttpError(403, why or "This part of the browser's API isn't available in a session. You can use: GET and POST /tabs, "
                     f"DELETE /tabs/<id>, GET /tabs/<id>/ with {', '.join(sorted(_READ))}, and POST /tabs/<id>/ with "
                     f"{', '.join(sorted([*_ACT, 'upload']))}.")


def _query(query: str) -> dict[str, str]:
    pairs = parse_qsl(query, keep_blank_values=True)
    if len(dict(pairs)) != len(pairs):
        raise HttpError(400, "The address has the same field twice.")
    return dict(pairs)


def _only(given: Mapping[str, object], allowed: frozenset[str]) -> dict:
    """*given* without the names of a user or tab group, which the broker sets itself."""
    left = {name: value for name, value in given.items() if name not in _IDENTITY}
    if unknown := sorted(left.keys() - allowed):
        raise HttpError(400, f"The field {unknown[0][:60]!r} can't be used here. "
                             + (f"You can use: {', '.join(sorted(allowed))}." if allowed else "There are no other fields."))
    return left


def _tabs(browser: _Camofox) -> Answer:
    reply = browser.ask("GET", "/tabs")
    if reply.status != 200:
        return _pass_on(reply, browser.who.key)
    listed, value = [], reply.value()
    for tab in value.get("tabs") or []:
        try:
            check_page_url(tab.get("url"))
        except HttpError:  # its title alone could tell something; using the tab says why and closes it
            tab = {"tabId": tab.get("tabId"), "targetId": tab.get("tabId"), "url": "", "title": ""}
        listed.append(tab)
    return _json(200, {"running": value.get("running") is True, "tabs": listed})


def _open(browser: _Camofox, sent: dict) -> Answer:
    body = {"sessionKey": browser.who.group}
    if sent.get("url"):
        body["url"] = public_url(sent["url"])
    reply = browser.ask("POST", "/tabs", body=body)
    if reply.status != 200:
        return _pass_on(reply, browser.who.key)
    value = reply.value()
    if not _ID.fullmatch(str(value.get("tabId"))):
        raise HttpError(502, "OMA's browser didn't open a tab. Try again.")
    browser.check_page(value["tabId"])
    return _json(200, value)


def _tab(caller: Caller, method: str, tab: str, rest: list[str], given: dict[str, str], sent: dict) -> Answer:
    name, query, body, timeout = "/".join(rest), {}, None, TIMEOUT
    if method == "DELETE" and not rest:
        _only({**given, **sent}, frozenset())
    elif method == "GET" and name in _READ:
        query = _only(given, _READ[name])
    elif method == "GET" and len(rest) == 3 and (rest[0], rest[2]) == ("downloads", "content") and _ID.fullmatch(rest[1]):
        _only(given, frozenset())
    elif method == "POST" and name in _ACT:
        _only(given, frozenset())
        body = _only(sent, _ACT[name])
        if body.get("url"):
            body["url"] = public_url(body["url"])
        if name == "evaluate" and type(wait := body.get("timeoutMs")) is int:
            timeout = max(TIMEOUT, min(wait / 1000, MAX_EVALUATE) + 15)
    elif method == "POST" and name == "upload":
        _only(given, frozenset())
        files = _files(sent)
        return _upload(_Camofox(_identity(caller)), tab, str(sent.get("selector") or "input[type=file]"), files)
    else:
        raise _unknown(method, ["tabs", tab, *rest])
    browser = _Camofox(_identity(caller))
    if method == "DELETE":
        return _pass_on(browser.ask("DELETE", f"/tabs/{tab}"), browser.who.key)
    browser.check_page(tab)
    reply = browser.ask(method, f"/tabs/{tab}/{name}", query=query, body=body, timeout=timeout)
    try:
        browser.check_page(tab)
    except HttpError:
        reply.file.close()
        raise
    return _pass_on(reply, browser.who.key)


# ---------------------------------------------------------------------------- uploads

# Camofox's own upload route takes a path inside its container, where nobody can put a file. A script can fill the
# page's file field from contents instead.
_ADD_PART = "((key, part) => { (globalThis[key] ??= []).push(part); return true; })"
_FILL = """((key, selector, files) => {
    const parts = globalThis[key] || [];
    delete globalThis[key];
    if (parts.length !== files.reduce((sum, file) => sum + file.parts, 0)) return 'The page changed during the upload. Try again.';
    const input = document.querySelector(selector);
    if (!input || input.type !== 'file') return 'The selector must name a file field: <input type="file">.';
    if (files.length > 1 && !input.multiple) return 'This field takes one file.';
    const transfer = new DataTransfer();
    let at = 0;
    for (const file of files) {
        const bytes = parts.slice(at, at += file.parts).map(part => Uint8Array.from(atob(part), char => char.charCodeAt(0)));
        transfer.items.add(new File(bytes, file.name, {type: file.type}));
    }
    input.files = transfer.files;
    for (const name of ['input', 'change']) input.dispatchEvent(new Event(name, {bubbles: true, composed: true}));
    return input.files.length === files.length ? '' : 'The page did not take the file.';
})"""


def _files(sent: dict) -> list[tuple[str, str, str]]:
    """The files as (name, type, base64)."""
    if "path" in sent:
        raise HttpError(400, "The browser can't read this session's files. Send their contents: "
                             '{"selector": "input[type=file]", "files": [{"name": "a.png", "type": "image/png", "b64": "..."}]}.')
    given = _only(sent, frozenset({"selector", "files"})).get("files")
    if not isinstance(given, list) or not 0 < len(given) <= 20:
        raise HttpError(400, "files must be a list of 1 to 20 files, each with name, type and b64.")
    found, size = [], 0
    for file in given:
        if not isinstance(file, dict) or file.keys() - {"name", "type", "b64"}:
            raise HttpError(400, "A file has name, type and b64.")
        name, kind, data = file.get("name"), file.get("type", ""), file.get("b64")
        if not isinstance(name, str) or not name.isprintable() or not 0 < len(name) <= 200 or re.search(r"[/\\]", name):
            raise HttpError(400, "A file's name must be a plain name without a folder.")
        if not isinstance(kind, str) or (kind and not _TYPE.fullmatch(kind)):
            raise HttpError(400, "A file's type must be like image/png.")
        try:
            size += len(base64.b64decode(data, validate=True))
        except (binascii.Error, ValueError, TypeError):
            raise HttpError(400, "A file's b64 must be its contents as base64.") from None
        if size > MAX_UPLOAD:
            raise HttpError(413, f"One upload takes up to {MAX_UPLOAD // 1024 // 1024} MB.")
        found.append((name, kind, data))
    return found


def _upload(browser: _Camofox, tab: str, selector: str, files: list[tuple[str, str, str]]) -> Answer:
    browser.check_page(tab)
    key = f"__oma_{token_hex(8)}"
    parts = [[data[at:at + _CHUNK] for at in range(0, len(data), _CHUNK)] for _, _, data in files]
    described = [{"name": name, "type": kind, "parts": len(own)} for (name, kind, _), own in zip(files, parts, strict=True)]
    scripts = [f"{_ADD_PART}({json.dumps(key)}, {json.dumps(part)})" for own in parts for part in own]
    scripts.append(f"{_FILL}({json.dumps(key)}, {json.dumps(selector)}, {json.dumps(described)})")
    result: object = None
    for script in scripts:
        reply = browser.ask("POST", f"/tabs/{tab}/evaluate", body={"expression": script})
        if reply.status != 200:
            return _pass_on(reply, browser.who.key)
        result = reply.value().get("result")
    browser.check_page(tab)
    if result != "":
        raise HttpError(422, result if isinstance(result, str) else "The page did not take the file.")
    return _json(200, {"ok": True, "attached": [name for name, _, _ in files]})
