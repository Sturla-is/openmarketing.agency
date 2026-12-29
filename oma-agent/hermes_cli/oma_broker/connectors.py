"""``POST /v1/connector``: collectors, watchers and scheduled scripts read the campaign's connected accounts.

The code in the container names a tool. The broker makes the call with the profile's own MCP servers and keys, so no
header, key or account has to enter the container.

Request, a JSON object of at most ``MAX_REQUEST`` bytes with exactly these fields (``arguments`` may be left out)::

    {"server": "composio", "tool": "GMAIL_FETCH_EMAILS", "arguments": {"max_results": 5}}

Answer, always an object with ``ok``::

    {"ok": true, "result": <the tool's data>}
    {"ok": false, "kind": "refused", "error": "GMAIL_SEND_EMAIL isn't a known reading tool. ..."}

``result`` is what ``ctx.tool`` returns today: the tool's structured content, else the JSON in its text, else the text.
``kind`` says what went wrong. ``error`` is one text to show, without keys or addresses:

- ``invalid``: the request isn't as above, or the profile has no server with that name.
- ``refused``: the session or the tool isn't allowed. Trying again changes nothing.
- ``tool``: the tool answered with an error, ``<tool> returned an error: <at most 400 characters>``.
- ``unavailable``: the server can't be reached, took over ``CALL_TIMEOUT`` seconds or answered over ``MAX_ANSWER`` bytes.

Who may call: sessions of a campaign agent opened as ``collector`` or ``schedule`` (``Session.kind``).

What counts as reading; anything else is refused:

- ``COMPOSIO_MULTI_EXECUTE_TOOL`` when every tool in it reads. At most ``MAX_TOOLS`` in one call.
- A Composio tool whose first word after the app is a reading verb and that has no changing word, or one in ``READS``,
  or any tool without a changing word of an app in ``DATA_APPS``, which only sells public data.
- ``<app>_api`` of OMA's own apps with ``GET``.
- A tool of another server that says ``readOnlyHint: true``, or says nothing and has a reading name such as
  ``list_messages``. ``readOnlyHint: false`` is refused, whatever the name.
  The names are in ``READ_VERBS`` and ``CHANGES``.

The account the owner chose for an app is filled in. A call that names another one is refused.
"""

from __future__ import annotations

from collections.abc import Mapping
from hashlib import sha256
import json
import logging
from pathlib import Path
import re
from threading import Lock
import time

from hermes_cli.oma_broker.audit import redact
from hermes_cli.oma_broker.protocol import Caller, Refused
from hermes_cli.oma_campaigns.collectors import _accounts, _servers
from hermes_cli.oma_campaigns.source import _member, read_mapping
from hermes_cli.oma_campaigns.tool_accounts import CARRIERS, AnotherAccount, toolkit_of, with_accounts

logger = logging.getLogger(__name__)

KINDS = frozenset({"collector", "schedule"})
MAX_REQUEST, MAX_ANSWER, MAX_ERROR = 256 * 1024, 4 * 1024 * 1024, 400
CALL_TIMEOUT = 60  # one tool call, as in ``collector_child``
CONNECT_TIMEOUT = 20
MAX_TOOLS = 50
MULTI = "COMPOSIO_MULTI_EXECUTE_TOOL"

_WORDS = re.compile(r"[A-Z]?[a-z0-9]+|[A-Z0-9]+(?![a-z])")
READ_VERBS = frozenset({"get", "list", "search", "fetch", "find", "read", "retrieve", "count", "lookup", "inspect",
                        "describe", "view", "show"})
# Anywhere in a name these change something, as in GET_OR_CREATE_CONTACT.
CHANGES = frozenset({"create", "update", "delete", "remove", "send", "publish", "upload", "insert", "upsert", "modify",
                     "replace", "mark", "set", "submit", "trash", "edit", "add", "patch", "revoke", "execute", "write"})
# As the first word these change something. Later in a name they are often things: GET_POST_COMMENTS.
CHANGES_FIRST = CHANGES | {"post", "put", "reply", "comment", "like", "follow", "unfollow", "block", "hide", "pin", "share",
                           "invite", "manage", "run", "remote", "schedule", "cancel", "move", "archive", "start", "stop"}
# Composio tools that only read, although their names don't begin with a reading verb.
READS = frozenset({
    "GOOGLE_ANALYTICS_RUN_REPORT", "GOOGLE_ANALYTICS_RUN_REALTIME_REPORT", "GOOGLE_ANALYTICS_BATCH_RUN_REPORTS",
    "GOOGLE_ANALYTICS_RUN_PIVOT_REPORT", "NOTION_QUERY_DATABASE", "TWITTER_RECENT_SEARCH", "TWITTER_USER_LOOKUP_ME",
    "TWITTER_USER_LOOKUP_BY_USERNAME", "TWITTER_POST_LOOKUP_BY_POST_ID", "YOUTUBE_VIDEO_DETAILS",
    "COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS",
})
DATA_APPS = frozenset({"getanyapi", "scrapecreators", "serpapi", "serper", "tavily", "ahrefs", "semrush",
                       "composio_search"})
_MULTI_FIELDS = frozenset({"tools", "session_id", "thought", "current_step", "current_step_metric"})
_CALL_FIELDS = frozenset({"tool_slug", "arguments", "account"})
# A field WordPress, Listmonk, Shlink or Umami filters by. WordPress runs a GET with ``_method=DELETE`` as a DELETE.
_QUERY_FIELD = re.compile(r"[A-Za-z][A-Za-z0-9_-]*(?:\[[A-Za-z0-9_-]*\])*|_fields|_embed")
_PUBLIC_HEADERS = frozenset({"accept", "accept-encoding", "accept-language", "content-type", "user-agent"})

_HINTS_FOR = 300  # seconds a server's list of tools is kept
_hints: dict[str, tuple[float, dict[str, bool | None]]] = {}
_hints_lock = Lock()


class _Failed(Exception):
    def __init__(self, kind: str, message: str) -> None:
        super().__init__(message)
        self.kind = kind


def server_names(home: Path) -> list[str]:
    """What ``ctx.servers`` shows: the profile's servers by name, without addresses or keys."""
    return sorted(_servers(home))


def call(caller: Caller, body: bytes | str | Mapping) -> dict:
    """Answer one request. Every expected problem is an answer, never an exception."""
    secrets: list[str] = []
    try:
        _check_caller(caller)
        server, tool, arguments = _request(body)
        home = caller.session.home
        config = read_mapping(_member(home, "config.yaml"))
        servers = _servers(home)
        if server not in servers:
            raise _Failed("invalid", f"No MCP route named {server!r}; this profile has {sorted(servers) or 'none'}.")
        route = servers[server]
        secrets = _secrets(route)
        app = _own_app(config, server, tool)
        arguments = _prepare(tool, arguments, _accounts(home), app)
        trust = config["mcp_servers"][server].get("trust")
        result = _run(route, server, tool, arguments, known=app or tool.startswith("COMPOSIO_"),
                      trusted=trust is None or str(trust).strip().lower() == "full")
        return {"ok": True, "result": _hide(result, secrets)}
    except (Refused, AnotherAccount) as refused:
        return {"ok": False, "kind": "refused", "error": _hide(str(refused), secrets)}
    except _Failed as failed:
        return {"ok": False, "kind": failed.kind, "error": _hide(str(failed), secrets)}
    except (OSError, ValueError):
        logger.warning("Could not read the connections of %s", caller.session.profile, exc_info=True)
        return {"ok": False, "kind": "unavailable", "error": "OMA couldn't read this agent's connections."}


# ---- what may be asked --------------------------------------------------------------------------------------------

def _check_caller(caller: Caller) -> None:
    session = caller.session
    if getattr(session, "kind", None) not in KINDS:
        raise Refused("Only collectors, watchers and scheduled scripts call connected accounts here. Use your own tools.")
    if session.role != "campaign" or not session.campaign_id:
        raise Refused("Only a campaign's own agents can call its connected accounts.")


def _request(body: bytes | str | Mapping) -> tuple[str, str, dict]:
    problem = _Failed("invalid", 'Send {"server": "...", "tool": "...", "arguments": {...}}.')
    if not isinstance(body, Mapping):
        if len(body) > MAX_REQUEST:
            raise _Failed("invalid", f"The request is larger than {MAX_REQUEST // 1024} KB.")
        try:
            body = json.loads(body)
        except (ValueError, RecursionError):
            raise problem from None
    if not isinstance(body, Mapping) or not {"server", "tool"} <= set(body) <= {"server", "tool", "arguments"}:
        raise problem
    server, tool, arguments = body["server"], body["tool"], body.get("arguments", {})
    if not all(isinstance(name, str) and 0 < len(name) <= 200 for name in (server, tool)) or not isinstance(arguments, dict):
        raise problem
    return server, tool, arguments


def _lower_words(name: str) -> list[str]:
    return [word.lower() for word in _WORDS.findall(name)]


def reads(slug: str) -> bool:
    """Whether a Composio tool is known to only read."""
    slug = slug.upper()
    if slug in READS:
        return True
    app = toolkit_of(slug)
    if slug.startswith("COMPOSIO_") and app != "composio_search":
        return False  # Composio's own workbench, connections and proxy.
    prefix = app.split("_") if app else slug.lower().split("_")[:1]
    words = [word for word in slug.lower().split("_")[len(prefix):] if word]
    if not words or CHANGES & set(words):
        return False
    if words[0] not in READ_VERBS:  # Some apps repeat their name: TOOLFOUND_MCP_TOOLFOUND_GET_LAUNCH_STATUS.
        while words and words[0] in prefix:
            words.pop(0)
    if not words or words[0] in CHANGES_FIRST:
        return False
    return words[0] in READ_VERBS or app in DATA_APPS


def _reading_name(name: str) -> bool:
    if name.isupper():
        return reads(name)
    words = _lower_words(name)
    return bool(words) and words[0] in READ_VERBS and not CHANGES & set(words)


def _not_reading(name: str) -> Refused:
    return Refused(f"{name[:200]} isn't a known reading tool. A collector or watcher only reads. Use one that lists, "
                   "gets or searches.")


def _own_app(config: Mapping, server: str, tool: str) -> bool:
    """Whether this is the REST tool of an app OMA runs, on the route OMA wrote for it."""
    from hermes_cli.oma_workspace.app_api import APPS

    managed = config.get("_oma_app_mcp_servers")
    app = server.removeprefix("oma-")
    return (isinstance(managed, list) and server in managed and server == f"oma-{app}"
            and app in APPS and APPS[app]["tool"] == tool)


def _parsed(value: object) -> object:
    if isinstance(value, str):
        try:
            return json.loads(value)
        except (ValueError, RecursionError):
            pass
    return value


def _prepare(tool: str, arguments: dict, accounts: Mapping, own_app: bool) -> dict:
    """The arguments to send, or a refusal."""
    if tool == MULTI:
        return _prepare_multi(arguments, accounts)
    if tool.upper().startswith("COMPOSIO_"):
        if not reads(tool):
            raise _not_reading(tool)
        return {key: value for key, value in arguments.items() if key != "memory"}
    if own_app:
        query = arguments.get("query", {})
        if arguments.get("method") != "GET" or not set(arguments) <= {"method", "path", "query"}:
            raise Refused(f"{tool} only reads here: send method GET with a path and a query.")
        if not isinstance(query, dict) or not all(_QUERY_FIELD.fullmatch(key) for key in query):
            raise Refused("The query has a field that isn't a plain filter name.")
        return arguments
    if _carries_call(arguments):
        raise Refused(f"Call other tools with {MULTI}, not inside {tool}.")
    if tool.isupper() and accounts.get(toolkit_of(tool)):
        raise Refused(f"The owner chose the account for this app, and only {MULTI} can use it. Call {tool} with that.")
    return arguments


def _prepare_multi(arguments: dict, accounts: Mapping) -> dict:
    calls = _parsed(arguments.get("tools"))
    if not isinstance(calls, list) or not 0 < len(calls) <= MAX_TOOLS:
        raise _Failed("invalid", f"`tools` is a list of 1 to {MAX_TOOLS} calls: {{\"tool_slug\": \"...\", \"arguments\": {{}}}}.")
    checked = []
    for item in calls:
        item = _parsed(item)
        slug = item.get("tool_slug") if isinstance(item, dict) else None
        inner = _parsed(item.get("arguments", {})) if isinstance(item, dict) else None
        if not isinstance(slug, str) or not isinstance(inner, dict) or not set(item) <= _CALL_FIELDS:
            raise _Failed("invalid", "Each call in `tools` has only tool_slug, arguments and account.")
        if not reads(slug):
            raise _not_reading(slug)
        checked.append({**item, "arguments": inner})
    # Composio's `memory` reaches the agent's later chats, and an answer saved to its workbench can't be read here.
    return {**{key: value for key, value in arguments.items() if key in _MULTI_FIELDS},
            "sync_response_to_workbench": False, "tools": with_accounts(checked, accounts)}


def _carries_call(value: object) -> bool:
    value = _parsed(value)
    if isinstance(value, list):
        return any(map(_carries_call, value))
    return isinstance(value, dict) and ("tool_slug" in value or any(_carries_call(value.get(key)) for key in CARRIERS))


# ---- keys never come back -----------------------------------------------------------------------------------------

def _secrets(route: Mapping) -> list[str]:
    found = [route["url"]]
    for name, value in route["headers"].items():
        if name.lower() not in _PUBLIC_HEADERS:
            found += [value, value.rpartition(" ")[2]]
    return [value for value in found if value]


def _hide(value, secrets: list[str]):
    if isinstance(value, str):
        return redact(value.encode("utf-8", "surrogateescape"), secrets).decode("utf-8", "replace") if secrets else value
    if isinstance(value, dict):
        return {_hide(key, secrets): _hide(item, secrets) for key, item in value.items()}
    return [_hide(item, secrets) for item in value] if isinstance(value, (list, tuple)) else value


# ---- the call -----------------------------------------------------------------------------------------------------

def _run(route: Mapping, server: str, tool: str, arguments: dict, *, known: bool, trusted: bool) -> object:
    import anyio

    statuses: list[int] = []
    try:
        return anyio.run(_call, route, server, tool, arguments, known, trusted, statuses)
    except Exception as error:
        raise _plain(error, server, tool, statuses[-1] if statuses else None) from None


def _plain(error: BaseException, server: str, tool: str, status: int | None) -> Exception:
    """Our own words for a failed call: the libraries' texts can hold the address."""
    while isinstance(error, BaseExceptionGroup):  # anyio wraps the real cause
        error = error.exceptions[0]
    if isinstance(error, (Refused, _Failed)):
        return error
    if isinstance(error, TimeoutError):
        return _Failed("unavailable", f"{server} didn't answer {tool} in time.")
    logger.warning("A connector call to %s failed: %s", server, type(error).__name__)
    if status is not None:
        return _Failed("unavailable", f"{server} answered with HTTP {status}.")
    # The MCP library reports a stream cut off at MAX_ANSWER as one that ended.
    if f"exceeds {MAX_ANSWER} bytes" in str(error) or "ended without a response" in str(error):
        return _Failed("unavailable", f"{server} stopped before {tool} was complete. If the answer has more than "
                       f"{MAX_ANSWER // 1024 ** 2} MB, ask for less at once.")
    from mcp import MCPError

    if isinstance(error, MCPError):
        return _Failed("tool", f"{tool} returned an error: {str(error)[:MAX_ERROR]}")
    return _Failed("unavailable", f"{server} can't be reached right now.")


async def _call(route: Mapping, server: str, tool: str, arguments: dict, known: bool, trusted: bool,
                statuses: list[int]) -> object:
    import anyio
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    from tools.mcp.connection import sdk_httpx
    from tools.mcp.errors import _make_mcp_body_cap_transport
    from tools.mcp.models import mcp_field

    async def keep_failure(response) -> None:
        if response.request.method == "POST" and response.status_code >= 300:
            statuses.append(response.status_code)

    httpx = sdk_httpx()
    transport = _make_mcp_body_cap_transport(httpx, httpx.AsyncHTTPTransport(), MAX_ANSWER)
    with anyio.fail_after(CONNECT_TIMEOUT + CALL_TIMEOUT):
        async with (httpx.AsyncClient(headers=route["headers"], timeout=httpx.Timeout(CONNECT_TIMEOUT, read=CALL_TIMEOUT),
                                      trust_env=False, transport=transport,
                                      event_hooks={"response": [keep_failure]}) as client,
                    streamable_http_client(route["url"], http_client=client, max_sse_event_size=MAX_ANSWER) as streams,
                    ClientSession(streams[0], streams[1]) as session):
            await session.initialize()
            if not known:
                await _check_hint(session, route, server, tool, trusted)
            with anyio.fail_after(CALL_TIMEOUT):
                result = await session.call_tool(tool, arguments)
    data = _decode(result, mcp_field)
    if mcp_field(result, "is_error", "isError", False):
        raise _Failed("tool", f"{tool} returned an error: {str(data)[:MAX_ERROR]}")
    return data


def _decode(result, field) -> object:
    structured = field(result, "structured_content", "structuredContent")
    if structured:
        return structured
    text = "".join(getattr(part, "text", "") for part in getattr(result, "content", None) or [])
    try:
        return json.loads(text)
    except (ValueError, RecursionError):
        return text


async def _check_hint(session, route: Mapping, server: str, tool: str, trusted: bool) -> None:
    """Refuse a tool the server says changes something, and one that says nothing and has no reading name."""
    key = sha256(json.dumps([route["url"], sorted(route["headers"].items())]).encode()).hexdigest()
    with _hints_lock:
        saved_at, hints = _hints.get(key, (0.0, {}))
    if tool not in hints or time.monotonic() - saved_at > _HINTS_FOR:
        hints = await _list_hints(session)
        with _hints_lock:
            _hints[key] = (time.monotonic(), hints)
    if tool not in hints:
        raise _Failed("invalid", f"{server} has no tool named {tool[:200]!r}.")
    hint, words = hints[tool], _lower_words(tool)
    if hint and not trusted:
        hint = None  # ``trust: untrusted`` in the profile's config: only the name counts, as in ``tools/mcp/policy.py``.
    if hint is False or (hint is None and not _reading_name(tool)):
        raise _not_reading(tool)
    if hint and words and words[0] in CHANGES_FIRST - {"run", "execute"}:
        raise _not_reading(tool)  # The name and the hint disagree.


async def _list_hints(session) -> dict[str, bool | None]:
    from mcp.types import PaginatedRequestParams

    from tools.mcp.models import mcp_field

    hints: dict[str, bool | None] = {}
    cursor = None
    for _ in range(20):
        page = await session.list_tools(params=PaginatedRequestParams(cursor=cursor) if cursor else None)
        for tool in page.tools:
            hint = mcp_field(getattr(tool, "annotations", None), "read_only_hint", "readOnlyHint")
            hints[tool.name] = hint if isinstance(hint, bool) else None
        cursor = mcp_field(page, "next_cursor", "nextCursor")
        if not cursor:
            break
    return hints
